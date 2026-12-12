//! Inscribe from the wallet: prepare a commit/reveal batch, review it as PSBTs, sign with
//! GlobalBoost Core, broadcast now or later (optionally only when the node relays over
//! Tor), recover unrevealed funds, and read private notes.
//!
//! The review screen shows the same `PsbtView` analysis as the transaction editor for the
//! commit and every reveal, plus what becomes public. See `bsty_ordinals::flow` for the
//! transaction logic and docs/SECURITY.md for the key model.

use crate::commands::ordinals::{inscribed_outpoints, ord_client, refresh_wallet_inscriptions};
use crate::commands::psbt::{analyze, PsbtView, Warning};
use crate::error::{AppError, AppResult};
use crate::inscriptions::{self, now, random_id, Draft, ItemMeta, Record, RecordStatus};
use crate::state::AppState;
use bsty_chain::Address;
use bsty_ordinals::envelope::{kind_for, Inscription, InscriptionId};
use bsty_ordinals::flow::{self, ItemPlan, PrepareOptions};
use bsty_ordinals::inscribe::{curse_risks, MAX_CONTENT_BYTES};
use bsty_ordinals::sealed;
use bsty_ordinals::transfer::{DEFAULT_POSTAGE, DUST_LIMIT};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use std::str::FromStr;
use tauri::{AppHandle, Emitter, Manager, Runtime, State};

fn yes() -> bool {
    true
}

#[derive(Deserialize, Default)]
pub struct PrivateRequest {
    /// Messaging keys (`gbmsg1...`) that may read it.
    #[serde(default)]
    pub recipients: Vec<String>,
    /// Add this wallet's own messaging key, so you can read it later.
    #[serde(default = "yes")]
    pub include_self: bool,
    /// Seal with a passphrase instead of keys.
    #[serde(default)]
    pub passphrase: Option<String>,
    /// Round the size up so the exact length stays private.
    #[serde(default = "yes")]
    pub pad: bool,
}

#[derive(Deserialize, Default)]
pub struct ItemRequest {
    #[serde(default)]
    pub content_type: Option<String>,
    #[serde(default)]
    pub body_base64: Option<String>,
    /// Empty: a new Taproot address of this wallet.
    #[serde(default)]
    pub destination: Option<String>,
    #[serde(default)]
    pub metadata_json: Option<String>,
    #[serde(default)]
    pub metaprotocol: Option<String>,
    #[serde(default)]
    pub delegate: Option<String>,
    #[serde(default)]
    pub private: Option<PrivateRequest>,
}

#[derive(Deserialize)]
pub struct InscribeRequest {
    pub items: Vec<ItemRequest>,
    #[serde(default)]
    pub parent: Option<String>,
    #[serde(default)]
    pub reinscribe: Option<String>,
    pub fee_rate: f64,
    #[serde(default)]
    pub postage: Option<u64>,
    /// Coin control for the commit (`txid:vout`).
    #[serde(default)]
    pub inputs: Vec<String>,
}

#[derive(Serialize, Clone)]
pub struct ItemView {
    #[serde(flatten)]
    pub meta: ItemMeta,
    /// Path on `ordcontent://` for the local preview of this draft item.
    pub preview_path: Option<String>,
    pub reveal_fee: u64,
    pub reveal_vsize: u64,
    /// What anyone can see once it is revealed.
    pub public: Vec<String>,
    /// What stays hidden.
    pub hidden: Vec<String>,
    pub curse_risks: Vec<String>,
}

#[derive(Serialize, Clone)]
pub struct Costs {
    pub commit_fee: u64,
    pub reveal_fees: u64,
    /// Boosts that travel with the inscriptions (stay yours when the destination is yours).
    pub postage: u64,
    /// Network fees in total.
    pub fees: u64,
    /// What leaves this wallet: fees, plus postage sent to other wallets.
    pub total_spent: u64,
}

#[derive(Serialize, Clone)]
pub struct BroadcastPrivacy {
    pub tor_on: bool,
    /// The node only reaches peers through a proxy (Tor). `None` when it could not be checked.
    pub node_relays_privately: Option<bool>,
    /// Settings > Ordinals: "Only broadcast inscriptions over Tor".
    pub tor_only: bool,
    pub can_broadcast: bool,
    pub message: String,
}

#[derive(Serialize)]
pub struct DraftView {
    pub id: String,
    /// "prepared" (nothing signed) or "signed".
    pub stage: &'static str,
    pub commit: PsbtView,
    pub reveals: Vec<PsbtView>,
    pub items: Vec<ItemView>,
    pub costs: Costs,
    pub privacy: BroadcastPrivacy,
    pub warnings: Vec<Warning>,
    pub expires_in_secs: u64,
    pub inscription_ids: Vec<String>,
}

#[derive(Serialize, Clone)]
pub struct ChainStatus {
    /// `None`: the node does not know the transaction.
    pub commit_confirmations: Option<i64>,
    pub reveal_confirmations: Vec<Option<i64>>,
    /// Commit outputs still unspent and no reveal waiting: Recover can sweep them back.
    pub recoverable: bool,
}

#[derive(Serialize, Clone)]
pub struct RecordView {
    #[serde(flatten)]
    pub record: Record,
    pub chain: ChainStatus,
    pub total_fees: u64,
}

