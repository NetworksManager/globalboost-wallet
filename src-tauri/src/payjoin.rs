//! PayJoin sending (BIP78, version 1).
//!
//! When a payment request carries `pj=<endpoint>`, the wallet sends the receiver the
//! signed original transaction as a PSBT. The receiver adds one or more of its own
//! coins (and usually raises its own output by their value) and returns a proposal.
//! The wallet checks the proposal against BIP78's sender checklist, then GlobalBoost Core
//! signs the wallet's inputs again and the result is broadcast. Outsiders can then no
//! longer assume every input of the transaction belongs to the payer.
//!
//! Keys never leave Core: the receiver's inputs must arrive finalized (signed by the
//! receiver), so Core only ever signs the wallet's own inputs, which are exactly the
//! inputs of the original transaction. Anything unexpected in the proposal rejects it,
//! and the caller falls back to the original transaction (BIP78 expects that: the
//! receiver may broadcast the original itself).
//!
//! The wallet always asks for `disableoutputsubstitution=true`: the payment output may
//! only grow, never move to another script.

use bsty_chain::Network;
use bsty_ordinals::bitcoin::psbt::Psbt;
use bsty_ordinals::bitcoin::{OutPoint, Script, ScriptBuf, Sequence, Transaction, TxOut};
use std::collections::{HashMap, HashSet};
use std::time::Duration;

/// Where a payment's PayJoin goes, kept per prepared transaction (memory only).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Target {
    pub endpoint: String,
    /// The payment output's address (normalized).
    pub address: String,
}

/// Endpoints must be https, or a .onion (which needs Tor). Plain http to this computer
/// is allowed on regtest only, for tests.
pub fn check_endpoint(endpoint: &str, network: Network, tor_on: bool) -> Result<url::Url, String> {
    let url = url::Url::parse(endpoint.trim())
        .map_err(|_| "The PayJoin address in this payment link is not a valid URL.".to_string())?;
    let host = url.host_str().unwrap_or_default().to_ascii_lowercase();
    let onion = host.ends_with(".onion");
    let local = host == "127.0.0.1" || host == "localhost" || host == "[::1]";
    match url.scheme() {
        "https" => {}
        "http" if onion => {}
        "http" if local && network == Network::Regtest => {}
        _ => return Err("PayJoin needs an https or .onion address; this payment link has neither.".into()),
    }
    if onion && !tor_on {
        return Err(
            "This PayJoin address is a .onion address, which needs Tor. Turn on Tor in Settings > Privacy and Tor."
                .into(),
        );
    }
    Ok(url)
}

/// Approximate signed size of one input, in vbytes, by the script it spends.
pub fn input_vsize(spk: &Script) -> u64 {
    if spk.is_p2wpkh() {
        68
    } else if spk.is_p2tr() {
        58
    } else if spk.is_p2sh() {
        91 // P2SH-wrapped P2WPKH, the only wrapped single-key type the wallet makes
    } else if spk.is_p2pkh() {
        148
    } else {
        0 // multisig and others: offer no extra fee contribution
    }
}

fn script_kind(spk: &Script) -> &'static str {
    if spk.is_p2wpkh() {
        "p2wpkh"
    } else if spk.is_p2tr() {
        "p2tr"
    } else if spk.is_p2sh() {
        "p2sh"
    } else if spk.is_p2pkh() {
        "p2pkh"
    } else if spk.is_p2wsh() {
        "p2wsh"
    } else {
        "other"
    }
}

/// What the wallet tells the receiver, and holds it to.
#[derive(Debug, Clone, PartialEq)]
pub struct Params {
    /// The payer's change output the receiver may lower to pay for its inputs.
    pub fee_output: Option<usize>,
    /// At most this many boosts may come out of `fee_output`.
    pub max_additional_fee: u64,
    /// The original transaction's fee rate, boosts per vbyte; the final one must not be lower.
    pub min_fee_rate: f64,
    pub payee_script: ScriptBuf,
    /// Size of one input of the payer's type (for the fee the receiver's inputs add).
    pub sender_input_vsize: u64,
}

