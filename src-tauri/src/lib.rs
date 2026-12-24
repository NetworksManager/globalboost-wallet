//! GlobalBoost Wallet: Tauri shell that connects the UI to the wallet crates.

mod commands;
mod error;
mod htmlview;
#[cfg(test)]
mod inscribe_regtest;
mod inscriptions;
mod labels;
#[cfg(test)]
mod market_regtest;
mod payjoin;
#[cfg(test)]
mod payjoin_regtest;
mod protocol;
mod rooms;
mod settings;
mod state;
#[cfg(feature = "viewer-smoke")]
mod viewer_smoke;

use crate::settings::Settings;
use crate::state::{AppState, Paths, TorRuntime};
use bsty_miner::{BenchSweep, PoolMiner};
use std::sync::{Arc, Mutex, RwLock};
use tauri::{Emitter, Manager};

fn init_logging(log_dir: &std::path::Path) {
    use tracing_subscriber::EnvFilter;
    let _ = std::fs::create_dir_all(log_dir);
    let filter = EnvFilter::try_from_env("GBW_LOG").unwrap_or_else(|_| EnvFilter::new("info"));
    // Log to a file in the app data folder; Help > Diagnostics shows the tail.
    // RPC passwords, passphrases and keys are never logged.
    match std::fs::OpenOptions::new().create(true).append(true).open(log_dir.join("wallet.log")) {
        Ok(file) => {
            let _ = tracing_subscriber::fmt()
                .with_env_filter(filter)
                .with_ansi(false)
                .with_writer(Mutex::new(file))
                .try_init();
        }
        Err(_) => {
            let _ = tracing_subscriber::fmt().with_env_filter(filter).try_init();
        }
    }
}

