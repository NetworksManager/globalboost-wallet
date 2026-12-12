//! Find new inscriptions in a transaction and where ord puts them, without a server.
//!
//! The wallet reads the transactions that created its own coins (GlobalBoost Core keeps
//! them with their witnesses) and applies ord's rules for new inscriptions: an envelope
//! in input `k` inscribes the first boost of that input, or the boost its pointer names when
//! the pointer is inside the outputs, and boosts move first in, first out. This finds
//! inscriptions made into the wallet (its own and ones sent to it at creation) before
//! any indexer has seen them, so they are frozen right away. Inscriptions that arrived
//! by a later transfer still come from Ordpool.

use crate::envelope::{kind_for, parse_transaction, ParsedEnvelope};
use crate::satflow::{destination, Destination, InscribedSat};
use bitcoin::Transaction;
use serde::Serialize;

/// A new inscription and the output it lands in.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct Genesis {
    pub id: String,
    /// `txid:vout:offset`, or `None` when it goes to the miner as fee.
    pub satpoint: Option<String>,
    pub content_type: Option<String>,
    pub content_length: Option<u64>,
    pub kind: &'static str,
    pub parents: Vec<String>,
    pub delegate: Option<String>,
    /// Encrypted with [`crate::sealed`].
    pub sealed: bool,
    /// ord-globalboost would number it as cursed (negative) before the jubilee.
    pub cursed_before_jubilee: bool,
}

fn absolute_offset(env: &ParsedEnvelope, input_values: &[Option<u64>], total_out: u64) -> Option<u64> {
    if let Some(p) = env.inscription.pointer.filter(|p| *p < total_out) {
        return Some(p);
    }
    input_values[..env.input].iter().try_fold(0u64, |acc, v| Some(acc + (*v)?))
}

/// Every new inscription in `tx` and where it lands. `input_values[i]` is the value of
/// input `i` when known; only inscriptions in input 0 or with a pointer can be placed
/// without them.
pub fn genesis(tx: &Transaction, input_values: &[Option<u64>]) -> Vec<Genesis> {
    let txid = tx.compute_txid();
    let outs: Vec<u64> = tx.output.iter().map(|o| o.value.to_sat()).collect();
    let total_out: u64 = outs.iter().sum();
    let mut values = input_values.to_vec();
    values.resize(tx.input.len(), None);
    let envelopes = parse_transaction(tx);
    let mut seen_inputs = std::collections::BTreeSet::new();
    envelopes
        .iter()
        .map(|env| {
            let first_in_input = seen_inputs.insert(env.input);
            let satpoint = absolute_offset(env, &values, total_out).and_then(|abs| {
                // Place the absolute offset among the outputs.
                match destination(&[abs + 1], &outs, InscribedSat { input_index: 0, offset: abs }) {
                    Ok(Destination::Output { index, offset }) => Some(format!("{txid}:{index}:{offset}")),
                    _ => None,
                }
            });
            let ct = env.inscription.content_type_str().map(String::from);
            Genesis {
                id: env.id(txid).to_string(),
                satpoint,
                kind: kind_for(ct.as_deref()),
                sealed: ct.as_deref() == Some(crate::sealed::CONTENT_TYPE),
                content_type: ct,
                content_length: env.inscription.body.as_ref().map(|b| b.len() as u64),
                parents: env.inscription.parents.iter().map(|p| p.to_string()).collect(),
                delegate: env.inscription.delegate.map(|d| d.to_string()),
                cursed_before_jubilee: env.input != 0
                    || !first_in_input
                    || env.pushnum
                    || env.duplicate_field
                    || env.incomplete_field
                    || env.unrecognized_even_field
                    || env.inscription.pointer.is_some(),
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::envelope::{reveal_script, Inscription};
    use bitcoin::secp256k1::{Keypair, Secp256k1, SecretKey};
    use bitcoin::{absolute, transaction, Amount, OutPoint, ScriptBuf, Sequence, TxIn, TxOut, Witness};

    fn input(ins: &[Inscription]) -> TxIn {
        let secp = Secp256k1::new();
        let k = Keypair::from_secret_key(&secp, &SecretKey::from_slice(&[1u8; 32]).unwrap()).x_only_public_key().0;
        let mut w = Witness::new();
        if !ins.is_empty() {
            w.push([0u8; 64]);
            w.push(reveal_script(&k, ins).as_bytes());
            w.push([0xc0u8; 33]);
        }
        TxIn { previous_output: OutPoint::null(), script_sig: ScriptBuf::new(), sequence: Sequence::MAX, witness: w }
    }

    fn tx(inputs: Vec<TxIn>, outs: &[u64]) -> Transaction {
        Transaction {
            version: transaction::Version::TWO,
            lock_time: absolute::LockTime::ZERO,
            input: inputs,
            output: outs
                .iter()
                .map(|v| TxOut { value: Amount::from_sat(*v), script_pubkey: ScriptBuf::new() })
                .collect(),
        }
    }

    #[test]
    fn first_input_needs_no_values() {
        let t = tx(vec![input(&[Inscription::new("image/png", vec![1, 2])])], &[10_000]);
        let g = genesis(&t, &[None]);
        assert_eq!(g.len(), 1);
        assert_eq!(g[0].satpoint.as_deref(), Some(format!("{}:0:0", t.compute_txid()).as_str()));
        assert_eq!(g[0].kind, "image");
        assert!(!g[0].cursed_before_jubilee);
    }

    #[test]
    fn later_inputs_need_values_and_are_cursed_early() {
        let t = tx(vec![input(&[]), input(&[Inscription::new("text/plain", b"x".to_vec())])], &[5_000, 5_000]);
        assert_eq!(genesis(&t, &[None, Some(1)])[0].satpoint, None, "unknown value before it");
        let g = genesis(&t, &[Some(6_000), Some(4_000)]);
        assert_eq!(g[0].satpoint.as_deref(), Some(format!("{}:1:1000", t.compute_txid()).as_str()));
        assert!(g[0].cursed_before_jubilee);
    }

    #[test]
    fn pointer_and_fee() {
        let mut ins = Inscription::new("text/plain", b"x".to_vec());
        ins.pointer = Some(7_000);
        let t = tx(vec![input(&[ins])], &[5_000, 5_000]);
        assert_eq!(genesis(&t, &[None])[0].satpoint.as_deref(), Some(format!("{}:1:2000", t.compute_txid()).as_str()));
        // No outputs: the inscription goes to the miner.
        let t = tx(vec![input(&[Inscription::new("text/plain", b"x".to_vec())])], &[]);
        assert_eq!(genesis(&t, &[None])[0].satpoint, None);
    }

    #[test]
    fn sealed_flag() {
        let t = tx(vec![input(&[Inscription::new(crate::sealed::CONTENT_TYPE, vec![0; 50])])], &[546]);
        assert!(genesis(&t, &[None])[0].sealed);
    }
}
