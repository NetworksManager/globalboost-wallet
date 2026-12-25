//! Building, inspecting, signing and broadcasting transactions. Everything goes
//! through PSBTs (BIP-174) so the same review screen serves single-sig, multisig,
//! hardware wallets and files from other wallets.

use crate::commands::wallet::parse_outpoint;
use crate::error::{AppError, AppResult};
use crate::labels::LabelType;
use crate::state::AppState;
use bsty_chain::{Address, Amount};
use bsty_ordinals::satflow::{self, Destination, InscribedSat};
use bsty_rpc::{FundOptions, OutPoint, Recipient};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use tauri::State;

pub const DUST: i64 = 546;

#[derive(Serialize, Clone)]
pub struct InputView {
    pub outpoint: String,
    pub amount: Option<Amount>,
    pub address: Option<String>,
    pub mine: bool,
    pub signed: bool,
    pub label: Option<String>,
    pub inscriptions: Vec<String>,
}

#[derive(Serialize, Clone)]
pub struct OutputView {
    pub index: usize,
    pub address: Option<String>,
    pub script_type: String,
    pub amount: Amount,
    pub mine: bool,
    pub change: bool,
    pub label: Option<String>,
}

#[derive(Serialize, Clone)]
pub struct InscriptionFlow {
    pub inscription_id: String,
    pub from_input: usize,
    /// "output" or "fee"
    pub to: String,
    pub output_index: Option<usize>,
    pub to_own_wallet: bool,
}

/// An inscription this transaction creates (an envelope in a script-path spend, signed or
/// still waiting in `tap_scripts`) and the output it lands in.
#[derive(Serialize, Clone)]
pub struct NewInscription {
    pub input: usize,
    pub content_type: Option<String>,
    pub size: u64,
    /// Encrypted (private note).
    pub sealed: bool,
    pub parents: Vec<String>,
    pub delegate: Option<String>,
    /// "output", "fee" or "unknown" (an input value is missing).
    pub to: String,
    pub output_index: Option<usize>,
    pub to_own_wallet: bool,
    /// True once the input is signed: the content is in the witness.
    pub revealed: bool,
}

#[derive(Serialize, Clone)]
pub struct Warning {
    /// "danger", "caution" or "info"
    pub level: &'static str,
    pub message: String,
}

#[derive(Serialize)]
pub struct PsbtView {
    pub psbt: String,
    pub txid: String,
    pub inputs: Vec<InputView>,
    pub outputs: Vec<OutputView>,
    pub fee: Option<Amount>,
    pub vsize: Option<u64>,
    pub fee_rate: Option<f64>,
    pub complete: bool,
    pub next: String,
    pub signed_inputs: usize,
    pub replaceable: bool,
    pub locktime: u64,
    pub inscription_flows: Vec<InscriptionFlow>,
    pub new_inscriptions: Vec<NewInscription>,
    pub warnings: Vec<Warning>,
    pub sending_total: Amount,
    /// The receiver offered PayJoin for this payment (from its payment link).
    pub payjoin: Option<PayjoinView>,
    /// A marketplace sale waiting for this side: "sell" or "buy" (see `market.rs`).
    pub market: Option<&'static str>,
}

#[derive(Serialize, Clone, Debug)]
pub struct PayjoinView {
    /// The receiver's PayJoin server (host only).
    pub host: String,
    pub onion: bool,
    /// The payment output that PayJoin may raise.
    pub address: String,
}