fn bad(code: &str, m: impl Into<String>) -> AppError {
    AppError::new(code, m)
}

fn records_path(state: &AppState) -> AppResult<std::path::PathBuf> {
    let wallet = state.wallet_name().ok_or_else(AppError::no_wallet)?;
    Ok(inscriptions::records_path(&state.paths.inscriptions_dir, &state.network().to_string(), &wallet))
}

pub fn load_records(state: &AppState) -> AppResult<Vec<Record>> {
    Ok(inscriptions::load(&records_path(state)?))
}

fn save_records(state: &AppState, records: &[Record]) -> AppResult<()> {
    Ok(inscriptions::save(&records_path(state)?, records)?)
}

fn update_record(state: &AppState, path: &std::path::Path, id: &str, f: impl FnOnce(&mut Record)) -> AppResult<Record> {
    let _guard = state.records_lock.lock().unwrap();
    let mut records = inscriptions::load(path);
    let r = records
        .iter_mut()
        .find(|r| r.id == id)
        .ok_or_else(|| bad("not_found", "That inscription record was not found."))?;
    f(r);
    let out = r.clone();
    inscriptions::save(path, &records)?;
    Ok(out)
}

fn check_content_type(ct: &str) -> AppResult<String> {
    let ct = ct.trim();
    if ct.is_empty() || ct.len() > 128 || !ct.chars().all(|c| c.is_ascii_graphic() || c == ' ') || !ct.contains('/') {
        return Err(bad("content_type", "Choose a content type such as text/plain or image/png."));
    }
    Ok(ct.to_string())
}

fn metadata_cbor(json: &str) -> AppResult<Vec<u8>> {
    let v: serde_json::Value =
        serde_json::from_str(json).map_err(|e| bad("metadata", format!("The metadata is not valid JSON: {e}")))?;
    let mut out = Vec::new();
    ciborium::into_writer(&v, &mut out).map_err(|e| bad("metadata", e.to_string()))?;
    Ok(out)
}

/// Where an inscription this wallet holds sits now: (id, outpoint, offset).
fn owned_inscription(state: &AppState, id: &str) -> AppResult<(InscriptionId, bsty_ordinals::bitcoin::OutPoint, u64)> {
    let parsed = InscriptionId::from_str(id).map_err(|e| bad("inscription_id", e.to_string()))?;
    let cards = state.wallet_inscriptions.read().unwrap().clone();
    let card = cards.iter().find(|c| c.id == parsed.to_string()).ok_or_else(|| {
        bad("not_owned", "This wallet does not hold that inscription. Refresh My inscriptions and try again.")
    })?;
    let sp = card.satpoint().ok_or_else(|| bad("lost", "That inscription has no location."))?;
    let outpoint = bsty_ordinals::bitcoin::OutPoint::from_str(&format!("{}:{}", sp.txid, sp.vout))
        .map_err(|_| bad("lost", "Bad location."))?;
    Ok((parsed, outpoint, sp.offset))
}

/// The node relays privately when every clearnet network it can reach goes through a proxy.
pub async fn broadcast_privacy_check(state: &AppState) -> BroadcastPrivacy {
    let s = state.settings();
    let tor_on = s.tor.mode != bsty_tor::TorMode::Off;
    let node_private = match state.node() {
        Ok(n) => n.get_network_info().await.ok().map(|i| i.peers_only_via_proxy()),
        Err(_) => None,
    };
    let tor_only = s.ordinals.broadcast_tor_only;
    let can = !tor_only || node_private == Some(true);
    let message = match (node_private, tor_only) {
        (Some(true), _) => "Your node reaches its peers only through Tor, so the network does not see your IP address when it announces these transactions.".into(),
        (Some(false), true) => "Your node connects to peers directly. \"Only broadcast inscriptions over Tor\" is on, so broadcasting is blocked until the node uses Tor (turn on Tor and use the built-in node, or set -proxy for your own node).".into(),
        (Some(false), false) => "Your node connects to peers directly, so peers can link these transactions to your IP address. Turn on Tor with the built-in node to hide it.".into(),
        (None, _) => "Could not check how your node connects to peers.".into(),
    };
    BroadcastPrivacy { tor_on, node_relays_privately: node_private, tor_only, can_broadcast: can, message }
}

#[tauri::command]
pub async fn ord_broadcast_privacy(state: State<'_, AppState>) -> AppResult<BroadcastPrivacy> {
    Ok(broadcast_privacy_check(&state).await)
}

/// This wallet's messaging key (`gbmsg1...`) to share with people who send you private notes.
#[derive(Serialize)]
pub struct MessagingKeyView {
    pub key: String,
}

#[tauri::command]
pub async fn ord_messaging_key(state: State<'_, AppState>) -> AppResult<MessagingKeyView> {
    let k = flow::messaging_key(&state.wallet_rpc()?).await?;
    Ok(MessagingKeyView { key: sealed::encode_public(&k.public()) })
}