impl Params {
    /// Query parameters for the receiver's endpoint.
    pub fn query(&self) -> Vec<(String, String)> {
        let mut q = vec![
            ("v".to_string(), "1".to_string()),
            ("disableoutputsubstitution".into(), "true".into()),
            // two decimals, rounded down so a rounding never asks for more than the original
            ("minfeerate".into(), format!("{:.2}", (self.min_fee_rate * 100.0).floor() / 100.0)),
        ];
        if let (Some(i), true) = (self.fee_output, self.max_additional_fee > 0) {
            q.push(("additionalfeeoutputindex".into(), i.to_string()));
            q.push(("maxadditionalfeecontribution".into(), self.max_additional_fee.to_string()));
        }
        q
    }
}

/// The previous output an input spends, from the PSBT.
fn prevout(psbt: &Psbt, i: usize) -> Option<TxOut> {
    let inp = psbt.inputs.get(i)?;
    if let Some(w) = &inp.witness_utxo {
        return Some(w.clone());
    }
    let prev = inp.non_witness_utxo.as_ref()?;
    let op = psbt.unsigned_tx.input.get(i)?.previous_output;
    if prev.compute_txid() != op.txid {
        return None;
    }
    prev.output.get(op.vout as usize).cloned()
}

fn finalized(psbt: &Psbt, i: usize) -> bool {
    let inp = &psbt.inputs[i];
    inp.final_script_sig.is_some() || inp.final_script_witness.is_some()
}

/// The unsigned skeleton two transactions must share: version, lock time, inputs (by
/// outpoint and sequence) and outputs.
pub fn same_skeleton(a: &Transaction, b: &Transaction) -> bool {
    a.version == b.version
        && a.lock_time == b.lock_time
        && a.output == b.output
        && a.input.len() == b.input.len()
        && a.input.iter().zip(&b.input).all(|(x, y)| x.previous_output == y.previous_output && x.sequence == y.sequence)
}

/// Fee of a PSBT whose every prevout is known (negative if it spends more than it has).
pub fn fee(psbt: &Psbt) -> Option<i64> {
    let mut inv: i128 = 0;
    for i in 0..psbt.inputs.len() {
        inv += prevout(psbt, i)?.value.to_sat() as i128;
    }
    let outv: i128 = psbt.unsigned_tx.output.iter().map(|o| o.value.to_sat() as i128).sum();
    i64::try_from(inv - outv).ok()
}

