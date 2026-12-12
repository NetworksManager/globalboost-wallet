//! Commit/reveal inscribing with keys that stay in GlobalBoost Core.
//!
//! An inscription is revealed by spending a Taproot output through a script path whose
//! leaf holds the envelope. Two transactions do this:
//!
//! 1. **Commit** (funded and signed by GlobalBoost Core): pays one Taproot output per
//!    inscription. Each output key commits to the leaf `<session key> OP_CHECKSIG <envelope>`.
//! 2. **Reveal** (one per inscription): spends that output through the leaf, which puts
//!    the envelope on chain, and sends the first boost to the destination.
//!
//! ## Keys
//!
//! * The **internal key** of every commit output is a fresh key of the user's Core wallet
//!   (`getnewaddress bech32m` → `getaddressinfo`). Core can always sweep a commit output
//!   back through the key path from a PSBT that carries `tap_internal_key`,
//!   `tap_merkle_root` and the key's BIP-32 origin ([`recovery_psbt`]). Nothing is lost
//!   if a reveal never confirms, and no recovery key has to be backed up.
//! * GlobalBoost Core 25 only signs `<key> OP_CHECKSIG` and `multi_a` leaves, not an
//!   envelope leaf, so the leaf uses a **session key** generated for one inscription.
//!   It can only spend the commit output by revealing exactly this inscription, signs
//!   once (SIGHASH_DEFAULT, so the reveal cannot be altered), and is wiped right after.
//!
//! ## Layouts
//!
//! Every new inscription sits in input 0 at offset 0 without a pointer, so ord and
//! ord-globalboost number it as a normal (blessed) inscription even before the jubilee.
//!
//! ```text
//! plain:   in  [commit: postage + fee]
//!          out [destination: postage]
//! parent:  in  [commit: postage] [parent output: V] [fee carrier: max(fee, dust)]
//!          out [destination: postage] [parent back to the wallet: V]
//! ```
//!
//! With a parent, the reveal fee comes from a small "fee carrier" output that the commit
//! pays to the wallet, placed after the parent. Boosts leave a transaction first in, first
//! out, so the fee is taken from the carrier and the parent's boost stays at exactly the
//! same offset. (ord puts the parent first instead, which makes children cursed before
//! the jubilee.) Batches with a parent chain the reveals: each passes the parent on.

use crate::envelope::{reveal_script, Inscription, InscriptionId};
use crate::satflow::{destination, Destination, InscribedSat};
use crate::transfer::{ScriptKind, DUST_LIMIT};
use bitcoin::bip32::{DerivationPath, Fingerprint};
use bitcoin::hashes::Hash;
use bitcoin::key::{Keypair, Secp256k1, XOnlyPublicKey};
use bitcoin::psbt::Psbt;
use bitcoin::secp256k1::{rand, Message};
use bitcoin::sighash::{Prevouts, SighashCache, TapSighashType};
use bitcoin::taproot::{ControlBlock, LeafVersion, TapLeafHash, TapNodeHash, TaprootBuilder, TaprootSpendInfo};
use bitcoin::{
    absolute, transaction, Amount, OutPoint, ScriptBuf, Sequence, Transaction, TxIn, TxOut, Txid, Weight, Witness,
};
use serde::{Deserialize, Serialize};
use std::str::FromStr;
use thiserror::Error;

/// Transactions heavier than this are non-standard and do not relay.
pub const MAX_STANDARD_TX_WEIGHT: u64 = 400_000;
/// Largest content the wallet will try to inscribe in one reveal (leaves room for the
/// rest of the transaction under [`MAX_STANDARD_TX_WEIGHT`]).
pub const MAX_CONTENT_BYTES: usize = 390_000;

#[derive(Debug, Error, PartialEq)]
pub enum InscribeError {
    #[error("add at least one inscription")]
    NoItems,
    #[error("{0}")]
    Envelope(#[from] crate::envelope::EnvelopeError),
    #[error("postage must be at least {DUST_LIMIT} boosts")]
    PostageTooSmall,
    #[error("the fee rate must be above zero and below 10,000 boost/vB")]
    BadFeeRate,
    #[error("inscription {index} is too large for one standard transaction ({weight} weight units; the limit is {MAX_STANDARD_TX_WEIGHT})")]
    TooHeavy { index: usize, weight: u64 },
    #[error("could not read the recovery key from GlobalBoost Core: {0}")]
    RecoveryKey(String),
    #[error("a parent inscription needs a wallet address for the fee carrier")]
    NoCarrier,
    #[error("the commit transaction does not pay output {0} as planned")]
    CommitMismatch(usize),
    #[error("internal check failed: {0}")]
    Check(String),
    #[error("the session key for inscription {0} was already used or wiped")]
    KeyGone(usize),
    #[error("PSBT error: {0}")]
    Psbt(String),
}

/// A key in the user's GlobalBoost Core wallet, used as the internal key of commit outputs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RecoveryKey {
    pub xonly: XOnlyPublicKey,
    pub fingerprint: Fingerprint,
    pub path: DerivationPath,
}

