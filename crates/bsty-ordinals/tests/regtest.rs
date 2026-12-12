//! Inscribing against a real GlobalBoost Core node in regtest mode.
//!
//! Skipped unless `GBW_REGTEST_DATADIR` points at the node's data directory:
//!
//! ```sh
//! globalboostd -regtest -datadir=/tmp/gb-regtest -fallbackfee=0.0001 -txindex=1 -daemon
//! GBW_REGTEST_DATADIR=/tmp/gb-regtest cargo test -p bsty-ordinals --test regtest -- --nocapture
//! ```
//!
//! It runs `bsty_ordinals::flow`, the code the Inscribe screen uses: Core funds and signs
//! the commit, session keys sign the reveals, Core signs parent and fee-carrier inputs,
//! the package passes `testmempoolaccept`, and the inscriptions are read back from the
//! mined blocks. It also checks that Core alone can sweep an unrevealed commit output
//! back through the Taproot key path, and that coins holding inscriptions never fund a
//! new commit.

use bsty_chain::{Address, Network};
use bsty_ordinals::bitcoin::{OutPoint, Txid};
use bsty_ordinals::envelope::{parse_transaction, Inscription, InscriptionId};
use bsty_ordinals::flow::{self, ItemPlan, PrepareOptions};
use bsty_ordinals::inscribe::tx_from_hex;
use bsty_ordinals::sealed;
use bsty_rpc::{Auth, RpcClient, RpcConfig};
use serde_json::{json, Value};
use std::collections::BTreeSet;
use std::str::FromStr;

const PASS: &str = "inscribe regtest password";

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

async fn mine(node: &RpcClient, w: &RpcClient, n: u32) {
    let to = w.get_new_address("mining", "bech32").await.unwrap();
    let _: Value = node.call("generatetoaddress", json!([n, to])).await.unwrap();
}

fn text(s: &str) -> Inscription {
    Inscription::new("text/plain;charset=utf-8", s.as_bytes().to_vec())
}

fn op(s: &str) -> OutPoint {
    let (t, v) = s.split_once(':').unwrap();
    OutPoint { txid: Txid::from_str(t).unwrap(), vout: v.parse().unwrap() }
}

async fn tx(node: &RpcClient, txid: &str) -> bsty_ordinals::bitcoin::Transaction {
    tx_from_hex(&node.get_raw_transaction(txid).await.unwrap()).unwrap()
}

async fn owned(w: &RpcClient, outpoint: &str) -> Option<i64> {
    w.list_unspent(0, true)
        .await
        .unwrap()
        .into_iter()
        .find(|u| format!("{}:{}", u.txid, u.vout) == outpoint)
        .map(|u| u.amount.to_boost())
}