/// Build the commit (funded by GlobalBoost Core, not signed) and reveal previews.
#[tauri::command]
pub async fn ord_inscribe_prepare(state: State<'_, AppState>, req: InscribeRequest) -> AppResult<DraftView> {
    let network = state.network();
    let w = state.wallet_rpc()?;
    let wallet = state.wallet_name().ok_or_else(AppError::no_wallet)?;
    let wi = w.get_wallet_info().await?;
    if !wi.private_keys_enabled && !wi.external_signer {
        return Err(bad(
            "watch_only",
            "This wallet cannot sign by itself (watch-only or multisig). Open a wallet that holds its keys or uses a hardware signer.",
        ));
    }
    if req.items.is_empty() {
        return Err(bad("no_items", "Add something to inscribe."));
    }
    if req.items.len() > 25 {
        return Err(bad("too_many", "Inscribe at most 25 items at a time (the node tests them together)."));
    }
    let postage = req.postage.unwrap_or(DEFAULT_POSTAGE);
    if postage < DUST_LIMIT {
        return Err(bad("postage", format!("Postage must be at least {DUST_LIMIT} boosts.")));
    }
    // Know every inscription on our coins before choosing coins to spend.
    let mut warnings = Vec::new();
    if let Ok(wi) = refresh_wallet_inscriptions(&state).await {
        if let Some(e) = wi.server_error {
            warnings.push(Warning {
                level: "caution",
                message: format!("Could not ask the Ordinals server about your coins ({e}). Only inscriptions this wallet found itself are protected from being spent."),
            });
        }
    }
    let exclude: BTreeSet<_> = inscribed_outpoints(&state);

    let parent =
        req.parent.as_deref().filter(|p| !p.trim().is_empty()).map(|p| owned_inscription(&state, p)).transpose()?;
    let reinscribe =
        req.reinscribe.as_deref().filter(|p| !p.trim().is_empty()).map(|p| owned_inscription(&state, p)).transpose()?;
    let mut own_key: Option<sealed::MessagingKey> = None;

    let mut items = Vec::new();
    let mut metas = Vec::new();
    let mut previews = Vec::new();
    for (n, it) in req.items.iter().enumerate() {
        let label = |m: &str| format!("Item {}: {m}", n + 1);
        let body = match it.body_base64.as_deref().filter(|b| !b.is_empty()) {
            Some(b) => {
                use base64::Engine;
                Some(
                    base64::engine::general_purpose::STANDARD
                        .decode(b)
                        .map_err(|_| bad("content", label("the file could not be read")))?,
                )
            }
            None => None,
        };
        if body.as_ref().is_some_and(|b| b.len() > MAX_CONTENT_BYTES) {
            return Err(bad(
                "too_large",
                label(&format!(
                    "content is larger than {} KB, the most one standard transaction holds",
                    MAX_CONTENT_BYTES / 1000
                )),
            ));
        }
        let delegate = it
            .delegate
            .as_deref()
            .filter(|d| !d.trim().is_empty())
            .map(|d| InscriptionId::from_str(d).map_err(|e| bad("delegate", label(&e.to_string()))))
            .transpose()?;
        if body.is_none() && delegate.is_none() {
            return Err(bad("empty", label("add content or a delegate")));
        }
        let content_type = match &it.content_type {
            Some(ct) if !ct.trim().is_empty() => Some(check_content_type(ct)?),
            _ if body.is_some() => return Err(bad("content_type", label("choose a content type"))),
            _ => None,
        };
        let metadata = it.metadata_json.as_deref().filter(|m| !m.trim().is_empty()).map(metadata_cbor).transpose()?;
        let metaprotocol = it.metaprotocol.as_deref().map(str::trim).filter(|m| !m.is_empty()).map(String::from);
        if metaprotocol.as_ref().is_some_and(|m| m.len() > 64) {
            return Err(bad("metaprotocol", label("the metaprotocol name is too long")));
        }
        let destination = match it.destination.as_deref().map(str::trim).filter(|d| !d.is_empty()) {
            Some(d) => Some(Address::parse(d, network)?.encode()),
            None => None,
        };

        let mut ins = Inscription {
            content_type: content_type.as_ref().map(|c| c.as_bytes().to_vec()),
            metaprotocol: metaprotocol.as_ref().map(|m| m.as_bytes().to_vec()),
            parents: parent.map(|p| vec![p.0]).unwrap_or_default(),
            delegate,
            metadata: metadata.clone(),
            body: body.clone(),
            ..Default::default()
        };
        let mut meta = ItemMeta {
            content_type: content_type.clone(),
            size: body.as_ref().map(|b| b.len() as u64).unwrap_or(0),
            destination: String::new(),
            destination_mine: false,
            private: false,
            inner_content_type: None,
            recipients: 0,
            metaprotocol: metaprotocol.clone(),
            has_metadata: metadata.is_some(),
            parent: parent.map(|p| p.0.to_string()),
            delegate: delegate.map(|d| d.to_string()),
            reinscribes: reinscribe.map(|r| r.0.to_string()),
            inscription_id: None,
        };
        if let Some(p) = &it.private {
            let Some(body) = body.clone() else {
                return Err(bad("private", label("a private note needs content")));
            };
            let lock = match p.passphrase.as_deref().filter(|s| !s.is_empty()) {
                Some(pass) => sealed::Lock::Passphrase(pass.to_string()),
                None => {
                    let mut keys = Vec::new();
                    for r in p.recipients.iter().filter(|r| !r.trim().is_empty()) {
                        keys.push(sealed::decode_public(r).map_err(|e| bad("recipient", label(&e.to_string())))?);
                    }
                    if p.include_self {
                        if own_key.is_none() {
                            own_key = Some(flow::messaging_key(&w).await?);
                        }
                        keys.push(own_key.as_ref().unwrap().public());
                    }
                    if keys.is_empty() {
                        return Err(bad(
                            "recipient",
                            label("add a recipient's messaging key, include yourself, or use a passphrase"),
                        ));
                    }
                    sealed::Lock::Recipients(keys)
                }
            };
            let sealed_body = sealed::seal(
                &sealed::Plain {
                    content_type: content_type.clone().unwrap_or_else(|| "text/plain;charset=utf-8".into()),
                    body: body.clone(),
                    metadata: metadata.clone(),
                },
                &lock,
                p.pad,
            )
            .map_err(|e| bad("private", label(&e.to_string())))?;
            meta.private = true;
            meta.inner_content_type = content_type.clone();
            meta.recipients = sealed::recipient_count(&sealed_body).unwrap_or(0);
            meta.content_type = Some(sealed::CONTENT_TYPE.into());
            meta.size = sealed_body.len() as u64;
            meta.has_metadata = false;
            ins.content_type = Some(sealed::CONTENT_TYPE.as_bytes().to_vec());
            ins.metadata = None;
            ins.body = Some(sealed_body);
        }
        previews.push((
            content_type.clone().unwrap_or_else(|| "application/octet-stream".into()),
            body.unwrap_or_default(),
        ));
        metas.push(meta);
        items.push(ItemPlan { inscription: ins, destination });
    }

    let inputs = req
        .inputs
        .iter()
        .map(|o| {
            bsty_ordinals::bitcoin::OutPoint::from_str(o.trim())
                .map_err(|_| bad("bad_outpoint", format!("{o} is not txid:vout")))
        })
        .collect::<AppResult<Vec<_>>>()?;
    let prepared = flow::prepare(
        &w,
        network,
        PrepareOptions { items, postage, fee_rate: req.fee_rate, parent, inputs, exclude, reinscribe },
    )
    .await?;
    for (meta, dest) in metas.iter_mut().zip(&prepared.destinations) {
        meta.destination = dest.clone();
        meta.destination_mine = w.get_address_info(dest).await.map(|i| i.ismine).unwrap_or(false);
    }
    let draft = Draft {
        id: random_id(),
        wallet,
        created: std::time::Instant::now(),
        prepared,
        signed: None,
        items: metas,
        previews,
    };
    let id = draft.id.clone();
    {
        let mut drafts = state.inscribe_drafts.lock().unwrap();
        drafts.retain(|_, d| !d.expired());
        drafts.insert(id.clone(), draft);
    }
    draft_view(&state, &id, warnings).await
}