impl RecoveryKey {
    /// Read the key from the `desc` field of `getaddressinfo` for a bech32m address,
    /// for example `tr([d34db33f/86h/1h/0h/0/5]<64 hex>)#checksum`.
    pub fn from_descriptor(desc: &str) -> Result<RecoveryKey, InscribeError> {
        let err = |m: &str| InscribeError::RecoveryKey(m.to_string());
        let body = desc.split('#').next().unwrap_or("");
        let inner =
            body.strip_prefix("tr(").and_then(|s| s.strip_suffix(')')).ok_or_else(|| err("not a tr() descriptor"))?;
        if inner.contains(',') {
            return Err(err("a tr() descriptor with scripts is not a single key"));
        }
        let (origin, key) = inner
            .strip_prefix('[')
            .and_then(|s| s.split_once(']'))
            .ok_or_else(|| err("the descriptor has no key origin; use a descriptor wallet"))?;
        let (fp, path) = origin.split_once('/').unwrap_or((origin, ""));
        let fingerprint = Fingerprint::from_str(fp).map_err(|_| err("bad fingerprint"))?;
        let path = DerivationPath::from_str(format!("m/{path}").replace("//", "/").trim_end_matches('/'))
            .map_err(|_| err("bad derivation path"))?;
        let xonly = XOnlyPublicKey::from_str(key).map_err(|_| err("not an x-only public key"))?;
        Ok(RecoveryKey { xonly, fingerprint, path })
    }
}

/// The inscription that becomes the parent. Its output must belong to the wallet.
#[derive(Debug, Clone)]
pub struct ParentSpec {
    pub id: InscriptionId,
    pub outpoint: OutPoint,
    pub txout: TxOut,
    /// Offset of the parent's boost inside `txout`.
    pub offset: u64,
    pub kind: ScriptKind,
    /// Wallet script the parent returns to after each reveal.
    pub return_script: ScriptBuf,
}

/// What to inscribe and where it goes.
#[derive(Debug, Clone)]
pub struct ItemRequest {
    pub inscription: Inscription,
    pub destination: ScriptBuf,
}

#[derive(Debug, Clone)]
pub struct BatchRequest {
    pub items: Vec<ItemRequest>,
    pub postage: u64,
    /// Reveal fee rate in boost/vB.
    pub fee_rate: f64,
    pub recovery: RecoveryKey,
    pub parent: Option<ParentSpec>,
    /// Wallet scripts for the fee carriers, one per inscription (GlobalBoost Core refuses
    /// two outputs to one address); required with a parent.
    pub carrier_scripts: Vec<ScriptBuf>,
}

/// One-time key that signs a single reveal. Wiped when dropped.
pub struct SessionKey(Option<Keypair>);

impl SessionKey {
    fn generate(secp: &Secp256k1<bitcoin::secp256k1::All>) -> SessionKey {
        SessionKey(Some(Keypair::new(secp, &mut rand::thread_rng())))
    }
    fn xonly(&self) -> Option<XOnlyPublicKey> {
        self.0.as_ref().map(|k| k.x_only_public_key().0)
    }
    pub fn wipe(&mut self) {
        if let Some(mut k) = self.0.take() {
            k.non_secure_erase();
        }
    }
    pub fn is_wiped(&self) -> bool {
        self.0.is_none()
    }
}

impl Drop for SessionKey {
    fn drop(&mut self) {
        self.wipe();
    }
}

impl std::fmt::Debug for SessionKey {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(if self.is_wiped() { "SessionKey(wiped)" } else { "SessionKey(..)" })
    }
}

/// A planned inscription with its leaf, commit output and reveal fee.
#[derive(Debug)]
pub struct PreparedItem {
    pub inscription: Inscription,
    pub destination: ScriptBuf,
    pub session_xonly: XOnlyPublicKey,
    session: SessionKey,
    pub script: ScriptBuf,
    pub spend_info: TaprootSpendInfo,
    pub control_block: ControlBlock,
    pub commit_script: ScriptBuf,
    pub commit_value: u64,
    pub reveal_fee: u64,
    pub reveal_vsize: u64,
    pub reveal_weight: u64,
    /// Fee carrier paid by the commit, only with a parent.
    pub carrier_value: Option<u64>,
}

impl PreparedItem {
    pub fn merkle_root(&self) -> Option<TapNodeHash> {
        self.spend_info.merkle_root()
    }
    pub fn leaf_hash(&self) -> TapLeafHash {
        TapLeafHash::from_script(&self.script, LeafVersion::TapScript)
    }
}

/// Where each reveal finds its inputs once the commit transaction is final.
#[derive(Debug, Clone)]
pub struct CommitLocation {
    pub txid: Txid,
    /// Output index of each item's commit output.
    pub commit_vouts: Vec<u32>,
    /// Output index of each item's fee carrier (with a parent).
    pub carrier_vouts: Vec<u32>,
}