#[tokio::test]
async fn inscribe_on_regtest() {
    let Some(node) = client() else {
        eprintln!("GBW_REGTEST_DATADIR not set; skipping");
        return;
    };
    assert_eq!(node.get_blockchain_info().await.unwrap().chain, "regtest");
    let name = format!("gbw-inscribe-{}", std::process::id());
    node.create_wallet(&name, false, false, Some(PASS), false).await.unwrap();
    let w = node.for_wallet(&name);
    mine(&node, &w, 101).await;
    let net = Network::Regtest;

    // ---- 1. Text inscription to this wallet, the basic path.
    let mut prepared = flow::prepare(
        &w,
        net,
        PrepareOptions {
            items: vec![ItemPlan { inscription: text("Hello from the GlobalBoost wallet"), destination: None }],
            postage: 10_000,
            fee_rate: 2.0,
            parent: None,
            inputs: vec![],
            reinscribe: None,
            exclude: BTreeSet::new(),
        },
    )
    .await
    .unwrap();
    assert_eq!(prepared.reveal_previews.len(), 1);
    // Locked wallet: Core refuses to sign the commit with -13, as the UI expects.
    let err = flow::sign(&w, &mut prepared).await.unwrap_err();
    assert!(matches!(&err, flow::FlowError::Rpc(e) if e.is_wallet_locked()), "{err:?}");
    w.wallet_passphrase(PASS, 600).await.unwrap();
    let signed = flow::sign(&w, &mut prepared).await.unwrap();
    assert!(prepared.batch.items.iter().all(|i| i.reveal_fee > 0));
    let accepted = flow::test(&node, &signed).await.unwrap();
    assert_eq!(accepted.len(), 2);
    let sent = flow::broadcast(&node, &signed).await.unwrap();
    assert_eq!(sent, vec![signed.commit_txid.clone(), signed.reveal_txids[0].clone()]);
    mine(&node, &w, 1).await;
    let reveal = tx(&node, &signed.reveal_txids[0]).await;
    let found = parse_transaction(&reveal);
    assert_eq!(found.len(), 1);
    assert_eq!(found[0].input, 0);
    assert_eq!(found[0].inscription.body.as_deref(), Some(b"Hello from the GlobalBoost wallet".as_slice()));
    assert!(!found[0].pushnum && !found[0].duplicate_field && !found[0].unrecognized_even_field);
    let first_id = signed.inscription_ids[0].clone();
    let first_loc = format!("{}:0", signed.reveal_txids[0]);
    assert_eq!(owned(&w, &first_loc).await, Some(10_000), "postage arrived in this wallet");
    println!("inscribed {first_id}");

    // ---- 2. Image with metadata and a metaprotocol to an address of another wallet.
    let other = format!("{name}-other");
    node.create_wallet(&other, false, false, None, false).await.unwrap();
    let ow = node.for_wallet(&other);
    let dest = ow.get_new_address("", "bech32m").await.unwrap();
    let png = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x06\x00\x00\x00\x1f\x15\xc4\x89\x00\x00\x00\rIDATx\x9cc\xf8\xcf\xc0\xf0\x1f\x00\x05\x00\x01\xff\x89\x99=\x1d\x00\x00\x00\x00IEND\xaeB`\x82".to_vec();
    let mut image = Inscription::new("image/png", png.clone());
    image.metaprotocol = Some(b"bsty-test".to_vec());
    let mut cbor = Vec::new();
    ciborium::into_writer(&json!({"name": "one pixel", "collection": "regtest"}), &mut cbor).unwrap();
    image.metadata = Some(cbor.clone());
    // Exclude the first inscription's coin explicitly, as the app does.
    let exclude: BTreeSet<OutPoint> = [op(&first_loc)].into();
    let mut prepared = flow::prepare(
        &w,
        net,
        PrepareOptions {
            items: vec![ItemPlan { inscription: image.clone(), destination: Some(dest.clone()) }],
            postage: 546,
            fee_rate: 3.0,
            parent: None,
            inputs: vec![],
            reinscribe: None,
            exclude: exclude.clone(),
        },
    )
    .await
    .unwrap();
    let signed = flow::sign(&w, &mut prepared).await.unwrap();
    let commit = tx_from_hex(&signed.commit_hex).unwrap();
    assert!(commit.input.iter().all(|i| !exclude.contains(&i.previous_output)), "inscribed coin was not spent");
    flow::test(&node, &signed).await.unwrap();
    flow::broadcast(&node, &signed).await.unwrap();
    mine(&node, &w, 1).await;
    let reveal = tx(&node, &signed.reveal_txids[0]).await;
    let found = parse_transaction(&reveal);
    assert_eq!(found[0].inscription, image);
    let out_addr = Address::from_script(reveal.output[0].script_pubkey.as_bytes(), net).unwrap().encode();
    assert_eq!(out_addr, dest);
    assert_eq!(reveal.output[0].value.to_boost(), 546);

    // ---- 3. Two children of the first inscription in one batch, with a delegate.
    // The app freezes coins holding inscriptions; Core then hides them from listunspent.
    let freeze = |o: &str| bsty_rpc::OutPoint {
        txid: o.split(':').next().unwrap().into(),
        vout: o.split(':').nth(1).unwrap().parse().unwrap(),
    };
    w.lock_unspent(false, &[freeze(&first_loc)], true).await.unwrap();
    let parent_id: InscriptionId = first_id.parse().unwrap();
    let mut child2 = Inscription { delegate: Some(parent_id), ..Default::default() };
    child2.parents = vec![parent_id];
    let mut child1 = text("child one");
    child1.parents = vec![parent_id];
    let mut prepared = flow::prepare(
        &w,
        net,
        PrepareOptions {
            items: vec![
                ItemPlan { inscription: child1.clone(), destination: None },
                ItemPlan { inscription: child2.clone(), destination: None },
            ],
            postage: 10_000,
            fee_rate: 1.0,
            parent: Some((parent_id, op(&first_loc), 0)),
            inputs: vec![],
            reinscribe: None,
            exclude: exclude.clone(),
        },
    )
    .await
    .unwrap();
    let signed = flow::sign(&w, &mut prepared).await.unwrap();
    flow::test(&node, &signed).await.unwrap();
    flow::broadcast(&node, &signed).await.unwrap();
    mine(&node, &w, 1).await;
    for (i, txid) in signed.reveal_txids.iter().enumerate() {
        let r = tx(&node, txid).await;
        assert_eq!(r.input.len(), 3, "commit, parent, fee carrier");
        let f = parse_transaction(&r);
        assert_eq!(f.len(), 1);
        assert_eq!(f[0].input, 0, "the child is in the first input, so it is not cursed");
        assert_eq!(f[0].inscription.parents, vec![parent_id]);
        assert_eq!(r.output[1].value.to_boost(), 10_000, "parent value comes back whole");
        if i == 0 {
            assert_eq!(r.input[1].previous_output, op(&first_loc));
        }
    }
    assert_eq!(parse_transaction(&tx(&node, &signed.reveal_txids[1]).await)[0].inscription.delegate, Some(parent_id));
    let parent_now = signed.parent_location.clone().unwrap();
    assert!(parent_now.starts_with(&signed.reveal_txids[1]) && parent_now.ends_with(":1:0"), "{parent_now}");
    assert_eq!(owned(&w, &parent_now[..parent_now.rfind(':').unwrap()]).await, Some(10_000));
    assert_eq!(owned(&w, &first_loc).await, None, "the old parent coin was spent");
    println!("children {:?}, parent now at {parent_now}", signed.inscription_ids);

    // ---- 4. Commit broadcast, reveal never sent: Core sweeps it back by key path.
    let mut prepared = flow::prepare(
        &w,
        net,
        PrepareOptions {
            items: vec![
                ItemPlan { inscription: text("never revealed"), destination: None },
                ItemPlan { inscription: text("me neither"), destination: None },
            ],
            postage: 10_000,
            fee_rate: 2.0,
            parent: None,
            inputs: vec![],
            reinscribe: None,
            exclude: BTreeSet::new(),
        },
    )
    .await
    .unwrap();
    let signed = flow::sign(&w, &mut prepared).await.unwrap();
    node.send_raw_transaction(&signed.commit_hex).await.unwrap();
    mine(&node, &w, 1).await;
    let before = w.get_balances().await.unwrap().mine.trusted.to_boost();
    let psbt = flow::recovery_psbt_for(&w, net, &signed.recovery, 2.0).await.unwrap();
    let processed = w.wallet_process_psbt(&psbt, true).await.unwrap();
    assert!(processed.complete, "GlobalBoost Core signs the key path with the merkle-root tweak");
    let fin = node.finalize_psbt(&processed.psbt).await.unwrap();
    let hex = fin.hex.unwrap();
    assert_eq!(node.test_mempool_accept(&hex).await.unwrap()[0].allowed, Some(true));
    let sweep = node.send_raw_transaction(&hex).await.unwrap();
    mine(&node, &w, 1).await;
    let swept = tx(&node, &sweep).await;
    assert_eq!(swept.input.len(), 2);
    assert_eq!(swept.input[0].witness.len(), 1, "key path: one signature, no script revealed");
    assert!(parse_transaction(&swept).is_empty());
    let committed: u64 = signed.recovery.iter().map(|r| r.value).sum();
    let back = swept.output[0].value.to_boost();
    assert!(back < committed && committed - back < 1_000, "only the sweep fee is spent: {committed} -> {back}");
    assert_eq!(owned(&w, &format!("{sweep}:0")).await, Some(back as i64), "swept to this wallet");
    let after = w.get_balances().await.unwrap().mine.trusted.to_boost();
    assert!(after > before, "funds came back to the wallet");
    // The reveals can no longer be broadcast.
    assert!(flow::test(&node, &signed).await.is_err());
    // A second sweep finds nothing.
    assert!(flow::recovery_psbt_for(&w, net, &signed.recovery, 2.0).await.is_err());
    println!("recovered {back} of {committed} boosts with GlobalBoost Core alone");

    // ---- 5. A private note: only the recipient key can read it.
    let alice = sealed::MessagingKey::from_seed(&[42u8; 32]).unwrap();
    let sealed_body = sealed::seal(
        &sealed::Plain {
            content_type: "text/plain;charset=utf-8".into(),
            body: b"meet at noon".to_vec(),
            metadata: None,
        },
        &sealed::Lock::Recipients(vec![alice.public()]),
        true,
    )
    .unwrap();
    let mut prepared = flow::prepare(
        &w,
        net,
        PrepareOptions {
            items: vec![ItemPlan {
                inscription: Inscription::new(sealed::CONTENT_TYPE, sealed_body.clone()),
                destination: None,
            }],
            postage: 546,
            fee_rate: 1.0,
            parent: None,
            inputs: vec![],
            reinscribe: None,
            exclude: BTreeSet::new(),
        },
    )
    .await
    .unwrap();
    let signed = flow::sign(&w, &mut prepared).await.unwrap();
    flow::test(&node, &signed).await.unwrap();
    flow::broadcast(&node, &signed).await.unwrap();
    mine(&node, &w, 1).await;
    let onchain = parse_transaction(&tx(&node, &signed.reveal_txids[0]).await);
    let body = onchain[0].inscription.body.clone().unwrap();
    assert!(!body.windows(12).any(|x| x == b"meet at noon"), "the note is not readable on chain");
    let opened = sealed::open(&body, &sealed::Unlock::Key(&alice)).unwrap();
    assert_eq!(opened.body, b"meet at noon");
    println!("private note {}", signed.inscription_ids[0]);

    // ---- 6. The wallet's own messaging key comes from Core and is the same every time.
    let mine1 = flow::messaging_key(&w).await.unwrap();
    let mine2 = flow::messaging_key(&w).await.unwrap();
    assert_eq!(mine1.public(), mine2.public());
    let to_me = sealed::seal(
        &sealed::Plain { content_type: "text/plain".into(), body: b"note to self".to_vec(), metadata: None },
        &sealed::Lock::Recipients(vec![mine1.public()]),
        true,
    )
    .unwrap();
    assert_eq!(sealed::open(&to_me, &sealed::Unlock::Key(&mine2)).unwrap().body, b"note to self");
    assert!(flow::messaging_key(&ow).await.unwrap().public() != mine1.public(), "each wallet has its own key");
    println!("messaging key {}", sealed::encode_public(&mine1.public()));

    // ---- 7. Reinscribe the private note's boost (offset 0) with a public reply.
    let note_id: InscriptionId = signed.inscription_ids[0].parse().unwrap();
    let note_loc = op(&format!("{}:0", signed.reveal_txids[0]));
    w.lock_unspent(false, &[freeze(&note_loc.to_string())], true).await.unwrap();
    let mut prepared = flow::prepare(
        &w,
        net,
        PrepareOptions {
            items: vec![ItemPlan { inscription: text("reinscribed"), destination: None }],
            postage: 546,
            fee_rate: 1.0,
            parent: None,
            inputs: vec![],
            exclude: [note_loc].into(),
            reinscribe: Some((note_id, note_loc, 0)),
        },
    )
    .await
    .unwrap();
    let signed = flow::sign(&w, &mut prepared).await.unwrap();
    let commit = tx_from_hex(&signed.commit_hex).unwrap();
    assert_eq!(commit.input[0].previous_output, note_loc, "the inscribed coin is spent first");
    flow::test(&node, &signed).await.unwrap();
    flow::broadcast(&node, &signed).await.unwrap();
    mine(&node, &w, 1).await;
    let r = tx(&node, &signed.reveal_txids[0]).await;
    assert_eq!(parse_transaction(&r)[0].inscription.body.as_deref(), Some(b"reinscribed".as_slice()));
    // Both inscriptions now share the first boost of the reveal's output 0, in this wallet.
    assert!(owned(&w, &format!("{}:0", signed.reveal_txids[0])).await.is_some());
    println!("reinscribed {note_id} with {}", signed.inscription_ids[0]);
}
