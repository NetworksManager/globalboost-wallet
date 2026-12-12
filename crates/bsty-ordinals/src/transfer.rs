//! Plan a transaction that sends one inscription.
//!
//! GlobalBoost Core's automatic coin selection may reorder inputs, which can move an
//! inscription into change or fee. Transfers are therefore built with an explicit
//! layout (`createpsbt`), and the plan is re-checked with [`crate::satflow`]:
//!
//! ```text
//! inputs:  [inscription UTXO] [funding UTXO ...]
//! outputs: [padding back to you, only when the inscription is not at offset 0]
//!          [recipient: postage, starts exactly at the inscribed boost]
//!          [change back to you]
//! ```

use crate::satflow::{destination, Destination, InscribedSat};
use serde::{Deserialize, Serialize};
use thiserror::Error;

/// Outputs below this are non-standard and will not relay.
pub const DUST_LIMIT: u64 = 546;
/// Boosts sent along with an inscription when the user does not choose (ord's default).
pub const DEFAULT_POSTAGE: u64 = 10_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ScriptKind {
    P2pkh,
    P2shP2wpkh,
    P2wpkh,
    P2wsh,
    P2tr,
}

impl ScriptKind {
    /// Spend size in weight units, rounded up (signature sizes at their maximum).
    pub fn input_weight(self) -> u64 {
        match self {
            ScriptKind::P2pkh => 148 * 4,
            ScriptKind::P2shP2wpkh => 364,
            ScriptKind::P2wpkh => 272,
            ScriptKind::P2wsh => 420, // 2-of-3 sortedmulti, approximate
            ScriptKind::P2tr => 230,
        }
    }
    pub fn output_weight(self) -> u64 {
        4 * match self {
            ScriptKind::P2pkh => 34,
            ScriptKind::P2shP2wpkh => 32,
            ScriptKind::P2wpkh => 31,
            ScriptKind::P2wsh | ScriptKind::P2tr => 43,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Candidate {
    pub txid: String,
    pub vout: u32,
    pub value: u64,
    pub kind: ScriptKind,
    /// True if this output carries any inscription. Never used for funding.
    pub inscribed: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TransferRequest {
    pub inscription_utxo: Candidate,
    /// Offset of the inscribed boost inside `inscription_utxo`.
    pub offset: u64,
    pub recipient: String,
    pub recipient_kind: ScriptKind,
    pub change_address: String,
    pub change_kind: ScriptKind,
    pub postage: u64,
    pub fee_rate_sat_vb: f64,
    pub funding: Vec<Candidate>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct PlannedOutput {
    pub address: String,
    pub value: u64,
    pub role: OutputRole,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum OutputRole {
    Padding,
    Recipient,
    Change,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct TransferPlan {
    pub inputs: Vec<Candidate>,
    pub outputs: Vec<PlannedOutput>,
    pub fee: u64,
    pub vsize: u64,
    pub recipient_index: usize,
    /// Other inscriptions on the same coin; they go to the recipient too.
    #[serde(default)]
    pub also_moves: Vec<String>,
}

#[derive(Debug, Error, PartialEq)]
pub enum TransferError {
    #[error("the inscription offset is outside its output")]
    BadOffset,
    #[error("postage must be at least {DUST_LIMIT} boosts")]
    PostageTooSmall,
    #[error("fee rate must be above zero")]
    BadFeeRate,
    #[error("not enough uninscribed funds to pay the fee; {needed} more boosts are needed")]
    InsufficientFunds { needed: u64 },
    #[error("internal check failed: the inscription would not reach the recipient")]
    FlowCheck,
}

fn vsize(inputs: &[Candidate], outputs: &[ScriptKind]) -> u64 {
    // version + locktime + counts (40 wu) + segwit marker/flag (2 wu)
    let w: u64 = 42
        + inputs.iter().map(|i| i.kind.input_weight()).sum::<u64>()
        + outputs.iter().map(|k| k.output_weight()).sum::<u64>();
    w.div_ceil(4)
}

fn fee_for(vsize: u64, rate: f64) -> u64 {
    (vsize as f64 * rate).ceil() as u64
}

pub fn plan(req: &TransferRequest) -> Result<TransferPlan, TransferError> {
    let ins = &req.inscription_utxo;
    if req.offset >= ins.value {
        return Err(TransferError::BadOffset);
    }
    if req.postage < DUST_LIMIT {
        return Err(TransferError::PostageTooSmall);
    }
    if !(req.fee_rate_sat_vb.is_finite() && req.fee_rate_sat_vb > 0.0) {
        return Err(TransferError::BadFeeRate);
    }

    // Leading boosts before the inscribed boost. Large enough → return them as padding;
    // too small to stand alone → they ride along in the recipient output.
    let (padding, recipient_value) =
        if req.offset >= DUST_LIMIT { (Some(req.offset), req.postage) } else { (None, req.offset + req.postage) };

    let mut outputs = Vec::new();
    let mut kinds = Vec::new();
    if let Some(p) = padding {
        outputs.push(PlannedOutput { address: req.change_address.clone(), value: p, role: OutputRole::Padding });
        kinds.push(req.change_kind);
    }
    let recipient_index = outputs.len();
    outputs.push(PlannedOutput { address: req.recipient.clone(), value: recipient_value, role: OutputRole::Recipient });
    kinds.push(req.recipient_kind);

    let mut inputs = vec![ins.clone()];
    let mut funding: Vec<&Candidate> =
        req.funding.iter().filter(|c| !c.inscribed && !(c.txid == ins.txid && c.vout == ins.vout)).collect();
    funding.sort_by_key(|c| std::cmp::Reverse(c.value));
    let committed = padding.unwrap_or(0) + recipient_value;

    let mut iter = funding.into_iter();
    loop {
        let total_in: u64 = inputs.iter().map(|i| i.value).sum();
        // Try with a change output first.
        let mut with_change = kinds.clone();
        with_change.push(req.change_kind);
        let vs_change = vsize(&inputs, &with_change);
        let fee_change = fee_for(vs_change, req.fee_rate_sat_vb);
        if total_in >= committed + fee_change + DUST_LIMIT {
            let change = total_in - committed - fee_change;
            let mut outs = outputs.clone();
            outs.push(PlannedOutput { address: req.change_address.clone(), value: change, role: OutputRole::Change });
            return finish(req, inputs, outs, fee_change, vs_change, recipient_index);
        }
        // Without change, any remainder becomes fee (only when it is small).
        let vs_plain = vsize(&inputs, &kinds);
        let fee_plain = fee_for(vs_plain, req.fee_rate_sat_vb);
        if total_in >= committed + fee_plain {
            let fee = total_in - committed;
            return finish(req, inputs, outputs.clone(), fee, vs_plain, recipient_index);
        }
        match iter.next() {
            Some(c) => inputs.push(c.clone()),
            None => return Err(TransferError::InsufficientFunds { needed: committed + fee_plain - total_in }),
        }
    }
}

fn finish(
    req: &TransferRequest,
    inputs: Vec<Candidate>,
    outputs: Vec<PlannedOutput>,
    fee: u64,
    vsize: u64,
    recipient_index: usize,
) -> Result<TransferPlan, TransferError> {
    // Independent check with the FIFO rule.
    let in_values: Vec<u64> = inputs.iter().map(|i| i.value).collect();
    let out_values: Vec<u64> = outputs.iter().map(|o| o.value).collect();
    let dest = destination(&in_values, &out_values, InscribedSat { input_index: 0, offset: req.offset })
        .map_err(|_| TransferError::FlowCheck)?;
    match dest {
        Destination::Output { index, .. } if index == recipient_index => {}
        _ => return Err(TransferError::FlowCheck),
    }
    debug_assert_eq!(in_values.iter().sum::<u64>(), out_values.iter().sum::<u64>() + fee);
    Ok(TransferPlan { inputs, outputs, fee, vsize, recipient_index, also_moves: vec![] })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cand(id: &str, value: u64, inscribed: bool) -> Candidate {
        Candidate { txid: id.repeat(64 / id.len()), vout: 0, value, kind: ScriptKind::P2tr, inscribed }
    }

    fn req(inscribed_value: u64, offset: u64, funding: Vec<Candidate>) -> TransferRequest {
        TransferRequest {
            inscription_utxo: cand("a", inscribed_value, true),
            offset,
            recipient: "gb1precipient".into(),
            recipient_kind: ScriptKind::P2tr,
            change_address: "gb1pchange".into(),
            change_kind: ScriptKind::P2tr,
            postage: DEFAULT_POSTAGE,
            fee_rate_sat_vb: 2.0,
            funding,
        }
    }

    #[test]
    fn simple_transfer_uses_funding_and_keeps_order() {
        let p = plan(&req(10_000, 0, vec![cand("b", 1_000_000, false), cand("c", 5_000, true)])).unwrap();
        assert_eq!(p.inputs.len(), 2);
        assert_eq!(p.inputs[0].value, 10_000, "inscription first");
        assert!(!p.inputs[1].inscribed, "never spends other inscriptions");
        assert_eq!(p.recipient_index, 0);
        assert_eq!(p.outputs[0].value, 10_000);
        assert_eq!(p.outputs.last().unwrap().role, OutputRole::Change);
        let total_in: u64 = p.inputs.iter().map(|i| i.value).sum();
        let total_out: u64 = p.outputs.iter().map(|o| o.value).sum();
        assert_eq!(total_in, total_out + p.fee);
        assert!(p.fee >= p.vsize * 2);
    }

    #[test]
    fn big_inscription_output_returns_padding() {
        // Inscription sits 50,000 boosts into a 1 BSTY output.
        let p = plan(&req(100_000_000, 50_000, vec![])).unwrap();
        assert_eq!(p.outputs[0].role, OutputRole::Padding);
        assert_eq!(p.outputs[0].value, 50_000);
        assert_eq!(p.recipient_index, 1);
        assert_eq!(p.outputs[1].value, DEFAULT_POSTAGE);
        assert_eq!(p.inputs.len(), 1, "large inscribed output pays its own fee");
    }

    #[test]
    fn tiny_offset_rides_along() {
        let p = plan(&req(100_000, 100, vec![])).unwrap();
        assert_eq!(p.recipient_index, 0);
        assert_eq!(p.outputs[0].value, 100 + DEFAULT_POSTAGE);
    }

    #[test]
    fn insufficient_funds() {
        let e = plan(&req(10_000, 0, vec![cand("c", 50_000, true)])).unwrap_err();
        assert!(matches!(e, TransferError::InsufficientFunds { .. }));
    }

    #[test]
    fn rejects_bad_input() {
        assert_eq!(plan(&req(10_000, 10_000, vec![])), Err(TransferError::BadOffset));
        let mut r = req(10_000, 0, vec![]);
        r.postage = 100;
        assert_eq!(plan(&r), Err(TransferError::PostageTooSmall));
    }
}