/// BIP78's sender checklist. `original` is the finalized original (with its prevouts).
/// Returns the proposal ready for Core to sign: the payer's inputs carry their prevouts
/// again, the receiver's inputs are finalized.
pub fn check_proposal(original: &Psbt, mut proposal: Psbt, p: &Params) -> Result<Psbt, String> {
    let otx = &original.unsigned_tx;
    let ptx = proposal.unsigned_tx.clone();
    if proposal.inputs.len() != ptx.input.len() || proposal.outputs.len() != ptx.output.len() {
        return Err("the proposal is not a well-formed PSBT".into());
    }
    if ptx.version != otx.version || ptx.lock_time != otx.lock_time {
        return Err("the receiver changed the transaction version or lock time".into());
    }

    // ---- inputs
    let ours: HashMap<OutPoint, usize> = otx.input.iter().enumerate().map(|(i, t)| (t.previous_output, i)).collect();
    let orig_seqs: HashSet<Sequence> = otx.input.iter().map(|t| t.sequence).collect();
    let mut our_kinds = HashSet::new();
    for i in 0..otx.input.len() {
        let prev = prevout(original, i).ok_or("the original transaction lacks the coins it spends")?;
        our_kinds.insert(script_kind(&prev.script_pubkey));
    }
    let mut seen_ours = HashSet::new();
    let mut seen_all = HashSet::new();
    let mut receiver_inputs = 0usize;
    for (j, txin) in ptx.input.iter().enumerate() {
        let inp = &proposal.inputs[j];
        if !seen_all.insert(txin.previous_output) {
            return Err("the proposal spends the same coin twice".into());
        }
        if !inp.bip32_derivation.is_empty() || !inp.tap_key_origins.is_empty() {
            return Err("the proposal carries key paths in an input".into());
        }
        if !inp.partial_sigs.is_empty() || inp.tap_key_sig.is_some() || !inp.tap_script_sigs.is_empty() {
            return Err("the proposal carries partial signatures".into());
        }
        if orig_seqs.len() == 1 && !orig_seqs.contains(&txin.sequence) {
            return Err("the receiver used a different input sequence".into());
        }
        match ours.get(&txin.previous_output) {
            Some(&oi) => {
                if txin.sequence != otx.input[oi].sequence {
                    return Err("the receiver changed the sequence of one of your inputs".into());
                }
                if finalized(&proposal, j) {
                    return Err("the proposal kept signatures on your inputs".into());
                }
                // BIP78 receivers clear these; if one is present it must be ours, unchanged.
                if (inp.witness_utxo.is_some() || inp.non_witness_utxo.is_some())
                    && prevout(&proposal, j) != prevout(original, oi)
                {
                    return Err("the proposal describes one of your inputs wrongly".into());
                }
                seen_ours.insert(oi);
            }
            None => {
                if !finalized(&proposal, j) {
                    return Err("an input the receiver added is not signed".into());
                }
                let prev = prevout(&proposal, j).ok_or("an input the receiver added has no previous output")?;
                if our_kinds.len() == 1 && !our_kinds.contains(script_kind(&prev.script_pubkey)) {
                    return Err("the receiver added an input of a different type than yours".into());
                }
                receiver_inputs += 1;
            }
        }
    }
    if seen_ours.len() != otx.input.len() {
        return Err("the proposal dropped one of your inputs".into());
    }
    // The payer's inputs get their prevouts back (receivers clear them): needed for the
    // fee below and for Core to sign.
    for (j, txin) in ptx.input.iter().enumerate() {
        if let Some(&oi) = ours.get(&txin.previous_output) {
            proposal.inputs[j].witness_utxo = original.inputs[oi].witness_utxo.clone();
            proposal.inputs[j].non_witness_utxo = original.inputs[oi].non_witness_utxo.clone();
        }
    }

    // ---- outputs
    for o in &proposal.outputs {
        if !o.bip32_derivation.is_empty() || !o.tap_key_origins.is_empty() {
            return Err("the proposal carries key paths in an output".into());
        }
    }
    let mut used = vec![false; ptx.output.len()];
    let mut contribution = 0u64;
    for (i, out) in otx.output.iter().enumerate() {
        let k = (0..ptx.output.len())
            .find(|&k| !used[k] && ptx.output[k].script_pubkey == out.script_pubkey)
            .ok_or_else(|| {
                if out.script_pubkey == p.payee_script {
                    "the receiver changed the payment output".to_string()
                } else {
                    "one of your outputs is missing".to_string()
                }
            })?;
        used[k] = true;
        let (was, now) = (out.value.to_sat(), ptx.output[k].value.to_sat());
        if out.script_pubkey == p.payee_script {
            if now < was {
                return Err("the receiver lowered the payment output".into());
            }
        } else if p.fee_output == Some(i) {
            if now > was {
                return Err("the receiver raised your change output".into());
            }
            contribution = was - now;
            if contribution > p.max_additional_fee {
                return Err(format!(
                    "the receiver took {contribution} boosts from your change, more than the {} allowed",
                    p.max_additional_fee
                ));
            }
        } else if now != was {
            return Err("the receiver changed one of your outputs".into());
        }
    }

    // ---- fees
    let fee_orig = fee(original).ok_or("cannot compute the original fee")?;
    let fee_prop = fee(&proposal).ok_or("cannot compute the proposal's fee")?;
    if fee_prop < fee_orig {
        return Err("the proposal pays less fee than your transaction".into());
    }
    if contribution as i64 > fee_prop - fee_orig {
        return Err("the receiver used your contribution for something other than fees".into());
    }
    let allowed = (p.min_fee_rate * p.sender_input_vsize as f64 * receiver_inputs as f64).ceil() as u64;
    if contribution > allowed {
        return Err("the receiver asked you to pay more than the fee for its inputs".into());
    }

    Ok(proposal)
}

pub fn to_base64(psbt: &Psbt) -> String {
    use base64::Engine;
    base64::engine::general_purpose::STANDARD.encode(psbt.serialize())
}

