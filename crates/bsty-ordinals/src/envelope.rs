//! The ord inscription envelope: building it into a tapscript and reading it back.
//!
//! ```text
//! <session key> OP_CHECKSIG
//! OP_FALSE OP_IF
//!   "ord"
//!   1  <content type>
//!   9  <content encoding>
//!   7  <metaprotocol>
//!   3  <parent id>          (one push per parent)
//!   11 <delegate id>
//!   2  <pointer>
//!   5  <metadata chunk> ... (CBOR, 520-byte chunks, tag repeated)
//!   0  <body chunk> <body chunk> ...
//! OP_ENDIF
//! ```
//!
//! Tags and their order follow `ordinals/ord` (`src/inscriptions/inscription.rs` and
//! `envelope.rs`) and GlobalBoost/ord-globalboost, so inscriptions made here index the same
//! way in ord, ord-globalboost and Ordpool GlobalBoost. Every tag is pushed with
//! `OP_PUSHBYTES_1`, never `OP_1`..`OP_16`, because ord curses "pushnum" envelopes.

use bitcoin::opcodes::{all as op, OP_FALSE};
use bitcoin::script::{Builder, Instruction, PushBytesBuf};
use bitcoin::{Script, ScriptBuf, Transaction, Txid};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fmt;
use std::str::FromStr;
use thiserror::Error;

pub const PROTOCOL_ID: [u8; 3] = *b"ord";
/// Largest data push allowed in tapscript; bodies and metadata are split at this size.
pub const MAX_PUSH: usize = 520;

pub const TAG_BODY: u8 = 0;
pub const TAG_CONTENT_TYPE: u8 = 1;
pub const TAG_POINTER: u8 = 2;
pub const TAG_PARENT: u8 = 3;
pub const TAG_METADATA: u8 = 5;
pub const TAG_METAPROTOCOL: u8 = 7;
pub const TAG_CONTENT_ENCODING: u8 = 9;
pub const TAG_DELEGATE: u8 = 11;

#[derive(Debug, Error, PartialEq, Eq)]
pub enum EnvelopeError {
    #[error("an inscription id looks like <64 hex characters>i<number>")]
    BadId,
    #[error("the content type is too long")]
    ContentTypeTooLong,
    #[error("an inscription needs content, a delegate, or both")]
    Empty,
}

/// `<txid>i<index>`: the reveal transaction and the position of the envelope in it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct InscriptionId {
    pub txid: Txid,
    pub index: u32,
}

impl InscriptionId {
    /// Wire form used in parent and delegate tags: the txid's 32 bytes in internal
    /// (little-endian) order, then the index little-endian with trailing zero bytes removed.
    pub fn to_tag_value(&self) -> Vec<u8> {
        use bitcoin::hashes::Hash;
        let mut v = self.txid.to_byte_array().to_vec();
        let mut index = self.index.to_le_bytes().to_vec();
        while index.last() == Some(&0) {
            index.pop();
        }
        v.extend(index);
        v
    }

    /// Inverse of [`to_tag_value`](Self::to_tag_value), with ord's acceptance rules.
    pub fn from_tag_value(value: &[u8]) -> Option<InscriptionId> {
        use bitcoin::hashes::Hash;
        if value.len() < 32 || value.len() > 36 {
            return None;
        }
        let (txid, index) = value.split_at(32);
        if let Some(last) = index.last() {
            // Fixed 4-byte form may carry trailing zeros; variable length may not.
            if index.len() != 4 && *last == 0 {
                return None;
            }
        }
        let mut le = [0u8; 4];
        le[..index.len()].copy_from_slice(index);
        Some(InscriptionId { txid: Txid::from_byte_array(txid.try_into().ok()?), index: u32::from_le_bytes(le) })
    }
}

impl fmt::Display for InscriptionId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}i{}", self.txid, self.index)
    }
}

impl FromStr for InscriptionId {
    type Err = EnvelopeError;
    fn from_str(s: &str) -> Result<Self, Self::Err> {
        let (txid, index) = s.trim().split_once('i').ok_or(EnvelopeError::BadId)?;
        if txid.len() != 64 || index.is_empty() || !index.chars().all(|c| c.is_ascii_digit()) {
            return Err(EnvelopeError::BadId);
        }
        Ok(InscriptionId {
            txid: Txid::from_str(txid).map_err(|_| EnvelopeError::BadId)?,
            index: index.parse().map_err(|_| EnvelopeError::BadId)?,
        })
    }
}