/// Envelopes in a PSBT and where ord would put each new inscription.
fn new_inscriptions(psbt: &str, inputs: &[InputView], outputs: &[OutputView]) -> Vec<NewInscription> {
    use bsty_ordinals::envelope::{parse_leaf, tapscript};
    let Ok(p) = bsty_ordinals::inscribe::psbt_from_base64(psbt) else { return vec![] };
    let out_values: Vec<u64> = outputs.iter().map(|o| o.amount.to_boost() as u64).collect();
    let total_out: u64 = out_values.iter().sum();
    let mut found = Vec::new();
    for (i, inp) in p.inputs.iter().enumerate() {
        let (list, revealed) = match inp.final_script_witness.as_ref().and_then(tapscript) {
            Some(script) => (parse_leaf(script), true),
            None => (inp.tap_scripts.values().flat_map(|(script, _)| parse_leaf(script)).collect(), false),
        };
        // Boosts before this input, when every earlier input's value is known.
        let start: Option<u64> =
            inputs[..i.min(inputs.len())].iter().try_fold(0u64, |a, x| Some(a + x.amount?.to_boost() as u64));
        for ins in list {
            let abs = ins.pointer.filter(|p| *p < total_out).or(start);
            let (to, output_index) = match abs {
                None => ("unknown", None),
                Some(abs) => {
                    match satflow::destination(&[abs + 1], &out_values, InscribedSat { input_index: 0, offset: abs }) {
                        Ok(Destination::Output { index, .. }) => ("output", Some(index)),
                        _ => ("fee", None),
                    }
                }
            };
            let ct = ins.content_type_str().map(String::from);
            found.push(NewInscription {
                input: i,
                sealed: ct.as_deref() == Some(bsty_ordinals::sealed::CONTENT_TYPE),
                content_type: ct,
                size: ins.body.as_ref().map(|b| b.len() as u64).unwrap_or(0),
                parents: ins.parents.iter().map(|p| p.to_string()).collect(),
                delegate: ins.delegate.map(|d| d.to_string()),
                to: to.into(),
                output_index,
                to_own_wallet: output_index.is_some_and(|k| outputs[k].mine),
                revealed,
            });
        }
    }
    found
}

