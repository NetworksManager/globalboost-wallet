use crate::error::{AppError, AppResult};
use crate::labels::{LabelStore, LabelType};
use crate::state::AppState;
use bsty_chain::address::wif;
use bsty_chain::{Address, Amount, PaymentUri};
use bsty_rpc::OutPoint;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::{BTreeMap, HashMap, HashSet};
use tauri::State;

#[derive(Serialize)]
pub struct WalletList {
    pub loaded: Vec<String>,
    pub on_disk: Vec<String>,
    pub current: Option<String>,
}

#[tauri::command]
pub async fn list_wallets(state: State<'_, AppState>) -> AppResult<WalletList> {
    let node = state.node()?;
    let loaded = node.list_wallets().await?;
    let on_disk = node.list_wallet_dir().await.unwrap_or_default();
    Ok(WalletList { loaded, on_disk, current: state.wallet_name() })
}

pub async fn open_wallet_inner(state: &AppState, name: &str) -> AppResult<()> {
    let node = state.node()?;
    let loaded = node.list_wallets().await?;
    if !loaded.iter().any(|w| w == name) {
        if let Err(e) = node.load_wallet(name).await {
            // -35: already loaded (race with another client) is fine.
            if e.code() != Some(-35) {
                return Err(e.into());
            }
        }
    }
    *state.wallet.write().unwrap() = Some(name.to_string());
    *state.labels.lock().unwrap() = LabelStore::open(&state.labels_path(name));
    state.wallet_inscriptions.write().unwrap().clear();
    // Private notes opened for the previous wallet are closed.
    state.unsealed.lock().unwrap().clear();
    let mut s = state.settings.write().unwrap();
    if s.node.wallet != name {
        s.node.wallet = name.to_string();
        let _ = s.save(&state.paths.settings_file);
    }
    Ok(())
}