fn public_hidden(m: &ItemMeta) -> (Vec<String>, Vec<String>) {
    let mut public = Vec::new();
    let mut hidden = Vec::new();
    if m.private {
        public.push(format!("That a private note exists, and its padded size ({} bytes)", m.size));
        if m.recipients > 0 {
            public.push(format!("That {} messaging key(s) can open it (not whose)", m.recipients));
        } else {
            public.push("That it is sealed with a passphrase".into());
        }
        hidden.push("The content, its real type and its metadata".into());
    } else {
        public.push(format!(
            "The content{}: anyone can view it, forever, and it cannot be deleted.",
            m.content_type.as_deref().map(|c| format!(" ({c})")).unwrap_or_default()
        ));
        if m.has_metadata {
            public.push("The metadata".into());
        }
    }
    if let Some(mp) = &m.metaprotocol {
        public.push(format!("The metaprotocol name \"{mp}\""));
    }
    if let Some(p) = &m.parent {
        public.push(format!("That it is a child of {}", &p[..12.min(p.len())]));
    }
    if let Some(d) = &m.delegate {
        public.push(format!("That it shows the content of {}", &d[..12.min(d.len())]));
    }
    if let Some(r) = &m.reinscribes {
        public.push(format!("That it shares a boost with {}", &r[..12.min(r.len())]));
    }
    public.push(format!(
        "Who receives it: {}{}",
        m.destination,
        if m.destination_mine { " (this wallet)" } else { "" }
    ));
    public.push(
        "Which of your coins paid for it, and your change address: this links your wallet to the inscription.".into(),
    );
    (public, hidden)
}