impl Serialize for InscriptionId {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.collect_str(self)
    }
}

impl<'de> Deserialize<'de> for InscriptionId {
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        let s = String::deserialize(d)?;
        s.parse().map_err(serde::de::Error::custom)
    }
}

/// One inscription's fields. Everything here becomes public when it is revealed.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Inscription {
    pub content_type: Option<Vec<u8>>,
    pub content_encoding: Option<Vec<u8>>,
    pub metaprotocol: Option<Vec<u8>>,
    pub parents: Vec<InscriptionId>,
    pub delegate: Option<InscriptionId>,
    /// Boost offset in the reveal's outputs. Curses the inscription before the jubilee,
    /// so the wallet never sets it; kept for parsing.
    pub pointer: Option<u64>,
    /// CBOR.
    pub metadata: Option<Vec<u8>>,
    pub body: Option<Vec<u8>>,
}

impl Inscription {
    pub fn new(content_type: &str, body: Vec<u8>) -> Inscription {
        Inscription { content_type: Some(content_type.as_bytes().to_vec()), body: Some(body), ..Default::default() }
    }

    pub fn validate(&self) -> Result<(), EnvelopeError> {
        if self.body.is_none() && self.delegate.is_none() {
            return Err(EnvelopeError::Empty);
        }
        if self.content_type.as_ref().is_some_and(|c| c.len() > MAX_PUSH) {
            return Err(EnvelopeError::ContentTypeTooLong);
        }
        Ok(())
    }

    pub fn content_type_str(&self) -> Option<&str> {
        std::str::from_utf8(self.content_type.as_deref()?).ok()
    }

    /// Append `OP_FALSE OP_IF "ord" ... OP_ENDIF` to `builder`.
    pub fn append_to(&self, builder: Builder) -> Builder {
        fn push(b: Builder, data: &[u8]) -> Builder {
            let buf = PushBytesBuf::try_from(data.to_vec()).expect("pushes are at most 520 bytes");
            b.push_slice(buf)
        }
        let tag = |b: Builder, t: u8, value: &[u8]| push(push(b, &[t]), value);

        let mut b = builder.push_opcode(OP_FALSE).push_opcode(op::OP_IF);
        b = push(b, &PROTOCOL_ID);
        if let Some(ct) = &self.content_type {
            b = tag(b, TAG_CONTENT_TYPE, ct);
        }
        if let Some(enc) = &self.content_encoding {
            b = tag(b, TAG_CONTENT_ENCODING, enc);
        }
        if let Some(mp) = &self.metaprotocol {
            b = tag(b, TAG_METAPROTOCOL, mp);
        }
        for parent in &self.parents {
            b = tag(b, TAG_PARENT, &parent.to_tag_value());
        }
        if let Some(d) = &self.delegate {
            b = tag(b, TAG_DELEGATE, &d.to_tag_value());
        }
        if let Some(p) = self.pointer {
            let mut bytes = p.to_le_bytes().to_vec();
            while bytes.last() == Some(&0) {
                bytes.pop();
            }
            b = tag(b, TAG_POINTER, &bytes);
        }
        if let Some(md) = &self.metadata {
            for chunk in md.chunks(MAX_PUSH) {
                b = tag(b, TAG_METADATA, chunk);
            }
        }
        if let Some(body) = &self.body {
            b = push(b, &[]); // body tag 0 is an empty push (OP_0)
            for chunk in body.chunks(MAX_PUSH) {
                b = push(b, chunk);
            }
        }
        b.push_opcode(op::OP_ENDIF)
    }
}

/// The leaf script a reveal spends: a signature check by the single-use session key,
/// followed by the envelopes.
pub fn reveal_script(session_key: &bitcoin::XOnlyPublicKey, inscriptions: &[Inscription]) -> ScriptBuf {
    let mut b = Builder::new().push_slice(session_key.serialize()).push_opcode(op::OP_CHECKSIG);
    for i in inscriptions {
        b = i.append_to(b);
    }
    b.into_script()
}