/// POST the original to the receiver and return its proposal (base64). `proxy` is the
/// wallet's Tor (`socks5h://...`) when Tor is on: then the receiver never sees this
/// computer's IP address.
pub async fn post_original(
    url: &url::Url,
    params: &Params,
    original_b64: &str,
    proxy: Option<&str>,
) -> Result<String, String> {
    let mut url = url.clone();
    {
        let mut q = url.query_pairs_mut();
        for (k, v) in params.query() {
            q.append_pair(&k, &v);
        }
    }
    let mut b = reqwest::Client::builder().timeout(Duration::from_secs(if proxy.is_some() { 90 } else { 45 }));
    if let Some(p) = proxy {
        b = b.proxy(reqwest::Proxy::all(p).map_err(|e| e.to_string())?);
    }
    let client = b.build().map_err(|e| e.to_string())?;
    let resp = client
        .post(url)
        .header(reqwest::header::CONTENT_TYPE, "text/plain")
        .body(original_b64.to_string())
        .send()
        .await
        .map_err(|e| format!("could not reach the receiver ({e})"))?;
    let status = resp.status();
    let body = resp.text().await.map_err(|e| format!("the receiver's answer did not arrive ({e})"))?;
    if !status.is_success() {
        let detail = serde_json::from_str::<serde_json::Value>(&body)
            .ok()
            .map(|v| {
                format!("{} {}", v["errorCode"].as_str().unwrap_or_default(), v["message"].as_str().unwrap_or_default())
            })
            .unwrap_or_default();
        return Err(format!(
            "the receiver declined PayJoin (HTTP {}{})",
            status.as_u16(),
            if detail.trim().is_empty() { String::new() } else { format!(": {}", detail.trim()) }
        ));
    }
    Ok(body.trim().to_string())
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use bsty_ordinals::bitcoin::hashes::Hash;
    use bsty_ordinals::bitcoin::{absolute, transaction, Amount, TxIn, Txid, Witness};

    pub(crate) fn wpkh(tag: u8) -> ScriptBuf {
        let mut s = vec![0x00, 0x14];
        s.extend([tag; 20]);
        ScriptBuf::from_bytes(s)
    }
    fn op(tag: u8) -> OutPoint {
        OutPoint { txid: Txid::from_byte_array([tag; 32]), vout: 0 }
    }
    fn txin(tag: u8) -> TxIn {
        TxIn {
            previous_output: op(tag),
            script_sig: ScriptBuf::new(),
            sequence: Sequence(0xffff_fffd),
            witness: Witness::new(),
        }
    }
    fn out(v: u64, s: ScriptBuf) -> TxOut {
        TxOut { value: Amount::from_sat(v), script_pubkey: s }
    }

    /// Payer spends 100,000 (input 1) to the payee (60,000) and change (39,000); fee 1,000.
    fn original() -> Psbt {
        let tx = Transaction {
            version: transaction::Version::TWO,
            lock_time: absolute::LockTime::from_height(500).unwrap(),
            input: vec![txin(1)],
            output: vec![out(60_000, wpkh(0xaa)), out(39_000, wpkh(0xbb))],
        };
        let mut p = Psbt::from_unsigned_tx(tx).unwrap();
        p.inputs[0].witness_utxo = Some(out(100_000, wpkh(0x11)));
        let mut w = Witness::new();
        w.push([1u8; 71]);
        w.push([2u8; 33]);
        p.inputs[0].final_script_witness = Some(w);
        p
    }

    fn params() -> Params {
        Params {
            fee_output: Some(1),
            max_additional_fee: 136,
            min_fee_rate: 2.0,
            payee_script: wpkh(0xaa),
            sender_input_vsize: 68,
        }
    }

    /// An honest receiver: adds its 50,000 coin, raises the payment by it, takes 136 from change.
    pub(crate) fn honest() -> Psbt {
        let o = original();
        let mut tx = o.unsigned_tx.clone();
        tx.input.push(txin(2));
        tx.output[0].value = Amount::from_sat(110_000);
        tx.output[1].value = Amount::from_sat(38_864);
        let mut p = Psbt::from_unsigned_tx(tx).unwrap();
        p.inputs[1].witness_utxo = Some(out(50_000, wpkh(0x22)));
        let mut w = Witness::new();
        w.push([3u8; 71]);
        w.push([4u8; 33]);
        p.inputs[1].final_script_witness = Some(w);
        p
    }

    #[test]
    fn accepts_an_honest_proposal_and_restores_prevouts() {
        let checked = check_proposal(&original(), honest(), &params()).unwrap();
        assert_eq!(checked.inputs[0].witness_utxo, Some(out(100_000, wpkh(0x11))));
        assert!(checked.inputs[0].final_script_witness.is_none(), "payer inputs get signed again by Core");
        assert_eq!(fee(&checked), Some(1_136));
        // the receiver returning the original unchanged is allowed too
        let mut same = original();
        same.inputs[0].final_script_witness = None;
        same.inputs[0].witness_utxo = None;
        assert!(check_proposal(&original(), same, &params()).is_ok());
    }

    #[test]
    fn rejects_what_bip78_rejects() {
        let o = original();
        let p = params();
        let reject = |prop: Psbt, why: &str| {
            let e = check_proposal(&o, prop, &p).expect_err(why);
            assert!(e.contains(why), "{e:?} should mention {why:?}");
        };
        // takes more than allowed from change
        let mut x = honest();
        x.unsigned_tx.output[1].value = Amount::from_sat(38_000);
        reject(x, "more than");
        // lowers the payment
        let mut x = honest();
        x.unsigned_tx.output[0].value = Amount::from_sat(59_000);
        reject(x, "lowered the payment");
        // moves the payment to another script
        let mut x = honest();
        x.unsigned_tx.output[0].script_pubkey = wpkh(0xcc);
        reject(x, "changed the payment output");
        // drops the payer's change
        let mut x = honest();
        x.unsigned_tx.output.remove(1);
        x.outputs.remove(1);
        reject(x, "outputs is missing");
        // an unsigned receiver input (Core could be asked to sign a coin of yours)
        let mut x = honest();
        x.inputs[1].final_script_witness = None;
        reject(x, "not signed");
        // keeps signatures on the payer's input
        let mut x = honest();
        x.inputs[0].final_script_witness = o.inputs[0].final_script_witness.clone();
        reject(x, "kept signatures");
        // drops the payer's input
        let mut x = honest();
        x.unsigned_tx.input.remove(0);
        x.inputs.remove(0);
        reject(x, "dropped one of your inputs");
        // lock time and version
        let mut x = honest();
        x.unsigned_tx.lock_time = absolute::LockTime::ZERO;
        reject(x, "lock time");
        // a different input type (P2TR among P2WPKH)
        let mut x = honest();
        let mut tr = vec![0x51, 0x20];
        tr.extend([7u8; 32]);
        x.inputs[1].witness_utxo = Some(out(50_000, ScriptBuf::from_bytes(tr)));
        reject(x, "different type");
        // a different sequence
        let mut x = honest();
        x.unsigned_tx.input[1].sequence = Sequence::MAX;
        reject(x, "different input sequence");
        // pays less fee than the original
        let mut x = honest();
        x.unsigned_tx.output[0].value = Amount::from_sat(111_200);
        reject(x, "less fee");
        // spends the same coin twice
        let mut x = honest();
        x.unsigned_tx.input[1].previous_output = op(1);
        reject(x, "same coin twice");
        // contribution larger than the fee the new inputs need (no new input at all)
        let mut x = original();
        x.inputs[0].final_script_witness = None;
        x.unsigned_tx.output[1].value = Amount::from_sat(38_900);
        reject(x, "more than the fee for its inputs");
    }

    #[test]
    fn query_and_endpoints() {
        let q = params().query();
        assert!(q.contains(&("disableoutputsubstitution".into(), "true".into())));
        assert!(q.contains(&("additionalfeeoutputindex".into(), "1".into())));
        assert!(q.contains(&("maxadditionalfeecontribution".into(), "136".into())));
        assert!(q.contains(&("minfeerate".into(), "2.00".into())));
        let no_change = Params { fee_output: None, ..params() };
        assert!(!no_change.query().iter().any(|(k, _)| k == "additionalfeeoutputindex"));

        assert!(check_endpoint("https://pay.example/pj", Network::Mainnet, false).is_ok());
        assert!(check_endpoint("http://pay.example/pj", Network::Mainnet, true).is_err());
        assert!(check_endpoint("http://abcdef.onion/pj", Network::Mainnet, true).is_ok());
        assert!(check_endpoint("http://abcdef.onion/pj", Network::Mainnet, false).unwrap_err().contains("needs Tor"));
        assert!(check_endpoint("http://127.0.0.1:9/pj", Network::Mainnet, false).is_err());
        assert!(check_endpoint("http://127.0.0.1:9/pj", Network::Regtest, false).is_ok());
        assert!(check_endpoint("not a url", Network::Mainnet, false).is_err());
        assert_eq!(input_vsize(&wpkh(1)), 68);
    }
}
