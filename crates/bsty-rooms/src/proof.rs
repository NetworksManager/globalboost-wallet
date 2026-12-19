//! Proving who is knocking, without a server anyone has to trust.
//!
//! An invitation carries a random 32-byte token and reaches its recipient sealed as a
//! private note (`bsty_ordinals::sealed`): only the holder of the recipient's messaging key
//! (`gbmsg1...`) can read it. Knowing the token therefore means "I hold that key, or its
//! holder passed the invitation to me". In the room it is used like this:
//!
//! * The guest's room window creates one WebRTC certificate for the visit and asks the
//!   wallet for a proof: HMAC-SHA256 with the token as key over the room name and the
//!   certificate's fingerprint. The proof and the fingerprint travel with the request to
//!   join. The token never leaves the wallet.
//! * The host's wallet, which issued the token, checks the proof and tells the host who is
//!   waiting in the lobby ("Invited: Alice").
//! * Once the two are connected, the host's room window compares the fingerprint in the
//!   proof with the fingerprint of the connection it actually has (WebRTC encrypts with that
//!   certificate). If a room server tried to put someone else in the guest's place, or to
//!   sit in the middle of the call, the fingerprints differ: the host's room window closes
//!   that connection and says why.
//! * The host proves itself to the guest the same way, with the same token.
//!
//! The room server relays all of this and learns nothing it can reuse: a proof is bound to
//! one room and one certificate, and the certificate's private key never leaves the
//! participant's web view.
//!
//! Only HMAC-SHA256 and SHA-256 are used here. Encryption and key handling stay where they
//! already are, in the wallet's private notes.

use hmac::{Hmac, Mac};
use sha2::{Digest, Sha256};
use thiserror::Error;

type HmacSha256 = Hmac<Sha256>;

/// Bytes of an invitation token (hex in the invitation: 64 characters).
pub const TOKEN_LEN: usize = 32;

#[derive(Debug, Error, PartialEq, Eq)]
pub enum ProofError {
    #[error("not an invitation token")]
    BadToken,
    #[error("not a SHA-256 certificate fingerprint")]
    BadFingerprint,
    #[error("not a room name")]
    BadRoom,
    /// Proofs are made for one certificate per visit.
    #[error("a different certificate was already named for this visit")]
    OtherCertificate,
}

/// Who is proving.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Role {
    /// The invited person, to the host.
    Guest,
    /// The host, to the invited person.
    Host,
}

impl Role {
    fn label(self) -> &'static [u8] {
        match self {
            Role::Guest => b"globalboost-room/v1/guest",
            Role::Host => b"globalboost-room/v1/host",
        }
    }
}

/// A new random token, as 64 hex characters.
pub fn new_token() -> String {
    let mut bytes = [0u8; TOKEN_LEN];
    crate::random(&mut bytes);
    hex::encode(bytes)
}

fn token_bytes(token_hex: &str) -> Result<[u8; TOKEN_LEN], ProofError> {
    let bytes = hex::decode(token_hex).map_err(|_| ProofError::BadToken)?;
    bytes.try_into().map_err(|_| ProofError::BadToken)
}

/// A SHA-256 certificate fingerprint as WebRTC writes it (`AB:CD:...`, 32 bytes, any case,
/// with or without a leading `sha-256 `), as bytes.
pub fn parse_fingerprint(s: &str) -> Result<[u8; 32], ProofError> {
    let s = s.trim();
    let s = s.strip_prefix("sha-256 ").or_else(|| s.strip_prefix("SHA-256 ")).unwrap_or(s);
    if s.len() != 95 {
        return Err(ProofError::BadFingerprint);
    }
    let mut out = [0u8; 32];
    for (i, part) in s.split(':').enumerate() {
        if i >= 32 || part.len() != 2 {
            return Err(ProofError::BadFingerprint);
        }
        out[i] = u8::from_str_radix(part, 16).map_err(|_| ProofError::BadFingerprint)?;
    }
    Ok(out)
}

/// The fingerprint in one canonical spelling (upper-case hex pairs with colons), so two
/// spellings of the same certificate compare equal.
pub fn normalize_fingerprint(s: &str) -> Result<String, ProofError> {
    let bytes = parse_fingerprint(s)?;
    Ok(bytes.iter().map(|b| format!("{b:02X}")).collect::<Vec<_>>().join(":"))
}

fn mac(role: Role, token: &[u8; TOKEN_LEN], room: &str, fingerprint: &[u8; 32]) -> Result<HmacSha256, ProofError> {
    if !crate::name::is_clean(room) {
        return Err(ProofError::BadRoom);
    }
    let mut mac = HmacSha256::new_from_slice(token).map_err(|_| ProofError::BadToken)?;
    mac.update(role.label());
    mac.update(&[0]);
    mac.update(&(room.len() as u16).to_be_bytes());
    mac.update(room.as_bytes());
    mac.update(fingerprint);
    Ok(mac)
}

/// The proof: 64 hex characters.
pub fn prove(role: Role, token_hex: &str, room: &str, fingerprint: &str) -> Result<String, ProofError> {
    let mac = mac(role, &token_bytes(token_hex)?, room, &parse_fingerprint(fingerprint)?)?;
    Ok(hex::encode(mac.finalize().into_bytes()))
}

