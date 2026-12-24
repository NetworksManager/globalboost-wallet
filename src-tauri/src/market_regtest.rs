//! A marketplace sale against a real GlobalBoost Core node in regtest mode: inscribe,
//! sign the sell offer through the app's commands, complete it like the marketplace does,
//! sign the purchase through the app's commands as a second wallet, broadcast, and check
//! that the inscription moved and the seller was paid. A small stand-in answers for the
//! Ordinals server.
//!
//! Skipped unless `GBW_REGTEST_DATADIR` is set (see inscribe_regtest.rs):
//!
//! ```sh
//! GBW_REGTEST_DATADIR=/tmp/gb-regtest cargo test -p globalboost-wallet --no-default-features market_regtest -- --nocapture
//! ```

use crate::commands::inscribe::{self, InscribeRequest, ItemRequest};
use crate::commands::{content, market, ordinals};
use crate::inscribe_regtest::{mine, node, state};
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use bsty_ordinals::bitcoin::{Amount, Psbt, TxOut};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use tauri::Manager;

const PASS: &str = "market regtest password";

type Pages = Arc<Mutex<HashMap<String, Value>>>;

/// Answers GET requests from `pages` (404 for the rest). Returns its address.
async fn ordinals_server(pages: Pages) -> String {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move {
        while let Ok((mut stream, _)) = listener.accept().await {
            let mut buf = vec![0; 8192];
            let n = stream.read(&mut buf).await.unwrap_or(0);
            let head = String::from_utf8_lossy(&buf[..n]).to_string();
            let path = head.split_whitespace().nth(1).unwrap_or("/").to_string();
            let page = pages.lock().unwrap().get(&path).cloned();
            let (status, body) = match page {
                Some(v) => ("200 OK", v.to_string()),
                None => ("404 Not Found", "{}".into()),
            };
            let answer = format!(
                "HTTP/1.1 {status}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                body.len()
            );
            let _ = stream.write_all(answer.as_bytes()).await;
        }
    });
    url
}