/// Decode and explain a PSBT: who pays whom, fees, signatures, and where every
/// known inscription ends up.
pub async fn analyze(state: &AppState, psbt: &str) -> AppResult<PsbtView> {
    let psbt = psbt.trim();
    let node = state.node()?;
    let wallet = state.wallet_rpc().ok();
    let (decoded, raw) = node.decode_psbt(psbt).await?;
    let analysis = node.analyze_psbt(psbt).await.ok();

    // Inscriptions on our outputs, by outpoint.
    let mut inscribed: HashMap<String, Vec<(String, u64)>> = HashMap::new();
    for c in state.wallet_inscriptions.read().unwrap().iter() {
        if let Some(sp) = c.satpoint() {
            inscribed.entry(format!("{}:{}", sp.txid, sp.vout)).or_default().push((c.id.clone(), sp.offset));
        }
    }

    let mut mine_cache: HashMap<String, (bool, bool)> = HashMap::new();
    async fn ownership(
        w: &Option<bsty_rpc::RpcClient>,
        addr: &str,
        cache: &mut HashMap<String, (bool, bool)>,
    ) -> (bool, bool) {
        if let Some(v) = cache.get(addr) {
            return *v;
        }
        let v = match w {
            Some(w) => w
                .get_address_info(addr)
                .await
                .map(|i| (i.ismine || i.iswatchonly, i.ischange))
                .unwrap_or((false, false)),
            None => (false, false),
        };
        cache.insert(addr.to_string(), v);
        v
    }

    let mut inputs = Vec::new();
    let mut flows_in: Vec<(String, InscribedSat)> = Vec::new();
    for (i, vin) in decoded.tx.vin.iter().enumerate() {
        let outpoint = format!("{}:{}", vin.txid.clone().unwrap_or_default(), vin.vout.unwrap_or(0));
        let utxo_spk = decoded.inputs.get(i).and_then(|inp| {
            inp.witness_utxo.as_ref().map(|w| w.script_pub_key.clone()).or_else(|| {
                let prev = inp.non_witness_utxo.as_ref()?;
                prev.vout.get(vin.vout? as usize).map(|o| o.script_pub_key.clone())
            })
        });
        let address = utxo_spk.and_then(|s| s.address);
        let mine = match &address {
            Some(a) => ownership(&wallet, a, &mut mine_cache).await.0,
            None => false,
        };
        let ids = inscribed.get(&outpoint).cloned().unwrap_or_default();
        for (id, offset) in &ids {
            flows_in.push((id.clone(), InscribedSat { input_index: i, offset: *offset }));
        }
        inputs.push(InputView {
            label: state.labels.lock().unwrap().label(LabelType::Output, &outpoint),
            amount: decoded.input_value(i),
            signed: decoded.is_input_signed(i),
            address,
            mine,
            inscriptions: ids.into_iter().map(|(id, _)| id).collect(),
            outpoint,
        });
    }

    let mut outputs = Vec::new();
    let mut sending_total = Amount::ZERO;
    for (index, o) in decoded.tx.vout.iter().enumerate() {
        let address = o.script_pub_key.address.clone();
        let (mine, change) = match &address {
            Some(a) => ownership(&wallet, a, &mut mine_cache).await,
            None => (false, false),
        };
        if !mine {
            sending_total = sending_total + o.value;
        }
        let label = address.as_ref().and_then(|a| state.labels.lock().unwrap().label(LabelType::Addr, a));
        outputs.push(OutputView {
            index,
            address,
            script_type: o.script_pub_key.kind.clone(),
            amount: o.value,
            mine,
            change,
            label,
        });
    }

    // Inscription flow (ord's FIFO rule).
    let mut flows = Vec::new();
    let in_values: Option<Vec<u64>> = inputs.iter().map(|i| i.amount.map(|a| a.to_boost() as u64)).collect();
    let out_values: Vec<u64> = outputs.iter().map(|o| o.amount.to_boost() as u64).collect();
    let mut warnings = Vec::new();
    if let Some(in_values) = &in_values {
        for (id, boost) in flows_in {
            if let Ok(dest) = satflow::destination(in_values, &out_values, boost) {
                let (to, output_index, own) = match dest {
                    Destination::Output { index, .. } => ("output", Some(index), outputs[index].mine),
                    Destination::Fee => ("fee", None, false),
                };
                let short = &id[..8.min(id.len())];
                match dest {
                    Destination::Fee => warnings.push(Warning {
                        level: "danger",
                        message: format!(
                            "Inscription {short}... would be paid to the miner as fee and lost. Do not sign this."
                        ),
                    }),
                    Destination::Output { index, .. } if !own => warnings.push(Warning {
                        level: "caution",
                        message: format!(
                            "Inscription {short}... will be sent to output #{index} ({}).",
                            outputs[index].address.clone().unwrap_or_default()
                        ),
                    }),
                    _ => {}
                }
                flows.push(InscriptionFlow {
                    inscription_id: id,
                    from_input: boost.input_index,
                    to: to.into(),
                    output_index,
                    to_own_wallet: own,
                });
            }
        }
    } else if inputs.iter().any(|i| !i.inscriptions.is_empty()) {
        warnings.push(Warning {
            level: "caution",
            message: "Input values are missing, so inscription movement cannot be checked.".into(),
        });
    }

    let created = new_inscriptions(psbt, &inputs, &outputs);
    for n in &created {
        let what = n.content_type.clone().unwrap_or_else(|| "delegate".into());
        match (n.to.as_str(), n.output_index) {
            ("fee", _) => warnings.push(Warning {
                level: "danger",
                message: format!("The new inscription ({what}) would be paid to the miner as fee. Do not sign this."),
            }),
            ("output", Some(k)) if !n.to_own_wallet => warnings.push(Warning {
                level: "caution",
                message: format!(
                    "This creates an inscription ({what}) and sends it to output #{k} ({}).",
                    outputs[k].address.clone().unwrap_or_default()
                ),
            }),
            ("unknown", _) => warnings.push(Warning {
                level: "caution",
                message:
                    "This creates an inscription, but an input value is missing, so where it lands cannot be checked."
                        .into(),
            }),
            _ => {}
        }
    }

    let fee = decoded.fee.or(analysis.as_ref().and_then(|a| a.fee));
    let vsize = analysis.as_ref().and_then(|a| a.estimated_vsize).or(Some(decoded.tx.vsize).filter(|v| *v > 0));
    let fee_rate = match (fee, vsize) {
        (Some(f), Some(v)) if v > 0 => Some(f.to_boost() as f64 / v as f64),
        _ => None,
    };
    if let Some(r) = fee_rate {
        if r > 200.0 {
            warnings.push(Warning {
                level: "caution",
                message: format!("The fee rate is very high ({r:.1} boost/vB). Check the fee before signing."),
            });
        } else if r < 1.0 {
            warnings.push(Warning {
                level: "caution",
                message: "The fee rate is below 1 boost/vB; nodes may not relay this transaction.".into(),
            });
        }
    }
    if let (Some(f), true) = (fee, sending_total.to_boost() > 0) {
        if f.to_boost() * 10 > sending_total.to_boost() && f.to_boost() > 10_000 {
            warnings.push(Warning {
                level: "caution",
                message: "The fee is more than 10% of the amount being sent.".into(),
            });
        }
    }
    for o in &outputs {
        if o.amount.to_boost() < DUST && o.script_type != "nulldata" {
            warnings.push(Warning {
                level: "danger",
                message: format!("Output #{} is below the dust limit and will not relay.", o.index),
            });
        }
        if o.script_type == "nulldata" {
            warnings
                .push(Warning { level: "info", message: format!("Output #{} is a data (OP_RETURN) output.", o.index) });
        }
    }
    if outputs.iter().all(|o| o.mine) && !outputs.is_empty() {
        warnings.push(Warning {
            level: "info",
            message: "Every output goes back to this wallet (consolidation or self-transfer).".into(),
        });
    }

    let signed_inputs = inputs.iter().filter(|i| i.signed).count();
    let next = analysis.as_ref().map(|a| a.next.clone()).unwrap_or_default();
    Ok(PsbtView {
        psbt: psbt.to_string(),
        txid: decoded.tx.txid.clone(),
        complete: next == "extractor" || (signed_inputs == inputs.len() && !inputs.is_empty() && next.is_empty()),
        next,
        signed_inputs,
        replaceable: decoded.tx.vin.iter().any(|i| i.sequence < 0xffff_fffe),
        locktime: decoded.tx.locktime,
        inputs,
        outputs,
        fee,
        vsize,
        fee_rate,
        inscription_flows: flows,
        new_inscriptions: created,
        warnings,
        sending_total,
        payjoin: payjoin_view(state, &decoded.tx.txid),
        market: crate::commands::market::market_side(&raw),
    })
}