#[tauri::command]
pub async fn open_wallet(state: State<'_, AppState>, name: String) -> AppResult<WalletOverview> {
    open_wallet_inner(&state, &name).await?;
    wallet_overview(state).await
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WalletKind {
    /// Keys are created and kept (encrypted) by GlobalBoost Core.
    Standard,
    /// No private keys. Add descriptors or addresses to watch.
    WatchOnly,
    /// Keys stay on a hardware wallet, used through GlobalBoost Core's external signer (HWI).
    Hardware,
}

#[derive(Deserialize)]
pub struct CreateWalletRequest {
    pub name: String,
    pub passphrase: Option<String>,
    pub kind: WalletKind,
}

#[tauri::command]
pub async fn create_wallet(state: State<'_, AppState>, req: CreateWalletRequest) -> AppResult<WalletOverview> {
    let name = req.name.trim();
    if name.is_empty() || name.len() > 64 || name.contains(['/', '\\']) || name.starts_with('.') {
        return Err(AppError::new("bad_name", "Choose a wallet name of up to 64 characters without slashes."));
    }
    let node = state.node()?;
    let pass = req.passphrase.as_deref().filter(|p| !p.is_empty());
    if matches!(req.kind, WalletKind::Standard) {
        match pass {
            Some(p) if p.chars().count() >= 8 => {}
            _ => return Err(AppError::new("weak_password", "Choose a wallet password of at least 8 characters.")),
        }
    }
    match req.kind {
        WalletKind::Standard => node.create_wallet(name, false, false, pass, false).await?,
        WalletKind::WatchOnly => node.create_wallet(name, true, true, None, false).await?,
        WalletKind::Hardware => node.create_wallet(name, true, false, None, true).await?,
    };
    open_wallet_inner(&state, name).await?;
    wallet_overview(state).await
}

#[derive(Serialize)]
pub struct WalletOverview {
    pub name: String,
    pub spendable: Amount,
    pub pending: Amount,
    pub immature: Amount,
    pub watch_only_total: Option<Amount>,
    pub encrypted: bool,
    pub locked: bool,
    pub unlocked_until: Option<u64>,
    pub watch_only: bool,
    pub external_signer: bool,
    pub descriptors: bool,
    pub tx_count: u64,
    /// Frozen or inscription-holding coins left out of `spendable`, and their value.
    pub frozen_count: usize,
    pub frozen_value: Amount,
    pub inscription_count: usize,
}

#[tauri::command]
pub async fn wallet_overview(state: State<'_, AppState>) -> AppResult<WalletOverview> {
    let w = state.wallet_rpc()?;
    let info = w.get_wallet_info().await?;
    let bal = w.get_balances().await?;
    let watch_total = bal.watchonly.as_ref().map(|b| b.trusted + b.untrusted_pending + b.immature);
    let watch_only = info.is_watch_only();

    // GlobalBoost Core counts frozen (locked) coins in its balance, but never spends them.
    // Leave frozen and inscription-holding coins out of "spendable". Only coins Core counts
    // as trusted ("safe") are in `trusted`; an unconfirmed coin from someone else is pending.
    let utxos = collect_utxos(&state).await.unwrap_or_default();
    let held: Vec<_> = utxos.iter().filter(|u| u.safe && (u.frozen || !u.inscriptions.is_empty())).collect();
    let frozen_value: Amount = held.iter().map(|u| u.amount).sum();

    let (spendable, pending, immature) = if watch_only {
        // Watch-only wallets (multisig, hardware) report funds under "watchonly" on some versions.
        let b = bal.watchonly.clone().unwrap_or(bal.mine.clone());
        (
            Amount::from_boost(bal.mine.trusted.max(b.trusted).to_boost().saturating_sub(frozen_value.to_boost())),
            bal.mine.untrusted_pending.max(b.untrusted_pending),
            bal.mine.immature.max(b.immature),
        )
    } else {
        (
            Amount::from_boost(bal.mine.trusted.to_boost().saturating_sub(frozen_value.to_boost())),
            bal.mine.untrusted_pending,
            bal.mine.immature,
        )
    };

    Ok(WalletOverview {
        name: info.walletname.clone(),
        spendable,
        pending,
        immature,
        watch_only_total: watch_total,
        encrypted: info.is_encrypted(),
        locked: info.is_locked(),
        unlocked_until: info.unlocked_until,
        watch_only,
        external_signer: info.external_signer,
        descriptors: info.descriptors,
        tx_count: info.txcount,
        frozen_count: held.len(),
        frozen_value,
        inscription_count: state.wallet_inscriptions.read().unwrap().len(),
    })
}

#[derive(Serialize, Clone)]
pub struct UtxoView {
    pub outpoint: String,
    pub txid: String,
    pub vout: u32,
    pub address: Option<String>,
    pub address_kind: Option<String>,
    pub address_label: Option<String>,
    pub label: Option<String>,
    pub amount: Amount,
    pub confirmations: i64,
    pub frozen: bool,
    pub spendable: bool,
    pub safe: bool,
    pub inscriptions: Vec<String>,
}

pub async fn collect_utxos(state: &AppState) -> AppResult<Vec<UtxoView>> {
    let w = state.wallet_rpc()?;
    let network = state.network();
    // listunspent skips locked outputs, so fetch them too (with their values) via gettxout.
    let mut utxos = w.list_unspent(0, true).await?;
    let locked = w.list_lock_unspent().await.unwrap_or_default();
    let locked_set: HashSet<(String, u32)> = locked.iter().map(|l| (l.txid.clone(), l.vout)).collect();
    for l in &locked {
        if utxos.iter().any(|u| u.txid == l.txid && u.vout == l.vout) {
            continue;
        }
        if let Ok(v) = w.call::<serde_json::Value>("gettxout", json!([l.txid, l.vout, true])).await {
            if v.is_null() {
                continue;
            }
            utxos.push(bsty_rpc::types::Unspent {
                txid: l.txid.clone(),
                vout: l.vout,
                address: v["scriptPubKey"]["address"].as_str().map(String::from),
                label: None,
                script_pub_key: v["scriptPubKey"]["hex"].as_str().unwrap_or("").to_string(),
                amount: Amount::from_core(v["value"].as_f64().unwrap_or(0.0)),
                confirmations: v["confirmations"].as_i64().unwrap_or(0),
                spendable: true,
                solvable: true,
                safe: true,
                desc: None,
                reused: None,
            });
        }
    }
    let inscriptions = state.wallet_inscriptions.read().unwrap().clone();
    let mut by_outpoint: HashMap<String, Vec<String>> = HashMap::new();
    for c in &inscriptions {
        if let Some(sp) = c.satpoint() {
            by_outpoint.entry(format!("{}:{}", sp.txid, sp.vout)).or_default().push(c.id.clone());
        }
    }
    let labels = state.labels.lock().unwrap();
    let mut out: Vec<UtxoView> = utxos
        .into_iter()
        .map(|u| {
            let outpoint = format!("{}:{}", u.txid, u.vout);
            let kind =
                u.address.as_deref().and_then(|a| Address::parse(a, network).ok()).map(|a| a.kind.label().to_string());
            UtxoView {
                frozen: locked_set.contains(&(u.txid.clone(), u.vout)),
                label: labels.label(LabelType::Output, &outpoint),
                inscriptions: by_outpoint.get(&outpoint).cloned().unwrap_or_default(),
                address_label: u.label.clone().filter(|l| !l.is_empty()),
                address_kind: kind,
                outpoint,
                txid: u.txid,
                vout: u.vout,
                address: u.address,
                amount: u.amount,
                confirmations: u.confirmations,
                spendable: u.spendable,
                safe: u.safe,
            }
        })
        .collect();
    out.sort_by_key(|u| std::cmp::Reverse(u.amount));
    Ok(out)
}

#[tauri::command]
pub async fn list_utxos(state: State<'_, AppState>) -> AppResult<Vec<UtxoView>> {
    collect_utxos(&state).await
}

pub fn parse_outpoint(s: &str) -> AppResult<OutPoint> {
    let (txid, vout) = s.split_once(':').ok_or_else(|| AppError::new("bad_outpoint", "Expected txid:vout"))?;
    if txid.len() != 64 || !txid.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err(AppError::new("bad_outpoint", "Invalid transaction id"));
    }
    let vout = vout.parse().map_err(|_| AppError::new("bad_outpoint", "Invalid output index"))?;
    Ok(OutPoint { txid: txid.to_lowercase(), vout })
}