/// An inscription found in a transaction, with ord's validity flags.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedEnvelope {
    pub input: usize,
    /// Position among all envelopes of the transaction: the `i<index>` of the id.
    pub index: u32,
    pub inscription: Inscription,
    pub duplicate_field: bool,
    pub incomplete_field: bool,
    pub unrecognized_even_field: bool,
    pub pushnum: bool,
}

impl ParsedEnvelope {
    pub fn id(&self, txid: Txid) -> InscriptionId {
        InscriptionId { txid, index: self.index }
    }
}

/// Envelopes in a tapscript, in order (`RawEnvelope::from_tapscript` in ord).
pub fn envelopes_in_script(script: &Script) -> Vec<(Vec<Vec<u8>>, bool)> {
    let mut out = Vec::new();
    let mut it = script.instructions().peekable();
    while let Some(ins) = it.next() {
        let Ok(Instruction::PushBytes(p)) = ins else { continue };
        if !p.is_empty() {
            continue;
        }
        // OP_FALSE found: look for OP_IF "ord".
        if !matches!(it.peek(), Some(Ok(Instruction::Op(o))) if *o == op::OP_IF) {
            continue;
        }
        it.next();
        if !matches!(it.peek(), Some(Ok(Instruction::PushBytes(p))) if p.as_bytes() == PROTOCOL_ID) {
            continue;
        }
        it.next();
        let mut payload = Vec::new();
        let mut pushnum = false;
        let mut complete = false;
        for ins in it.by_ref() {
            match ins {
                Ok(Instruction::Op(o)) if o == op::OP_ENDIF => {
                    complete = true;
                    break;
                }
                Ok(Instruction::Op(o)) if o == op::OP_PUSHNUM_NEG1 => {
                    pushnum = true;
                    payload.push(vec![0x81]);
                }
                Ok(Instruction::Op(o))
                    if (op::OP_PUSHNUM_1.to_u8()..=op::OP_PUSHNUM_16.to_u8()).contains(&o.to_u8()) =>
                {
                    pushnum = true;
                    payload.push(vec![o.to_u8() - op::OP_PUSHNUM_1.to_u8() + 1]);
                }
                Ok(Instruction::PushBytes(p)) => payload.push(p.as_bytes().to_vec()),
                _ => break,
            }
        }
        if complete {
            out.push((payload, pushnum));
        }
    }
    out
}

fn parse_payload(payload: &[Vec<u8>]) -> (Inscription, bool, bool, bool) {
    let body_at = payload.iter().enumerate().position(|(i, p)| i % 2 == 0 && p.is_empty());
    let mut fields: BTreeMap<Vec<u8>, Vec<Vec<u8>>> = BTreeMap::new();
    let mut incomplete = false;
    for pair in payload[..body_at.unwrap_or(payload.len())].chunks(2) {
        match pair {
            [k, v] => fields.entry(k.clone()).or_default().push(v.clone()),
            _ => incomplete = true,
        }
    }
    // ord-globalboost (like ord 0.16) counts every repeated tag, including metadata chunks
    // and a second parent, as a duplicate field.
    let duplicate = fields.values().any(|v| v.len() > 1);
    let mut take_first = |t: u8| fields.remove(&vec![t]).and_then(|v| v.into_iter().next());
    let content_type = take_first(TAG_CONTENT_TYPE);
    let content_encoding = take_first(TAG_CONTENT_ENCODING);
    let metaprotocol = take_first(TAG_METAPROTOCOL);
    let delegate = take_first(TAG_DELEGATE).and_then(|v| InscriptionId::from_tag_value(&v));
    let pointer = take_first(TAG_POINTER).filter(|v| v.len() <= 8).map(|v| {
        let mut b = [0u8; 8];
        b[..v.len()].copy_from_slice(&v);
        u64::from_le_bytes(b)
    });
    let parents = fields
        .remove(&vec![TAG_PARENT])
        .unwrap_or_default()
        .iter()
        .filter_map(|v| InscriptionId::from_tag_value(v))
        .collect();
    let metadata = fields.remove(&vec![TAG_METADATA]).map(|chunks| chunks.concat());
    let unrecognized_even = fields.keys().any(|k| k.first().is_some_and(|b| b % 2 == 0));
    let body = body_at.map(|i| payload[i + 1..].concat());
    (
        Inscription { content_type, content_encoding, metaprotocol, parents, delegate, pointer, metadata, body },
        duplicate,
        incomplete,
        unrecognized_even,
    )
}

