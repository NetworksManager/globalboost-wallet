//! Private inscriptions: content encrypted before it goes into the envelope.
//!
//! The chain then holds only ciphertext. Anyone can see that a sealed inscription exists,
//! its (padded) size, its parent and where it was sent, but only the chosen recipients
//! (or whoever knows the passphrase) can read the content, its real content type and its
//! metadata.
//!
//! ```text
//! envelope content type: application/x-bsty-sealed
//! body:   "BSTYSEAL" | version 1 | mode
//!         mode 1 (keys):       ephemeral public key (33) | n | n x [nonce (24) | wrapped key (48)]
//!         mode 2 (passphrase): salt (16) | Argon2id memory KiB (u32 LE) | passes (u32 LE) | lanes (u8)
//!         nonce (24) | XChaCha20-Poly1305 ciphertext, header as associated data
//! plain:  version 1 | type length (u16 LE) | content type | metadata length (u32 LE) | CBOR
//!         | body length (u32 LE) | body | zero padding
//! ```
//!
//! Recipients are secp256k1 "messaging keys" (`gbmsg1...`). Each recipient's copy of the
//! content key is wrapped with HKDF-SHA256 over ECDH between a one-time key and the
//! recipient key. A wallet's own messaging key is derived from a deterministic
//! `signmessage` signature made by GlobalBoost Core, so the secret it comes from never
//! leaves Core and the key is recreated from the wallet backup alone.

use bech32::{Bech32m, Hrp};
use bitcoin::secp256k1::{ecdh::SharedSecret, rand::RngCore, PublicKey, Secp256k1, SecretKey};
use chacha20poly1305::aead::{Aead, KeyInit, Payload};
use chacha20poly1305::{XChaCha20Poly1305, XNonce};
use hkdf::Hkdf;
use sha2::Sha256;
use thiserror::Error;
use zeroize::Zeroizing;

/// Content type of a sealed inscription.
pub const CONTENT_TYPE: &str = "application/x-bsty-sealed";
/// Message GlobalBoost Core signs to derive the wallet's messaging key.
pub const KEY_MESSAGE: &str =
    "GlobalBoost private inscriptions key v1. Only sign this in the GlobalBoost wallet: the signature unlocks your private notes.";
pub const KEY_HRP: &str = "gbmsg";
const MAGIC: &[u8; 8] = b"BSTYSEAL";
const VERSION: u8 = 1;
const MODE_KEYS: u8 = 1;
const MODE_PASSPHRASE: u8 = 2;
const MAX_RECIPIENTS: usize = 16;
// Argon2id parameters (OWASP baseline) and the most the wallet will accept when opening.
const ARGON_M_KIB: u32 = 19_456;
const ARGON_T: u32 = 2;
const ARGON_P: u8 = 1;
const ARGON_M_MAX: u32 = 1 << 20;
const ARGON_T_MAX: u32 = 10;

#[derive(Debug, Error, PartialEq, Eq)]
pub enum SealError {
    #[error("add at least one recipient")]
    NoRecipients,
    #[error("at most {MAX_RECIPIENTS} recipients")]
    TooManyRecipients,
    #[error("the passphrase must be at least 12 characters")]
    WeakPassphrase,
    #[error("this is not a private GlobalBoost inscription")]
    NotSealed,
    #[error("made by a newer wallet; update to open it")]
    UnknownVersion,
    #[error("the inscription is damaged")]
    Malformed,
    #[error("this key cannot open it; it was sealed for someone else")]
    NotForYou,
    #[error("wrong passphrase")]
    WrongPassphrase,
    #[error("it needs a passphrase, not a key")]
    NeedsPassphrase,
    #[error("it was sealed for messaging keys, not a passphrase")]
    NeedsKey,
    #[error("not a messaging key; it starts with gbmsg1")]
    BadPublicKey,
    #[error("could not derive the messaging key")]
    KeyDerivation,
}

/// What gets sealed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Plain {
    pub content_type: String,
    pub body: Vec<u8>,
    /// CBOR, sealed with the content.
    pub metadata: Option<Vec<u8>>,
}

pub enum Lock {
    Recipients(Vec<PublicKey>),
    Passphrase(String),
}