fn payjoin_view(state: &AppState, txid: &str) -> Option<PayjoinView> {
    let t = state.payjoin.lock().unwrap().get(txid).cloned()?;
    let host = url::Url::parse(&t.endpoint).ok()?.host_str()?.to_string();
    Some(PayjoinView { onion: host.ends_with(".onion"), host, address: t.address })
}

#[tauri::command]
pub async fn analyze_psbt(state: State<'_, AppState>, psbt: String) -> AppResult<PsbtView> {
    // Marketplaces show a whole command to copy; its PSBT is what matters here.
    let psbt = crate::commands::market::parse_pasted(&psbt)?.psbt;
    analyze(&state, &psbt).await
}

/// Accept base64, hex, or the "base64:" form produced when reading a binary file.
pub(crate) fn normalize_psbt_text(s: &str) -> AppResult<String> {
    use base64::Engine;
    let t: String = s.trim().chars().filter(|c| !c.is_whitespace()).collect();
    let t = t.strip_prefix("base64:").unwrap_or(&t).to_string();
    if t.starts_with("70736274ff") {
        let bytes: Option<Vec<u8>> =
            (0..t.len()).step_by(2).map(|i| u8::from_str_radix(t.get(i..i + 2)?, 16).ok()).collect();
        let bytes = bytes.ok_or_else(|| AppError::new("bad_psbt", "That is not a valid PSBT."))?;
        return Ok(base64::engine::general_purpose::STANDARD.encode(bytes));
    }
    if !t.starts_with("cHNidP8") {
        return Err(AppError::new("bad_psbt", "That is not a PSBT. A PSBT in text form starts with cHNidP8."));
    }
    Ok(t)
}

