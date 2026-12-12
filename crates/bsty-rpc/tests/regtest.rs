//! Integration test against a real GlobalBoost Core node in regtest mode.
//!
//! Skipped unless `GBW_REGTEST_DATADIR` points at the node's data directory:
//!
//! ```sh
//! globalboostd -regtest -datadir=/tmp/gb-regtest -fallbackfee=0.0001 -daemon
//! GBW_REGTEST_DATADIR=/tmp/gb-regtest cargo test -p bsty-rpc --test regtest -- --nocapture
//! ```
//!
//! It walks the same path the wallet UI uses: create a descriptor wallet, mine with
//! yescrypt, coin control + walletcreatefundedpsbt, decode/analyze, sign, test and
//! broadcast, freeze a coin, import a watch-only multisig descriptor.

use bsty_chain::{Address, Amount, Network};
use bsty_rpc::{Auth, FundOptions, OutPoint, Recipient, RpcClient, RpcConfig};
use serde_json::{json, Value};

fn client() -> Option<RpcClient> {
    let dir = std::env::var("GBW_REGTEST_DATADIR").ok()?;
    let cookie = std::path::Path::new(&dir).join("regtest/.cookie");
    Some(
        RpcClient::new(&RpcConfig {
            url: "http://127.0.0.1:18443".into(),
            auth: Auth::Cookie { path: cookie },
            proxy: None,
            timeout_secs: 120,
        })
        .unwrap(),
    )
}

#[tokio::test]
async fn wallet_flow_on_regtest() {
    let Some(node) = client() else {
        eprintln!("GBW_REGTEST_DATADIR not set; skipping");
        return;
    };
    let info = node.get_blockchain_info().await.unwrap();
    assert_eq!(info.chain, "regtest");

    let name = format!("gbw-test-{}", std::process::id());
    node.create_wallet(&name, false, false, Some("correct horse battery"), false).await.unwrap();
    let w = node.for_wallet(&name);
    let wi = w.get_wallet_info().await.unwrap();
    assert!(wi.descriptors && wi.is_encrypted());

    // Addresses of every type parse with the GlobalBoost regtest parameters.
    for kind in ["legacy", "p2sh-segwit", "bech32", "bech32m"] {
        let a = w.get_new_address("t", kind).await.unwrap();
        let parsed = Address::parse(&a, Network::Regtest).unwrap_or_else(|e| panic!("{kind} {a}: {e}"));
        let info = w.get_address_info(&a).await.unwrap();
        assert_eq!(hex_of(&parsed.script_pubkey()), info.script_pub_key, "{kind}");
    }

    // Mine 101 blocks (yescrypt) so the first coinbase matures.
    let mine_to = w.get_new_address("mining", "bech32").await.unwrap();
    let _: Value = node.call("generatetoaddress", json!([101, mine_to])).await.unwrap();
    let bal = w.get_balances().await.unwrap();
    assert!(bal.mine.trusted.to_boost() > 0, "matured reward: {:?}", bal.mine);
    println!("spendable after 101 blocks: {}", bal.mine.trusted);

    // Coin control: spend exactly one chosen coin.
    let utxos = w.list_unspent(1, false).await.unwrap();
    let coin = utxos.iter().max_by_key(|u| u.amount).unwrap().clone();
    let dest = w.get_new_address("dest", "bech32m").await.unwrap();
    let opts = FundOptions { add_inputs: false, fee_rate_sat_vb: Some(2.0), ..Default::default() };
    let funded = w
        .wallet_create_funded_psbt(
            &[OutPoint { txid: coin.txid.clone(), vout: coin.vout }],
            &[Recipient { address: dest.clone(), amount: Amount::from_boost(1_234_567_890) }],
            &opts,
        )
        .await
        .unwrap();
    let (decoded, _) = node.decode_psbt(&funded.psbt).await.unwrap();
    assert_eq!(decoded.tx.vin.len(), 1, "coin control respected");
    assert_eq!(decoded.tx.vin[0].txid.as_deref(), Some(coin.txid.as_str()));
    assert_eq!(decoded.input_value(0), Some(coin.amount));
    let analysis = node.analyze_psbt(&funded.psbt).await.unwrap();
    assert_eq!(analysis.next, "signer");

    // Locked wallet refuses to sign with -13, as the UI expects.
    let err = w.wallet_process_psbt(&funded.psbt, true).await.unwrap_err();
    assert!(err.is_wallet_locked(), "{err:?}");
    w.wallet_passphrase("correct horse battery", 60).await.unwrap();
    let signed = w.wallet_process_psbt(&funded.psbt, true).await.unwrap();
    assert!(signed.complete);
    let fin = node.finalize_psbt(&signed.psbt).await.unwrap();
    let hex = fin.hex.unwrap();
    assert_eq!(node.test_mempool_accept(&hex).await.unwrap()[0].allowed, Some(true));
    let txid = node.send_raw_transaction(&hex).await.unwrap();
    println!("broadcast {txid}");

    // Freeze a coin and check automatic selection skips it.
    let _: Value = node.call("generatetoaddress", json!([1, mine_to])).await.unwrap();
    let utxos = w.list_unspent(1, false).await.unwrap();
    let frozen = &utxos[0];
    w.lock_unspent(false, &[OutPoint { txid: frozen.txid.clone(), vout: frozen.vout }], true).await.unwrap();
    let locked = w.list_lock_unspent().await.unwrap();
    assert!(locked.iter().any(|l| l.txid == frozen.txid && l.vout == frozen.vout));
    assert!(!w.list_unspent(1, false).await.unwrap().iter().any(|u| u.txid == frozen.txid && u.vout == frozen.vout));

    // Built-in miner RPC from GlobalBoost Core 25.1.
    let mi = node.get_mining_info().await.unwrap();
    println!("internal miner present: {}", mi.internalminer.is_some());

    // Watch-only 2-of-3 multisig from descriptors (BIP-32 test vector xpubs).
    let xpubs = [
        "xpub661MyMwAqRbcFtXgS5sYJABqqG9YLmC4Q1Rdap9gSE8NqtwybGhePY2gZ29ESFjqJoCu1Rupje8YtGqsefD265TMg7usUDFdp6W1EGMcet8",
        "xpub68Gmy5EdvgibQVfPdqkBBCHxA5htiqg55crXYuXoQRKfDBFA1WEjWgP6LHhwBZeNK1VTsfTFUHCdrfp1bgwQ9xv5ski8PX9rL2dZXvgGDnw",
        "xpub6ASuArnXKPbfEwhqN6e3mwBcDTgzisQN1wXN9BJcM47sSikHjJf3UFHKkNAWbWMiGj7Wf5uMash7SyYq527Hqck2AxYysAA7xmALppuCkwQ",
    ];
    // Regtest uses tpub; convert with the same helper the wallet uses.
    let keys: Vec<String> = xpubs
        .iter()
        .enumerate()
        .map(|(i, x)| {
            let t = bsty_chain::xpub::normalize_xpub(&to_testnet(x), Network::Regtest).unwrap();
            format!("[0000000{i}/48h/1h/0h/2h]{t}/0/*")
        })
        .collect();
    let desc = format!("wsh(sortedmulti(2,{}))", keys.join(","));
    let di = node.get_descriptor_info(&desc).await.unwrap();
    let ms = format!("{name}-ms");
    node.create_wallet(&ms, true, true, None, false).await.unwrap();
    let res = node
        .for_wallet(&ms)
        .import_descriptors(vec![json!({"desc": format!("{desc}#{}", di.checksum), "active": true, "internal": false, "range": [0, 20], "timestamp": "now"})])
        .await
        .unwrap();
    assert!(res[0].success, "{:?}", res[0]);
    let ms_addr = node.for_wallet(&ms).get_new_address("", "bech32").await.unwrap();
    assert!(ms_addr.starts_with("gbrt1q") && ms_addr.len() > 50, "{ms_addr}");
    println!("multisig receive address {ms_addr}");
}

