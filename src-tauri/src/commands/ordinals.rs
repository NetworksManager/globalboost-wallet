//! Ordinals: browse inscriptions and the live mempool through Ordpool GlobalBoost,
//! find the inscriptions this wallet holds, protect them from accidental spending,
//! and send them with an explicitly laid out transaction.

use crate::commands::psbt::{analyze, PsbtView};
use crate::commands::wallet::collect_utxos;
use crate::error::{AppError, AppResult};
use crate::state::AppState;
use bsty_chain::{Address, AddressKind};
use bsty_ordinals::transfer::{self, Candidate, ScriptKind, TransferPlan, TransferRequest};
use bsty_ordinals::{
    InscriptionCard, InscriptionDetail, InscriptionsPage, MempoolSummary, MempoolTx, OrdpoolClient, Transfer,
};
use bsty_rpc::{OutPoint, Recipient};
use serde::Serialize;
use std::collections::BTreeSet;
use tauri::State;

pub fn ord_client(state: &AppState) -> AppResult<OrdpoolClient> {
    let s = state.settings();
    if !s.ordinals.enabled {
        return Err(AppError::new("ordinals_off", "Ordinals features are turned off in Settings."));
    }
    let proxy = state.proxy()?;
    Ok(OrdpoolClient::new(&s.ordinals.server_url, proxy.as_deref())?)
}

#[tauri::command]
pub async fn ord_inscriptions(
    state: State<'_, AppState>,
    page: u32,
    kind: Option<String>,
) -> AppResult<InscriptionsPage> {
    Ok(ord_client(&state)?.inscriptions(page, 48, kind.as_deref().filter(|k| !k.is_empty())).await?)
}

#[tauri::command]
pub async fn ord_inscription(state: State<'_, AppState>, id: String) -> AppResult<InscriptionDetail> {
    Ok(ord_client(&state)?.inscription(id.trim()).await?)
}

#[tauri::command]
pub async fn ord_transfers(state: State<'_, AppState>, id: String) -> AppResult<Vec<Transfer>> {
    Ok(ord_client(&state)?.transfers(id.trim()).await?)
}

#[derive(Serialize)]
pub struct MempoolView {
    pub summary: MempoolSummary,
    pub recent: Vec<MempoolTx>,
    pub server: String,
}

#[tauri::command]
pub async fn ord_mempool(state: State<'_, AppState>) -> AppResult<MempoolView> {
    let c = ord_client(&state)?;
    let (summary, recent) = (c.mempool().await?, c.mempool_recent().await.unwrap_or_default());
    Ok(MempoolView { summary, recent, server: c.base_url().to_string() })
}

#[derive(Serialize)]
pub struct WalletInscriptions {
    pub inscriptions: Vec<InscriptionCard>,
    pub protected_now: usize,
    pub addresses_checked: usize,
    /// The Ordinals server could not be asked (off, unreachable, or Tor not ready).
    /// Inscriptions the wallet found itself are still listed and protected.
    pub server_error: Option<String>,
    /// Found by reading this wallet's own transactions from GlobalBoost Core.
    pub found_locally: usize,
}

/// Coins that hold an inscription this wallet knows about. Never used to pay for anything.
pub fn inscribed_outpoints(state: &AppState) -> BTreeSet<bsty_ordinals::bitcoin::OutPoint> {
    state
        .wallet_inscriptions
        .read()
        .unwrap()
        .iter()
        .filter_map(|c| c.satpoint())
        .filter_map(|sp| format!("{}:{}", sp.txid, sp.vout).parse().ok())
        .collect()
}

/// Coins above this value are not scanned for new inscriptions (inscriptions sit on small
/// outputs; reinscriptions and created inscriptions are always checked via the records).
const SCAN_MAX_BOOSTS: i64 = 1_000_000;