#[derive(Debug)]
pub struct Batch {
    pub items: Vec<PreparedItem>,
    pub postage: u64,
    pub fee_rate: f64,
    pub recovery: RecoveryKey,
    pub parent: Option<ParentSpec>,
    pub carrier_scripts: Vec<ScriptBuf>,
}

fn fee_for(vsize: u64, rate: f64) -> u64 {
    (vsize as f64 * rate).ceil() as u64
}

/// A witness of the right size for an input that someone else (GlobalBoost Core) signs.
fn dummy_spend(kind: ScriptKind) -> (ScriptBuf, Witness) {
    match kind {
        ScriptKind::P2tr => (ScriptBuf::new(), Witness::from_slice(&[[0u8; 64].as_slice()])),
        ScriptKind::P2wpkh => (ScriptBuf::new(), Witness::from_slice(&[[0u8; 72].as_slice(), [0u8; 33].as_slice()])),
        ScriptKind::P2shP2wpkh => {
            (ScriptBuf::from_bytes(vec![0u8; 23]), Witness::from_slice(&[[0u8; 72].as_slice(), [0u8; 33].as_slice()]))
        }
        ScriptKind::P2pkh => (ScriptBuf::from_bytes(vec![0u8; 107]), Witness::new()),
        ScriptKind::P2wsh => (
            ScriptBuf::new(),
            Witness::from_slice(&[
                [0u8; 0].as_slice(),
                [0u8; 72].as_slice(),
                [0u8; 72].as_slice(),
                [0u8; 105].as_slice(),
            ]),
        ),
    }
}

pub fn script_kind(script: &ScriptBuf) -> ScriptKind {
    if script.is_p2tr() {
        ScriptKind::P2tr
    } else if script.is_p2wpkh() {
        ScriptKind::P2wpkh
    } else if script.is_p2wsh() {
        ScriptKind::P2wsh
    } else if script.is_p2sh() {
        ScriptKind::P2shP2wpkh
    } else {
        ScriptKind::P2pkh
    }
}

fn txin(previous_output: OutPoint) -> TxIn {
    TxIn {
        previous_output,
        script_sig: ScriptBuf::new(),
        sequence: Sequence::ENABLE_RBF_NO_LOCKTIME,
        witness: Witness::new(),
    }
}

fn unsigned_tx(input: Vec<TxIn>, output: Vec<TxOut>) -> Transaction {
    Transaction { version: transaction::Version::TWO, lock_time: absolute::LockTime::ZERO, input, output }
}

impl Batch {
    /// Generate session keys, leaves and commit outputs, and size every reveal.
    pub fn prepare(req: BatchRequest) -> Result<Batch, InscribeError> {
        if req.items.is_empty() {
            return Err(InscribeError::NoItems);
        }
        if req.postage < DUST_LIMIT {
            return Err(InscribeError::PostageTooSmall);
        }
        if !(req.fee_rate.is_finite() && req.fee_rate > 0.0 && req.fee_rate < 10_000.0) {
            return Err(InscribeError::BadFeeRate);
        }
        if req.parent.is_some() && req.carrier_scripts.len() != req.items.len() {
            return Err(InscribeError::NoCarrier);
        }
        let secp = Secp256k1::new();
        let mut items = Vec::with_capacity(req.items.len());
        for (index, item) in req.items.into_iter().enumerate() {
            item.inscription.validate()?;
            let session = SessionKey::generate(&secp);
            let session_xonly = session.xonly().expect("fresh key");
            let script = reveal_script(&session_xonly, std::slice::from_ref(&item.inscription));
            let spend_info = TaprootBuilder::new()
                .add_leaf(0, script.clone())
                .map_err(|e| InscribeError::Check(e.to_string()))?
                .finalize(&secp, req.recovery.xonly)
                .map_err(|_| InscribeError::Check("taproot tree".into()))?;
            let control_block = spend_info
                .control_block(&(script.clone(), LeafVersion::TapScript))
                .ok_or_else(|| InscribeError::Check("control block".into()))?;
            let commit_script = ScriptBuf::new_p2tr_tweaked(spend_info.output_key());

            // Size the reveal with dummy signatures.
            let mut commit_witness = Witness::new();
            commit_witness.push([0u8; 64]);
            commit_witness.push(script.as_bytes());
            commit_witness.push(control_block.serialize());
            let mut inputs = vec![TxIn { witness: commit_witness, ..txin(OutPoint::null()) }];
            let mut outputs =
                vec![TxOut { value: Amount::from_sat(req.postage), script_pubkey: item.destination.clone() }];
            if let Some(p) = &req.parent {
                let kind = if index == 0 { p.kind } else { script_kind(&p.return_script) };
                let (script_sig, witness) = dummy_spend(kind);
                inputs.push(TxIn { script_sig, witness, ..txin(OutPoint::null()) });
                let (script_sig, witness) = dummy_spend(ScriptKind::P2tr);
                inputs.push(TxIn { script_sig, witness, ..txin(OutPoint::null()) });
                outputs.push(TxOut { value: p.txout.value, script_pubkey: p.return_script.clone() });
            }
            let weight = unsigned_tx(inputs, outputs).weight().to_wu();
            if weight > MAX_STANDARD_TX_WEIGHT {
                return Err(InscribeError::TooHeavy { index, weight });
            }
            let reveal_vsize = weight.div_ceil(4);
            let reveal_fee = fee_for(reveal_vsize, req.fee_rate);
            let (commit_value, carrier_value) = match &req.parent {
                None => (req.postage + reveal_fee, None),
                Some(_) => (req.postage, Some(reveal_fee.max(DUST_LIMIT))),
            };
            items.push(PreparedItem {
                inscription: item.inscription,
                destination: item.destination,
                session_xonly,
                session,
                script,
                spend_info,
                control_block,
                commit_script,
                commit_value,
                reveal_fee: carrier_value.unwrap_or(reveal_fee),
                reveal_vsize,
                reveal_weight: weight,
                carrier_value,
            });
        }
        Ok(Batch {
            items,
            postage: req.postage,
            fee_rate: req.fee_rate,
            recovery: req.recovery,
            parent: req.parent,
            carrier_scripts: req.carrier_scripts,
        })
    }

