//! Sending a payment with PayJoin (BIP78). The protocol checks are in `crate::payjoin`.

use crate::commands::psbt::{analyze, broadcast_checked, check_tor_only, normalize_psbt_text, PsbtView};
use crate::error::{AppError, AppResult};
use crate::labels::LabelType;
use crate::payjoin::{self, Params};
use crate::state::AppState;
use bsty_ordinals::bitcoin::{consensus, Transaction};
use serde::Serialize;
use tauri::State;

#[derive(Serialize, Debug)]
pub struct PayjoinOutcome {
    pub txid: String,
    /// The receiver's coins joined the payment.
    pub payjoined: bool,
    /// How many inputs the receiver added.
    pub receiver_inputs: usize,
    /// Why PayJoin was not used, when the ordinary payment went out instead.
    pub fallback_reason: Option<String>,
}

/// Send a signed payment with PayJoin. If the receiver does not answer or its proposal
/// fails a check, the ordinary transaction is broadcast instead (Settings > Privacy and
/// Tor can turn that off: then nothing is sent and the error says why).
#[tauri::command]
pub async fn payjoin_send(
    state: State<'_, AppState>,
    psbt: String,
    label: Option<String>,
    tor_only: Option<bool>,
) -> AppResult<PayjoinOutcome> {
    send(&state, &psbt, label, tor_only).await
}

pub async fn send(
    state: &AppState,
    psbt: &str,
    label: Option<String>,
    tor_only: Option<bool>,
) -> AppResult<PayjoinOutcome> {
    let psbt = normalize_psbt_text(psbt)?;
    check_tor_only(state, tor_only).await?;
    let view = analyze(state, &psbt).await?;
    if !view.complete {
        return Err(AppError::new("incomplete", "This transaction still needs signatures."));
    }
    if view.warnings.iter().any(|w| w.level == "danger" && w.message.to_lowercase().contains("inscription")) {
        return Err(AppError::new(
            "inscription_to_fee",
            "This transaction would lose an inscription to fees. It was not broadcast.",
        ));
    }
    let target = state
        .payjoin
        .lock()
        .unwrap()
        .get(&view.txid)
        .cloned()
        .ok_or_else(|| AppError::new("no_payjoin", "This payment has no PayJoin offer. Broadcast it normally."))?;
    match attempt(state, &psbt, &view, &target).await {
        Ok((txid, receiver_inputs)) => {
            if let Some(l) = label.filter(|l| !l.trim().is_empty()) {
                let mut labels = state.labels.lock().unwrap();
                let _ = labels.set_label(LabelType::Tx, &txid, &l);
                labels.save()?;
            }
            state.payjoin.lock().unwrap().remove(&view.txid);
            tracing::info!(receiver_inputs, "payment sent with PayJoin");
            Ok(PayjoinOutcome { txid, payjoined: true, receiver_inputs, fallback_reason: None })
        }
        Err(reason) => {
            tracing::info!("PayJoin not used: {reason}");
            if !state.settings().privacy.payjoin_fallback {
                return Err(AppError::new(
                    "payjoin_failed",
                    format!(
                        "PayJoin did not work: {reason}. Nothing was sent. You can broadcast the payment normally."
                    ),
                ));
            }
            let b = broadcast_checked(state, &psbt, label).await?;
            state.payjoin.lock().unwrap().remove(&view.txid);
            Ok(PayjoinOutcome { txid: b.txid, payjoined: false, receiver_inputs: 0, fallback_reason: Some(reason) })
        }
    }
}