/// Inscriptions created into this wallet's coins, read from the transactions that made
/// them (GlobalBoost Core keeps them with witnesses). No server is asked.
async fn local_cards(state: &AppState, utxos: &[crate::commands::wallet::UtxoView]) -> Vec<InscriptionCard> {
    let Ok(w) = state.wallet_rpc() else { return vec![] };
    let records = crate::commands::inscribe::load_records(state).unwrap_or_default();
    let created: BTreeSet<String> = records.iter().flat_map(|r| r.signed.reveal_txids.clone()).collect();
    let candidates: Vec<_> =
        utxos.iter().filter(|u| u.amount.to_boost() <= SCAN_MAX_BOOSTS || created.contains(&u.txid)).collect();
    let txids: BTreeSet<String> = candidates.iter().map(|u| u.txid.clone()).collect();
    for txid in &txids {
        let cached = state.genesis_cache.lock().unwrap().get(txid).cloned();
        if cached.as_ref().is_some_and(|c| c.height.is_some()) {
            continue;
        }
        let Ok(v) = w.get_transaction(txid).await else { continue };
        let (height, time) = (v["blockheight"].as_u64(), v["blocktime"].as_u64().or(v["time"].as_u64()));
        if let Some(mut c) = cached {
            // Already parsed while unconfirmed: only the block changed.
            c.height = height;
            c.time = time;
            state.genesis_cache.lock().unwrap().insert(txid.clone(), c);
            continue;
        }
        let Some(tx) = v["hex"].as_str().and_then(|h| bsty_ordinals::inscribe::tx_from_hex(h).ok()) else { continue };
        let mut values = vec![None; tx.input.len()];
        let envelopes = bsty_ordinals::envelope::parse_transaction(&tx);
        // Input values are only needed for envelopes outside input 0 without a pointer.
        if envelopes.iter().any(|e| e.input > 0 && e.inscription.pointer.is_none()) {
            for (i, txin) in tx.input.iter().enumerate() {
                let prev = txin.previous_output;
                if let Ok(h) = w.get_raw_transaction(&prev.txid.to_string()).await {
                    if let Ok(p) = bsty_ordinals::inscribe::tx_from_hex(&h) {
                        values[i] = p.output.get(prev.vout as usize).map(|o| o.value.to_sat());
                    }
                }
            }
        }
        let found = if envelopes.is_empty() { vec![] } else { bsty_ordinals::scan::genesis(&tx, &values) };
        state
            .genesis_cache
            .lock()
            .unwrap()
            .insert(txid.clone(), crate::inscriptions::ScannedTx { found, height, time });
    }
    // Parents this wallet passed through its own reveals sit where the last reveal put them.
    let mut moved: Vec<(String, String, &crate::commands::wallet::UtxoView)> = Vec::new();
    for r in &records {
        let (Some(loc), Some(pid)) = (&r.signed.parent_location, r.items.first().and_then(|i| i.parent.clone())) else {
            continue;
        };
        let outpoint = loc.rsplit_once(':').map(|(o, _)| o).unwrap_or(loc);
        if let Some(u) = utxos.iter().find(|u| u.outpoint == outpoint) {
            moved.push((pid, loc.clone(), u));
        }
    }
    for (pid, _, _) in &moved {
        let txid = pid.split('i').next().unwrap_or("").to_string();
        if state.genesis_cache.lock().unwrap().contains_key(&txid) {
            continue;
        }
        if let Ok(v) = w.get_transaction(&txid).await {
            if let Some(tx) = v["hex"].as_str().and_then(|h| bsty_ordinals::inscribe::tx_from_hex(h).ok()) {
                let found = bsty_ordinals::scan::genesis(&tx, &vec![None; tx.input.len()]);
                let (height, time) = (v["blockheight"].as_u64(), v["blocktime"].as_u64());
                state
                    .genesis_cache
                    .lock()
                    .unwrap()
                    .insert(txid, crate::inscriptions::ScannedTx { found, height, time });
            }
        }
    }
    let cache = state.genesis_cache.lock().unwrap();
    let mut cards = Vec::new();
    for (pid, loc, u) in &moved {
        let txid = pid.split('i').next().unwrap_or("");
        let scanned = cache.get(txid);
        let g = scanned.and_then(|s| s.found.iter().find(|g| &g.id == pid));
        cards.push(InscriptionCard {
            id: pid.clone(),
            number: 0,
            content_type: g.and_then(|g| g.content_type.clone()),
            kind: g.map(|g| g.kind).unwrap_or("other").to_string(),
            content_length: g.and_then(|g| g.content_length),
            genesis_height: scanned.and_then(|s| s.height),
            genesis_time: scanned.and_then(|s| s.time),
            location: Some(loc.clone()),
            output_value: Some(u.amount.to_boost() as u64),
            address: u.address.clone(),
            brc20: None,
            local: true,
        });
    }
    for u in candidates {
        let Some(scanned) = cache.get(&u.txid) else { continue };
        for g in &scanned.found {
            let Some(sp) = &g.satpoint else { continue };
            if !sp.starts_with(&format!("{}:", u.outpoint)) {
                continue;
            }
            let (height, time) = (scanned.height, scanned.time);
            cards.push(InscriptionCard {
                id: g.id.clone(),
                number: 0,
                content_type: g.content_type.clone(),
                kind: g.kind.to_string(),
                content_length: g.content_length,
                genesis_height: height,
                genesis_time: time,
                location: Some(sp.clone()),
                output_value: Some(u.amount.to_boost() as u64),
                address: u.address.clone(),
                brc20: None,
                local: true,
            });
        }
    }
    cards
}

