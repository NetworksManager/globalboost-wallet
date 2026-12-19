//! Ask a room server what it is, before a room is opened inside the wallet.
//!
//! The no-recording build answers `GET /gb/info` (see `vendor/mirotalk/app/src/server.js`).
//! A stock MiroTalk server does not, and the wallet then offers the browser instead: inside
//! the app only servers that say they neither record nor run analytics are used.
//!
//! This is a statement by the server, not a proof. It keeps honest mistakes out (pointing
//! the wallet at the wrong server); it cannot make a dishonest server honest. What a server
//! can do at worst is described in `docs/VIDEO_ROOMS.md`: it never gets audio or video.

use crate::server::RoomServer;
use serde::{Deserialize, Serialize};
use std::time::Duration;
use thiserror::Error;

pub const FORK_NAME: &str = "globalboost-private-rooms";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ServerInfo {
    pub fork: String,
    #[serde(default)]
    pub fork_version: u32,
    #[serde(default)]
    pub upstream_version: String,
    pub recording: bool,
    #[serde(default = "yes")]
    pub capture: bool,
    #[serde(default = "yes")]
    pub analytics: bool,
    #[serde(default)]
    pub lobby_default: bool,
}

fn yes() -> bool {
    true
}

#[derive(Debug, Error, PartialEq, Eq)]
pub enum ProbeError {
    #[error("The room server did not answer ({0}).")]
    Unreachable(String),
    #[error("This is not a GlobalBoost private-rooms server (it may be a standard MiroTalk server, which can record). Rooms on it open in your web browser, not inside the wallet.")]
    NotPrivateBuild,
    #[error("This room server says it records or runs analytics. Rooms on it open in your web browser, not inside the wallet.")]
    Records,
    #[error("A .onion room server needs Tor. Turn Tor on in Settings > Privacy.")]
    OnionNeedsTor,
}

/// Whether what the server says about itself is acceptable for in-app rooms.
pub fn check(info: &ServerInfo) -> Result<(), ProbeError> {
    if info.fork != FORK_NAME {
        return Err(ProbeError::NotPrivateBuild);
    }
    if info.recording || info.capture || info.analytics {
        return Err(ProbeError::Records);
    }
    Ok(())
}

/// Parse the body of `/gb/info`. Anything that is not the expected JSON object means the
/// server is not the private build.
pub fn parse(body: &[u8]) -> Result<ServerInfo, ProbeError> {
    let info: ServerInfo = serde_json::from_slice(body).map_err(|_| ProbeError::NotPrivateBuild)?;
    check(&info)?;
    Ok(info)
}

/// Fetch and check `/gb/info`. `proxy` is the wallet's `socks5h://` Tor proxy when Tor is
/// on; a server on this computer is always asked directly.
pub async fn probe(server: &RoomServer, proxy: Option<&str>) -> Result<ServerInfo, ProbeError> {
    let proxy = if server.is_loopback() { None } else { proxy };
    if server.is_onion() && proxy.is_none() {
        return Err(ProbeError::OnionNeedsTor);
    }
    let unreachable = |e: reqwest::Error| {
        // Keep the message short and free of the address (it is shown in the UI).
        let why = if e.is_timeout() {
            "it took too long"
        } else if e.is_connect() {
            "could not connect"
        } else {
            "the request failed"
        };
        ProbeError::Unreachable(why.to_string())
    };
    let mut builder = reqwest::Client::builder()
        .timeout(Duration::from_secs(if proxy.is_some() { 60 } else { 15 }))
        .redirect(reqwest::redirect::Policy::none())
        .user_agent("GlobalBoostWallet")
        .no_proxy();
    if let Some(p) = proxy {
        builder = builder.proxy(reqwest::Proxy::all(p).map_err(unreachable)?);
    }
    let client = builder.build().map_err(unreachable)?;
    let response = client.get(server.info_url()).send().await.map_err(unreachable)?;
    if !response.status().is_success() {
        return Err(ProbeError::NotPrivateBuild);
    }
    let body = response.bytes().await.map_err(unreachable)?;
    if body.len() > 16 * 1024 {
        return Err(ProbeError::NotPrivateBuild);
    }
    parse(&body)
}

#[cfg(test)]
mod tests {
    use super::*;

    const GOOD: &str = r#"{"fork":"globalboost-private-rooms","fork_version":1,"upstream":"mirotalk-p2p","upstream_version":"2.4.31","recording":false,"capture":false,"analytics":false,"lobby_default":true}"#;

    #[test]
    fn accepts_the_private_build() {
        let info = parse(GOOD.as_bytes()).unwrap();
        assert_eq!(info.upstream_version, "2.4.31");
        assert!(info.lobby_default);
    }

    #[test]
    fn refuses_other_servers() {
        // A stock server answers unknown paths with a web page.
        assert_eq!(parse(b"<!doctype html><html>404</html>"), Err(ProbeError::NotPrivateBuild));
        assert_eq!(parse(b""), Err(ProbeError::NotPrivateBuild));
        assert_eq!(
            parse(br#"{"fork":"something-else","recording":false,"capture":false,"analytics":false}"#),
            Err(ProbeError::NotPrivateBuild)
        );
    }

    #[test]
    fn refuses_a_build_that_records_or_tracks() {
        for field in ["recording", "capture", "analytics"] {
            let body = GOOD.replace(&format!("\"{field}\":false"), &format!("\"{field}\":true"));
            assert_eq!(parse(body.as_bytes()), Err(ProbeError::Records), "{field}");
        }
        // Missing claims count as "yes, it does": the server has to say no.
        assert_eq!(parse(br#"{"fork":"globalboost-private-rooms","recording":false}"#), Err(ProbeError::Records));
    }

    #[tokio::test]
    async fn onion_servers_are_never_asked_without_tor() {
        let onion =
            RoomServer::parse("http://abcdefghijklmnopqrstuvwxyz234567abcdefghijklmnopqrstuvwxyz2345.onion").unwrap();
        assert_eq!(probe(&onion, None).await, Err(ProbeError::OnionNeedsTor));
    }
}