/// The tapscript of a script-path spend (second to last witness item, or third to last
/// when an annex is present).
pub fn tapscript(witness: &bitcoin::Witness) -> Option<&Script> {
    witness.taproot_leaf_script().filter(|l| l.version == bitcoin::taproot::LeafVersion::TapScript).map(|l| l.script)
}

/// Every envelope in every input of `tx`, numbered the way ord numbers inscription ids.
pub fn parse_transaction(tx: &Transaction) -> Vec<ParsedEnvelope> {
    let mut out = Vec::new();
    let mut index = 0u32;
    for (input, txin) in tx.input.iter().enumerate() {
        let Some(script) = tapscript(&txin.witness) else { continue };
        for (payload, pushnum) in envelopes_in_script(script) {
            let (inscription, duplicate_field, incomplete_field, unrecognized_even_field) = parse_payload(&payload);
            out.push(ParsedEnvelope {
                input,
                index,
                inscription,
                duplicate_field,
                incomplete_field,
                unrecognized_even_field,
                pushnum,
            });
            index += 1;
        }
    }
    out
}

/// Envelopes in a leaf script that has not been revealed yet (for review before signing).
pub fn parse_leaf(script: &Script) -> Vec<Inscription> {
    envelopes_in_script(script).into_iter().map(|(payload, _)| parse_payload(&payload).0).collect()
}