/// Find the inscriptions this wallet holds: Ordpool by address (when on and reachable)
/// plus the wallet's own scan of its transactions. When protection is on, their outputs
/// are frozen so ordinary sends cannot spend them.
pub async fn refresh_wallet_inscriptions(state: &AppState) -> AppResult<WalletInscriptions> {
    let utxos = collect_utxos(state).await?;
    let addresses: BTreeSet<String> = utxos.iter().filter_map(|u| u.address.clone()).collect();
    let mut found = Vec::new();
    let mut server_error = None;
    match ord_client(state) {
        Ok(client) => {
            for a in &addresses {
                match client.address_inscriptions(a).await {
                    Ok(list) => found.extend(list),
                    Err(bsty_ordinals::OrdpoolError::NotFound) => {}
                    Err(e) => {
                        server_error = Some(e.to_string());
                        break;
                    }
                }
            }
        }
        Err(e) => server_error = Some(e.message),
    }
    // Keep only inscriptions that sit on an output we still own.
    let owned: BTreeSet<String> = utxos.iter().map(|u| u.outpoint.clone()).collect();
    found.retain(|c| c.satpoint().is_some_and(|sp| owned.contains(&format!("{}:{}", sp.txid, sp.vout))));
    let local = local_cards(state, &utxos).await;
    let mut found_locally = 0;
    for c in local {
        if !found.iter().any(|f| f.id == c.id) {
            found.push(c);
            found_locally += 1;
        }
    }
    found.sort_by_key(|i| (std::cmp::Reverse(i.local), std::cmp::Reverse(i.number)));
    found.dedup_by(|a, b| a.id == b.id);

    let mut protected_now = 0;
    if state.settings().ordinals.protect_inscriptions {
        let to_lock: Vec<OutPoint> = found
            .iter()
            .filter_map(|c| c.satpoint())
            .filter(|sp| !utxos.iter().any(|u| u.txid == sp.txid && u.vout == sp.vout && u.frozen))
            .map(|sp| OutPoint { txid: sp.txid, vout: sp.vout })
            .collect::<BTreeSet<_>>()
            .into_iter()
            .collect();
        if !to_lock.is_empty() {
            state.wallet_rpc()?.lock_unspent(false, &to_lock, true).await?;
            let mut labels = state.labels.lock().unwrap();
            for o in &to_lock {
                let _ = labels.set_spendable(&format!("{}:{}", o.txid, o.vout), false);
            }
            labels.save()?;
            protected_now = to_lock.len();
        }
    }
    *state.wallet_inscriptions.write().unwrap() = found.clone();
    Ok(WalletInscriptions {
        inscriptions: found,
        protected_now,
        addresses_checked: if server_error.is_some() { 0 } else { addresses.len() },
        server_error,
        found_locally,
    })
}

#[tauri::command]
pub async fn ord_wallet_inscriptions<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    state: State<'_, AppState>,
) -> AppResult<WalletInscriptions> {
    crate::commands::inscribe::resume_scheduled(&app);
    refresh_wallet_inscriptions(&state).await
}

fn script_kind(addr: &Address) -> ScriptKind {
    match addr.kind {
        AddressKind::P2pkh => ScriptKind::P2pkh,
        AddressKind::P2sh => ScriptKind::P2shP2wpkh,
        AddressKind::P2wpkh => ScriptKind::P2wpkh,
        AddressKind::P2wsh => ScriptKind::P2wsh,
        AddressKind::P2tr | AddressKind::WitnessUnknown { .. } => ScriptKind::P2tr,
    }
}