#[derive(Serialize)]
pub struct FeeEstimates {
    /// boost/vB
    pub fast: f64,
    pub normal: f64,
    pub slow: f64,
    pub source: String,
}

#[tauri::command]
pub async fn estimate_fees(state: State<'_, AppState>) -> AppResult<FeeEstimates> {
    let node = state.node()?;
    let (f, n, s) =
        (node.estimate_smart_fee(2).await, node.estimate_smart_fee(6).await, node.estimate_smart_fee(24).await);
    let pick = |r: &Result<bsty_rpc::types::FeeEstimate, _>| r.as_ref().ok().and_then(|e| e.sat_per_vbyte());
    if let (Some(fast), Some(normal), Some(slow)) = (pick(&f), pick(&n), pick(&s)) {
        return Ok(FeeEstimates {
            fast: fast.max(1.0),
            normal: normal.max(1.0),
            slow: slow.max(1.0),
            source: "Your node".into(),
        });
    }
    // Small chains often have too little fee data; fall back to the minimum relay fee.
    Ok(FeeEstimates {
        fast: 2.0,
        normal: 1.0,
        slow: 1.0,
        source: "Minimum relay fee (the node has no fee estimate yet)".into(),
    })
}

#[derive(Deserialize)]
pub struct RecipientRequest {
    pub address: String,
    pub amount_boosts: i64,
    #[serde(default)]
    pub subtract_fee: bool,
    #[serde(default)]
    pub label: Option<String>,
}

#[derive(Deserialize)]
pub struct SendRequest {
    pub recipients: Vec<RecipientRequest>,
    /// Coin control: these outpoints and no others. Empty = automatic selection.
    #[serde(default)]
    pub inputs: Vec<String>,
    pub fee_rate: Option<f64>,
    pub conf_target: Option<u32>,
    #[serde(default)]
    pub allow_inscribed_inputs: bool,
    #[serde(default = "yes")]
    pub replaceable: bool,
    /// The receiver's PayJoin endpoint from its payment link (`pj=`), for `recipient`.
    #[serde(default)]
    pub payjoin: Option<PayjoinRequest>,
}

#[derive(Deserialize, Debug, Clone)]
pub struct PayjoinRequest {
    pub endpoint: String,
    #[serde(default)]
    pub recipient: usize,
}

fn yes() -> bool {
    true
}