/// Developer check of this system's web view (cargo feature `rooms-smoke`, never in releases):
/// with `GBW_ROOMS_SMOKE=<room>` and `GBW_ROOMS_SERVER=<room server>` set, open that room in
/// the room window right after start-up. `commands::rooms::room_bridge_event` prints what
/// the room reports.
#[cfg(feature = "rooms-smoke")]
fn rooms_smoke(app: tauri::AppHandle) {
    let Ok(room) = std::env::var("GBW_ROOMS_SMOKE") else { return };
    tauri::async_runtime::spawn(async move {
        let state = app.state::<AppState>();
        if let Ok(server) = std::env::var("GBW_ROOMS_SERVER") {
            let mut s = state.settings.write().unwrap();
            s.boostr.server_url = server;
            s.boostr.enabled = true;
            s.boostr.in_app = true;
        }
        let req: commands::rooms::OpenRoomRequest = serde_json::from_value(serde_json::json!({
            "room": room,
            "host": std::env::var("GBW_ROOMS_HOST").is_ok(),
            "name": std::env::var("GBW_ROOMS_NAME").unwrap_or_else(|_| "Smoke".into()),
        }))
        .expect("request");
        match commands::rooms::open_room(&app, &state, req).await {
            Ok(view) => eprintln!("ROOM-OPENED {}", serde_json::to_string(&view).unwrap_or_default()),
            Err(e) => eprintln!("ROOM-ERROR {} {}", e.code, e.message),
        }
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .register_asynchronous_uri_scheme_protocol("ordcontent", protocol::ordcontent)
        .register_uri_scheme_protocol("studio", protocol::studio)
        .register_uri_scheme_protocol(bsty_rooms::SCHEME, rooms::protocol)
        .setup(|app| {
            let config_dir = app.path().app_config_dir()?;
            let data_dir = app.path().app_data_dir()?;
            let paths = Paths {
                settings_file: config_dir.join("settings.json"),
                labels_dir: data_dir.join("labels"),
                tor_dir: data_dir.join("tor"),
                node_datadir: data_dir.join("node"),
                log_dir: data_dir.join("logs"),
                inscriptions_dir: data_dir.join("inscriptions"),
                bin_dir: std::env::current_exe()?.parent().map(|p| p.to_path_buf()).unwrap_or_default(),
                home: app.path().home_dir().ok(),
            };
            #[cfg(feature = "viewer-smoke")]
            let paths = viewer_smoke::paths(paths);
            init_logging(&paths.log_dir);
            tracing::info!("GlobalBoost Wallet {} starting", env!("CARGO_PKG_VERSION"));
            let settings = Settings::load(&paths.settings_file).clamp();
            let handle = app.handle().clone();
            let miner_bin = paths.bin_dir.join(if cfg!(windows) { "bsty-miner.exe" } else { "bsty-miner" });
            let pool_miner = PoolMiner::new(&miner_bin).with_listener(move |snap| {
                let _ = handle.emit("pool-miner", snap);
            });
            let handle = app.handle().clone();
            let bench_sweep = BenchSweep::new(&miner_bin).with_listener(move |snap| {
                let _ = handle.emit("miner-sweep", snap);
            });
            let state = AppState {
                network: RwLock::new(settings.node.network),
                settings: RwLock::new(settings),
                paths,
                rpc: RwLock::new(None),
                wallet: RwLock::new(None),
                labels: Mutex::new(labels::LabelStore::in_memory()),
                tor: tokio::sync::Mutex::new(TorRuntime::Off),
                tor_status: RwLock::new(Default::default()),
                pool_miner: Arc::new(pool_miner),
                bench_sweep: Arc::new(bench_sweep),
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
            };
            app.manage(state);
            #[cfg(feature = "rooms-smoke")]
            rooms_smoke(app.handle().clone());
            #[cfg(feature = "viewer-smoke")]
            viewer_smoke::start(app.handle().clone());
            Ok(())
        })
        .on_window_event(|window, event| {
            // Stop the pool miner and the built-in node with the main window so they never
            // keep running hidden. The node shuts down cleanly (it may take a few seconds);
            // if it does not finish in time, the next start takes it over.
            if let tauri::WindowEvent::Destroyed = event {
                // The room window is gone: forget the room. Closing the wallet also leaves the room.
                if window.label() == rooms::WINDOW {
                    rooms::closed(window.app_handle());
                }
                if window.label() == "main" {
                    if let Some(room) = window.app_handle().get_webview_window(rooms::WINDOW) {
                        let _ = room.close();
                    }
                    let state = window.state::<AppState>();
                    let miner = state.pool_miner.clone();
                    let sweep = state.bench_sweep.clone();
                    let node = state.node_manager.clone();
                    tauri::async_runtime::block_on(async move {
                        sweep.cancel().await;
                        miner.stop().await;
                        node.stop(std::time::Duration::from_secs(30)).await;
                    });
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::app::app_info,
            commands::app::get_settings,
            commands::app::save_settings,
            commands::app::read_text_file,
            commands::app::write_text_file,
            commands::app::open_studio_window,
            commands::app::log_tail,
            commands::boostr::open_boostr_room,
            commands::rooms::rooms_overview,
            commands::rooms::rooms_check_server,
            commands::rooms::rooms_open,
            commands::rooms::rooms_close,
            commands::rooms::room_bridge_event,
            commands::rooms::room_bridge_close,
            commands::rooms::rooms_invite_create,
            commands::rooms::rooms_invite_open,
            commands::rooms::rooms_invite_open_note,
            commands::rooms::rooms_invites_scan,
            commands::rooms::rooms_invite_browser,
            commands::rooms::rooms_invite_payments,
            commands::rooms::room_bridge_request,
            commands::rooms::room_bridge_identity,
            commands::rooms::room_bridge_verify,
            commands::rooms::room_bridge_host_proof,
            commands::rooms::room_bridge_verify_host,
            commands::node::connect_node,
            commands::node::node_status,
            commands::node::detect_local_node,
            commands::node::start_bundled_node,
            commands::node::stop_bundled_node,
            commands::node::restart_bundled_node,
            commands::node::node_details,
            commands::node::set_node_storage,
            commands::wallet::list_addresses,
            commands::wallet::list_wallets,
            commands::wallet::open_wallet,
            commands::wallet::create_wallet,
            commands::wallet::wallet_overview,
            commands::wallet::list_utxos,
            commands::wallet::set_utxo_frozen,
            commands::wallet::list_transactions,
            commands::wallet::new_address,
            commands::wallet::set_address_label,
            commands::wallet::check_address,
            commands::wallet::unlock_wallet,
            commands::wallet::lock_wallet,
            commands::wallet::encrypt_wallet,
            commands::wallet::backup_wallet,
            commands::wallet::import_paper_wallet,
            commands::psbt::analyze_psbt,
            commands::psbt::estimate_fees,
            commands::psbt::create_psbt,
            commands::psbt::sign_psbt,
            commands::psbt::update_psbt,
            commands::psbt::combine_psbts,
            commands::privacy::broadcast_privacy,
            commands::payjoin::payjoin_send,
            commands::psbt::broadcast_psbt,
            commands::psbt::bump_fee,
            commands::multisig::multisig_preview,
            commands::multisig::create_multisig_wallet,
            commands::labels::set_label,
            commands::labels::export_labels,
            commands::labels::import_labels,
            commands::tor::tor_status,
            commands::tor::tor_apply,
            commands::miner::miner_status,
            commands::miner::solo_start,
            commands::miner::solo_stop,
            commands::miner::pool_start,
            commands::miner::miner_sweep_start,
            commands::miner::miner_sweep_status,
            commands::miner::miner_sweep_cancel,
            commands::miner::miner_use_sweep,
            commands::miner::miner_tuning_save,
            commands::miner::miner_hugepage_setup,
            commands::miner::pool_stop,
            commands::ordinals::ord_inscriptions,
            commands::ordinals::ord_inscription,
            commands::ordinals::ord_transfers,
            commands::ordinals::ord_mempool,
            commands::ordinals::ord_wallet_inscriptions,
            commands::ordinals::ord_plan_transfer,
            commands::ordinals::ord_build_transfer,
            commands::market::market_review_offer,
            commands::market::market_sign_offer,
            commands::market::market_review_purchase,
            commands::market::market_sign_purchase,
            commands::content::ord_content,
            commands::content::ord_save_content,
            commands::inscribe::ord_inscribe_prepare,
            commands::inscribe::ord_inscribe_draft,
            commands::inscribe::ord_inscribe_sign,
            commands::inscribe::ord_inscribe_discard,
            commands::inscribe::ord_inscribe_broadcast,
            commands::inscribe::ord_inscribe_cancel,
            commands::inscribe::ord_inscribe_records,
            commands::inscribe::ord_inscribe_recover,
            commands::inscribe::ord_inscribe_export,
            commands::inscribe::ord_inscribe_import,
            commands::inscribe::ord_broadcast_privacy,
            commands::inscribe::ord_messaging_key,
            commands::inscribe::ord_unseal,
            commands::inscribe::ord_unseal_close,
            commands::ai::ai_discover,
            commands::ai::ai_models,
            commands::ai::ai_chat,
            commands::ai::ai_cancel,
            commands::ai::ai_web_search,
        ])
        .run(tauri::generate_context!())
        .expect("error while running GlobalBoost Wallet");
}
