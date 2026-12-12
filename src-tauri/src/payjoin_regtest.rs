//! PayJoin end to end on regtest: the wallet's own commands (create, sign, PayJoin send)
//! against a small BIP78 receiver that keeps its coins in a second GlobalBoost Core wallet.
//!
//! Skipped unless `GBW_REGTEST_DATADIR` points at a regtest node (see inscribe_regtest).

use crate::commands::payjoin;
use crate::commands::psbt::{self, PayjoinRequest, RecipientRequest, SendRequest};
use crate::inscribe_regtest::{mine, node, state};
use bsty_ordinals::bitcoin::{psbt::Psbt, Amount, OutPoint, ScriptBuf, TxIn, TxOut, Txid, Witness};
use bsty_rpc::RpcClient;
use serde_json::{json, Value};
use std::str::FromStr;
use tauri::Manager;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

#[derive(Clone, Copy, PartialEq)]
enum Receiver {
    /// Adds a coin, raises the payment by it, takes the allowed fee share from change.
    Honest,
    /// Same, but takes twice the allowed amount from the payer's change.
    Greedy,
}

fn query_value(path: &str, key: &str) -> Option<String> {
    let q = path.split_once('?')?.1;
    url::form_urlencoded::parse(q.as_bytes()).find(|(k, _)| k == key).map(|(_, v)| v.into_owned())
}

/// Answer one BIP78 request on `listener` with a proposal built from the receiver wallet.
async fn serve_once(listener: TcpListener, rw: RpcClient, payee: String, mode: Receiver) {
    let (mut sock, _) = listener.accept().await.unwrap();
    let mut buf = Vec::new();
    let mut tmp = [0u8; 4096];
    let (head_end, len) = loop {
        let n = sock.read(&mut tmp).await.unwrap();
        buf.extend_from_slice(&tmp[..n]);
        if let Some(i) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            let head = String::from_utf8_lossy(&buf[..i]).to_string();
            let len = head
                .lines()
                .find_map(|l| {
                    l.to_ascii_lowercase().strip_prefix("content-length:").map(|v| v.trim().parse::<usize>().unwrap())
                })
                .unwrap_or(0);
            break (i + 4, len);
        }
    };
    while buf.len() < head_end + len {
        let n = sock.read(&mut tmp).await.unwrap();
        buf.extend_from_slice(&tmp[..n]);
    }
    let head = String::from_utf8_lossy(&buf[..head_end]).to_string();
    let path = head.split_whitespace().nth(1).unwrap().to_string();
    let body = String::from_utf8_lossy(&buf[head_end..head_end + len]).to_string();
    assert_eq!(query_value(&path, "v").as_deref(), Some("1"));
    assert_eq!(query_value(&path, "disableoutputsubstitution").as_deref(), Some("true"));

    let original = bsty_ordinals::inscribe::psbt_from_base64(&body).unwrap();
    assert!(original.inputs.iter().all(|i| i.final_script_witness.is_some()), "the original arrives signed");
    let coin: Value = rw.wallet_call::<Vec<Value>>("listunspent", json!([1])).await.unwrap().remove(0);
    let coin_value = Amount::from_btc(coin["amount"].as_f64().unwrap()).unwrap();
    let coin_spk = ScriptBuf::from_hex(coin["scriptPubKey"].as_str().unwrap()).unwrap();
    let info: Value = rw.wallet_call("getaddressinfo", json!([payee])).await.unwrap();
    let payee_spk = ScriptBuf::from_hex(info["scriptPubKey"].as_str().unwrap()).unwrap();

    let mut tx = original.unsigned_tx.clone();
    tx.input.push(TxIn {
        previous_output: OutPoint {
            txid: Txid::from_str(coin["txid"].as_str().unwrap()).unwrap(),
            vout: coin["vout"].as_u64().unwrap() as u32,
        },
        script_sig: ScriptBuf::new(),
        sequence: tx.input[0].sequence,
        witness: Witness::new(),
    });
    let k = tx.output.iter().position(|o| o.script_pubkey == payee_spk).unwrap();
    tx.output[k].value += coin_value;
    if let (Some(i), Some(max)) =
        (query_value(&path, "additionalfeeoutputindex"), query_value(&path, "maxadditionalfeecontribution"))
    {
        let (i, max): (usize, u64) = (i.parse().unwrap(), max.parse().unwrap());
        let take = if mode == Receiver::Greedy { max * 2 } else { max };
        tx.output[i].value -= Amount::from_sat(take);
    }
    let mut proposal = Psbt::from_unsigned_tx(tx).unwrap();
    let last = proposal.inputs.len() - 1;
    proposal.inputs[last].witness_utxo = Some(TxOut { value: coin_value, script_pubkey: coin_spk });
    // The receiver signs only its own input; the payer's inputs stay empty.
    let signed: Value =
        rw.wallet_call("walletprocesspsbt", json!([crate::payjoin::to_base64(&proposal), true])).await.unwrap();
    let mut answer = bsty_ordinals::inscribe::psbt_from_base64(signed["psbt"].as_str().unwrap()).unwrap();
    // Like any BIP78 receiver: no key paths, nothing on the payer's inputs.
    for o in &mut answer.outputs {
        o.bip32_derivation.clear();
        o.tap_key_origins.clear();
    }
    for inp in answer.inputs.iter_mut().take(original.inputs.len()) {
        *inp = Default::default();
    }
    assert!(answer.inputs[last].final_script_witness.is_some(), "receiver input finalized");
    let out = crate::payjoin::to_base64(&answer);
    let resp = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{out}",
        out.len()
    );
    sock.write_all(resp.as_bytes()).await.unwrap();
    let _ = sock.shutdown().await;
}