#[tauri::command]
pub async fn create_psbt(state: State<'_, AppState>, req: SendRequest) -> AppResult<PsbtView> {
    let network = state.network();
    let w = state.wallet_rpc()?;
    if req.recipients.is_empty() {
        return Err(AppError::new("no_recipient", "Add at least one recipient."));
    }
    let mut recipients = Vec::new();
    let mut subtract = Vec::new();
    for (i, r) in req.recipients.iter().enumerate() {
        if bsty_chain::silent::looks_like_silent_payment(&r.address) {
            return Err(AppError::new(
                "silent_payment",
                format!("Recipient {}: {}", i + 1, bsty_chain::silent::UNSUPPORTED),
            ));
        }
        let addr = Address::parse(&r.address, network)?;
        if r.amount_boosts < DUST {
            return Err(AppError::new(
                "dust",
                format!("Recipient {} must receive at least {DUST} boosts (0.00000546 BSTY).", i + 1),
            ));
        }
        if r.subtract_fee {
            subtract.push(i);
        }
        recipients.push(Recipient { address: addr.encode(), amount: Amount::from_boost(r.amount_boosts) });
    }
    let inputs: Vec<OutPoint> = req.inputs.iter().map(|o| parse_outpoint(o)).collect::<AppResult<_>>()?;
    if !req.allow_inscribed_inputs {
        let inscribed: Vec<String> = state
            .wallet_inscriptions
            .read()
            .unwrap()
            .iter()
            .filter_map(|c| c.satpoint())
            .map(|sp| format!("{}:{}", sp.txid, sp.vout))
            .collect();
        if let Some(bad) = req.inputs.iter().find(|o| inscribed.contains(o)) {
            return Err(AppError::new(
                "inscribed_input",
                format!("The coin {bad} holds an inscription. Spending it as ordinary coins would give the inscription away. Use Ordinals > Send to transfer it."),
            ));
        }
    }
    let opts = FundOptions {
        add_inputs: inputs.is_empty(),
        fee_rate_sat_vb: req.fee_rate,
        conf_target: req.conf_target.or(Some(6)),
        subtract_fee_from: subtract,
        replaceable: req.replaceable,
        ..Default::default()
    };
    // PayJoin: only with a valid endpoint, and never for several recipients' worth of
    // outputs it was not offered for. An unusable endpoint does not stop the payment.
    let mut payjoin_note = None;
    let payjoin = match req.payjoin.as_ref().filter(|_| state.settings().privacy.payjoin) {
        Some(pj) => {
            let tor_on = state.settings().tor.mode != bsty_tor::TorMode::Off;
            match (crate::payjoin::check_endpoint(&pj.endpoint, network, tor_on), recipients.get(pj.recipient)) {
                (Ok(_), Some(r)) => Some(crate::payjoin::Target {
                    endpoint: pj.endpoint.trim().to_string(),
                    address: r.address.clone(),
                }),
                (Err(e), _) => {
                    payjoin_note = Some(format!("PayJoin is not used for this payment: {e}"));
                    None
                }
                (_, None) => None,
            }
        }
        None => None,
    };
    let funded = w.wallet_create_funded_psbt(&inputs, &recipients, &opts).await?;
    {
        let mut labels = state.labels.lock().unwrap();
        for r in &req.recipients {
            if let Some(l) = r.label.as_deref().filter(|l| !l.trim().is_empty()) {
                let _ = labels.set_label(LabelType::Addr, r.address.trim(), l);
            }
        }
        labels.save()?;
    }
    if let Some(t) = payjoin {
        let (decoded, _) = state.node()?.decode_psbt(&funded.psbt).await?;
        let mut map = state.payjoin.lock().unwrap();
        if map.len() > 64 {
            map.clear();
        }
        map.insert(decoded.tx.txid.clone(), t);
    }
    let mut view = analyze(&state, &funded.psbt).await?;
    if let Some(n) = payjoin_note {
        view.warnings.push(Warning { level: "info", message: n });
    }
    Ok(view)
}

/// Sign with the keys this wallet holds (or its hardware signer). Partially signed
/// multisig PSBTs come back with `complete = false`.
#[tauri::command]
pub async fn sign_psbt(state: State<'_, AppState>, psbt: String) -> AppResult<PsbtView> {
    let psbt = normalize_psbt_text(&psbt)?;
    let processed = state.wallet_rpc()?.wallet_process_psbt(&psbt, true).await?;
    analyze(&state, &processed.psbt).await
}

/// Add UTXO details from the wallet without signing (useful before export to a hardware wallet).
#[tauri::command]
pub async fn update_psbt(state: State<'_, AppState>, psbt: String) -> AppResult<PsbtView> {
    let psbt = normalize_psbt_text(&psbt)?;
    let processed = state.wallet_rpc()?.wallet_process_psbt(&psbt, false).await?;
    analyze(&state, &processed.psbt).await
}