async fn draft_view(state: &AppState, id: &str, mut warnings: Vec<Warning>) -> AppResult<DraftView> {
    // Gather what we need without holding the lock across awaits.
    let (stage, commit_psbt, reveal_psbts, items, fees, vsizes, risks, signed_ids, ttl, n, commit_fee, commit_addrs) = {
        let drafts = state.inscribe_drafts.lock().unwrap();
        let d =
            drafts.get(id).ok_or_else(|| bad("draft_gone", "This draft expired. Prepare the inscription again."))?;
        let (stage, commit, reveals, ids) = match &d.signed {
            Some(s) => ("signed", s.review_psbts[0].clone(), s.review_psbts[1..].to_vec(), s.inscription_ids.clone()),
            None => ("prepared", d.prepared.commit_psbt.clone(), d.prepared.reveal_previews.clone(), vec![]),
        };
        let b = &d.prepared.batch;
        let commit_addrs: Vec<String> = b
            .items
            .iter()
            .filter_map(|i| Address::from_script(i.commit_script.as_bytes(), d.prepared.network).map(|a| a.encode()))
            .collect();
        (
            stage,
            commit,
            reveals,
            d.items.clone(),
            b.items.iter().map(|i| i.reveal_fee).collect::<Vec<_>>(),
            b.items.iter().map(|i| i.reveal_vsize).collect::<Vec<_>>(),
            b.items
                .iter()
                .map(|i| {
                    curse_risks(&i.inscription, d.items[0].reinscribes.is_some())
                        .into_iter()
                        .map(String::from)
                        .collect::<Vec<_>>()
                })
                .collect::<Vec<_>>(),
            ids,
            inscriptions::DRAFT_TTL.saturating_sub(d.created.elapsed()).as_secs(),
            b.items.len(),
            d.prepared.commit_fee,
            commit_addrs,
        )
    };
    let mut commit = analyze(state, &commit_psbt).await?;
    for o in &mut commit.outputs {
        if let Some(k) = o.address.as_ref().and_then(|a| commit_addrs.iter().position(|c| c == a)) {
            o.label = Some(format!("Commit for inscription {} (only the reveal or this wallet can spend it)", k + 1));
        }
    }
    commit.sending_total = commit
        .outputs
        .iter()
        .filter(|o| !o.mine && o.label.is_none())
        .fold(bsty_chain::Amount::ZERO, |a, o| a + o.amount);
    let mut reveals = Vec::new();
    for (k, p) in reveal_psbts.iter().enumerate() {
        let mut v = analyze(state, p).await?;
        if let Some(i) = v.inputs.get_mut(0) {
            i.label = Some(format!("Commit for inscription {}", k + 1));
        }
        reveals.push(v);
    }
    let postage_total: u64 =
        reveals.iter().map(|r| r.outputs.first().map(|o| o.amount.to_boost() as u64).unwrap_or(0)).sum();
    let postage_away: u64 = items
        .iter()
        .zip(&reveals)
        .filter(|(m, _)| !m.destination_mine)
        .map(|(_, r)| r.outputs.first().map(|o| o.amount.to_boost() as u64).unwrap_or(0))
        .sum();
    let reveal_fees: u64 = fees.iter().sum();
    let fee_total = commit_fee + reveal_fees;
    let item_views = items
        .into_iter()
        .enumerate()
        .map(|(k, mut meta)| {
            if let Some(id) = signed_ids.get(k) {
                meta.inscription_id = Some(id.clone());
            }
            let (public, hidden) = public_hidden(&meta);
            ItemView {
                preview_path: Some(format!("/draft/{id}/{k}")),
                reveal_fee: fees[k],
                reveal_vsize: vsizes[k],
                public,
                hidden,
                curse_risks: risks[k].clone(),
                meta,
            }
        })
        .collect::<Vec<_>>();
    if item_views.iter().any(|i| !i.meta.private) {
        warnings.push(Warning {
            level: "info",
            message: "Inscriptions are permanent and public. Nobody, including you, can edit or delete them later."
                .into(),
        });
    }
    if item_views.iter().any(|i| !i.meta.destination_mine) {
        warnings.push(Warning {
            level: "caution",
            message: "At least one inscription goes to an address outside this wallet. Check it carefully.".into(),
        });
    }
    if n > 1 {
        warnings.push(Warning {
            level: "info",
            message: format!(
                "{n} inscriptions share one commit; each has its own reveal, so every one is numbered normally."
            ),
        });
    }
    Ok(DraftView {
        id: id.to_string(),
        stage,
        commit,
        reveals,
        items: item_views,
        costs: Costs {
            commit_fee,
            reveal_fees,
            postage: postage_total,
            fees: fee_total,
            total_spent: fee_total + postage_away,
        },
        privacy: broadcast_privacy_check(state).await,
        warnings,
        expires_in_secs: if stage == "signed" { 0 } else { ttl },
        inscription_ids: signed_ids,
    })
}

#[tauri::command]
pub async fn ord_inscribe_draft(state: State<'_, AppState>, id: String) -> AppResult<DraftView> {
    draft_view(&state, &id, vec![]).await
}

/// Sign the commit with GlobalBoost Core (asks to unlock the wallet when needed), then the
/// reveals. Writes a record so a scheduled broadcast survives a restart.
#[tauri::command]
pub async fn ord_inscribe_sign(state: State<'_, AppState>, id: String) -> AppResult<DraftView> {
    let w = state.wallet_rpc()?;
    let wallet = state.wallet_name().ok_or_else(AppError::no_wallet)?;
    let mut draft = state
        .inscribe_drafts
        .lock()
        .unwrap()
        .remove(&id)
        .ok_or_else(|| bad("draft_gone", "This draft expired. Prepare the inscription again."))?;
    if draft.wallet != wallet {
        state.inscribe_drafts.lock().unwrap().insert(id.clone(), draft);
        return Err(bad("wrong_wallet", "This draft belongs to another wallet. Open that wallet first."));
    }
    if draft.signed.is_some() {
        state.inscribe_drafts.lock().unwrap().insert(id.clone(), draft);
        return draft_view(&state, &id, vec![]).await;
    }
    if draft.expired() {
        return Err(bad("draft_gone", "This draft expired and its keys were wiped. Prepare the inscription again."));
    }
    let result = flow::sign(&w, &mut draft.prepared).await;
    match result {
        Ok(signed) => {
            for (m, i) in draft.items.iter_mut().zip(&signed.inscription_ids) {
                m.inscription_id = Some(i.clone());
            }
            let record = Record {
                id: id.clone(),
                wallet: wallet.clone(),
                network: state.network().to_string(),
                created_at: now(),
                status: RecordStatus::Signed,
                broadcast_at: None,
                sent_at: None,
                error: None,
                items: draft.items.clone(),
                signed: signed.clone(),
            };
            draft.signed = Some(signed);
            {
                let _g = state.records_lock.lock().unwrap();
                let mut records = load_records(&state)?;
                records.retain(|r| r.id != id);
                records.push(record);
                save_records(&state, &records)?;
            }
            state.inscribe_drafts.lock().unwrap().insert(id.clone(), draft);
            draft_view(&state, &id, vec![]).await
        }
        Err(e) => {
            // A locked wallet fails before any session key is used, so the draft is kept
            // and Sign can be retried after unlocking. If a key was already used, retrying
            // reports that the draft must be prepared again; nothing was broadcast.
            state.inscribe_drafts.lock().unwrap().insert(id.clone(), draft);
            Err(e.into())
        }
    }
}