#[tokio::test(flavor = "multi_thread")]
async fn market_regtest_sale() {
    let Some(node) = node() else {
        eprintln!("skipped: set GBW_REGTEST_DATADIR");
        return;
    };
    let stamp = crate::inscriptions::now();
    let name = format!("market-seller-{stamp}");
    let _: Value = node.call("createwallet", json!([name, false, false, PASS, false, true])).await.unwrap();
    let seller = node.for_wallet(&name);
    let buyer_name = format!("market-buyer-{stamp}");
    let _: Value = node.call("createwallet", json!([buyer_name, false, false, PASS, false, true])).await.unwrap();
    let buyer = node.for_wallet(&buyer_name);
    mine(&node, &seller, 2).await;
    mine(&node, &buyer, 101).await;

    let dir = std::env::temp_dir().join(format!("gbw-market-{stamp}"));
    let app = tauri::test::mock_app();
    app.manage(state(node.clone(), &name, &dir));
    let st = || app.state::<crate::state::AppState>();

    // A PDF inscription, so the viewer's byte path is exercised on a real reveal too.
    let pdf = b"%PDF-1.4\n% regtest\n%%EOF\n";
    let item = ItemRequest {
        content_type: Some("application/pdf".into()),
        body_base64: Some(B64.encode(pdf)),
        delegate: None,
        destination: None,
        metadata_json: None,
        metaprotocol: None,
        private: None,
    };
    let req = InscribeRequest {
        items: vec![item],
        parent: None,
        reinscribe: None,
        fee_rate: 2.0,
        postage: Some(10_000),
        inputs: vec![],
    };
    let draft = inscribe::ord_inscribe_prepare(st(), req).await.unwrap();
    seller.wallet_passphrase(PASS, 600).await.unwrap();
    inscribe::ord_inscribe_sign(st(), draft.id.clone()).await.unwrap();
    let record = inscribe::ord_inscribe_broadcast(app.handle().clone(), st(), draft.id, None).await.unwrap();
    let id = record.record.signed.inscription_ids[0].clone();
    mine(&node, &seller, 1).await;
    seller.wallet_lock().await.unwrap();

    let shown = content::ord_content(st(), format!("/content/{id}")).await.unwrap();
    assert_eq!((shown.content_type.as_str(), shown.size), ("application/pdf", pdf.len()));
    assert!(content::ord_content(st(), "/r/blockheight".into()).await.is_err());

    let listed = ordinals::refresh_wallet_inscriptions(&st()).await.unwrap();
    let card = listed.inscriptions.iter().find(|c| c.id == id).expect("the inscription is found");
    let sp = card.satpoint().unwrap();
    let coin_txid = sp.txid.to_string();

    // The offer as the marketplace prepares it: one input, one output.
    const PRICE: i64 = 2_500_000_000;
    let payout = seller.get_new_address("sale", "bech32").await.unwrap();
    let offer = |outputs: Value, inputs: Value| {
        let node = node.clone();
        async move {
            let p: String = node.call("createpsbt", json!([inputs, outputs])).await.unwrap();
            node.utxo_update_psbt(&p).await.unwrap()
        }
    };
    let inscribed_in = json!([{"txid": coin_txid, "vout": sp.vout}]);
    let unsigned = offer(json!([{ payout.clone(): "25.00000000" }]), inscribed_in.clone()).await;
    let command = format!("walletprocesspsbt \"{unsigned}\" true \"SINGLE|ANYONECANPAY\"");

    let review = market::market_review_offer(st(), command).await.unwrap();
    assert_eq!((review.price.to_boost(), review.coin_value.to_boost()), (PRICE, 10_000));
    assert!(review.payout_mine);
    assert_eq!(review.inscriptions[0].id, id);

    // Traps: the same signature type over a second coin of ours, a coin with no
    // inscription, and a payment to somebody else.
    let spare = seller.get_new_address("spare", "bech32").await.unwrap();
    let plain: Vec<Value> = seller.wallet_call("listunspent", json!([1])).await.unwrap();
    let plain = plain.iter().find(|u| u["txid"] != coin_txid.as_str()).unwrap().clone();
    let two = json!([{"txid": coin_txid, "vout": sp.vout}, {"txid": plain["txid"], "vout": plain["vout"]}]);
    let drain = offer(json!([{ spare.clone(): "25.00000000" }]), two).await;
    let e = market::market_review_offer(st(), drain).await.err().expect("two inputs are refused");
    assert!(e.message.contains("exactly one input"), "{}", e.message);
    let theirs = buyer.get_new_address("thief", "bech32").await.unwrap();
    let external = offer(json!([{ theirs: "25.00000000" }]), inscribed_in).await;
    let e = market::market_sign_offer(st(), external, false).await.err().expect("needs a yes");
    assert!(e.message.contains("outside this wallet"), "{}", e.message);

    // Locked wallet: the error the UI answers with the unlock dialog.
    let e = market::market_sign_offer(st(), unsigned.clone(), false).await.err().expect("locked");
    assert_eq!(e.code, "rpc_-13", "{}", e.message);
    seller.wallet_passphrase(PASS, 600).await.unwrap();
    let signed = market::market_sign_offer(st(), unsigned.clone(), false).await.unwrap().psbt;
    let (_, raw) = node.decode_psbt(&signed).await.unwrap();
    let sig = raw["inputs"][0]["taproot_key_path_sig"].as_str().unwrap().to_string();
    assert!(sig.len() == 130 && sig.ends_with("83"));
    assert!(raw["inputs"][0]["final_scriptwitness"].is_null(), "not finalised");
    assert!(raw["inputs"][0]["taproot_bip32_derivs"].is_null(), "no key paths in a public offer");
    let again = market::market_review_offer(st(), signed.clone()).await;
    assert!(again.is_err(), "an already signed offer is not signed twice");

    // What the marketplace's console command (finalize = true, the default) would give.
    let console: Value =
        seller.wallet_call("walletprocesspsbt", json!([unsigned, true, "SINGLE|ANYONECANPAY"])).await.unwrap();
    let (_, final_raw) = node.decode_psbt(console["psbt"].as_str().unwrap()).await.unwrap();
    assert_eq!(final_raw["inputs"][0]["final_scriptwitness"][0].as_str().unwrap().len(), 130);
    println!("SIGNED_OFFER={signed}");

    // The buyer: two small coins to line up, the seller's input third, then the payment.
    let pad_to = buyer.get_new_address("pad", "bech32").await.unwrap();
    buyer.wallet_passphrase(PASS, 600).await.unwrap();
    for _ in 0..2 {
        let _: Value = buyer.wallet_call("sendtoaddress", json!([pad_to, "0.00001000"])).await.unwrap();
    }
    mine(&node, &buyer, 1).await;
    let coins: Vec<Value> = buyer.wallet_call("listunspent", json!([1])).await.unwrap();
    let pads: Vec<&Value> = coins.iter().filter(|u| u["amount"].as_f64() == Some(0.00001)).take(2).collect();
    let pay = coins.iter().find(|u| u["amount"].as_f64().unwrap() > 26.0).unwrap();
    let pick = |u: &Value| json!({"txid": u["txid"], "vout": u["vout"]});
    let inputs = json!([pick(pads[0]), pick(pads[1]), {"txid": coin_txid, "vout": sp.vout}, pick(pay)]);
    let receive = buyer.get_new_address("ord", "bech32m").await.unwrap();
    let back = buyer.get_new_address("back", "bech32").await.unwrap();
    let change = buyer.get_new_address("change", "bech32").await.unwrap();
    let change_boosts = (pay["amount"].as_f64().unwrap() * 1e8).round() as i64 - PRICE - 10_000;
    let outputs = json!([
        { back: "0.00002000" },
        { receive.clone(): "0.00010000" },
        { payout.clone(): "25.00000000" },
        { change: format!("{}.{:08}", change_boosts / 100_000_000, change_boosts % 100_000_000) },
    ]);
    let whole: String = node.call("createpsbt", json!([inputs, outputs])).await.unwrap();
    let whole = node.utxo_update_psbt(&whole).await.unwrap();
    let parse = |p: &str| Psbt::deserialize(&B64.decode(p).unwrap()).unwrap();
    let mut whole = parse(&whole);
    let offered = parse(&signed);
    whole.inputs[2] = offered.inputs[0].clone();
    buyer.wallet_lock().await.unwrap();
    let purchase = B64.encode(whole.serialize());
    println!("PURCHASE={purchase}");

    // The buyer's wallet, in an app of its own, with the Ordinals server it asks.
    let pages: Pages = Default::default();
    let server = ordinals_server(pages.clone()).await;
    let buyer_dir = std::env::temp_dir().join(format!("gbw-market-buyer-{stamp}"));
    let buyer_app = tauri::test::mock_app();
    buyer_app.manage(state(node.clone(), &buyer_name, &buyer_dir));
    let bt = || buyer_app.state::<crate::state::AppState>();
    let command = format!("walletprocesspsbt \"{purchase}\"");
    let refused = |text: String| {
        let bt = bt();
        async move { market::market_review_purchase(bt, text).await.err().expect("refused").message }
    };
    let e = refused(command.clone()).await;
    assert!(e.contains("could not check which inscription"), "no server: {e}");
    bt().settings.write().unwrap().ordinals.server_url = server;
    let tx_page = format!("/api/v1/tx/{coin_txid}");
    let empty = json!({"vout": [{"n": 0, "inscriptions": []}, {"n": 1, "inscriptions": []}]});
    pages.lock().unwrap().insert(tx_page.clone(), empty);
    let e = refused(command.clone()).await;
    assert!(e.contains("no inscription on the seller's coin"), "{e}");
    let held = json!({"vout": [{"n": sp.vout, "inscriptions": [{"id": id, "number": 7, "offset": sp.offset}]}]});
    pages.lock().unwrap().insert(tx_page, held);
    pages.lock().unwrap().insert(
        format!("/api/v1/inscription/{id}"),
        json!({
            "id": id, "number": 7, "contentType": "application/pdf", "contentEncoding": null, "contentLength": pdf.len(),
            "kind": "pdf", "contentAvailable": true, "genesis": {"txid": coin_txid, "height": 1, "time": 1, "fee": 1, "input": 0},
            "location": null, "lost": false, "address": null, "outputValue": 10_000, "sat": null, "satInfo": null,
            "metaprotocol": null, "delegate": null, "pointer": null, "rune": null, "brc20": null, "transferCount": 0,
            "confirmations": 1, "previous": null, "next": null
        }),
    );

    let p = market::market_review_purchase(bt(), command).await.unwrap();
    assert_eq!((p.inscriptions[0].id.as_str(), p.inscriptions[0].number), (id.as_str(), 7));
    assert_eq!((p.price.to_boost(), p.fee.to_boost(), p.total.to_boost()), (PRICE, 10_000, PRICE + 10_000));
    assert_eq!((p.seller_address.as_str(), p.receive_address.as_str()), (payout.as_str(), receive.as_str()));
    assert!(p.receive_mine && p.receive_taproot && !p.own_listing);
    assert_eq!(p.returned.to_boost(), 2_000 + change_boosts);
    assert_eq!(p.paid_from.iter().map(|f| f.coins).sum::<usize>(), 3);
    assert_eq!(p.view.market, Some("buy"));

    // Traps. Each is a small change to the purchase the marketplace would prepare.
    let twist = |change: &dyn Fn(&mut Psbt)| {
        let mut p = parse(&purchase);
        change(&mut p);
        B64.encode(p.serialize())
    };
    let thief = seller.get_new_address("thief", "bech32").await.unwrap();
    let info: Value = node.call("validateaddress", json!([thief])).await.unwrap();
    let thief = bsty_ordinals::bitcoin::ScriptBuf::from_hex(info["scriptPubKey"].as_str().unwrap()).unwrap();
    let e = refused(twist(&|p| {
        p.unsigned_tx.output[3].value -= Amount::from_sat(1_000_000);
        p.unsigned_tx.output.push(TxOut { value: Amount::from_sat(1_000_000), script_pubkey: thief.clone() });
        p.outputs.push(Default::default());
    }))
    .await;
    assert!(e.contains("not part of the purchase"), "an extra payment: {e}");
    let e = refused(twist(&|p| p.unsigned_tx.output[3].script_pubkey = thief.clone())).await;
    assert!(e.contains("not part of the purchase"), "somebody else's change: {e}");
    let e = refused(twist(&|p| p.unsigned_tx.output[0].value += Amount::from_sat(20_000))).await;
    assert!(e.contains("does not hold what was"), "the inscription lands elsewhere: {e}");
    let e = refused(twist(&|p| p.unsigned_tx.output.swap(1, 2))).await;
    assert!(e.contains("does not hold what was") || e.contains("stay with the seller"), "swapped outputs: {e}");
    let e = refused(twist(&|p| {
        p.inputs[3].sighash_type = Some(bsty_ordinals::bitcoin::psbt::PsbtSighashType::from_u32(0x83));
    }))
    .await;
    assert!(e.contains("give them away"), "signing away the buyer's coin: {e}");
    let e = refused(twist(&|p| p.inputs[2].tap_key_sig = None)).await;
    assert!(e.contains("signed by the seller"), "no offer in it: {e}");
    // The marketplace records the signature type in its offers.
    let mut marked = parse(&unsigned);
    marked.inputs[0].sighash_type = Some(bsty_ordinals::bitcoin::psbt::PsbtSighashType::from_u32(0x83));
    let e = refused(B64.encode(marked.serialize())).await;
    assert!(e.contains("List for sale"), "a sell offer: {e}");
    let e = refused(twist(&|p| p.inputs[3].witness_utxo.as_mut().unwrap().value -= Amount::from_sat(5))).await;
    assert!(e.contains("describes a coin wrongly"), "a wrong amount: {e}");
    let frozen =
        [bsty_rpc::OutPoint { txid: pay["txid"].as_str().unwrap().into(), vout: pay["vout"].as_u64().unwrap() as u32 }];
    buyer.lock_unspent(false, &frozen, false).await.unwrap();
    let e = refused(purchase.clone()).await;
    assert!(e.contains("frozen"), "{e}");
    buyer.lock_unspent(true, &frozen, false).await.unwrap();
    // The seller's app cannot pay with the buyer's coins.
    let e = market::market_review_purchase(st(), purchase.clone()).await.err().expect("not this wallet's coins");
    assert!(e.message.contains("not in this wallet"), "{}", e.message);
    // An inscription address outside the wallet needs a yes.
    let away = twist(&|p| p.unsigned_tx.output[1].script_pubkey = thief.clone());
    let e = market::market_sign_purchase(bt(), away, false).await.err().expect("needs a yes");
    assert!(e.message.contains("outside this wallet"), "{}", e.message);
    // A price below what the seller signed for: the network would refuse it.
    let cheap = twist(&|p| {
        p.unsigned_tx.output[2].value -= Amount::from_sat(100_000);
        p.unsigned_tx.output[3].value += Amount::from_sat(100_000);
    });

    let e = market::market_sign_purchase(bt(), purchase.clone(), false).await.err().expect("locked");
    assert_eq!(e.code, "rpc_-13", "{}", e.message);
    buyer.wallet_passphrase(PASS, 600).await.unwrap();
    let e = market::market_sign_purchase(bt(), cheap, false).await.err().expect("the seller did not sign this price");
    assert!(e.message.contains("does not fit this purchase"), "{}", e.message);
    let bought = market::market_sign_purchase(bt(), purchase.clone(), false).await.unwrap().psbt;
    let (_, raw) = node.decode_psbt(&bought).await.unwrap();
    assert!(raw["inputs"].as_array().unwrap().iter().all(|i| i["bip32_derivs"].is_null()), "no key paths to a website");
    let e = refused(bought.clone()).await;
    assert!(e.contains("already signed"), "{e}");
    println!("SIGNED_PURCHASE={bought}");

    let fin = node.finalize_psbt(&bought).await.unwrap();
    assert!(fin.complete, "the seller's signature holds inside the finished sale");
    let txid = node.send_raw_transaction(&fin.hex.unwrap()).await.unwrap();
    let e = refused(purchase).await;
    assert!(e.contains("already been spent") || e.contains("sold or moved"), "{e}");
    mine(&node, &buyer, 1).await;

    let received: Value = node.call("gettxout", json!([txid, 1, true])).await.unwrap();
    assert_eq!(received["scriptPubKey"]["address"].as_str().unwrap(), receive);
    let paid: Value = node.call("gettxout", json!([txid, 2, true])).await.unwrap();
    assert_eq!(paid["scriptPubKey"]["address"].as_str().unwrap(), payout);
    assert_eq!(paid["value"].as_f64().unwrap(), 25.0);
    let e = market::market_review_offer(st(), unsigned).await.err().expect("the coin is gone");
    assert!(e.message.contains("spent or moved"), "{}", e.message);
    std::fs::remove_dir_all(&dir).ok();
    std::fs::remove_dir_all(&buyer_dir).ok();
}