async fn spawn_receiver(rw: &RpcClient, payee: &str, mode: Receiver) -> (String, tokio::task::JoinHandle<()>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/pj?shop=1", listener.local_addr().unwrap());
    (url, tokio::spawn(serve_once(listener, rw.clone(), payee.to_string(), mode)))
}

/// What a wallet put in minus what it got back (boosts), and how many inputs were its.
async fn net(node: &RpcClient, w: &RpcClient, tx: &Value) -> (i64, usize) {
    let boosts = |v: &Value| (v.as_f64().unwrap() * 1e8).round() as i64;
    let (mut net, mut ins) = (0i64, 0usize);
    for vin in tx["vin"].as_array().unwrap() {
        let prev: Value = node.call("getrawtransaction", json!([vin["txid"], true])).await.unwrap();
        let o = &prev["vout"][vin["vout"].as_u64().unwrap() as usize];
        let info: Value = w.wallet_call("getaddressinfo", json!([o["scriptPubKey"]["address"]])).await.unwrap();
        if info["ismine"].as_bool().unwrap() {
            net += boosts(&o["value"]);
            ins += 1;
        }
    }
    for o in tx["vout"].as_array().unwrap() {
        let info: Value = w.wallet_call("getaddressinfo", json!([o["scriptPubKey"]["address"]])).await.unwrap();
        if info["ismine"].as_bool().unwrap() {
            net -= boosts(&o["value"]);
        }
    }
    (net, ins)
}

fn send_req(to: &str, endpoint: &str) -> SendRequest {
    SendRequest {
        recipients: vec![RecipientRequest {
            address: to.into(),
            amount_boosts: 100_000_000,
            subtract_fee: false,
            label: None,
        }],
        inputs: vec![],
        fee_rate: Some(2.0),
        conf_target: None,
        allow_inscribed_inputs: false,
        replaceable: true,
        payjoin: Some(PayjoinRequest { endpoint: endpoint.into(), recipient: 0 }),
    }
}

