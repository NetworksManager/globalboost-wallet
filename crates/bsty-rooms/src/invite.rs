//! Invitations to a room.
//!
//! An invitation is a small JSON object: where the room is, its password, who invites, and
//! a random token for [`crate::proof`]. It is never sent in the clear. The wallet seals it
//! with its private notes (`bsty_ordinals::sealed`, XChaCha20-Poly1305 with the content key
//! wrapped for the recipient's `gbmsg1...` messaging key) and then either
//!
//! * inscribes the sealed note to the recipient's address with the wallet's existing
//!   inscribe flow, so no server ever holds the invitation, or
//! * hands the sealed bytes over as text ([`armor`]) to paste into any channel. The text is
//!   the same ciphertext; whoever carries it cannot read it.
//!
//! This module only defines the object and checks it. A sealed note can hold anything, so
//! an opened invitation is treated as untrusted input: every field is bounded and checked
//! before the wallet acts on it.

use crate::proof;
use crate::server::RoomServer;
use base64::Engine;
use serde::{Deserialize, Serialize};
use thiserror::Error;

/// Content type of an invitation inside a private note. The chain only ever shows
/// `application/x-bsty-sealed`; this is what the note says it is once opened.
pub const CONTENT_TYPE: &str = "application/x-globalboost-room-invite+json";
const KIND: &str = "globalboost-room-invite";
/// Prefix of a sealed invitation handed over as text.
pub const ARMOR_PREFIX: &str = "gbinvite:";

pub const MAX_NOTE_LEN: usize = 280;
pub const MAX_PASSWORD_LEN: usize = 80;
/// A sealed invitation is a few hundred bytes. Anything much larger is not one.
pub const MAX_SEALED_LEN: usize = 8 * 1024;

#[derive(Debug, Error, PartialEq, Eq)]
pub enum InviteError {
    #[error("this is not a room invitation")]
    NotAnInvite,
    #[error("this invitation was made by a newer wallet; update to open it")]
    UnknownVersion,
    #[error("the invitation is damaged: {0}")]
    Invalid(&'static str),
    #[error("this is not a sealed invitation (it starts with gbinvite:)")]
    NotArmored,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Invite {
    pub v: u8,
    #[serde(rename = "type")]
    pub kind: String,
    pub room: String,
    /// Origin of the room server, `https://host[:port]`.
    pub server: String,
    /// Room password. Empty for a room without one.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub password: String,
    /// 32 random bytes as hex, for [`crate::proof`]. One per invited person.
    pub token: String,
    /// The host's messaging key (`gbmsg1...`), so the guest knows who invites.
    pub host_key: String,
    /// The name the host shows in the room.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub host_name: String,
    /// A line from the host ("Call about the invoice").
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub note: String,
    /// Unix seconds.
    pub created: u64,
    /// Unix seconds after which the wallet no longer offers to join. 0: no end.
    #[serde(default)]
    pub expires: u64,
    /// Where the invited person can pay the host: a tip, or what the host asks for joining.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pay: Option<PayRequest>,
}

/// A receive address of the host's wallet, made for this one invitation, and the amount
/// the host asks for joining (0: nothing asked, the address is for tips).
///
/// It travels only inside the sealed invitation: the room server never sees an address or
/// an amount, and no two invitations share an address.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PayRequest {
    pub address: String,
    /// In boosts (1 BSTY = 100,000,000 boosts).
    #[serde(default)]
    pub amount: u64,
}

impl PayRequest {
    /// The shape of an address and an amount a wallet can hold. Whether the address is valid
    /// on this network is checked by the wallet's Send screen, as for any address.
    fn check(&self) -> bool {
        (14..=100).contains(&self.address.len())
            && self.address.bytes().all(|b| b.is_ascii_alphanumeric())
            && self.amount <= i64::MAX as u64
    }
}

fn plain_line(s: &str, max: usize) -> bool {
    s.chars().count() <= max && !s.chars().any(char::is_control)
}

/// What the host knows when inviting someone.
#[derive(Debug, Clone)]
pub struct Details<'a> {
    pub server: &'a RoomServer,
    pub room: &'a str,
    pub password: Option<&'a str>,
    /// The host's messaging key (`gbmsg1...`).
    pub host_key: &'a str,
    pub host_name: &'a str,
    pub note: &'a str,
    pub pay: Option<PayRequest>,
}