    /// Outputs the commit transaction must pay, in this order: one commit output per
    /// inscription, then (with a parent) one fee carrier per inscription.
    pub fn commit_outputs(&self) -> Vec<TxOut> {
        let mut out: Vec<TxOut> = self
            .items
            .iter()
            .map(|i| TxOut { value: Amount::from_sat(i.commit_value), script_pubkey: i.commit_script.clone() })
            .collect();
        if self.parent.is_some() {
            out.extend(self.items.iter().zip(&self.carrier_scripts).filter_map(|(i, script)| {
                Some(TxOut { value: Amount::from_sat(i.carrier_value?), script_pubkey: script.clone() })
            }));
        }
        out
    }

    /// Find this batch's outputs in a commit transaction and check their values.
    pub fn locate(&self, commit: &Transaction) -> Result<CommitLocation, InscribeError> {
        let find = |txout: &TxOut, taken: &[u32]| {
            commit
                .output
                .iter()
                .enumerate()
                .position(|(i, o)| o == txout && !taken.contains(&(i as u32)))
                .map(|i| i as u32)
        };
        let wanted = self.commit_outputs();
        let mut taken = Vec::new();
        for (i, o) in wanted.iter().enumerate() {
            taken.push(find(o, &taken).ok_or(InscribeError::CommitMismatch(i))?);
        }
        let n = self.items.len();
        Ok(CommitLocation {
            txid: commit.compute_txid(),
            commit_vouts: taken[..n].to_vec(),
            carrier_vouts: taken[n..].to_vec(),
        })
    }

    /// The reveal for item `i` as a PSBT, before any signature. `parent_input` is where
    /// the parent sits now: its original output for the first reveal, the previous
    /// reveal's output 1 after that.
    pub fn reveal_psbt(
        &self,
        i: usize,
        at: &CommitLocation,
        parent_input: Option<(OutPoint, TxOut)>,
    ) -> Result<Psbt, InscribeError> {
        let item = self.items.get(i).ok_or(InscribeError::NoItems)?;
        let commit_txout =
            TxOut { value: Amount::from_sat(item.commit_value), script_pubkey: item.commit_script.clone() };
        let mut inputs = vec![txin(OutPoint { txid: at.txid, vout: at.commit_vouts[i] })];
        let mut prevouts = vec![commit_txout.clone()];
        let mut outputs =
            vec![TxOut { value: Amount::from_sat(self.postage), script_pubkey: item.destination.clone() }];
        if let Some(p) = &self.parent {
            let (outpoint, txout) = parent_input.ok_or_else(|| InscribeError::Check("parent input missing".into()))?;
            let carrier_value = item.carrier_value.ok_or(InscribeError::NoCarrier)?;
            let carrier_script = self.carrier_scripts.get(i).cloned().ok_or(InscribeError::NoCarrier)?;
            inputs.push(txin(outpoint));
            prevouts.push(txout.clone());
            inputs.push(txin(OutPoint { txid: at.txid, vout: at.carrier_vouts[i] }));
            prevouts.push(TxOut { value: Amount::from_sat(carrier_value), script_pubkey: carrier_script });
            outputs.push(TxOut { value: txout.value, script_pubkey: p.return_script.clone() });
        }
        let tx = unsigned_tx(inputs, outputs);
        self.check_reveal_flow(i, &tx, &prevouts)?;
        let mut psbt = Psbt::from_unsigned_tx(tx).map_err(|e| InscribeError::Psbt(e.to_string()))?;
        for (n, prev) in prevouts.into_iter().enumerate() {
            psbt.inputs[n].witness_utxo = Some(prev);
        }
        let inp = &mut psbt.inputs[0];
        inp.tap_internal_key = Some(self.recovery.xonly);
        inp.tap_merkle_root = item.merkle_root();
        inp.tap_scripts.insert(item.control_block.clone(), (item.script.clone(), LeafVersion::TapScript));
        // The internal key's origin is left out on purpose: with it, GlobalBoost Core would
        // sign the commit input through the key path and the inscription would not appear.
        Ok(psbt)
    }

