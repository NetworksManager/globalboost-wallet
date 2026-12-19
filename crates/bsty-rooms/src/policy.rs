//! What a room does when the wallet's Tor is on.
//!
//! Two kinds of traffic leave the room window:
//!
//! * **Signaling** (a WebSocket to the room server) is ordinary TCP. With Tor on it goes
//!   through the wallet's Tor proxy, or the room does not open. There is no fallback to a
//!   direct connection, the same rule as everywhere else in the wallet.
//! * **Media** (audio, video, files, chat) is WebRTC. Peer to peer means the participants'
//!   computers talk to each other directly over UDP, so each participant learns the others'
//!   IP addresses. Tor cannot carry UDP. With Tor on, the default is therefore **relays
//!   only**: every connection goes through a TURN relay over TCP, the other participants
//!   see the relay's address, and they never see yours. It is slower, and the room server
//!   must offer such a relay. The user can instead choose direct media, knowingly.
//!
//! What cannot be promised on every system is that the TCP connection to the relay itself
//! goes through Tor: that depends on the web view. Where it does not, the relay operator
//! sees your IP address (the other participants still do not). [`Plan::notes`] says which
//! case applies so the UI can state it before the room opens.

use crate::server::RoomServer;
use serde::{Deserialize, Serialize};
use thiserror::Error;

/// Settings > Video rooms: what to do with audio and video while Tor is on.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum TorMedia {
    /// Relays only, over TCP. Other participants never learn this computer's IP address.
    #[default]
    Relay,
    /// Direct peer to peer. Faster; the other participants and the STUN server see the IP address.
    Direct,
}

/// `iceTransportPolicy` of the peer connections.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum IcePolicy {
    /// Try direct connections first, relays when a direct one is impossible.
    All,
    /// Relays only (and only TCP or TLS relays: see `gbBridge.js`).
    Relay,
}

impl IcePolicy {
    pub fn as_str(self) -> &'static str {
        match self {
            IcePolicy::All => "all",
            IcePolicy::Relay => "relay",
        }
    }
}

/// What this build's web view can do. Decided at compile time in `src-tauri`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Platform {
    /// The room window can be given a SOCKS proxy (Windows, Linux; macOS 14+ builds).
    pub window_proxy: bool,
    /// The web view can be told to send no WebRTC traffic outside the proxy (WebView2).
    pub webrtc_follows_proxy: bool,
    /// That setting has been confirmed on this kind of system with a packet capture. Until
    /// it has, the setting is still applied, and the user is told the relay may see their
    /// IP address: the wallet does not promise what was not checked.
    pub confinement_confirmed: bool,
}

/// Facts the UI states before a room opens. Stable identifiers; the wording is in the UI.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Note {
    /// Tor is off: the room server sees this computer's IP address.
    ServerSeesIp,
    /// Tor is on: signaling goes through Tor.
    SignalingOverTor,
    /// The room server is on this computer: not sent through Tor.
    ServerIsLocal,
    /// Direct media: the other participants (and a STUN server) see this computer's IP address.
    PeersSeeIp,
    /// Relays only: the other participants do not see this computer's IP address.
    PeersDoNotSeeIp,
    /// Relays only, and the web view sends relay traffic through Tor too.
    RelayOverTor,
    /// Relays only, but this web view may reach the relay directly: its operator can see the IP address.
    RelayMaySeeIp,
    /// Relays only: the call fails unless the room server offers a TCP or TLS relay.
    NeedsTcpRelay,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Plan {
    /// Give the room window the wallet's Tor proxy.
    pub proxy_window: bool,
    pub ice_policy: IcePolicy,
    /// Ask the web view to keep WebRTC inside the proxy (only where it can).
    pub confine_webrtc: bool,
    pub notes: Vec<Note>,
}

#[derive(Debug, Error, PartialEq, Eq)]
pub enum PolicyError {
    #[error("Tor is on, and on this system the room window cannot be sent through Tor. The wallet does not open rooms around Tor. Open the room in your web browser instead, or turn Tor off.")]
    NoProxyHere,
    #[error("This room server has a .onion address, which needs Tor. Turn Tor on in Settings > Privacy.")]
    OnionNeedsTor,
}