impl Invite {
    /// A new invitation with a fresh token, valid for `valid_secs` from `now` (0: no end).
    pub fn new(details: Details<'_>, now: u64, valid_secs: u64) -> Result<Invite, InviteError> {
        let invite = Invite {
            v: 1,
            kind: KIND.into(),
            room: details.room.to_string(),
            server: details.server.origin(),
            password: details.password.unwrap_or_default().to_string(),
            token: proof::new_token(),
            host_key: details.host_key.to_string(),
            host_name: crate::launch::clean_display_name(details.host_name),
            note: details.note.trim().to_string(),
            created: now,
            expires: if valid_secs == 0 { 0 } else { now.saturating_add(valid_secs) },
            pay: details.pay,
        };
        invite.check()?;
        Ok(invite)
    }

    /// Every field is what an invitation may contain. Called on anything read from a note.
    pub fn check(&self) -> Result<(), InviteError> {
        if self.kind != KIND {
            return Err(InviteError::NotAnInvite);
        }
        if self.v != 1 {
            return Err(InviteError::UnknownVersion);
        }
        if !crate::name::is_clean(&self.room) {
            return Err(InviteError::Invalid("room name"));
        }
        // The same rules as the room server in Settings, and exactly its origin: nothing can ride along.
        match RoomServer::parse(&self.server) {
            Ok(server) if server.origin() == self.server => {}
            _ => return Err(InviteError::Invalid("room server")),
        }
        if !plain_line(&self.password, MAX_PASSWORD_LEN) {
            return Err(InviteError::Invalid("password"));
        }
        if proof::invite_id(&self.token).is_err() {
            return Err(InviteError::Invalid("token"));
        }
        // The key itself is checked by the wallet (bech32m checksum); here only its shape.
        let key_ok = self.host_key.starts_with("gbmsg1")
            && (40..=120).contains(&self.host_key.len())
            && self.host_key.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit());
        if !key_ok {
            return Err(InviteError::Invalid("host key"));
        }
        if !plain_line(&self.host_name, crate::launch::MAX_NAME_LEN) {
            return Err(InviteError::Invalid("host name"));
        }
        if !plain_line(&self.note, MAX_NOTE_LEN) {
            return Err(InviteError::Invalid("note"));
        }
        if self.expires != 0 && self.expires < self.created {
            return Err(InviteError::Invalid("dates"));
        }
        if self.pay.as_ref().is_some_and(|pay| !pay.check()) {
            return Err(InviteError::Invalid("payment address"));
        }
        Ok(())
    }

    pub fn to_json(&self) -> Vec<u8> {
        serde_json::to_vec(self).expect("an invitation serializes")
    }

    /// Read an opened note. `content_type` is what the note says it holds.
    pub fn from_note(content_type: &str, body: &[u8]) -> Result<Invite, InviteError> {
        if content_type != CONTENT_TYPE {
            return Err(InviteError::NotAnInvite);
        }
        if body.len() > MAX_SEALED_LEN {
            return Err(InviteError::Invalid("size"));
        }
        let invite: Invite = serde_json::from_slice(body).map_err(|_| InviteError::Invalid("format"))?;
        invite.check()?;
        Ok(invite)
    }

    pub fn expired(&self, now: u64) -> bool {
        self.expires != 0 && now > self.expires
    }

    pub fn server(&self) -> RoomServer {
        RoomServer::parse(&self.server).expect("checked")
    }

    /// Public name of this invitation (see [`proof::invite_id`]).
    pub fn id(&self) -> String {
        proof::invite_id(&self.token).expect("checked")
    }

    pub fn password(&self) -> Option<String> {
        (!self.password.is_empty()).then(|| self.password.clone())
    }
}

/// Sealed bytes as text to paste anywhere: `gbinvite:` and URL-safe base64.
pub fn armor(sealed: &[u8]) -> String {
    format!("{ARMOR_PREFIX}{}", base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(sealed))
}

/// The sealed bytes of pasted text. Spaces and line breaks a mail program or chat added
/// are ignored.
pub fn dearmor(text: &str) -> Result<Vec<u8>, InviteError> {
    let compact: String = text.chars().filter(|c| !c.is_whitespace()).collect();
    let body = compact.strip_prefix(ARMOR_PREFIX).ok_or(InviteError::NotArmored)?;
    if body.len() > MAX_SEALED_LEN * 4 / 3 + 4 {
        return Err(InviteError::Invalid("size"));
    }
    base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(body).map_err(|_| InviteError::Invalid("text"))
}