/// One PayJoin round. Any error means: send the original instead.
async fn attempt(
    state: &AppState,
    psbt: &str,
    view: &PsbtView,
    target: &payjoin::Target,
) -> Result<(String, usize), String> {
    let tor_on = state.settings().tor.mode != bsty_tor::TorMode::Off;
    let url = payjoin::check_endpoint(&target.endpoint, state.network(), tor_on)?;
    let proxy = state.proxy().map_err(|e| e.message)?;
    let node = state.node().map_err(|e| e.message)?;
    let w = state.wallet_rpc().map_err(|e| e.message)?;

    // The original transaction, signed and finalized, as a PSBT.
    let fin = node.finalize_psbt_keep(psbt).await.map_err(|e| e.to_string())?;
    let original_b64 = match (fin.complete, fin.psbt) {
        (true, Some(p)) => p,
        _ => return Err("the payment is not fully signed".into()),
    };
    let original = bsty_ordinals::inscribe::psbt_from_base64(&original_b64).map_err(|e| e.to_string())?;

    // The payment output, and the change the receiver may lower to pay for its inputs.
    let payee = view
        .outputs
        .iter()
        .position(|o| o.address.as_deref() == Some(target.address.as_str()))
        .ok_or("the payment output is not in this transaction")?;
    let fee_output =
        view.outputs.iter().filter(|o| o.mine && o.index != payee).max_by_key(|o| o.amount.to_boost()).map(|o| o.index);
    let fee_orig = payjoin::fee(&original).ok_or("cannot compute the fee")?;
    let vsize = original.clone().extract_tx_unchecked_fee_rate().vsize() as f64;
    let rate = fee_orig as f64 / vsize;
    let first_spk = original
        .inputs
        .first()
        .and_then(|i| i.witness_utxo.as_ref())
        .map(|t| t.script_pubkey.clone())
        .unwrap_or_default();
    let in_vsize = payjoin::input_vsize(&first_spk);
    let params = Params {
        fee_output,
        max_additional_fee: if fee_output.is_some() { (rate * in_vsize as f64).ceil() as u64 } else { 0 },
        min_fee_rate: rate,
        payee_script: original.unsigned_tx.output[payee].script_pubkey.clone(),
        sender_input_vsize: in_vsize,
    };

    let answer = payjoin::post_original(&url, &params, &original_b64, proxy.as_deref()).await?;
    let proposal = bsty_ordinals::inscribe::psbt_from_base64(&answer)
        .map_err(|_| "the receiver's answer is not a PSBT".to_string())?;
    let checked = payjoin::check_proposal(&original, proposal, &params)?;
    let receiver_inputs = checked.inputs.len() - original.inputs.len();

    // Core signs the payer's inputs again; the receiver's are already final.
    let signed = w
        .wallet_process_psbt(&payjoin::to_base64(&checked), true)
        .await
        .map_err(|e| format!("could not sign the PayJoin ({e})"))?;
    let fin = node.finalize_psbt(&signed.psbt).await.map_err(|e| e.to_string())?;
    let hex = match (fin.complete, fin.hex) {
        (true, Some(h)) => h,
        _ => return Err("the PayJoin could not be fully signed".into()),
    };
    let tx: Transaction = consensus::encode::deserialize_hex(&hex).map_err(|e| e.to_string())?;
    if !payjoin::same_skeleton(&tx, &checked.unsigned_tx) {
        return Err("the signed PayJoin differs from the checked proposal".into());
    }
    // The fee rate promised to the receiver as minfeerate (two decimals, rounded down).
    let fee_new = payjoin::fee(&checked).ok_or("cannot compute the PayJoin fee")?;
    let promised = (params.min_fee_rate * 100.0).floor() / 100.0;
    if (fee_new as f64) / (tx.vsize() as f64) < promised {
        return Err("the PayJoin pays a lower fee rate than your payment".into());
    }
    if let Some(r) = node.test_mempool_accept(&hex).await.map_err(|e| e.to_string())?.into_iter().next() {
        if r.allowed == Some(false) {
            return Err(format!("the node would reject the PayJoin ({})", r.reject_reason.unwrap_or_default()));
        }
    }
    let txid = node.send_raw_transaction(&hex).await.map_err(|e| e.to_string())?;
    Ok((txid, receiver_inputs))
}