/// Forget an unsigned draft (its keys are wiped) or an unsent signed record.
#[tauri::command]
pub async fn ord_inscribe_discard(state: State<'_, AppState>, id: String) -> AppResult<()> {
    state.inscribe_drafts.lock().unwrap().remove(&id);
    if let Some(r) = load_records(&state)?.into_iter().find(|r| r.id == id) {
        if matches!(r.status, RecordStatus::Broadcast | RecordStatus::Recovered) {
            return Err(bad("already_sent", "This inscription was already broadcast; it can no longer be discarded."));
        }
        if let Ok(w) = state.wallet_rpc() {
            if w.get_transaction(&r.signed.commit_txid).await.is_ok() {
                return Err(bad(
                    "commit_out",
                    "The commit is already on the network. Use Recover to get its funds back instead.",
                ));
            }
        }
    }
    let _g = state.records_lock.lock().unwrap();
    let mut records = load_records(&state)?;
    records.retain(|r| r.id != id);
    save_records(&state, &records)?;
    Ok(())
}

/// Test, then broadcast commit and reveals; protect the new inscriptions.
async fn do_broadcast<R: Runtime>(app: &AppHandle<R>, wallet: &str, network: &str, id: &str) -> AppResult<Record> {
    let state = app.state::<AppState>();
    let path = inscriptions::records_path(&state.paths.inscriptions_dir, network, wallet);
    let record = inscriptions::load(&path)
        .into_iter()
        .find(|r| r.id == id)
        .ok_or_else(|| bad("not_found", "That inscription record was not found."))?;
    if record.status == RecordStatus::Broadcast {
        return Ok(record);
    }
    let privacy = broadcast_privacy_check(&state).await;
    if !privacy.can_broadcast {
        return Err(bad("tor_only", privacy.message));
    }
    let node = state.node()?;
    let result = async {
        flow::test(&node, &record.signed).await?;
        flow::broadcast(&node, &record.signed).await
    }
    .await;
    match result {
        Ok(_) => {
            let r = update_record(&state, &path, id, |r| {
                r.status = RecordStatus::Broadcast;
                r.sent_at = Some(now());
                r.error = None;
            })?;
            state.inscribe_drafts.lock().unwrap().remove(id);
            protect_new(&state, &node.for_wallet(wallet), &r).await;
            Ok(r)
        }
        Err(e) => {
            let msg = AppError::from(e).message;
            let _ = update_record(&state, &path, id, |r| {
                r.status = RecordStatus::Failed;
                r.error = Some(msg.clone());
            });
            Err(bad("broadcast_failed", msg))
        }
    }
}

/// Freeze the outputs that now hold the new inscriptions (and the moved parent).
async fn protect_new(state: &AppState, w: &bsty_rpc::RpcClient, r: &Record) {
    if !state.settings().ordinals.protect_inscriptions {
        return;
    }
    let mut lock = Vec::new();
    for (m, txid) in r.items.iter().zip(&r.signed.reveal_txids) {
        if m.destination_mine {
            lock.push(bsty_rpc::OutPoint { txid: txid.clone(), vout: 0 });
        }
    }
    if let Some(p) = &r.signed.parent_location {
        let mut it = p.split(':');
        if let (Some(t), Some(v)) = (it.next(), it.next().and_then(|v| v.parse().ok())) {
            lock.push(bsty_rpc::OutPoint { txid: t.into(), vout: v });
        }
    }
    if !lock.is_empty() && w.lock_unspent(false, &lock, true).await.is_ok() {
        let mut labels = state.labels.lock().unwrap();
        for o in &lock {
            let _ = labels.set_spendable(&format!("{}:{}", o.txid, o.vout), false);
        }
        let _ = labels.save();
    }
}