fn hex_of(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

/// Re-encode a mainnet xpub with the testnet (tpub) version for regtest.
fn to_testnet(x: &str) -> String {
    let mut d = bs58_decode_check(x);
    d[..4].copy_from_slice(&[0x04, 0x35, 0x87, 0xCF]);
    bs58_encode_check(&d)
}

fn bs58_decode_check(s: &str) -> Vec<u8> {
    // Minimal Base58Check using the chain crate's dependency through its public API is not
    // exposed, so decode via an address-like round trip: implement directly here.
    const ALPHA: &[u8] = b"123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
    let mut num = vec![0u8];
    for c in s.bytes() {
        let mut carry = ALPHA.iter().position(|&a| a == c).unwrap() as u32;
        for b in num.iter_mut().rev() {
            carry += *b as u32 * 58;
            *b = (carry & 0xff) as u8;
            carry >>= 8;
        }
        while carry > 0 {
            num.insert(0, (carry & 0xff) as u8);
            carry >>= 8;
        }
    }
    let lead = s.bytes().take_while(|&c| c == b'1').count();
    let start = num.iter().position(|&b| b != 0).unwrap_or(num.len());
    let mut out = vec![0u8; lead];
    out.extend_from_slice(&num[start..]);
    out.truncate(out.len() - 4); // drop checksum (validated by normalize_xpub afterwards)
    out
}

fn bs58_encode_check(data: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    let ck = Sha256::digest(Sha256::digest(data));
    let mut full = data.to_vec();
    full.extend_from_slice(&ck[..4]);
    const ALPHA: &[u8] = b"123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
    let mut digits = vec![0u8];
    for &byte in &full {
        let mut carry = byte as u32;
        for d in digits.iter_mut() {
            carry += (*d as u32) << 8;
            *d = (carry % 58) as u8;
            carry /= 58;
        }
        while carry > 0 {
            digits.push((carry % 58) as u8);
            carry /= 58;
        }
    }
    let lead = full.iter().take_while(|&&b| b == 0).count();
    let mut s = "1".repeat(lead);
    s.extend(digits.iter().rev().skip_while(|&&d| d == 0).map(|&d| ALPHA[d as usize] as char));
    s
}