/// Decide how a room connects. `tor_on` means Tor is on in Settings (ready or not: the
/// caller refuses to open a room while Tor is still starting).
pub fn plan(tor_on: bool, tor_media: TorMedia, platform: Platform, server: &RoomServer) -> Result<Plan, PolicyError> {
    if !tor_on {
        if server.is_onion() {
            return Err(PolicyError::OnionNeedsTor);
        }
        let first = if server.is_loopback() { Note::ServerIsLocal } else { Note::ServerSeesIp };
        return Ok(Plan {
            proxy_window: false,
            ice_policy: IcePolicy::All,
            confine_webrtc: false,
            notes: vec![first, Note::PeersSeeIp],
        });
    }
    // A server on this computer is reached directly, like the local node and local AI servers.
    let proxy_window = !server.is_loopback();
    if proxy_window && !platform.window_proxy {
        return Err(PolicyError::NoProxyHere);
    }
    let mut notes = vec![if proxy_window { Note::SignalingOverTor } else { Note::ServerIsLocal }];
    match tor_media {
        TorMedia::Direct => {
            notes.push(Note::PeersSeeIp);
            Ok(Plan { proxy_window, ice_policy: IcePolicy::All, confine_webrtc: false, notes })
        }
        TorMedia::Relay => {
            let confine = proxy_window && platform.webrtc_follows_proxy;
            notes.push(Note::PeersDoNotSeeIp);
            notes.push(if confine && platform.confinement_confirmed {
                Note::RelayOverTor
            } else {
                Note::RelayMaySeeIp
            });
            notes.push(Note::NeedsTcpRelay);
            Ok(Plan { proxy_window, ice_policy: IcePolicy::Relay, confine_webrtc: confine, notes })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const WINDOWS: Platform = Platform { window_proxy: true, webrtc_follows_proxy: true, confinement_confirmed: true };
    const WINDOWS_UNCONFIRMED: Platform = Platform { confinement_confirmed: false, ..WINDOWS };
    const LINUX: Platform = Platform { window_proxy: true, webrtc_follows_proxy: false, confinement_confirmed: false };
    const OLD_MAC: Platform =
        Platform { window_proxy: false, webrtc_follows_proxy: false, confinement_confirmed: false };

    fn server(s: &str) -> RoomServer {
        RoomServer::parse(s).unwrap()
    }

    #[test]
    fn without_tor_media_is_direct_and_nothing_is_proxied() {
        let p = plan(false, TorMedia::Relay, WINDOWS, &server("https://boostr.live")).unwrap();
        assert!(!p.proxy_window && !p.confine_webrtc);
        assert_eq!(p.ice_policy, IcePolicy::All);
        assert_eq!(p.notes, vec![Note::ServerSeesIp, Note::PeersSeeIp]);
    }

    #[test]
    fn with_tor_signaling_is_proxied_and_media_defaults_to_relays() {
        let p = plan(true, TorMedia::default(), WINDOWS, &server("https://boostr.live")).unwrap();
        assert!(p.proxy_window && p.confine_webrtc);
        assert_eq!(p.ice_policy, IcePolicy::Relay);
        assert_eq!(
            p.notes,
            vec![Note::SignalingOverTor, Note::PeersDoNotSeeIp, Note::RelayOverTor, Note::NeedsTcpRelay]
        );

        // Where the web view cannot confine WebRTC, say so instead of promising it.
        let p = plan(true, TorMedia::Relay, LINUX, &server("https://boostr.live")).unwrap();
        assert!(p.proxy_window && !p.confine_webrtc);
        assert_eq!(p.ice_policy, IcePolicy::Relay);
        assert!(p.notes.contains(&Note::RelayMaySeeIp) && !p.notes.contains(&Note::RelayOverTor));

        // Where it can but nobody has checked the result yet: confine anyway, promise nothing.
        let p = plan(true, TorMedia::Relay, WINDOWS_UNCONFIRMED, &server("https://boostr.live")).unwrap();
        assert!(p.proxy_window && p.confine_webrtc);
        assert!(p.notes.contains(&Note::RelayMaySeeIp) && !p.notes.contains(&Note::RelayOverTor));
    }

    #[test]
    fn direct_media_with_tor_is_a_stated_choice() {
        let p = plan(true, TorMedia::Direct, WINDOWS, &server("https://boostr.live")).unwrap();
        assert!(p.proxy_window, "signaling still goes through Tor");
        assert_eq!(p.ice_policy, IcePolicy::All);
        assert!(!p.confine_webrtc);
        assert_eq!(p.notes, vec![Note::SignalingOverTor, Note::PeersSeeIp]);
    }

    #[test]
    fn never_opens_a_room_around_tor() {
        assert_eq!(plan(true, TorMedia::Relay, OLD_MAC, &server("https://boostr.live")), Err(PolicyError::NoProxyHere));
        assert_eq!(
            plan(true, TorMedia::Direct, OLD_MAC, &server("https://boostr.live")),
            Err(PolicyError::NoProxyHere)
        );
    }

    #[test]
    fn onion_servers_need_tor_and_local_servers_skip_it() {
        let onion = server("http://abcdefghijklmnopqrstuvwxyz234567abcdefghijklmnopqrstuvwxyz2345.onion");
        assert_eq!(plan(false, TorMedia::Relay, WINDOWS, &onion), Err(PolicyError::OnionNeedsTor));
        assert!(plan(true, TorMedia::Relay, WINDOWS, &onion).unwrap().proxy_window);

        let local = server("http://localhost:3000");
        let p = plan(true, TorMedia::Relay, OLD_MAC, &local).unwrap();
        assert!(!p.proxy_window && !p.confine_webrtc, "a server on this computer is reached directly");
        assert_eq!(p.notes[0], Note::ServerIsLocal);
        assert_eq!(plan(false, TorMedia::Relay, WINDOWS, &local).unwrap().notes[0], Note::ServerIsLocal);
    }
}