#[tauri::command]
pub async fn combine_psbts(state: State<'_, AppState>, psbts: Vec<String>) -> AppResult<PsbtView> {
    let list: Vec<String> = psbts.iter().map(|p| normalize_psbt_text(p)).collect::<AppResult<_>>()?;
    if list.len() < 2 {
        return Err(AppError::new("need_two", "Choose at least two PSBTs to combine."));
    }
    let combined = state.node()?.combine_psbt(&list).await?;
    analyze(&state, &combined).await
}

#[derive(Debug, Serialize)]
pub struct Broadcast {
    pub txid: String,
}

/// Finalize, test against the node's mempool rules, then broadcast. With `tor_only` (or
/// Settings > Privacy "Only broadcast over Tor") the node must reach its peers only
/// through Tor, or nothing is sent.
#[tauri::command]
pub async fn broadcast_psbt(
    state: State<'_, AppState>,
    psbt: String,
    label: Option<String>,
    tor_only: Option<bool>,
) -> AppResult<Broadcast> {
    let psbt = normalize_psbt_text(&psbt)?;
    check_tor_only(&state, tor_only).await?;
    broadcast_checked(&state, &psbt, label).await
}

/// Refuse when "Only broadcast over Tor" applies and the node does not relay privately.
pub async fn check_tor_only(state: &AppState, tor_only: Option<bool>) -> AppResult<()> {
    if tor_only.unwrap_or(false) || state.settings().privacy.broadcast_tor_only {
        let p = crate::commands::privacy::privacy_check(state, true, "this transaction").await;
        if !p.can_broadcast {
            return Err(AppError::new("tor_only", p.message));
        }
    }
    Ok(())
}

/// Broadcast a signed PSBT after the wallet's checks (inscriptions, completeness, mempool).
pub async fn broadcast_checked(state: &AppState, psbt: &str, label: Option<String>) -> AppResult<Broadcast> {
    let psbt = psbt.to_string();
    let view = analyze(state, &psbt).await?;
    if view.warnings.iter().any(|w| w.level == "danger" && w.message.to_lowercase().contains("inscription")) {
        return Err(AppError::new(
            "inscription_to_fee",
            "This transaction would lose an inscription to fees. It was not broadcast.",
        ));
    }
    let node = state.node()?;
    let fin = node.finalize_psbt(&psbt).await?;
    let hex = match (fin.complete, fin.hex) {
        (true, Some(h)) => h,
        _ => return Err(AppError::new("incomplete", "This transaction still needs signatures.")),
    };
    if let Some(r) = node.test_mempool_accept(&hex).await?.into_iter().next() {
        if r.allowed == Some(false) {
            return Err(AppError::new(
                "rejected",
                format!("The node would reject this transaction: {}", r.reject_reason.unwrap_or_default()),
            ));
        }
    }
    let txid = node.send_raw_transaction(&hex).await?;
    if let Some(l) = label.filter(|l| !l.trim().is_empty()) {
        let mut labels = state.labels.lock().unwrap();
        let _ = labels.set_label(LabelType::Tx, &txid, &l);
        labels.save()?;
    }
    Ok(Broadcast { txid })
}

/// Replace an unconfirmed transaction with a higher fee (RBF). Returns a PSBT to review and sign.
#[tauri::command]
pub async fn bump_fee(state: State<'_, AppState>, txid: String, fee_rate: f64) -> AppResult<PsbtView> {
    let v = state.wallet_rpc()?.psbt_bump_fee(&txid, fee_rate).await?;
    let psbt = v["psbt"].as_str().ok_or_else(|| AppError::new("bump", "The node did not return a PSBT."))?;
    analyze(&state, psbt).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn psbt_text_forms() {
        assert_eq!(normalize_psbt_text("  cHNidP8BAA==\n").unwrap(), "cHNidP8BAA==");
        assert_eq!(normalize_psbt_text("70736274ff0100").unwrap(), "cHNidP8BAA==");
        assert_eq!(normalize_psbt_text("base64:cHNidP8BAA==").unwrap(), "cHNidP8BAA==");
        assert!(normalize_psbt_text("hello").is_err());
    }
}