#[cfg(test)]
mod tests {
    use super::*;

    const HOST_KEY: &str = "gbmsg1qv9ux2yu8xw4xzr6y7mfe5dr0s7v4xk8p3f2n0c6q5h7j9l2w4e6t8ya3kd0rz";

    fn invite() -> Invite {
        let server = RoomServer::parse("https://boostr.live").unwrap();
        let details = Details {
            server: &server,
            room: "gb-k3v9q2m7xatpw4n8c2hs5d",
            password: Some("k3v9q2m7xatpw4n8c2hs"),
            host_key: HOST_KEY,
            host_name: "Bruce",
            note: "Call about the invoice",
            pay: None,
        };
        Invite::new(details, 1_766_000_000, 86_400).unwrap()
    }

    #[test]
    fn round_trips_and_is_small() {
        let a = invite();
        let json = a.to_json();
        assert!(json.len() < 480, "fits the smallest padded private note with room to spare: {}", json.len());
        let b = Invite::from_note(CONTENT_TYPE, &json).unwrap();
        assert_eq!(a, b);
        assert_eq!(b.server().origin(), "https://boostr.live");
        assert_eq!(b.password().as_deref(), Some("k3v9q2m7xatpw4n8c2hs"));
        assert_eq!(b.id().len(), 16);
        assert_eq!(b.expires, 1_766_086_400);
        assert!(!b.expired(1_766_086_400) && b.expired(1_766_086_401));
        // Each invitation has its own token.
        assert_ne!(a.token, invite().token);
    }

    #[test]
    fn a_room_without_a_password_and_without_an_end() {
        let server = RoomServer::parse("https://boostr.live").unwrap();
        let details = Details {
            server: &server,
            room: "open-room",
            password: None,
            host_key: HOST_KEY,
            host_name: "",
            note: "",
            pay: None,
        };
        let i = Invite::new(details, 10, 0).unwrap();
        assert_eq!(i.password(), None);
        assert_eq!(i.host_name, "Guest");
        assert!(!i.expired(u64::MAX));
        let json = String::from_utf8(i.to_json()).unwrap();
        assert!(!json.contains("password") && !json.contains("note"));
        assert_eq!(Invite::from_note(CONTENT_TYPE, json.as_bytes()).unwrap(), i);
    }

    #[test]
    fn can_carry_an_address_to_pay_the_host_and_an_amount_asked_for_joining() {
        let server = RoomServer::parse("https://boostr.live").unwrap();
        let address = "gb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx";
        let details = |pay| Details {
            server: &server,
            room: "gb-k3v9q2m7xatpw4n8c2hs5d",
            password: None,
            host_key: HOST_KEY,
            host_name: "Bruce",
            note: "",
            pay,
        };
        let asked =
            Invite::new(details(Some(PayRequest { address: address.into(), amount: 500_000_000 })), 10, 0).unwrap();
        let read = Invite::from_note(CONTENT_TYPE, &asked.to_json()).unwrap();
        assert_eq!(read.pay, Some(PayRequest { address: address.into(), amount: 500_000_000 }));
        // Tips only: an address and no amount. An older invitation has neither.
        let tips = Invite::new(details(Some(PayRequest { address: address.into(), amount: 0 })), 10, 0).unwrap();
        assert_eq!(Invite::from_note(CONTENT_TYPE, &tips.to_json()).unwrap().pay.unwrap().amount, 0);
        let none = Invite::new(details(None), 10, 0).unwrap();
        assert!(!String::from_utf8(none.to_json()).unwrap().contains("pay"));
        // Anything that is not the shape of an address is refused, when made and when read.
        for bad in [
            "",
            "short",
            "gb1q with spaces in it",
            "bitcoin:gb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx?amount=1",
            &"a".repeat(101),
        ] {
            let pay = Some(PayRequest { address: bad.to_string(), amount: 1 });
            assert_eq!(Invite::new(details(pay.clone()), 10, 0), Err(InviteError::Invalid("payment address")), "{bad}");
            let mut forged = none.clone();
            forged.pay = pay;
            assert_eq!(
                Invite::from_note(CONTENT_TYPE, &forged.to_json()),
                Err(InviteError::Invalid("payment address"))
            );
        }
        let too_much = Some(PayRequest { address: address.into(), amount: u64::MAX });
        assert_eq!(Invite::new(details(too_much), 10, 0), Err(InviteError::Invalid("payment address")));
    }

