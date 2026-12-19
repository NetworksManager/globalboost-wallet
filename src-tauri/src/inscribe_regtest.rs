//! The Inscribe commands against a real GlobalBoost Core node in regtest mode, through
//! Tauri's mock runtime: the same command functions the UI calls, with a real `AppState`.
//!
//! Skipped unless `GBW_REGTEST_DATADIR` points at the node's data directory:
//!
//! ```sh
//! globalboostd -regtest -datadir=/tmp/gb-regtest -fallbackfee=0.0001 -txindex=1 -daemon
//! GBW_REGTEST_DATADIR=/tmp/gb-regtest cargo test -p globalboost-wallet --no-default-features inscribe_regtest -- --nocapture
//! ```
//!
//! The Ordinals server is pointed at a closed port on purpose: the wallet must still find,
//! protect and show the inscriptions it creates by reading its own transactions.

use crate::commands::inscribe::{self, InscribeRequest, ItemRequest, PrivateRequest};
use crate::commands::{ordinals, psbt};
use crate::inscriptions::RecordStatus;
use crate::settings::Settings;
use crate::state::{AppState, Paths, TorRuntime};
use bsty_chain::Network;
use bsty_rpc::{Auth, RpcClient, RpcConfig};
use serde_json::{json, Value};
use std::sync::{Arc, Mutex, RwLock};
use tauri::Manager;

const PASS: &str = "commands regtest password";

pub(crate) fn node() -> Option<RpcClient> {
    let dir = std::env::var("GBW_REGTEST_DATADIR").ok()?;
    Some(
        RpcClient::new(&RpcConfig {
            url: "http://127.0.0.1:18443".into(),
            auth: Auth::Cookie { path: std::path::Path::new(&dir).join("regtest/.cookie") },
            proxy: None,
            timeout_secs: 120,
        })
        .unwrap(),
    )
}

pub(crate) fn state(node: RpcClient, wallet: &str, dir: &std::path::Path) -> AppState {
    let mut settings = Settings::default();
    settings.node.network = Network::Regtest;
    settings.ordinals.server_url = "http://127.0.0.1:9".into(); // nothing listens here
    AppState {
        paths: Paths {
            settings_file: dir.join("settings.json"),
            labels_dir: dir.join("labels"),
            tor_dir: dir.join("tor"),
            node_datadir: dir.join("node"),
            log_dir: dir.join("logs"),
            inscriptions_dir: dir.join("inscriptions"),
            bin_dir: dir.join("bin"),
            home: None,
        },
        settings: RwLock::new(settings),
        rpc: RwLock::new(Some(node)),
        network: RwLock::new(Network::Regtest),
        wallet: RwLock::new(Some(wallet.to_string())),
        labels: Mutex::new(crate::labels::LabelStore::in_memory()),
        tor: tokio::sync::Mutex::new(TorRuntime::Off),
        tor_status: RwLock::new(Default::default()),
        pool_miner: Arc::new(bsty_miner::PoolMiner::new(dir.join("bin/bsty-miner"))),
        bench_sweep: Arc::new(bsty_miner::BenchSweep::new(dir.join("bin/bsty-miner"))),
        payjoin: Mutex::new(Default::default()),
        node_manager: bsty_node::ManagedNode::new(),
        node_reindex_next: std::sync::atomic::AtomicBool::new(false),
        ai_jobs: Mutex::new(Default::default()),
        wallet_inscriptions: RwLock::new(Vec::new()),
        inscribe_drafts: Mutex::new(Default::default()),
        inscribe_jobs: Mutex::new(Default::default()),
        records_lock: Mutex::new(()),
        unsealed: Mutex::new(Default::default()),
        genesis_cache: Mutex::new(Default::default()),
        room: Mutex::new(None),
        room_no_webrtc: std::sync::atomic::AtomicBool::new(false),
        room_invites: Mutex::new(Default::default()),
        room_request_at: Mutex::new(None),
    }
}

pub(crate) async fn mine(node: &RpcClient, w: &RpcClient, n: u32) {
    let to = w.get_new_address("mining", "bech32").await.unwrap();
    let _: Value = node.call("generatetoaddress", json!([n, to])).await.unwrap();
}

fn text(s: &str) -> ItemRequest {
    use base64::Engine;
    ItemRequest {
        content_type: Some("text/plain;charset=utf-8".into()),
        body_base64: Some(base64::engine::general_purpose::STANDARD.encode(s)),
        ..Default::default()
    }
}

fn req(items: Vec<ItemRequest>) -> InscribeRequest {
    InscribeRequest { items, parent: None, reinscribe: None, fee_rate: 2.0, postage: None, inputs: vec![] }
}