/// Whether `proof_hex` is the proof for this role, token, room and certificate. Compared in
/// constant time. Anything malformed is simply not a proof.
pub fn verify(role: Role, token_hex: &str, room: &str, fingerprint: &str, proof_hex: &str) -> bool {
    let (Ok(token), Ok(fp), Ok(proof)) =
        (token_bytes(token_hex), parse_fingerprint(fingerprint), hex::decode(proof_hex))
    else {
        return false;
    };
    match mac(role, &token, room, &fp) {
        Ok(mac) => mac.verify_slice(&proof).is_ok(),
        Err(_) => false,
    }
}

/// A public name for an invitation, so the host's wallet can find the token to check a
/// proof against without trying them all. It is a hash of the token and says nothing about it.
pub fn invite_id(token_hex: &str) -> Result<String, ProofError> {
    let token = token_bytes(token_hex)?;
    let mut h = Sha256::new();
    h.update(b"globalboost-room/v1/id\0");
    h.update(token);
    Ok(hex::encode(&h.finalize()[..8]))
}

#[cfg(test)]
mod tests {
    use super::*;

    const FP_A: &str =
        "AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89";
    const FP_B: &str =
        "00:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89";
    const ROOM: &str = "gb-k3v9q2m7xatpw4n8c2hs5d";

    #[test]
    fn a_proof_verifies_only_for_the_same_token_room_certificate_and_role() {
        let token = new_token();
        let proof = prove(Role::Guest, &token, ROOM, FP_A).unwrap();
        assert_eq!(proof.len(), 64);
        assert!(verify(Role::Guest, &token, ROOM, FP_A, &proof));

        assert!(!verify(Role::Guest, &new_token(), ROOM, FP_A, &proof), "another invitation");
        assert!(!verify(Role::Guest, &token, "gb-another-room", FP_A, &proof), "another room");
        assert!(!verify(Role::Guest, &token, ROOM, FP_B, &proof), "another certificate: someone in the middle");
        assert!(!verify(Role::Host, &token, ROOM, FP_A, &proof), "a guest proof is not a host proof");

        let mut tampered = proof.clone().into_bytes();
        tampered[0] = if tampered[0] == b'0' { b'1' } else { b'0' };
        assert!(!verify(Role::Guest, &token, ROOM, FP_A, std::str::from_utf8(&tampered).unwrap()));
    }

    #[test]
    fn host_and_guest_prove_with_the_same_token() {
        let token = new_token();
        let host = prove(Role::Host, &token, ROOM, FP_B).unwrap();
        assert!(verify(Role::Host, &token, ROOM, FP_B, &host));
        assert_ne!(host, prove(Role::Guest, &token, ROOM, FP_B).unwrap());
    }

    #[test]
    fn known_answer() {
        // Fixed inputs, so another implementation (or a later version) can be checked against this one.
        let token = "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f";
        // Expected values computed separately with Python's hmac and hashlib from the description
        // at the top of this file.
        assert_eq!(invite_id(token).unwrap(), "408d675882f2ea40");
        assert_eq!(
            prove(Role::Guest, token, "room", FP_A).unwrap(),
            "0cbabd94c77ca59dd72f8551586d78038d89576658b80475dcae929d65a2499a"
        );
        assert_eq!(
            prove(Role::Host, token, "room", FP_A).unwrap(),
            "4ea5466af42b630041c3f9b7249f2f524c496f96389c2dc1ef08c742f4966f79"
        );
    }

    #[test]
    fn fingerprints_are_read_in_any_spelling_and_nothing_else_is() {
        let lower = FP_A.to_lowercase();
        assert_eq!(parse_fingerprint(FP_A).unwrap(), parse_fingerprint(&lower).unwrap());
        assert_eq!(parse_fingerprint(&format!("sha-256 {FP_A}")).unwrap()[0], 0xAB);
        assert_eq!(normalize_fingerprint(&format!(" sha-256 {lower} ")).unwrap(), FP_A);
        let token = new_token();
        assert_eq!(prove(Role::Guest, &token, ROOM, FP_A), prove(Role::Guest, &token, ROOM, &lower));
        for bad in [
            "",
            "AB:CD",
            &FP_A[..94],
            &format!("{FP_A}:00"),
            &FP_A.replace(':', "-"),
            &FP_A.replace("AB", "ZZ"),
            &FP_A.replace("AB:", "A:B"),
        ] {
            assert_eq!(parse_fingerprint(bad), Err(ProofError::BadFingerprint), "{bad:?}");
        }
    }

    #[test]
    fn malformed_input_is_refused_not_guessed() {
        let token = new_token();
        assert_eq!(prove(Role::Guest, "abc", ROOM, FP_A), Err(ProofError::BadToken));
        assert_eq!(prove(Role::Guest, &token[..62], ROOM, FP_A), Err(ProofError::BadToken));
        assert_eq!(prove(Role::Guest, &token, "a/b", FP_A), Err(ProofError::BadRoom));
        assert_eq!(prove(Role::Guest, &token, ROOM, "nope"), Err(ProofError::BadFingerprint));
        assert!(!verify(Role::Guest, &token, ROOM, FP_A, ""));
        assert!(!verify(Role::Guest, &token, ROOM, FP_A, "zz"));
        assert!(!verify(Role::Guest, "", ROOM, FP_A, &"00".repeat(32)));
        assert_eq!(invite_id("xyz"), Err(ProofError::BadToken));
    }

    #[test]
    fn invitation_ids_are_stable_short_and_do_not_reveal_the_token() {
        let token = new_token();
        let id = invite_id(&token).unwrap();
        assert_eq!(id.len(), 16);
        assert_eq!(id, invite_id(&token).unwrap());
        assert_ne!(id, invite_id(&new_token()).unwrap());
        assert!(!token.contains(&id));
        assert_ne!(new_token(), new_token());
    }
}