    #[test]
    fn only_notes_that_say_they_are_invitations_are_read_as_one() {
        let json = invite().to_json();
        assert_eq!(Invite::from_note("text/plain;charset=utf-8", &json), Err(InviteError::NotAnInvite));
        assert_eq!(Invite::from_note(CONTENT_TYPE, b"hello"), Err(InviteError::Invalid("format")));
        assert_eq!(Invite::from_note(CONTENT_TYPE, &vec![b' '; MAX_SEALED_LEN + 1]), Err(InviteError::Invalid("size")));
    }

    #[test]
    fn every_field_of_an_opened_invitation_is_checked() {
        let good = serde_json::to_value(invite()).unwrap();
        let with = |field: &str, value: serde_json::Value| {
            let mut v = good.clone();
            v[field] = value;
            Invite::from_note(CONTENT_TYPE, &serde_json::to_vec(&v).unwrap())
        };
        assert_eq!(with("type", "something".into()), Err(InviteError::NotAnInvite));
        assert_eq!(with("v", 2.into()), Err(InviteError::UnknownVersion));
        for room in ["a/b", "../x", "", "a b", "a?b=c"] {
            assert_eq!(with("room", room.into()), Err(InviteError::Invalid("room name")), "{room}");
        }
        // The server must be an acceptable room server, written exactly as its origin.
        for server in [
            "http://rooms.example.org",
            "https://boostr.live/join/x",
            "https://boostr.live/",
            "https://user:pw@boostr.live",
            "HTTPS://BOOSTR.LIVE",
            "javascript:alert(1)",
            "file:///etc/passwd",
            "",
        ] {
            assert_eq!(with("server", server.into()), Err(InviteError::Invalid("room server")), "{server}");
        }
        assert!(with("server", "http://localhost:3000".into()).is_ok());
        assert_eq!(with("password", "a\nb".into()), Err(InviteError::Invalid("password")));
        assert_eq!(with("password", "x".repeat(81).into()), Err(InviteError::Invalid("password")));
        for token in ["", "abc", &"g".repeat(64), &"a".repeat(62)] {
            assert_eq!(with("token", token.into()), Err(InviteError::Invalid("token")), "{token}");
        }
        for key in [
            "",
            "gbmsg1",
            "bc1qsomething0000000000000000000000000000000",
            "gbmsg1QV9UX2YU8XW4XZR6Y7MFE5DR0S7V4XK8P3F2N0C6Q5H7J9",
            "gbmsg1<script>alert(1)</script>aaaaaaaaaaaaaaaaaaaa",
        ] {
            assert_eq!(with("host_key", key.into()), Err(InviteError::Invalid("host key")), "{key}");
        }
        assert_eq!(with("host_name", "a\u{7}b".into()), Err(InviteError::Invalid("host name")));
        assert_eq!(with("note", "x".repeat(281).into()), Err(InviteError::Invalid("note")));
        assert_eq!(with("expires", 1.into()), Err(InviteError::Invalid("dates")));
        assert_eq!(with("created", "yesterday".into()), Err(InviteError::Invalid("format")));
    }

    #[test]
    fn sealed_bytes_travel_as_text() {
        let sealed: Vec<u8> = (0u8..=255).collect();
        let text = armor(&sealed);
        assert!(text.starts_with("gbinvite:"));
        assert!(text[9..].bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'));
        assert_eq!(dearmor(&text).unwrap(), sealed);
        // A chat or mail program broke the line and added spaces.
        let wrapped = format!("  {}\n {}\r\n{} ", &text[..20], &text[20..60], &text[60..]);
        assert_eq!(dearmor(&wrapped).unwrap(), sealed);
        assert_eq!(dearmor("hello"), Err(InviteError::NotArmored));
        assert_eq!(dearmor("gbinvite:***"), Err(InviteError::Invalid("text")));
        assert_eq!(dearmor(&format!("gbinvite:{}", "A".repeat(20_000))), Err(InviteError::Invalid("size")));
    }
}