    /// The new inscription must land on output 0 and the parent must come back whole.
    fn check_reveal_flow(&self, i: usize, tx: &Transaction, prevouts: &[TxOut]) -> Result<(), InscribeError> {
        let ins: Vec<u64> = prevouts.iter().map(|o| o.value.to_sat()).collect();
        let outs: Vec<u64> = tx.output.iter().map(|o| o.value.to_sat()).collect();
        let new = destination(&ins, &outs, InscribedSat { input_index: 0, offset: 0 })
            .map_err(|e| InscribeError::Check(e.to_string()))?;
        if new != (Destination::Output { index: 0, offset: 0 }) {
            return Err(InscribeError::Check(format!("inscription {i} would not land on the destination")));
        }
        if let Some(p) = &self.parent {
            let d = destination(&ins, &outs, InscribedSat { input_index: 1, offset: p.offset })
                .map_err(|e| InscribeError::Check(e.to_string()))?;
            if d != (Destination::Output { index: 1, offset: p.offset }) {
                return Err(InscribeError::Check("the parent inscription would move".into()));
            }
        }
        let fee = ins
            .iter()
            .sum::<u64>()
            .checked_sub(outs.iter().sum())
            .ok_or_else(|| InscribeError::Check("outputs exceed inputs".into()))?;
        if fee != self.items[i].reveal_fee {
            return Err(InscribeError::Check(format!("reveal fee {fee} differs from the plan")));
        }
        Ok(())
    }

    /// Sign input 0 of reveal `i` with its session key, finalize that input, then wipe
    /// the key. Other inputs (parent, fee carrier) are left for GlobalBoost Core.
    pub fn sign_reveal(&mut self, i: usize, psbt: &mut Psbt) -> Result<(), InscribeError> {
        let secp = Secp256k1::new();
        let item = self.items.get_mut(i).ok_or(InscribeError::NoItems)?;
        let mut keypair = item.session.0.ok_or(InscribeError::KeyGone(i))?;
        let prevouts: Vec<TxOut> = psbt
            .inputs
            .iter()
            .map(|p| p.witness_utxo.clone().ok_or_else(|| InscribeError::Check("input value missing".into())))
            .collect::<Result<_, _>>()?;
        if psbt.unsigned_tx.input[0].previous_output.txid == Txid::all_zeros() {
            return Err(InscribeError::Check("the reveal does not spend a commit output".into()));
        }
        let leaf_hash = item.leaf_hash();
        let sighash = SighashCache::new(&psbt.unsigned_tx)
            .taproot_script_spend_signature_hash(0, &Prevouts::All(&prevouts), leaf_hash, TapSighashType::Default)
            .map_err(|e| InscribeError::Psbt(e.to_string()))?;
        let msg = Message::from_digest(sighash.to_byte_array());
        let sig = secp.sign_schnorr(&msg, &keypair);
        keypair.non_secure_erase();
        secp.verify_schnorr(&sig, &msg, &item.session_xonly).map_err(|_| InscribeError::Check("signature".into()))?;
        let mut w = Witness::new();
        w.push(sig.as_ref());
        w.push(item.script.as_bytes());
        w.push(item.control_block.serialize());
        let inp = &mut psbt.inputs[0];
        inp.final_script_witness = Some(w);
        inp.tap_scripts.clear();
        inp.tap_internal_key = None;
        inp.tap_merkle_root = None;
        inp.tap_key_origins.clear();
        item.session.wipe();
        Ok(())
    }

    /// Wipe every session key that has not signed yet (for example when a draft is discarded).
    pub fn wipe_keys(&mut self) {
        for i in &mut self.items {
            i.session.wipe();
        }
    }

    /// What is needed later to sweep the commit outputs back with GlobalBoost Core.
    pub fn recovery_info(&self, at: &CommitLocation) -> Vec<RecoveryInput> {
        self.items
            .iter()
            .zip(&at.commit_vouts)
            .map(|(item, vout)| RecoveryInput {
                outpoint: format!("{}:{}", at.txid, vout),
                value: item.commit_value,
                script_pubkey: hex::encode(item.commit_script.as_bytes()),
                merkle_root: item.merkle_root().map(|m| m.to_string()).unwrap_or_default(),
                internal_key: self.recovery.xonly.to_string(),
                fingerprint: self.recovery.fingerprint.to_string(),
                path: self.recovery.path.to_string(),
            })
            .collect()
    }
}

