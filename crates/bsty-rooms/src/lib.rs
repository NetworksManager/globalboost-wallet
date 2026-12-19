//! Private video rooms.
//!
//! The wallet opens rooms in its own window with a bundled room client (a fork of MiroTalk
//! P2P without recording, `vendor/mirotalk`). Audio and video travel peer to peer over
//! WebRTC; a room server only introduces the participants to each other (signaling) and
//! keeps the lobby and the room password. This crate holds everything about rooms that is
//! plain logic, so it can be tested without a window, a node or a network:
//!
//! * [`name`]: room names and hard-to-guess private names.
//! * [`server`]: which room servers are acceptable and the links built from them.
//! * [`policy`]: what to do when Tor is on (signaling through Tor, media through relays).
//! * [`csp`]: the Content-Security-Policy of the room window.
//! * [`assets`]: which bundled file a request of the room window gets.
//! * [`launch`]: what the room page is told when it starts, and the script that tells it.
//! * [`invite`]: invitations, sealed as private notes by `bsty_ordinals::sealed`.
//! * [`proof`]: proving to the host that a guest holds an invitation, bound to the guest's
//!   WebRTC certificate so a room server cannot put someone else in their place.
//! * [`probe`]: asking a server whether it is the no-recording build (the only network code).
//!
//! No encryption and no key derivation is implemented here. Invitations are sealed with the
//! wallet's existing private notes; proofs are HMAC-SHA256 over a secret that travelled
//! inside such a note.
//!
pub mod assets;
pub mod csp;
pub mod invite;
pub mod launch;
pub mod name;
pub mod policy;
#[cfg(feature = "net")]
pub mod probe;
pub mod proof;
pub mod server;

pub use invite::Invite;
pub use launch::LaunchContext;
pub use policy::{IcePolicy, Plan, Platform, TorMedia};
pub use server::RoomServer;

/// Custom URI scheme the room window is served from (`gbroom://localhost/`, and
/// `http://gbroom.localhost/` on Windows, where web views have no custom schemes).
pub const SCHEME: &str = "gbroom";

/// Fill `buf` with random bytes from the operating system.
pub(crate) fn random(buf: &mut [u8]) {
    getrandom::getrandom(buf).expect("the operating system provides randomness");
}