/// Freeze or unfreeze outputs (coin control). Frozen outputs are never chosen
/// automatically. The lock is stored in the node (persistent) and in the label file.
#[tauri::command]
pub async fn set_utxo_frozen(state: State<'_, AppState>, outpoints: Vec<String>, frozen: bool) -> AppResult<()> {
    let w = state.wallet_rpc()?;
    let ops: Vec<OutPoint> = outpoints.iter().map(|o| parse_outpoint(o)).collect::<AppResult<_>>()?;
    w.lock_unspent(!frozen, &ops, true).await?;
    let mut labels = state.labels.lock().unwrap();
    for o in &outpoints {
        let _ = labels.set_spendable(o, !frozen);
    }
    labels.save()?;
    Ok(())
}

#[derive(Serialize)]
pub struct TxView {
    pub txid: String,
    pub amount: Amount,
    pub fee: Option<Amount>,
    pub confirmations: i64,
    pub time: u64,
    pub height: Option<u64>,
    pub category: String,
    pub address: Option<String>,
    pub label: Option<String>,
    pub replaceable: bool,
    pub abandoned: bool,
}

#[tauri::command]
pub async fn list_transactions(
    state: State<'_, AppState>,
    count: Option<u32>,
    skip: Option<u32>,
) -> AppResult<Vec<TxView>> {
    let w = state.wallet_rpc()?;
    let entries = w.list_transactions(count.unwrap_or(200).min(1000), skip.unwrap_or(0)).await?;
    let labels = state.labels.lock().unwrap();
    // Core returns one entry per output; show one row per transaction with its net effect.
    let mut rows: BTreeMap<String, TxView> = BTreeMap::new();
    for e in entries {
        let row = rows.entry(e.txid.clone()).or_insert_with(|| TxView {
            txid: e.txid.clone(),
            amount: Amount::ZERO,
            fee: None,
            confirmations: e.confirmations,
            time: e.time,
            height: e.blockheight,
            category: e.category.clone(),
            address: e.address.clone(),
            label: labels.label(LabelType::Tx, &e.txid).or_else(|| e.label.clone().filter(|l| !l.is_empty())),
            replaceable: e.bip125_replaceable.as_deref() == Some("yes"),
            abandoned: e.abandoned.unwrap_or(false),
        });
        row.amount = row.amount + e.amount;
        if row.fee.is_none() {
            row.fee = e.fee;
        }
        if e.category == "generate" || e.category == "immature" {
            row.category = e.category.clone();
        } else if row.category != e.category && row.category != "generate" && row.category != "immature" {
            row.category = "mixed".into();
        }
    }
    let mut out: Vec<TxView> = rows.into_values().collect();
    for r in &mut out {
        // Core lists send amounts without the fee and reports the fee separately (negative).
        // The wallet's net change is the sum of the entries plus the fee.
        if let Some(fee) = r.fee {
            let outputs_net = r.amount.to_boost();
            r.category = if outputs_net == 0 {
                "self".into()
            } else if outputs_net < 0 {
                "send".into()
            } else {
                r.category.clone()
            };
            r.amount = r.amount + fee;
        } else if r.category == "mixed" {
            r.category = if r.amount.to_boost() >= 0 { "receive".into() } else { "send".into() };
        }
    }
    out.sort_by_key(|t| std::cmp::Reverse(t.time));
    Ok(out)
}

