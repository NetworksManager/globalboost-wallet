//! A marketplace sale against a real GlobalBoost Core node in regtest mode: inscribe,
//! sign the sell offer through the app's commands, complete it as a buyer would, broadcast
//! and check that the inscription moved and the seller was paid.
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
use bsty_ordinals::bitcoin::Psbt;
use serde_json::{json, Value};
use tauri::Manager;

const PASS: &str = "market regtest password";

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
    let _: Value = node.call("createwallet", json!([buyer_name, false, false, "", false, true])).await.unwrap();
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
    let done = buyer.wallet_process_psbt(&B64.encode(whole.serialize()), true).await.unwrap();
    let fin = node.finalize_psbt(&done.psbt).await.unwrap();
    assert!(fin.complete, "the seller's signature holds inside the finished sale");
    let txid = node.send_raw_transaction(&fin.hex.unwrap()).await.unwrap();
    mine(&node, &buyer, 1).await;

    let received: Value = node.call("gettxout", json!([txid, 1, true])).await.unwrap();
    assert_eq!(received["scriptPubKey"]["address"].as_str().unwrap(), receive);
    let paid: Value = node.call("gettxout", json!([txid, 2, true])).await.unwrap();
    assert_eq!(paid["scriptPubKey"]["address"].as_str().unwrap(), payout);
    assert_eq!(paid["value"].as_f64().unwrap(), 25.0);
    let e = market::market_review_offer(st(), unsigned).await.err().expect("the coin is gone");
    assert!(e.message.contains("spent or moved"), "{}", e.message);
    std::fs::remove_dir_all(&dir).ok();
}