/// One commit output and how GlobalBoost Core can spend it through the key path.
/// Contains no secret.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct RecoveryInput {
    pub outpoint: String,
    pub value: u64,
    pub script_pubkey: String,
    pub merkle_root: String,
    pub internal_key: String,
    pub fingerprint: String,
    pub path: String,
}

/// Sweep commit outputs back to `to` through the key path. GlobalBoost Core signs it
/// with `walletprocesspsbt` because the PSBT names its key (internal key + BIP-32 origin)
/// and the script tree's merkle root, which Core uses for the Taproot tweak.
pub fn recovery_psbt(inputs: &[RecoveryInput], to: ScriptBuf, fee_rate: f64) -> Result<Psbt, InscribeError> {
    if inputs.is_empty() {
        return Err(InscribeError::NoItems);
    }
    if !(fee_rate.is_finite() && fee_rate > 0.0 && fee_rate < 10_000.0) {
        return Err(InscribeError::BadFeeRate);
    }
    let bad = |m: &str| InscribeError::Psbt(m.to_string());
    let mut txins = Vec::new();
    let mut total = 0u64;
    for r in inputs {
        let (txid, vout) = r.outpoint.split_once(':').ok_or_else(|| bad("outpoint"))?;
        txins.push(TxIn {
            witness: Witness::from_slice(&[[0u8; 64].as_slice()]),
            ..txin(OutPoint {
                txid: Txid::from_str(txid).map_err(|_| bad("txid"))?,
                vout: vout.parse().map_err(|_| bad("vout"))?,
            })
        });
        total += r.value;
    }
    let mut tx = unsigned_tx(txins, vec![TxOut { value: Amount::ZERO, script_pubkey: to }]);
    let fee = fee_for(tx.weight().to_wu().div_ceil(4), fee_rate);
    let value = total
        .checked_sub(fee)
        .filter(|v| *v >= DUST_LIMIT)
        .ok_or_else(|| bad("the outputs are too small to pay the fee"))?;
    tx.output[0].value = Amount::from_sat(value);
    for i in &mut tx.input {
        i.witness = Witness::new();
    }
    let mut psbt = Psbt::from_unsigned_tx(tx).map_err(|e| InscribeError::Psbt(e.to_string()))?;
    for (n, r) in inputs.iter().enumerate() {
        let xonly = XOnlyPublicKey::from_str(&r.internal_key).map_err(|_| bad("internal key"))?;
        let inp = &mut psbt.inputs[n];
        inp.witness_utxo = Some(TxOut {
            value: Amount::from_sat(r.value),
            script_pubkey: ScriptBuf::from_bytes(hex::decode(&r.script_pubkey).map_err(|_| bad("script"))?),
        });
        inp.tap_internal_key = Some(xonly);
        if !r.merkle_root.is_empty() {
            inp.tap_merkle_root = Some(TapNodeHash::from_str(&r.merkle_root).map_err(|_| bad("merkle root"))?);
        }
        inp.tap_key_origins.insert(
            xonly,
            (
                vec![],
                (
                    Fingerprint::from_str(&r.fingerprint).map_err(|_| bad("fingerprint"))?,
                    DerivationPath::from_str(&r.path).map_err(|_| bad("path"))?,
                ),
            ),
        );
    }
    Ok(psbt)
}

/// Encode a PSBT as base64 for GlobalBoost Core and the review screen.
pub fn psbt_base64(psbt: &Psbt) -> String {
    use base64::Engine;
    base64::engine::general_purpose::STANDARD.encode(psbt.serialize())
}

pub fn psbt_from_base64(s: &str) -> Result<Psbt, InscribeError> {
    use base64::Engine;
    let bytes =
        base64::engine::general_purpose::STANDARD.decode(s.trim()).map_err(|e| InscribeError::Psbt(e.to_string()))?;
    Psbt::deserialize(&bytes).map_err(|e| InscribeError::Psbt(e.to_string()))
}

pub fn tx_from_hex(h: &str) -> Result<Transaction, InscribeError> {
    let bytes = hex::decode(h.trim()).map_err(|e| InscribeError::Psbt(e.to_string()))?;
    bitcoin::consensus::deserialize(&bytes).map_err(|e| InscribeError::Psbt(e.to_string()))
}

pub fn tx_to_hex(tx: &Transaction) -> String {
    hex::encode(bitcoin::consensus::serialize(tx))
}

/// Weight of a transaction as a plain number (for the review screen).
pub fn weight_of(tx: &Transaction) -> u64 {
    let w: Weight = tx.weight();
    w.to_wu()
}