fn spawn_scheduled<R: Runtime>(app: AppHandle<R>, wallet: String, network: String, id: String, at: u64) {
    {
        let state = app.state::<AppState>();
        let mut jobs = state.inscribe_jobs.lock().unwrap();
        if !jobs.insert(id.clone()) {
            return;
        }
    }
    tauri::async_runtime::spawn(async move {
        loop {
            let t = now();
            if t >= at {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_secs((at - t).min(20))).await;
            // Stop if it was cancelled or sent by hand meanwhile.
            let state = app.state::<AppState>();
            let path = inscriptions::records_path(&state.paths.inscriptions_dir, &network, &wallet);
            if !inscriptions::load(&path).iter().any(|r| r.id == id && r.status == RecordStatus::Scheduled) {
                state.inscribe_jobs.lock().unwrap().remove(&id);
                return;
            }
        }
        let result = do_broadcast(&app, &wallet, &network, &id).await;
        let state = app.state::<AppState>();
        state.inscribe_jobs.lock().unwrap().remove(&id);
        let _ = app.emit(
            "inscribe-record",
            serde_json::json!({ "id": id, "ok": result.is_ok(), "error": result.err().map(|e| e.message) }),
        );
    });
}

/// Re-arm scheduled broadcasts for the open wallet (after a restart).
pub fn resume_scheduled<R: Runtime>(app: &AppHandle<R>) {
    let state = app.state::<AppState>();
    let (Some(wallet), network) = (state.wallet_name(), state.network().to_string()) else { return };
    let path = inscriptions::records_path(&state.paths.inscriptions_dir, &network, &wallet);
    for r in inscriptions::load(&path) {
        if r.status == RecordStatus::Scheduled {
            spawn_scheduled(app.clone(), wallet.clone(), network.clone(), r.id, r.broadcast_at.unwrap_or(0));
        }
    }
}

/// Broadcast now (`delay_minutes` empty or 0) or later. A later broadcast happens while
/// the app is open; a little random extra delay (up to 10%) makes the time less exact.
#[tauri::command]
pub async fn ord_inscribe_broadcast<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    id: String,
    delay_minutes: Option<u32>,
) -> AppResult<RecordView> {
    let wallet = state.wallet_name().ok_or_else(AppError::no_wallet)?;
    let network = state.network().to_string();
    let path = records_path(&state)?;
    match delay_minutes.filter(|m| *m > 0) {
        Some(m) => {
            if m > 7 * 24 * 60 {
                return Err(bad("delay", "Choose a delay of at most 7 days."));
            }
            let privacy = broadcast_privacy_check(&state).await;
            if !privacy.can_broadcast {
                return Err(bad("tor_only", privacy.message));
            }
            use bsty_ordinals::bitcoin::secp256k1::rand::Rng;
            let jitter = bsty_ordinals::bitcoin::secp256k1::rand::thread_rng().gen_range(0..=(m as u64 * 6));
            let at = now() + m as u64 * 60 + jitter;
            let r = update_record(&state, &path, &id, |r| {
                r.status = RecordStatus::Scheduled;
                r.broadcast_at = Some(at);
                r.error = None;
            })?;
            spawn_scheduled(app.clone(), wallet, network, id, at);
            record_view(&state, r).await
        }
        None => {
            let r = do_broadcast(&app, &wallet, &network, &id).await?;
            let _ = refresh_wallet_inscriptions(&state).await;
            record_view(&state, r).await
        }
    }
}

/// Cancel a scheduled broadcast; the record stays signed and can be sent later.
#[tauri::command]
pub async fn ord_inscribe_cancel(state: State<'_, AppState>, id: String) -> AppResult<RecordView> {
    let path = records_path(&state)?;
    let r = update_record(&state, &path, &id, |r| {
        if r.status == RecordStatus::Scheduled {
            r.status = RecordStatus::Signed;
            r.broadcast_at = None;
        }
    })?;
    record_view(&state, r).await
}

async fn chain_status(state: &AppState, r: &Record) -> ChainStatus {
    let Ok(node) = state.node() else {
        return ChainStatus { commit_confirmations: None, reveal_confirmations: vec![], recoverable: false };
    };
    let confirmations = |v: &serde_json::Value| v.get("confirmations").and_then(|c| c.as_i64()).or(Some(0));
    let commit_confirmations = match state.wallet_rpc() {
        Ok(w) => w.get_transaction(&r.signed.commit_txid).await.ok().and_then(|v| confirmations(&v)),
        Err(_) => None,
    };
    let mut reveal_confirmations = Vec::new();
    for t in &r.signed.reveal_txids {
        let c = match node.get_tx_out(t, 0, true).await.ok().flatten() {
            Some(v) => confirmations(&v),
            None => match node.get_mempool_entry(t).await {
                Ok(_) => Some(0),
                Err(_) => match state.wallet_rpc() {
                    Ok(w) => w.get_transaction(t).await.ok().and_then(|v| confirmations(&v)),
                    Err(_) => None,
                },
            },
        };
        reveal_confirmations.push(c);
    }
    let mut unspent_commit = false;
    for rec in &r.signed.recovery {
        if let Some((t, v)) = rec.outpoint.split_once(':') {
            if node.get_tx_out(t, v.parse().unwrap_or(0), true).await.ok().flatten().is_some() {
                unspent_commit = true;
            }
        }
    }
    let reveal_waiting = reveal_confirmations.iter().any(|c| c.is_some());
    ChainStatus {
        commit_confirmations,
        reveal_confirmations,
        recoverable: commit_confirmations.is_some() && unspent_commit && !reveal_waiting,
    }
}

async fn record_view(state: &AppState, record: Record) -> AppResult<RecordView> {
    let chain = chain_status(state, &record).await;
    let total_fees = record.signed.commit_fee + record.signed.reveal_fees.iter().sum::<u64>();
    Ok(RecordView { record, chain, total_fees })
}