/// Work out inputs, outputs and fee for sending one inscription. Nothing is signed.
#[tauri::command]
pub async fn ord_plan_transfer(
    state: State<'_, AppState>,
    inscription_id: String,
    recipient: String,
    fee_rate: f64,
    postage: Option<u64>,
) -> AppResult<TransferPlan> {
    let network = state.network();
    let to = Address::parse(&recipient, network)?;
    let cards = state.wallet_inscriptions.read().unwrap().clone();
    let card = cards.iter().find(|c| c.id == inscription_id).ok_or_else(|| {
        AppError::new(
            "not_owned",
            "This wallet does not hold that inscription. Refresh your inscriptions and try again.",
        )
    })?;
    let sp = card.satpoint().ok_or_else(|| AppError::new("lost", "This inscription has no location."))?;
    let utxos = collect_utxos(&state).await?;
    let inscribed: BTreeSet<String> =
        cards.iter().filter_map(|c| c.satpoint()).map(|s| format!("{}:{}", s.txid, s.vout)).collect();
    let to_candidate = |u: &crate::commands::wallet::UtxoView| -> Option<Candidate> {
        let addr = Address::parse(u.address.as_deref()?, network).ok()?;
        Some(Candidate {
            txid: u.txid.clone(),
            vout: u.vout,
            value: u.amount.to_boost() as u64,
            kind: script_kind(&addr),
            inscribed: inscribed.contains(&u.outpoint),
        })
    };
    let ins_utxo = utxos
        .iter()
        .find(|u| u.txid == sp.txid && u.vout == sp.vout)
        .and_then(to_candidate)
        .ok_or_else(|| AppError::new("not_owned", "The output holding this inscription is not in this wallet."))?;
    let funding: Vec<Candidate> =
        utxos.iter().filter(|u| !u.frozen && u.confirmations > 0 && u.spendable).filter_map(to_candidate).collect();
    // Change and padding go to a fresh Taproot address in this wallet.
    let change = state.wallet_rpc()?.get_new_address("Inscription change", "bech32m").await?;
    let req = TransferRequest {
        inscription_utxo: ins_utxo,
        offset: sp.offset,
        recipient: to.encode(),
        recipient_kind: script_kind(&to),
        change_address: change,
        change_kind: ScriptKind::P2tr,
        postage: postage.unwrap_or(transfer::DEFAULT_POSTAGE),
        fee_rate_sat_vb: fee_rate,
        funding,
    };
    let mut plan = transfer::plan(&req)?;
    // Other inscriptions on the same coin travel with this one.
    plan.also_moves = cards
        .iter()
        .filter(|c| c.id != inscription_id && c.satpoint().is_some_and(|s| s.txid == sp.txid && s.vout == sp.vout))
        .map(|c| c.id.clone())
        .collect();
    Ok(plan)
}

/// Turn a plan into a PSBT with the exact input and output order, add the wallet's
/// UTXO data (without signing) and return the full review.
#[tauri::command]
pub async fn ord_build_transfer(state: State<'_, AppState>, plan: TransferPlan) -> AppResult<PsbtView> {
    let node = state.node()?;
    let inputs: Vec<OutPoint> = plan.inputs.iter().map(|c| OutPoint { txid: c.txid.clone(), vout: c.vout }).collect();
    let outputs: Vec<Recipient> = plan
        .outputs
        .iter()
        .map(|o| Recipient { address: o.address.clone(), amount: bsty_chain::Amount::from_boost(o.value as i64) })
        .collect();
    let psbt = node.create_psbt(&inputs, &outputs, 0, true).await?;
    let filled = state.wallet_rpc()?.wallet_process_psbt(&psbt, false).await?;
    let view = analyze(&state, &filled.psbt).await?;
    // Re-check on the real PSBT: the inscription must reach the recipient output.
    let ok = view.inscription_flows.iter().any(|f| f.output_index == Some(plan.recipient_index) && f.from_input == 0);
    if !ok {
        return Err(AppError::new(
            "flow_check",
            "Safety check failed: the inscription would not reach the recipient. Nothing was signed.",
        ));
    }
    Ok(view)
}