pub enum Unlock<'a> {
    Key(&'a MessagingKey),
    Passphrase(&'a str),
}

/// A secp256k1 key for reading private inscriptions. Wiped when dropped.
pub struct MessagingKey(SecretKey);

impl MessagingKey {
    /// Derive from at least 32 bytes of secret material.
    pub fn from_seed(seed: &[u8]) -> Result<MessagingKey, SealError> {
        if seed.len() < 32 {
            return Err(SealError::KeyDerivation);
        }
        let hk = Hkdf::<Sha256>::new(Some(b"bsty-sealed/v1 messaging key"), seed);
        for counter in 0u8..=255 {
            let mut okm = Zeroizing::new([0u8; 32]);
            hk.expand(&[counter], okm.as_mut()).map_err(|_| SealError::KeyDerivation)?;
            if let Ok(sk) = SecretKey::from_slice(okm.as_ref()) {
                return Ok(MessagingKey(sk));
            }
        }
        Err(SealError::KeyDerivation)
    }

    /// From the base64 signature GlobalBoost Core returns for `signmessage` over
    /// [`KEY_MESSAGE`]. Legacy-address signatures are deterministic (RFC 6979), so the
    /// same wallet always derives the same key.
    pub fn from_core_signature(signature_b64: &str) -> Result<MessagingKey, SealError> {
        use base64::Engine;
        let sig = Zeroizing::new(
            base64::engine::general_purpose::STANDARD
                .decode(signature_b64.trim())
                .map_err(|_| SealError::KeyDerivation)?,
        );
        if sig.len() != 65 {
            return Err(SealError::KeyDerivation);
        }
        Self::from_seed(&sig)
    }

    pub fn public(&self) -> PublicKey {
        PublicKey::from_secret_key(&Secp256k1::new(), &self.0)
    }
}

impl Drop for MessagingKey {
    fn drop(&mut self) {
        self.0.non_secure_erase();
    }
}

/// `gbmsg1...` (bech32m), so a mistyped key is caught by its checksum.
pub fn encode_public(pk: &PublicKey) -> String {
    bech32::encode::<Bech32m>(Hrp::parse(KEY_HRP).expect("valid hrp"), &pk.serialize()).expect("33 bytes encode")
}

/// Accepts `gbmsg1...` or a 66-character hex public key.
pub fn decode_public(s: &str) -> Result<PublicKey, SealError> {
    let s = s.trim();
    if s.len() == 66 && s.chars().all(|c| c.is_ascii_hexdigit()) {
        return PublicKey::from_slice(&hex::decode(s).map_err(|_| SealError::BadPublicKey)?)
            .map_err(|_| SealError::BadPublicKey);
    }
    let (hrp, data) = bech32::decode(s).map_err(|_| SealError::BadPublicKey)?;
    if hrp.as_str() != KEY_HRP {
        return Err(SealError::BadPublicKey);
    }
    PublicKey::from_slice(&data).map_err(|_| SealError::BadPublicKey)
}

fn random<const N: usize>() -> [u8; N] {
    let mut b = [0u8; N];
    bitcoin::secp256k1::rand::thread_rng().fill_bytes(&mut b);
    b
}

fn kek(shared: &SharedSecret, eph: &PublicKey, recipient: &PublicKey) -> Zeroizing<[u8; 32]> {
    let mut salt = Vec::with_capacity(66);
    salt.extend(eph.serialize());
    salt.extend(recipient.serialize());
    let hk = Hkdf::<Sha256>::new(Some(&salt), &shared.secret_bytes());
    let mut k = Zeroizing::new([0u8; 32]);
    hk.expand(b"bsty-sealed/v1 recipient", k.as_mut()).expect("32 bytes");
    k
}

fn argon(pass: &str, salt: &[u8], m: u32, t: u32, p: u8) -> Result<Zeroizing<[u8; 32]>, SealError> {
    let params = argon2::Params::new(m, t, p as u32, Some(32)).map_err(|_| SealError::Malformed)?;
    let mut k = Zeroizing::new([0u8; 32]);
    argon2::Argon2::new(argon2::Algorithm::Argon2id, argon2::Version::V0x13, params)
        .hash_password_into(pass.as_bytes(), salt, k.as_mut())
        .map_err(|_| SealError::Malformed)?;
    Ok(k)
}

/// Size the plaintext is padded to, so the ciphertext only reveals a size range.
pub fn padded_len(len: usize) -> usize {
    const BIG: usize = 64 * 1024;
    if len <= 256 {
        256
    } else if len <= BIG {
        len.next_power_of_two()
    } else {
        len.div_ceil(16 * 1024) * 16 * 1024
    }
}

fn encode_plain(p: &Plain, pad: bool) -> Zeroizing<Vec<u8>> {
    let md = p.metadata.as_deref().unwrap_or(&[]);
    let mut v = Zeroizing::new(Vec::with_capacity(11 + p.content_type.len() + md.len() + p.body.len()));
    v.push(VERSION);
    v.extend((p.content_type.len() as u16).to_le_bytes());
    v.extend(p.content_type.as_bytes());
    v.extend((md.len() as u32).to_le_bytes());
    v.extend(md);
    v.extend((p.body.len() as u32).to_le_bytes());
    v.extend(&p.body);
    if pad {
        let target = padded_len(v.len());
        v.resize(target, 0);
    }
    v
}

fn decode_plain(v: &[u8]) -> Result<Plain, SealError> {
    let mut at = 0usize;
    let mut take = |n: usize| -> Result<&[u8], SealError> {
        let s = v.get(at..at + n).ok_or(SealError::Malformed)?;
        at += n;
        Ok(s)
    };
    if take(1)?[0] != VERSION {
        return Err(SealError::UnknownVersion);
    }
    let ct_len = u16::from_le_bytes(take(2)?.try_into().unwrap()) as usize;
    let content_type = String::from_utf8(take(ct_len)?.to_vec()).map_err(|_| SealError::Malformed)?;
    let md_len = u32::from_le_bytes(take(4)?.try_into().unwrap()) as usize;
    let md = take(md_len)?.to_vec();
    let body_len = u32::from_le_bytes(take(4)?.try_into().unwrap()) as usize;
    let body = take(body_len)?.to_vec();
    Ok(Plain { content_type, body, metadata: (!md.is_empty()).then_some(md) })
}

/// Encrypt `plain` for the recipients or a passphrase. `pad` rounds the size up (costs
/// more to inscribe, reveals less).
pub fn seal(plain: &Plain, lock: &Lock, pad: bool) -> Result<Vec<u8>, SealError> {
    let mut header = MAGIC.to_vec();
    header.push(VERSION);
    let cek: Zeroizing<[u8; 32]> = match lock {
        Lock::Recipients(keys) => {
            if keys.is_empty() {
                return Err(SealError::NoRecipients);
            }
            let mut keys = keys.clone();
            keys.sort_by_key(|k| k.serialize());
            keys.dedup();
            if keys.len() > MAX_RECIPIENTS {
                return Err(SealError::TooManyRecipients);
            }
            let secp = Secp256k1::new();
            let (eph_sk, eph_pk) = secp.generate_keypair(&mut bitcoin::secp256k1::rand::thread_rng());
            let cek = Zeroizing::new(random::<32>());
            header.push(MODE_KEYS);
            header.extend(eph_pk.serialize());
            header.push(keys.len() as u8);
            for r in &keys {
                let k = kek(&SharedSecret::new(r, &eph_sk), &eph_pk, r);
                let nonce = random::<24>();
                let wrapped = XChaCha20Poly1305::new(chacha20poly1305::Key::from_slice(k.as_ref()))
                    .encrypt(XNonce::from_slice(&nonce), &cek[..])
                    .map_err(|_| SealError::Malformed)?;
                header.extend(nonce);
                header.extend(wrapped);
            }
            let mut eph_sk = eph_sk;
            eph_sk.non_secure_erase();
            cek
        }
        Lock::Passphrase(pass) => {
            if pass.chars().count() < 12 {
                return Err(SealError::WeakPassphrase);
            }
            let salt = random::<16>();
            header.push(MODE_PASSPHRASE);
            header.extend(salt);
            header.extend(ARGON_M_KIB.to_le_bytes());
            header.extend(ARGON_T.to_le_bytes());
            header.push(ARGON_P);
            argon(pass, &salt, ARGON_M_KIB, ARGON_T, ARGON_P)?
        }
    };
    let nonce = random::<24>();
    let plain = encode_plain(plain, pad);
    let ct = XChaCha20Poly1305::new(chacha20poly1305::Key::from_slice(cek.as_ref()))
        .encrypt(XNonce::from_slice(&nonce), Payload { msg: &plain, aad: &header })
        .map_err(|_| SealError::Malformed)?;
    let mut out = header;
    out.extend(nonce);
    out.extend(ct);
    Ok(out)
}

/// Number of recipients a sealed body names (0 for passphrase mode). Public information.
pub fn recipient_count(body: &[u8]) -> Option<usize> {
    if body.get(..8)? != MAGIC || *body.get(8)? != VERSION {
        return None;
    }
    match *body.get(9)? {
        MODE_KEYS => body.get(43).map(|n| *n as usize),
        MODE_PASSPHRASE => Some(0),
        _ => None,
    }
}

pub fn is_sealed(body: &[u8]) -> bool {
    recipient_count(body).is_some()
}

/// Decrypt a sealed body.
pub fn open(body: &[u8], unlock: &Unlock) -> Result<Plain, SealError> {
    if body.len() < 10 || &body[..8] != MAGIC {
        return Err(SealError::NotSealed);
    }
    if body[8] != VERSION {
        return Err(SealError::UnknownVersion);
    }
    let get = |a: usize, b: usize| body.get(a..b).ok_or(SealError::Malformed);
    let (cek, header_len, wrong) = match (body[9], unlock) {
        (MODE_KEYS, Unlock::Key(key)) => {
            let eph = PublicKey::from_slice(get(10, 43)?).map_err(|_| SealError::Malformed)?;
            let n = *body.get(43).ok_or(SealError::Malformed)? as usize;
            let me = key.public();
            let k = kek(&SharedSecret::new(&eph, &key.0), &eph, &me);
            let cipher = XChaCha20Poly1305::new(chacha20poly1305::Key::from_slice(k.as_ref()));
            let mut found = None;
            for i in 0..n {
                let at = 44 + i * 72;
                if let Ok(c) = cipher.decrypt(XNonce::from_slice(get(at, at + 24)?), get(at + 24, at + 72)?) {
                    found = Some(Zeroizing::new(<[u8; 32]>::try_from(c.as_slice()).map_err(|_| SealError::Malformed)?));
                }
            }
            (found.ok_or(SealError::NotForYou)?, 44 + n * 72, SealError::Malformed)
        }
        (MODE_PASSPHRASE, Unlock::Passphrase(pass)) => {
            let salt = get(10, 26)?;
            let m = u32::from_le_bytes(get(26, 30)?.try_into().unwrap());
            let t = u32::from_le_bytes(get(30, 34)?.try_into().unwrap());
            let p = *body.get(34).ok_or(SealError::Malformed)?;
            if m > ARGON_M_MAX || t > ARGON_T_MAX || p == 0 || p > 8 {
                return Err(SealError::Malformed);
            }
            (argon(pass, salt, m, t, p)?, 35, SealError::WrongPassphrase)
        }
        (MODE_KEYS, Unlock::Passphrase(_)) => return Err(SealError::NeedsKey),
        (MODE_PASSPHRASE, Unlock::Key(_)) => return Err(SealError::NeedsPassphrase),
        _ => return Err(SealError::UnknownVersion),
    };
    let header = get(0, header_len)?;
    let nonce = get(header_len, header_len + 24)?;
    let ct = body.get(header_len + 24..).ok_or(SealError::Malformed)?;
    let plain = Zeroizing::new(
        XChaCha20Poly1305::new(chacha20poly1305::Key::from_slice(cek.as_ref()))
            .decrypt(XNonce::from_slice(nonce), Payload { msg: ct, aad: header })
            .map_err(|_| wrong)?,
    );
    decode_plain(&plain)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn note() -> Plain {
        Plain {
            content_type: "text/plain;charset=utf-8".into(),
            body: b"the vault code is 1234".to_vec(),
            metadata: Some(vec![0xa0]),
        }
    }

    #[test]
    fn recipients_can_open_others_cannot() {
        let alice = MessagingKey::from_seed(&[1u8; 32]).unwrap();
        let bob = MessagingKey::from_seed(&[2u8; 32]).unwrap();
        let eve = MessagingKey::from_seed(&[3u8; 32]).unwrap();
        let sealed = seal(&note(), &Lock::Recipients(vec![alice.public(), bob.public()]), true).unwrap();
        assert!(is_sealed(&sealed));
        assert_eq!(recipient_count(&sealed), Some(2));
        assert!(!sealed.windows(9).any(|w| w == b"vault cod"), "no plaintext on chain");
        assert!(!sealed.windows(10).any(|w| w == b"text/plain"), "real content type hidden");
        assert_eq!(open(&sealed, &Unlock::Key(&alice)).unwrap(), note());
        assert_eq!(open(&sealed, &Unlock::Key(&bob)).unwrap(), note());
        assert_eq!(open(&sealed, &Unlock::Key(&eve)), Err(SealError::NotForYou));
        assert_eq!(open(&sealed, &Unlock::Passphrase("x")), Err(SealError::NeedsKey));
    }

    #[test]
    fn passphrase_mode() {
        let sealed = seal(&note(), &Lock::Passphrase("correct horse battery staple".into()), false).unwrap();
        assert_eq!(recipient_count(&sealed), Some(0));
        assert_eq!(open(&sealed, &Unlock::Passphrase("correct horse battery staple")).unwrap(), note());
        assert_eq!(open(&sealed, &Unlock::Passphrase("wrong horse battery staple")), Err(SealError::WrongPassphrase));
        assert_eq!(seal(&note(), &Lock::Passphrase("short".into()), false), Err(SealError::WeakPassphrase));
    }

    #[test]
    fn tampering_is_detected() {
        let k = MessagingKey::from_seed(&[1u8; 32]).unwrap();
        let mut sealed = seal(&note(), &Lock::Recipients(vec![k.public()]), false).unwrap();
        let last = sealed.len() - 1;
        sealed[last] ^= 1;
        assert!(open(&sealed, &Unlock::Key(&k)).is_err());
        // Header is authenticated too (associated data).
        let mut sealed = seal(&note(), &Lock::Recipients(vec![k.public()]), false).unwrap();
        sealed[8] = 9;
        assert_eq!(open(&sealed, &Unlock::Key(&k)), Err(SealError::UnknownVersion));
        assert_eq!(open(b"hello", &Unlock::Key(&k)), Err(SealError::NotSealed));
    }

    #[test]
    fn padding_hides_exact_size() {
        let k = MessagingKey::from_seed(&[1u8; 32]).unwrap();
        let a = seal(&Plain { body: vec![1; 10], ..note() }, &Lock::Recipients(vec![k.public()]), true).unwrap();
        let b = seal(&Plain { body: vec![1; 200], ..note() }, &Lock::Recipients(vec![k.public()]), true).unwrap();
        assert_eq!(a.len(), b.len());
        assert_eq!(padded_len(300), 512);
        assert_eq!(padded_len(70_000), 81_920);
        assert_eq!(open(&b, &Unlock::Key(&k)).unwrap().body, vec![1; 200]);
    }

    #[test]
    fn keys_encode_and_derive_deterministically() {
        let k = MessagingKey::from_seed(&[5u8; 40]).unwrap();
        let s = encode_public(&k.public());
        assert!(s.starts_with("gbmsg1"));
        assert_eq!(decode_public(&s).unwrap(), k.public());
        assert_eq!(decode_public(&hex::encode(k.public().serialize())).unwrap(), k.public());
        let mut typo = s.clone().into_bytes();
        let i = typo.len() - 3;
        typo[i] = if typo[i] == b'q' { b'p' } else { b'q' };
        assert_eq!(decode_public(std::str::from_utf8(&typo).unwrap()), Err(SealError::BadPublicKey));
        assert_eq!(MessagingKey::from_seed(&[5u8; 40]).unwrap().public(), k.public());
        assert!(MessagingKey::from_seed(&[5u8; 8]).is_err());
        use base64::Engine;
        let sig = base64::engine::general_purpose::STANDARD.encode([7u8; 65]);
        assert_eq!(
            MessagingKey::from_core_signature(&sig).unwrap().public(),
            MessagingKey::from_seed(&[7u8; 65]).unwrap().public()
        );
    }
}