/// Inscriptions this wallet created, newest first, with their status on the chain.
#[tauri::command]
pub async fn ord_inscribe_records<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
) -> AppResult<Vec<RecordView>> {
    resume_scheduled(&app);
    let mut records = load_records(&state)?;
    records.sort_by_key(|r| std::cmp::Reverse(r.created_at));
    let mut out = Vec::new();
    for r in records {
        out.push(record_view(&state, r).await?);
    }
    Ok(out)
}

/// A PSBT that sweeps unrevealed commit outputs back to this wallet, for the normal
/// review screen. GlobalBoost Core signs it alone (Taproot key path).
#[tauri::command]
pub async fn ord_inscribe_recover(state: State<'_, AppState>, id: String, fee_rate: f64) -> AppResult<PsbtView> {
    let record = load_records(&state)?
        .into_iter()
        .find(|r| r.id == id)
        .ok_or_else(|| bad("not_found", "That inscription record was not found."))?;
    if let Ok(node) = state.node() {
        for t in &record.signed.reveal_txids {
            if node.get_mempool_entry(t).await.is_ok() {
                return Err(bad(
                    "reveal_waiting",
                    "A reveal is waiting in the mempool. Wait for it to confirm instead of recovering.",
                ));
            }
        }
    }
    let psbt =
        flow::recovery_psbt_for(&state.wallet_rpc()?, state.network(), &record.signed.recovery, fee_rate).await?;
    let mut v = analyze(&state, &psbt).await?;
    for i in &mut v.inputs {
        i.label = Some("Unrevealed inscription commit (signed by your wallet's key)".into());
    }
    v.warnings.push(Warning {
        level: "info",
        message:
            "This sends the funds locked for the inscription back to your wallet. The inscription will not be created."
                .into(),
    });
    Ok(v)
}

/// Records as JSON (no keys inside), for backup or another computer.
#[tauri::command]
pub async fn ord_inscribe_export(state: State<'_, AppState>) -> AppResult<String> {
    let file = inscriptions::RecordFile { version: 1, records: load_records(&state)? };
    serde_json::to_string_pretty(&file).map_err(|e| bad("export", e.to_string()))
}

#[tauri::command]
pub async fn ord_inscribe_import(state: State<'_, AppState>, text: String) -> AppResult<usize> {
    let file: inscriptions::RecordFile = serde_json::from_str(&text)
        .map_err(|_| bad("import", "That is not an inscription records file from this wallet."))?;
    let wallet = state.wallet_name().ok_or_else(AppError::no_wallet)?;
    let _g = state.records_lock.lock().unwrap();
    let mut records = load_records(&state)?;
    let added = inscriptions::merge(&mut records, file.records, &state.network().to_string(), &wallet);
    save_records(&state, &records)?;
    Ok(added)
}

/// A private note opened on this computer. The content is served to the sealed viewer
/// from memory at `ordcontent://localhost/unsealed/<token>` and never written to disk.
#[derive(Serialize)]
pub struct Unsealed {
    pub content_type: String,
    pub kind: &'static str,
    pub path: String,
    pub size: u64,
    pub text: Option<String>,
    pub metadata: Option<serde_json::Value>,
}

#[tauri::command]
pub async fn ord_unseal(state: State<'_, AppState>, id: String, passphrase: Option<String>) -> AppResult<Unsealed> {
    let id = InscriptionId::from_str(&id).map_err(|e| bad("inscription_id", e.to_string()))?.to_string();
    let local = load_records(&state).ok().and_then(|r| inscriptions::local_content(&r, &id));
    let body = match local {
        Some((_, b)) => b,
        None => {
            let c = ord_client(&state)?.content(&id).await?;
            if c.truncated {
                return Err(bad("too_large", "This note is too large to open."));
            }
            c.bytes
        }
    };
    if !sealed::is_sealed(&body) {
        return Err(bad("not_sealed", "This inscription is not a private note."));
    }
    let plain = match passphrase.as_deref().filter(|p| !p.is_empty()) {
        Some(p) => sealed::open(&body, &sealed::Unlock::Passphrase(p)),
        None => {
            let key = flow::messaging_key(&state.wallet_rpc()?).await?;
            sealed::open(&body, &sealed::Unlock::Key(&key))
        }
    }
    .map_err(|e| bad("unseal", e.to_string()))?;
    let kind = kind_for(Some(&plain.content_type));
    let text = matches!(kind, "text" | "json")
        .then(|| String::from_utf8_lossy(&plain.body[..plain.body.len().min(200_000)]).into_owned());
    let metadata = plain.metadata.as_deref().and_then(|m| ciborium::from_reader::<serde_json::Value, _>(m).ok());
    let token = random_id();
    {
        let mut u = state.unsealed.lock().unwrap();
        if u.len() >= 16 {
            u.clear();
        }
        u.insert(token.clone(), (plain.content_type.clone(), plain.body.clone()));
    }
    Ok(Unsealed {
        content_type: plain.content_type.clone(),
        kind,
        path: format!("/unsealed/{token}"),
        size: plain.body.len() as u64,
        text,
        metadata,
    })
}

/// Close opened private notes (drops them from memory).
#[tauri::command]
pub async fn ord_unseal_close(state: State<'_, AppState>) -> AppResult<()> {
    state.unsealed.lock().unwrap().clear();
    Ok(())
}
