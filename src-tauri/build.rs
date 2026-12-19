// The app manifest turns every command into a permission (allow-<command>), so
// each window gets only the commands its capability file grants. The Studio
// window gets none.
const COMMANDS: &[&str] = &[
    "app_info",
    "get_settings",
    "save_settings",
    "read_text_file",
    "write_text_file",
    "open_studio_window",
    "log_tail",
    "open_boostr_room",
    "rooms_overview",
    "rooms_check_server",
    "rooms_open",
    "rooms_close",
    "room_bridge_event",
    "room_bridge_close",
    "rooms_invite_create",
    "rooms_invite_open",
    "rooms_invite_open_note",
    "rooms_invites_scan",
    "rooms_invite_browser",
    "rooms_invite_payments",
    "room_bridge_request",
    "room_bridge_identity",
    "room_bridge_verify",
    "room_bridge_host_proof",
    "room_bridge_verify_host",
    "connect_node",
    "node_status",
    "detect_local_node",
    "start_bundled_node",
    "stop_bundled_node",
    "restart_bundled_node",
    "node_details",
    "set_node_storage",
    "list_addresses",
    "list_wallets",
    "open_wallet",
    "create_wallet",
    "wallet_overview",
    "list_utxos",
    "set_utxo_frozen",
    "list_transactions",
    "new_address",
    "set_address_label",
    "check_address",
    "unlock_wallet",
    "lock_wallet",
    "encrypt_wallet",
    "backup_wallet",
    "import_paper_wallet",
    "analyze_psbt",
    "estimate_fees",
    "create_psbt",
    "sign_psbt",
    "update_psbt",
    "combine_psbts",
    "broadcast_psbt",
    "bump_fee",
    "multisig_preview",
    "create_multisig_wallet",
    "set_label",
    "export_labels",
    "import_labels",
    "tor_status",
    "tor_apply",
    "miner_status",
    "solo_start",
    "solo_stop",
    "pool_start",
    "pool_stop",
    "miner_sweep_start",
    "miner_sweep_status",
    "miner_sweep_cancel",
    "miner_use_sweep",
    "miner_tuning_save",
    "miner_hugepage_setup",
    "broadcast_privacy",
    "payjoin_send",
    "ord_inscriptions",
    "ord_inscription",
    "ord_transfers",
    "ord_mempool",
    "ord_wallet_inscriptions",
    "ord_plan_transfer",
    "ord_build_transfer",
    "ord_inscribe_prepare",
    "ord_inscribe_draft",
    "ord_inscribe_sign",
    "ord_inscribe_discard",
    "ord_inscribe_broadcast",
    "ord_inscribe_cancel",
    "ord_inscribe_records",
    "ord_inscribe_recover",
    "ord_inscribe_export",
    "ord_inscribe_import",
    "ord_broadcast_privacy",
    "ord_messaging_key",
    "ord_unseal",
    "ord_unseal_close",
    "ai_discover",
    "ai_models",
    "ai_chat",
    "ai_cancel",
    "ai_web_search",
];

/// Embed the room client (`vendor/mirotalk/public`, the files `bsty_rooms::assets::is_bundled`
/// keeps) in the app: `$OUT_DIR/room_assets.rs` holds a sorted table of path and bytes. The
/// room window is served from this table only, never from disk or the network.
fn embed_room_client() {
    use std::fmt::Write as _;
    use std::path::{Path, PathBuf};

    fn walk(dir: &Path, base: &Path, out: &mut Vec<(String, PathBuf)>) {
        let Ok(entries) = std::fs::read_dir(dir) else { return };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                walk(&path, base, out);
            } else if let Ok(rel) = path.strip_prefix(base) {
                let rel = rel.to_string_lossy().replace('\\', "/");
                if bsty_rooms::assets::is_bundled(&rel) {
                    out.push((rel, path));
                }
            }
        }
    }

    let manifest_dir = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").expect("set by cargo"));
    let public = manifest_dir.join("..").join("vendor").join("mirotalk").join("public");
    println!("cargo:rerun-if-changed={}", public.display());
    let mut files = Vec::new();
    walk(&public, &public, &mut files);
    files.sort();
    if files.is_empty() {
        println!("cargo:warning=vendor/mirotalk/public not found: this build has no in-app video rooms (rooms open in the browser)");
    }
    let mut code = String::from("pub static ROOM_ASSETS: &[(&str, &[u8])] = &[\n");
    for (rel, path) in &files {
        let abs = path.canonicalize().expect("room client file exists");
        writeln!(code, "    ({rel:?}, include_bytes!({:?})),", abs.display().to_string()).unwrap();
    }
    code.push_str("];\n");
    let out = PathBuf::from(std::env::var("OUT_DIR").expect("set by cargo")).join("room_assets.rs");
    std::fs::write(out, code).expect("write the room asset table");
}

fn main() {
    embed_room_client();
    tauri_build::try_build(
        tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(COMMANDS)),
    )
    .expect("failed to run tauri-build");
}