#[tokio::test]
async fn inscribe_commands_on_regtest() {
    let Some(node) = node() else {
        eprintln!("GBW_REGTEST_DATADIR not set; skipping");
        return;
    };
    let name = format!("gbw-commands-{}", std::process::id());
    node.create_wallet(&name, false, false, Some(PASS), false).await.unwrap();
    let w = node.for_wallet(&name);
    mine(&node, &w, 101).await;
    let dir = std::env::temp_dir().join(format!("gbw-commands-{}", std::process::id()));
    let app = tauri::test::mock_builder()
        .manage(state(node.clone(), &name, &dir))
        .build(tauri::test::mock_context(tauri::test::noop_assets()))
        .unwrap();

    // ---- Prepare: commit funded by Core and explained like any transaction.
    let d =
        inscribe::ord_inscribe_prepare(app.state(), req(vec![text("made with the GlobalBoost wallet")])).await.unwrap();
    assert_eq!(d.stage, "prepared");
    assert!(d.commit.inputs.iter().all(|i| i.mine && !i.signed));
    assert!(d
        .commit
        .outputs
        .iter()
        .any(|o| o.label.as_deref().is_some_and(|l| l.starts_with("Commit for inscription 1"))));
    let n = &d.reveals[0].new_inscriptions;
    assert_eq!(n.len(), 1);
    assert_eq!((n[0].to.as_str(), n[0].output_index, n[0].to_own_wallet), ("output", Some(0), true));
    assert!(d.items[0].meta.destination_mine && !d.items[0].public.is_empty());
    assert!(d.costs.fees > 0 && d.costs.total_spent == d.costs.fees, "postage stays in this wallet");
    assert!(d
        .warnings
        .iter()
        .any(|w| w.message.contains("could not ask the Ordinals server") || w.message.contains("Could not ask")));
    assert_eq!(d.privacy.node_relays_privately, Some(false));

    // ---- Sign: locked wallet asks to unlock (rpc_-13), then signs.
    let e = inscribe::ord_inscribe_sign(app.state(), d.id.clone()).await.err().expect("expected an error");
    assert_eq!(e.code, "rpc_-13", "{e:?}");
    w.wallet_passphrase(PASS, 900).await.unwrap();
    let d = inscribe::ord_inscribe_sign(app.state(), d.id.clone()).await.unwrap();
    assert_eq!(d.stage, "signed");
    assert!(d.commit.complete && d.reveals.iter().all(|r| r.complete));
    assert!(d.reveals[0].new_inscriptions[0].revealed);
    let first = d.inscription_ids[0].clone();
    let recs = inscribe::ord_inscribe_records(app.handle().clone(), app.state()).await.unwrap();
    assert_eq!(recs[0].record.status, RecordStatus::Signed);

    // ---- Tor only: a node without a proxy may not broadcast.
    app.state::<AppState>().settings.write().unwrap().ordinals.broadcast_tor_only = true;
    let e = inscribe::ord_inscribe_broadcast(app.handle().clone(), app.state(), d.id.clone(), None)
        .await
        .err()
        .expect("expected an error");
    assert_eq!(e.code, "tor_only");
    app.state::<AppState>().settings.write().unwrap().ordinals.broadcast_tor_only = false;

    // ---- Schedule, cancel, then broadcast now.
    let r = inscribe::ord_inscribe_broadcast(app.handle().clone(), app.state(), d.id.clone(), Some(10)).await.unwrap();
    assert_eq!(r.record.status, RecordStatus::Scheduled);
    assert!(r.record.broadcast_at.unwrap() >= crate::inscriptions::now() + 600);
    let r = inscribe::ord_inscribe_cancel(app.state(), d.id.clone()).await.unwrap();
    assert_eq!(r.record.status, RecordStatus::Signed);
    let r = inscribe::ord_inscribe_broadcast(app.handle().clone(), app.state(), d.id.clone(), None).await.unwrap();
    assert_eq!(r.record.status, RecordStatus::Broadcast);
    assert_eq!(r.chain.reveal_confirmations, vec![Some(0)], "in the mempool");
    let e = inscribe::ord_inscribe_discard(app.state(), d.id.clone()).await.expect_err("expected an error");
    assert_eq!(e.code, "already_sent");
    mine(&node, &w, 1).await;

    // ---- Found and frozen without the Ordinals server.
    let mine_now = ordinals::ord_wallet_inscriptions(app.handle().clone(), app.state()).await.unwrap();
    assert!(mine_now.server_error.is_some());
    let card = mine_now.inscriptions.iter().find(|c| c.id == first).expect("found by the wallet itself");
    assert!(card.local && card.genesis_height.is_some());
    assert_eq!(card.content_type.as_deref(), Some("text/plain;charset=utf-8"));
    let locked = w.list_lock_unspent().await.unwrap();
    assert!(locked.iter().any(|l| format!("{}i0", l.txid) == first), "the new inscription's coin is frozen");
    let records = inscribe::load_records(&app.state::<AppState>()).unwrap();
    let (ct, body) = crate::inscriptions::local_content(&records, &first).unwrap();
    assert_eq!(
        (ct.as_str(), body.as_slice()),
        ("text/plain;charset=utf-8", b"made with the GlobalBoost wallet".as_slice())
    );

    // ---- A private note to myself, then a child of the first inscription.
    let mut note = text("for my eyes only");
    note.private = Some(PrivateRequest { recipients: vec![], include_self: true, passphrase: None, pad: true });
    let mut child = text("child");
    child.destination = Some(node.for_wallet(&name).get_new_address("", "bech32m").await.unwrap());
    let mut r2 = req(vec![note, child]);
    r2.parent = Some(first.clone());
    let d = inscribe::ord_inscribe_prepare(app.state(), r2).await.unwrap();
    assert!(d.items[0].meta.private && d.items[0].meta.recipients == 1);
    assert_eq!(d.items[0].meta.content_type.as_deref(), Some(bsty_ordinals::sealed::CONTENT_TYPE));
    assert!(d.items.iter().all(|i| i.meta.parent.as_deref() == Some(first.as_str())));
    assert_eq!(d.reveals[0].inputs.len(), 3, "commit, parent, fee carrier");
    let d = inscribe::ord_inscribe_sign(app.state(), d.id.clone()).await.unwrap();
    let ids = d.inscription_ids.clone();
    inscribe::ord_inscribe_broadcast(app.handle().clone(), app.state(), d.id.clone(), None).await.unwrap();
    mine(&node, &w, 1).await;
    let opened = inscribe::ord_unseal(app.state(), ids[0].clone(), None).await.unwrap();
    assert_eq!(opened.text.as_deref(), Some("for my eyes only"));
    assert!(opened.path.starts_with("/unsealed/"));
    let e = inscribe::ord_unseal(app.state(), ids[1].clone(), None).await.err().expect("expected an error");
    assert_eq!(e.code, "not_sealed");
    let mine_now = ordinals::ord_wallet_inscriptions(app.handle().clone(), app.state()).await.unwrap();
    for id in ids.iter().chain(std::iter::once(&first)) {
        assert!(mine_now.inscriptions.iter().any(|c| &c.id == id), "{id} found");
    }

    // ---- Commit on chain, reveal never sent: Recover through the normal editor commands.
    let d = inscribe::ord_inscribe_prepare(app.state(), req(vec![text("abandoned")])).await.unwrap();
    inscribe::ord_inscribe_sign(app.state(), d.id.clone()).await.unwrap();
    let rec = inscribe::load_records(&app.state::<AppState>()).unwrap().into_iter().find(|r| r.id == d.id).unwrap();
    node.send_raw_transaction(&rec.signed.commit_hex).await.unwrap();
    mine(&node, &w, 1).await;
    let recs = inscribe::ord_inscribe_records(app.handle().clone(), app.state()).await.unwrap();
    let rv = recs.iter().find(|r| r.record.id == d.id).unwrap();
    assert!(rv.chain.recoverable && rv.chain.commit_confirmations == Some(1));
    let e = inscribe::ord_inscribe_discard(app.state(), d.id.clone()).await.expect_err("expected an error");
    assert_eq!(e.code, "commit_out");
    let view = inscribe::ord_inscribe_recover(app.state(), d.id.clone(), 1.0).await.unwrap();
    assert!(view.new_inscriptions.is_empty(), "nothing is revealed by a recovery");
    let signed = psbt::sign_psbt(app.state(), view.psbt).await.unwrap();
    assert!(signed.complete);
    // Tor-only for this transaction: the regtest node connects directly, so it is refused.
    let e = psbt::broadcast_psbt(app.state(), signed.psbt.clone(), None, Some(true)).await.expect_err("tor only");
    assert_eq!(e.code, "tor_only");
    // Settings > Privacy has the same effect for every transaction.
    app.state::<AppState>().settings.write().unwrap().privacy.broadcast_tor_only = true;
    let e = psbt::broadcast_psbt(app.state(), signed.psbt.clone(), None, None).await.expect_err("tor only");
    assert_eq!(e.code, "tor_only");
    app.state::<AppState>().settings.write().unwrap().privacy.broadcast_tor_only = false;
    psbt::broadcast_psbt(app.state(), signed.psbt, Some("recovered".into()), None).await.unwrap();
    mine(&node, &w, 1).await;
    let recs = inscribe::ord_inscribe_records(app.handle().clone(), app.state()).await.unwrap();
    assert!(!recs.iter().find(|r| r.record.id == d.id).unwrap().chain.recoverable);

    // ---- Discard an unsent draft; export and import the records.
    let d = inscribe::ord_inscribe_prepare(app.state(), req(vec![text("never mind")])).await.unwrap();
    inscribe::ord_inscribe_discard(app.state(), d.id.clone()).await.unwrap();
    assert!(inscribe::ord_inscribe_sign(app.state(), d.id).await.is_err());
    let exported = inscribe::ord_inscribe_export(app.state()).await.unwrap();
    assert!(!exported.contains("review_psbts"));
    assert_eq!(inscribe::ord_inscribe_import(app.state(), exported).await.unwrap(), 0, "nothing new");
    println!("commands ok: {first}, children {ids:?}");
    let _ = std::fs::remove_dir_all(dir);
}