#[derive(Serialize)]
pub struct NewAddress {
    pub address: String,
    pub uri: String,
    pub kind: String,
}

/// `kind`: legacy (Y...), p2sh-segwit, bech32 (gb1q...) or bech32m (Taproot, gb1p...).
#[tauri::command]
pub async fn new_address(
    state: State<'_, AppState>,
    label: String,
    kind: String,
    amount_boosts: Option<i64>,
) -> AppResult<NewAddress> {
    if !["legacy", "p2sh-segwit", "bech32", "bech32m"].contains(&kind.as_str()) {
        return Err(AppError::new("bad_type", "Unknown address type"));
    }
    let w = state.wallet_rpc()?;
    let address = w.get_new_address(label.trim(), &kind).await?;
    let network = state.network();
    let parsed = Address::parse(&address, network)?;
    let uri = PaymentUri {
        address: address.clone(),
        amount: amount_boosts.filter(|a| *a > 0).map(Amount::from_boost),
        label: Some(label.trim().to_string()).filter(|l| !l.is_empty()),
        message: None,
        pj: None,
        pj_output_substitution: None,
    }
    .to_uri(network);
    Ok(NewAddress { address, uri, kind: parsed.kind.label().into() })
}

#[tauri::command]
pub async fn set_address_label(state: State<'_, AppState>, address: String, label: String) -> AppResult<()> {
    Address::parse(&address, state.network())?;
    state.wallet_rpc()?.set_label(&address, label.trim()).await?;
    Ok(())
}

#[derive(Serialize)]
pub struct AddressCheck {
    pub valid: bool,
    pub kind: Option<String>,
    pub mine: bool,
    pub message: Option<String>,
}

/// Validate a recipient as the user types: network, checksum, and whether it is one of ours.
#[tauri::command]
pub async fn check_address(state: State<'_, AppState>, address: String) -> AppCheck {
    let network = state.network();
    let text = address.trim();
    let text = PaymentUri::parse(text, network).map(|u| u.address).unwrap_or_else(|_| text.to_string());
    match Address::parse(&text, network) {
        Ok(a) => {
            let mine = match state.wallet_rpc() {
                Ok(w) => w.get_address_info(&text).await.map(|i| i.ismine || i.iswatchonly).unwrap_or(false),
                Err(_) => false,
            };
            Ok(AddressCheck { valid: true, kind: Some(a.kind.label().into()), mine, message: None })
        }
        Err(e) => Ok(AddressCheck { valid: false, kind: None, mine: false, message: Some(e.to_string()) }),
    }
}

type AppCheck = Result<AddressCheck, AppError>;

#[tauri::command]
pub async fn unlock_wallet(state: State<'_, AppState>, passphrase: String, seconds: Option<u64>) -> AppResult<()> {
    let secs = seconds.unwrap_or(300).clamp(30, 3600);
    state.wallet_rpc()?.wallet_passphrase(&passphrase, secs).await?;
    Ok(())
}