#[tokio::test]
async fn payjoin_on_regtest() {
    let Some(node) = node() else {
        eprintln!("GBW_REGTEST_DATADIR not set; skipping");
        return;
    };
    let pid = std::process::id();
    let (payer, recv) = (format!("gbw-pj-payer-{pid}"), format!("gbw-pj-recv-{pid}"));
    node.create_wallet(&payer, false, false, None, false).await.unwrap();
    node.create_wallet(&recv, false, false, None, false).await.unwrap();
    let pw = node.for_wallet(&payer);
    let rw = node.for_wallet(&recv);
    // The receiver needs a mature coin of the same type (P2WPKH) as the payer's.
    for _ in 0..3 {
        let a = rw.get_new_address("coin", "bech32").await.unwrap();
        let _: Value = node.call("generatetoaddress", json!([1, a])).await.unwrap();
    }
    mine(&node, &pw, 101).await;
    let dir = std::env::temp_dir().join(format!("gbw-payjoin-{pid}"));
    let app = tauri::test::mock_builder()
        .manage(state(node.clone(), &payer, &dir))
        .build(tauri::test::mock_context(tauri::test::noop_assets()))
        .unwrap();
    let st = app.state::<crate::state::AppState>();

    // ---- an honest receiver: its coin joins, the payment grows by it, the payer pays a little fee
    let payee = rw.get_new_address("shop", "bech32").await.unwrap();
    let (url, server) = spawn_receiver(&rw, &payee, Receiver::Honest).await;
    let view = psbt::create_psbt(app.state(), send_req(&payee, &url)).await.unwrap();
    let pj = view.payjoin.as_ref().expect("PayJoin offered");
    assert_eq!(pj.address, payee);
    let orig_fee = view.fee.unwrap().to_boost();
    let signed = psbt::sign_psbt(app.state(), view.psbt).await.unwrap();
    let out = payjoin::send(&st, &signed.psbt, Some("coffee".into()), None).await.unwrap();
    server.await.unwrap();
    assert!(out.payjoined, "fell back: {:?}", out.fallback_reason);
    assert_eq!(out.receiver_inputs, 1);
    let tx: Value = node.call("getrawtransaction", json!([out.txid, true])).await.unwrap();
    assert_eq!(tx["vin"].as_array().unwrap().len(), view.inputs.len() + 1);
    // Core's gettransaction amounts are not meant for transactions with another wallet's
    // inputs, so add up each side from the transaction itself.
    let (paid_in, pin) = net(&node, &pw, &tx).await;
    let (recv_in, rin) = net(&node, &rw, &tx).await;
    assert_eq!(pin, view.inputs.len(), "only the payer's original inputs are the payer's");
    assert_eq!(rin, 1);
    let fee = paid_in - 100_000_000;
    assert!(fee >= orig_fee && fee <= orig_fee + 2 * 68, "payer pays the amount plus fee {fee} (original {orig_fee})");
    assert_eq!(-recv_in, 100_000_000, "the receiver nets the payment");
    eprintln!(
        "PayJoin {}: {} inputs, payer fee {fee} (original {orig_fee})",
        out.txid,
        tx["vin"].as_array().unwrap().len()
    );
    mine(&node, &pw, 1).await;

    // ---- a greedy receiver: rejected, the ordinary payment goes out instead
    let payee2 = rw.get_new_address("shop", "bech32").await.unwrap();
    let (url, server) = spawn_receiver(&rw, &payee2, Receiver::Greedy).await;
    let view = psbt::create_psbt(app.state(), send_req(&payee2, &url)).await.unwrap();
    let signed = psbt::sign_psbt(app.state(), view.psbt).await.unwrap();
    let out = payjoin::send(&st, &signed.psbt, None, None).await.unwrap();
    server.await.unwrap();
    assert!(!out.payjoined);
    assert!(out.fallback_reason.as_deref().unwrap().contains("more than"), "{:?}", out.fallback_reason);
    assert_eq!(out.txid, view.txid, "the original transaction was broadcast");

    // ---- without the fallback nothing is sent
    st.settings.write().unwrap().privacy.payjoin_fallback = false;
    let payee3 = rw.get_new_address("shop", "bech32").await.unwrap();
    let (url, server) = spawn_receiver(&rw, &payee3, Receiver::Greedy).await;
    let view = psbt::create_psbt(app.state(), send_req(&payee3, &url)).await.unwrap();
    let signed = psbt::sign_psbt(app.state(), view.psbt).await.unwrap();
    let e = payjoin::send(&st, &signed.psbt, None, None).await.expect_err("no fallback");
    server.await.unwrap();
    assert_eq!(e.code, "payjoin_failed");
    let mempool: Vec<String> = node.call("getrawmempool", json!([])).await.unwrap();
    assert!(!mempool.contains(&view.txid), "nothing was broadcast");

    // ---- an endpoint the wallet will not use: the payment is prepared without PayJoin
    let mut r = send_req(&payee3, "http://pay.example/pj");
    r.payjoin.as_mut().unwrap().endpoint = "http://pay.example/pj".into();
    let view = psbt::create_psbt(app.state(), r).await.unwrap();
    assert!(view.payjoin.is_none());
    assert!(view.warnings.iter().any(|w| w.message.starts_with("PayJoin is not used")));
}