/// Ordpool's content categories, used for inscriptions the wallet finds on its own.
pub fn kind_for(content_type: Option<&str>) -> &'static str {
    let ct = content_type.unwrap_or("").split(';').next().unwrap_or("").trim().to_ascii_lowercase();
    match ct.as_str() {
        "image/svg+xml" => "svg",
        "text/html" => "html",
        "application/json" => "json",
        "application/pdf" => "pdf",
        c if c.starts_with("image/") => "image",
        c if c.starts_with("text/") => "text",
        c if c.starts_with("audio/") => "audio",
        c if c.starts_with("video/") => "video",
        c if c.starts_with("model/") => "model",
        _ => "other",
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use bitcoin::secp256k1::{Keypair, Secp256k1, SecretKey};
    use bitcoin::{absolute, transaction, OutPoint, Sequence, TxIn, Witness};

    const ID: &str = "6fb976ab49dcec017f1e201e84395983204ae1a7c2abf7ced0a85d692e442799i0";

    fn key() -> bitcoin::XOnlyPublicKey {
        let s = Secp256k1::new();
        Keypair::from_secret_key(&s, &SecretKey::from_slice(&[7u8; 32]).unwrap()).x_only_public_key().0
    }

    fn tx_with(script: ScriptBuf) -> Transaction {
        let mut w = Witness::new();
        w.push([0u8; 64]);
        w.push(script.as_bytes());
        w.push([0xc0u8; 33]);
        Transaction {
            version: transaction::Version::TWO,
            lock_time: absolute::LockTime::ZERO,
            input: vec![TxIn {
                previous_output: OutPoint::null(),
                script_sig: ScriptBuf::new(),
                sequence: Sequence::MAX,
                witness: w,
            }],
            output: vec![],
        }
    }

    #[test]
    fn id_round_trips_through_tag_value() {
        let id: InscriptionId = ID.parse().unwrap();
        let v = id.to_tag_value();
        assert_eq!(v.len(), 32, "index 0 is dropped entirely");
        // Internal byte order is the display order reversed.
        assert_eq!(hex::encode(&v[..4]), "9927442e");
        assert_eq!(InscriptionId::from_tag_value(&v), Some(id));
        let id2 = InscriptionId { index: 256, ..id };
        let v2 = id2.to_tag_value();
        assert_eq!(&v2[32..], &[0, 1]);
        assert_eq!(InscriptionId::from_tag_value(&v2), Some(id2));
        // Fixed 4-byte form with trailing zeros is accepted; short forms with them are not.
        let mut fixed = id.to_tag_value();
        fixed.extend([5, 0, 0, 0]);
        assert_eq!(InscriptionId::from_tag_value(&fixed).unwrap().index, 5);
        let mut bad = id.to_tag_value();
        bad.extend([5, 0]);
        assert_eq!(InscriptionId::from_tag_value(&bad), None);
        assert_eq!(id.to_string(), ID);
        assert!("abc".parse::<InscriptionId>().is_err());
    }

    #[test]
    fn envelope_bytes_match_ord() {
        // ord's own test vector: text/plain "ord" body.
        let script =
            Inscription::new("text/plain;charset=utf-8", b"ord".to_vec()).append_to(Builder::new()).into_script();
        let expected = "0063036f7264010118746578742f706c61696e3b636861727365743d7574662d3800036f726468";
        assert_eq!(hex::encode(script.as_bytes()), expected);
    }

    #[test]
    fn build_and_parse_all_fields() {
        let parent: InscriptionId = ID.parse().unwrap();
        let ins = Inscription {
            content_type: Some(b"image/png".to_vec()),
            content_encoding: None,
            metaprotocol: Some(b"bsty".to_vec()),
            parents: vec![parent],
            delegate: Some(InscriptionId { index: 3, ..parent }),
            pointer: None,
            metadata: Some(vec![0xa1; 1200]),
            body: Some((0..2000u32).map(|i| (i % 251) as u8).collect()),
        };
        let script = reveal_script(&key(), std::slice::from_ref(&ins));
        // Bodies are split into 520-byte pushes.
        let pushes =
            script.instructions().filter(|i| matches!(i, Ok(Instruction::PushBytes(p)) if p.len() == 520)).count();
        assert_eq!(pushes, 3 + 2, "3 full body pushes and 2 full metadata pushes");
        let parsed = parse_transaction(&tx_with(script.clone()));
        assert_eq!(parsed.len(), 1);
        let p = &parsed[0];
        assert_eq!(p.inscription, ins);
        assert!(p.duplicate_field, "metadata over 520 bytes repeats tag 5, which ord counts as a duplicate");
        assert!(!p.incomplete_field && !p.unrecognized_even_field && !p.pushnum);
        assert_eq!(parse_leaf(&script), vec![ins.clone()]);
        let small = Inscription { metadata: Some(vec![0xa0]), ..ins };
        let p = &parse_transaction(&tx_with(reveal_script(&key(), std::slice::from_ref(&small))))[0];
        assert!(!p.duplicate_field);
    }

    #[test]
    fn several_envelopes_are_numbered_in_order() {
        let a = Inscription::new("text/plain", b"a".to_vec());
        let b = Inscription::new("text/plain", b"b".to_vec());
        let parsed = parse_transaction(&tx_with(reveal_script(&key(), &[a, b.clone()])));
        assert_eq!(parsed.len(), 2);
        assert_eq!(parsed[1].index, 1);
        assert_eq!(parsed[1].inscription, b);
    }

    #[test]
    fn flags_odd_envelopes() {
        // Pushnum tag and an unknown even tag (4).
        let s = Builder::new()
            .push_opcode(OP_FALSE)
            .push_opcode(op::OP_IF)
            .push_slice(PROTOCOL_ID)
            .push_opcode(op::OP_PUSHNUM_1)
            .push_slice(b"text/plain")
            .push_slice([4u8])
            .push_slice([9u8])
            .push_opcode(op::OP_ENDIF)
            .into_script();
        let p = &parse_transaction(&tx_with(s))[0];
        assert!(p.pushnum && p.unrecognized_even_field);
        assert_eq!(p.inscription.content_type_str(), Some("text/plain"));
        // An envelope without OP_ENDIF is not an inscription.
        let s = Builder::new().push_opcode(OP_FALSE).push_opcode(op::OP_IF).push_slice(PROTOCOL_ID).into_script();
        assert!(parse_transaction(&tx_with(s)).is_empty());
    }

    #[test]
    fn empty_inscriptions_are_refused() {
        assert_eq!(Inscription::default().validate(), Err(EnvelopeError::Empty));
        let d = Inscription { delegate: Some(ID.parse().unwrap()), ..Default::default() };
        assert!(d.validate().is_ok());
    }

    #[test]
    fn kinds() {
        assert_eq!(kind_for(Some("image/svg+xml")), "svg");
        assert_eq!(kind_for(Some("text/html;charset=utf-8")), "html");
        assert_eq!(kind_for(Some("text/plain;charset=utf-8")), "text");
        assert_eq!(kind_for(Some("image/webp")), "image");
        assert_eq!(kind_for(None), "other");
    }
}