#[tauri::command]
pub async fn lock_wallet(state: State<'_, AppState>) -> AppResult<()> {
    state.wallet_rpc()?.wallet_lock().await?;
    Ok(())
}

#[tauri::command]
pub async fn encrypt_wallet(state: State<'_, AppState>, passphrase: String) -> AppResult<()> {
    if passphrase.chars().count() < 8 {
        return Err(AppError::new("weak_password", "Choose a wallet password of at least 8 characters."));
    }
    state.wallet_rpc()?.encrypt_wallet(&passphrase).await?;
    Ok(())
}

/// Copy the wallet file to `path`. The node writes it, so the path is on the node's machine.
#[tauri::command]
pub async fn backup_wallet(state: State<'_, AppState>, path: String) -> AppResult<()> {
    if state.settings().node.backend == crate::settings::Backend::RemoteNode {
        return Err(AppError::new(
            "remote_backup",
            "Your node is on another computer, so the backup would be written there. Back up the wallet on that computer instead.",
        ));
    }
    state.wallet_rpc()?.backup_wallet(&path).await?;
    Ok(())
}

#[derive(Serialize)]
pub struct PaperImport {
    pub address: String,
    pub legacy_format: bool,
    pub rescanning: bool,
}

/// Import a paper wallet private key (any GlobalBoost WIF format, including 0.16/0.17
/// keys) into the open wallet so its coins can be spent or swept.
#[tauri::command]
pub async fn import_paper_wallet(state: State<'_, AppState>, wif_key: String, rescan: bool) -> AppResult<PaperImport> {
    let network = state.network();
    let decoded = wif::decode(&wif_key, network).map_err(|e| AppError::new("bad_key", e.to_string()))?;
    let normalized = wif::encode(&decoded.secret, decoded.compressed, network);
    let w = state.wallet_rpc()?;
    let info = w.get_wallet_info().await?;
    if info.is_watch_only() {
        return Err(AppError::new(
            "watch_only",
            "This wallet cannot hold private keys. Open a standard wallet to import a paper wallet.",
        ));
    }
    if info.is_locked() {
        return Err(AppError::new("rpc_-13", "Unlock the wallet first."));
    }
    let desc = format!("pkh({normalized})");
    let di = w.get_descriptor_info(&desc).await?;
    let address = w.derive_addresses(&di.descriptor, None).await?.into_iter().next().unwrap_or_default();
    let ts = if rescan { json!(0) } else { json!("now") };
    let res = w
        .import_descriptors(vec![
            json!({ "desc": format!("{desc}#{}", di.checksum), "timestamp": ts, "label": "Paper wallet" }),
        ])
        .await?;
    if let Some(r) = res.first().filter(|r| !r.success) {
        return Err(AppError::new("import_failed", format!("Import failed: {}", r.error.clone().unwrap_or_default())));
    }
    Ok(PaperImport { address, legacy_format: decoded.legacy, rescanning: rescan })
}

/// One of the wallet's receiving addresses, for choosing where mining rewards go.
#[derive(Serialize)]
pub struct WalletAddress {
    pub address: String,
    pub label: String,
    /// Total ever received.
    pub received: Amount,
}

/// The wallet's receiving addresses (not change), with labels. Works while the wallet
/// is locked: no private key is needed to list addresses.
#[tauri::command]
pub async fn list_addresses(state: State<'_, AppState>) -> AppResult<Vec<WalletAddress>> {
    let w = state.wallet_rpc()?;
    let rows: Vec<serde_json::Value> = w.wallet_call("listreceivedbyaddress", json!([0, true])).await?;
    let mut out: Vec<WalletAddress> = rows
        .into_iter()
        .filter_map(|r| {
            Some(WalletAddress {
                address: r.get("address")?.as_str()?.to_string(),
                label: r.get("label").and_then(|l| l.as_str()).unwrap_or_default().to_string(),
                received: Amount::from_core(r.get("amount").and_then(|a| a.as_f64()).unwrap_or(0.0)),
            })
        })
        .collect();
    // Labelled addresses first (Mining, names), then the rest.
    out.sort_by(|a, b| a.label.is_empty().cmp(&b.label.is_empty()).then(a.label.cmp(&b.label)));
    Ok(out)
}