/// Reasons ord-globalboost would number an inscription as cursed (negative) before the
/// jubilee height. The wallet's own layouts avoid all of them except those listed here.
pub fn curse_risks(ins: &Inscription, reinscription: bool) -> Vec<&'static str> {
    let mut r = Vec::new();
    if ins.metadata.as_ref().is_some_and(|m| m.len() > crate::envelope::MAX_PUSH) {
        r.push(
            "Metadata over 520 bytes is split into several pushes, which ord-globalboost counts as a duplicate field.",
        );
    }
    if ins.parents.len() > 1 {
        r.push("More than one parent repeats the parent tag, which ord-globalboost counts as a duplicate field.");
    }
    if ins.pointer.is_some() {
        r.push("A pointer tag curses the inscription before the jubilee.");
    }
    if reinscription {
        r.push("A reinscription on a boost that already carries a blessed inscription is cursed before the jubilee.");
    }
    r
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::envelope::parse_transaction;
    use bitcoin::secp256k1::{schnorr, SecretKey};

    fn recovery() -> RecoveryKey {
        let secp = Secp256k1::new();
        let kp = Keypair::from_secret_key(&secp, &SecretKey::from_slice(&[3u8; 32]).unwrap());
        RecoveryKey::from_descriptor(&format!("tr([d34db33f/86h/1h/0h/0/5]{})#abcd1234", kp.x_only_public_key().0))
            .unwrap()
    }

    fn p2tr(n: u8) -> ScriptBuf {
        let secp = Secp256k1::new();
        let kp = Keypair::from_secret_key(&secp, &SecretKey::from_slice(&[n; 32]).unwrap());
        ScriptBuf::new_p2tr(&secp, kp.x_only_public_key().0, None)
    }

    fn req(n: usize, parent: Option<ParentSpec>) -> BatchRequest {
        BatchRequest {
            items: (0..n)
                .map(|i| ItemRequest {
                    inscription: Inscription::new("text/plain;charset=utf-8", format!("hello {i}").into_bytes()),
                    destination: p2tr(9),
                })
                .collect(),
            postage: 10_000,
            fee_rate: 2.0,
            recovery: recovery(),
            carrier_scripts: if parent.is_some() { (0..n).map(|i| p2tr(20 + i as u8)).collect() } else { vec![] },
            parent,
        }
    }

    fn fake_commit(batch: &Batch) -> Transaction {
        let mut outs = batch.commit_outputs();
        outs.push(TxOut { value: Amount::from_sat(5_000_000), script_pubkey: p2tr(12) }); // change
        outs.rotate_right(1); // change first: locate() must not assume positions
        unsigned_tx(vec![txin(OutPoint { txid: Txid::from_byte_array([1; 32]), vout: 0 })], outs)
    }

    #[test]
    fn descriptor_parsing() {
        let r = recovery();
        assert_eq!(r.fingerprint.to_string(), "d34db33f");
        assert_eq!(r.path.to_string(), "86'/1'/0'/0/5");
        assert!(RecoveryKey::from_descriptor("wpkh([d34db33f/84h/1h/0h/0/1]02aa)#x").is_err());
        assert!(RecoveryKey::from_descriptor("tr(abcd)").is_err(), "no origin");
    }

    #[test]
    fn plain_reveal_is_signed_and_carries_the_envelope() {
        let mut batch = Batch::prepare(req(1, None)).unwrap();
        let item = &batch.items[0];
        assert_eq!(item.commit_value, 10_000 + item.reveal_fee);
        assert!(item.reveal_fee >= item.reveal_vsize * 2);
        let commit = fake_commit(&batch);
        let at = batch.locate(&commit).unwrap();
        assert_eq!(at.commit_vouts, vec![1]);
        let mut psbt = batch.reveal_psbt(0, &at, None).unwrap();
        assert_eq!(psbt.inputs[0].tap_scripts.len(), 1);
        assert!(psbt.inputs[0].tap_key_origins.is_empty(), "Core must not key-path sign the reveal");
        batch.sign_reveal(0, &mut psbt).unwrap();
        assert!(batch.items[0].session.is_wiped());
        assert_eq!(batch.sign_reveal(0, &mut psbt.clone()), Err(InscribeError::KeyGone(0)));

        let tx = psbt.clone().extract_tx().unwrap();
        // Witness: signature, leaf, control block; the control block proves the leaf.
        let w = &tx.input[0].witness;
        assert_eq!(w.len(), 3);
        let secp = Secp256k1::verification_only();
        let cb = ControlBlock::decode(w.nth(2).unwrap()).unwrap();
        let out_key = XOnlyPublicKey::from_slice(&batch.items[0].commit_script.as_bytes()[2..]).unwrap();
        assert!(cb.verify_taproot_commitment(&secp, out_key, bitcoin::Script::from_bytes(w.nth(1).unwrap())));
        let sig = schnorr::Signature::from_slice(w.nth(0).unwrap()).unwrap();
        let sighash = SighashCache::new(&tx)
            .taproot_script_spend_signature_hash(
                0,
                &Prevouts::All(&[commit.output[1].clone()]),
                batch.items[0].leaf_hash(),
                TapSighashType::Default,
            )
            .unwrap();
        secp.verify_schnorr(&sig, &Message::from_digest(sighash.to_byte_array()), &batch.items[0].session_xonly)
            .unwrap();
        // The size estimate matches the real transaction.
        assert_eq!(tx.weight().to_wu().div_ceil(4), batch.items[0].reveal_vsize);
        let parsed = parse_transaction(&tx);
        assert_eq!(parsed.len(), 1);
        assert_eq!(parsed[0].inscription.body.as_deref(), Some(b"hello 0".as_slice()));
        assert_eq!(tx.output[0].value.to_sat(), 10_000);
    }

    #[test]
    fn parent_layout_keeps_child_first_and_parent_in_place() {
        let parent = ParentSpec {
            id: "6fb976ab49dcec017f1e201e84395983204ae1a7c2abf7ced0a85d692e442799i0".parse().unwrap(),
            outpoint: OutPoint { txid: Txid::from_byte_array([2; 32]), vout: 0 },
            txout: TxOut { value: Amount::from_sat(10_000), script_pubkey: p2tr(13) },
            offset: 0,
            kind: ScriptKind::P2tr,
            return_script: p2tr(14),
        };
        let mut batch = Batch::prepare(req(2, Some(parent.clone()))).unwrap();
        assert_eq!(batch.items[0].commit_value, 10_000, "postage only; the carrier pays the fee");
        assert!(batch.items[0].carrier_value.unwrap() >= DUST_LIMIT);
        assert_eq!(batch.commit_outputs().len(), 4);
        let commit = fake_commit(&batch);
        let at = batch.locate(&commit).unwrap();
        let mut r0 = batch.reveal_psbt(0, &at, Some((parent.outpoint, parent.txout.clone()))).unwrap();
        assert_eq!(r0.unsigned_tx.input.len(), 3);
        assert_eq!(r0.unsigned_tx.output[1].value.to_sat(), 10_000, "parent value returned whole");
        batch.sign_reveal(0, &mut r0).unwrap();
        // Chain: the second reveal spends the first reveal's parent output.
        let next = OutPoint { txid: r0.unsigned_tx.compute_txid(), vout: 1 };
        let r1 = batch.reveal_psbt(1, &at, Some((next, r0.unsigned_tx.output[1].clone()))).unwrap();
        assert_eq!(r1.unsigned_tx.input[1].previous_output, next);
        assert!(batch.reveal_psbt(0, &at, None).is_err(), "parent input required");
    }

    #[test]
    fn rejects_bad_requests() {
        let mut r = req(1, None);
        r.postage = 100;
        assert_eq!(Batch::prepare(r).unwrap_err(), InscribeError::PostageTooSmall);
        let mut r = req(1, None);
        r.fee_rate = 0.0;
        assert_eq!(Batch::prepare(r).unwrap_err(), InscribeError::BadFeeRate);
        let mut r = req(1, None);
        r.items[0].inscription.body = Some(vec![0u8; 1_700_000]);
        assert!(matches!(Batch::prepare(r).unwrap_err(), InscribeError::TooHeavy { .. }));
        assert_eq!(Batch::prepare(req(0, None)).unwrap_err(), InscribeError::NoItems);
    }

    #[test]
    fn locate_rejects_a_changed_commit() {
        let batch = Batch::prepare(req(1, None)).unwrap();
        let mut commit = fake_commit(&batch);
        commit.output[1].value = Amount::from_sat(1);
        assert_eq!(batch.locate(&commit).unwrap_err(), InscribeError::CommitMismatch(0));
    }

    #[test]
    fn recovery_psbt_names_the_core_key() {
        let batch = Batch::prepare(req(2, None)).unwrap();
        let at = batch.locate(&fake_commit(&batch)).unwrap();
        let info = batch.recovery_info(&at);
        let psbt = recovery_psbt(&info, p2tr(15), 1.0).unwrap();
        assert_eq!(psbt.inputs.len(), 2);
        let inp = &psbt.inputs[0];
        assert_eq!(inp.tap_internal_key, Some(batch.recovery.xonly));
        assert_eq!(inp.tap_merkle_root, batch.items[0].merkle_root());
        let (_, (fp, path)) = &inp.tap_key_origins[&batch.recovery.xonly];
        assert_eq!(fp.to_string(), "d34db33f");
        assert_eq!(path.to_string(), "86'/1'/0'/0/5");
        let total: u64 = batch.items.iter().map(|i| i.commit_value).sum();
        assert!(psbt.unsigned_tx.output[0].value.to_sat() < total);
        // Round trip through base64.
        assert_eq!(psbt_from_base64(&psbt_base64(&psbt)).unwrap(), psbt);
    }

    #[test]
    fn curse_risks_are_listed() {
        let mut i = Inscription::new("text/plain", b"x".to_vec());
        assert!(curse_risks(&i, false).is_empty());
        i.metadata = Some(vec![0; 600]);
        assert_eq!(curse_risks(&i, true).len(), 2);
    }
}
