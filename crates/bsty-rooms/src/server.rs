//! The room server: where signaling goes.
//!
//! The server introduces participants to each other, keeps the lobby and checks the room
//! password. It never carries audio or video. It does learn the room name, the display
//! names and the IP address the participants reach it from (the Tor exit when Tor is on).
//! Anyone can run one: it is `vendor/mirotalk` in this repository.

use thiserror::Error;
use url::{Host, Url};

/// Used until the user chooses another server in Settings > Video rooms.
pub const DEFAULT_SERVER: &str = "https://boostr.globalboost.ai";

#[derive(Debug, Error, PartialEq, Eq)]
pub enum ServerError {
    #[error("Enter the room server as a web address, for example https://boostr.globalboost.ai")]
    NotAUrl,
    #[error("The room server address must start with https://. Only a server on this computer or a .onion address may use http://")]
    NotSecure,
    #[error("The room server address must not contain a user name or password")]
    HasCredentials,
    #[error("Enter only the server address, without a path, a ? or a #")]
    HasPath,
}

/// A validated room server address: scheme, host and optional port, nothing else.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RoomServer {
    url: Url,
}

impl RoomServer {
    pub fn parse(input: &str) -> Result<RoomServer, ServerError> {
        let input = input.trim();
        let with_scheme = if input.contains("://") { input.to_string() } else { format!("https://{input}") };
        let url = Url::parse(&with_scheme).map_err(|_| ServerError::NotAUrl)?;
        let host = url.host().ok_or(ServerError::NotAUrl)?;
        if !url.username().is_empty() || url.password().is_some() {
            return Err(ServerError::HasCredentials);
        }
        if !matches!(url.path(), "" | "/") || url.query().is_some() || url.fragment().is_some() {
            return Err(ServerError::HasPath);
        }
        let local_or_onion = match &host {
            Host::Domain(d) => *d == "localhost" || d.ends_with(".localhost") || d.ends_with(".onion"),
            Host::Ipv4(ip) => ip.is_loopback(),
            Host::Ipv6(ip) => ip.is_loopback(),
        };
        match url.scheme() {
            "https" => {}
            // Tor already encrypts and authenticates .onion connections; loopback never leaves this computer.
            "http" if local_or_onion => {}
            "http" => return Err(ServerError::NotSecure),
            _ => return Err(ServerError::NotAUrl),
        }
        Ok(RoomServer { url })
    }

    /// `https://host[:port]`, without a trailing slash.
    pub fn origin(&self) -> String {
        self.url.origin().ascii_serialization()
    }

    /// The same host for WebSocket connections: `wss://host[:port]` (or `ws://` for http servers).
    pub fn ws_origin(&self) -> String {
        let origin = self.origin();
        match origin.strip_prefix("https://") {
            Some(rest) => format!("wss://{rest}"),
            None => format!("ws://{}", origin.trim_start_matches("http://")),
        }
    }

    pub fn host(&self) -> &str {
        self.url.host_str().unwrap_or_default()
    }

    pub fn is_onion(&self) -> bool {
        self.host().ends_with(".onion")
    }

    /// On this computer: never sent through Tor.
    pub fn is_loopback(&self) -> bool {
        match self.url.host() {
            Some(Host::Domain(d)) => d == "localhost" || d.ends_with(".localhost"),
            Some(Host::Ipv4(ip)) => ip.is_loopback(),
            Some(Host::Ipv6(ip)) => ip.is_loopback(),
            None => false,
        }
    }

    /// The link other people open: `<origin>/join/<room>`. `None` unless the name is clean.
    pub fn join_url(&self, room: &str) -> Option<String> {
        crate::name::is_clean(room).then(|| format!("{}/join/{room}", self.origin()))
    }

    /// Where the server says what it is (see [`crate::probe`]).
    pub fn info_url(&self) -> String {
        format!("{}/gb/info", self.origin())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_https_and_normalizes() {
        let s = RoomServer::parse(" https://Boostr.Live/ ").unwrap();
        assert_eq!(s.origin(), "https://boostr.live");
        assert_eq!(s.ws_origin(), "wss://boostr.live");
        assert_eq!(s.info_url(), "https://boostr.live/gb/info");
        assert_eq!(s.join_url("Team-Sync").unwrap(), "https://boostr.live/join/Team-Sync");
        assert_eq!(s.join_url("a/b"), None);
        assert_eq!(RoomServer::parse("rooms.example.org:8443").unwrap().origin(), "https://rooms.example.org:8443");
        assert_eq!(RoomServer::parse(DEFAULT_SERVER).unwrap().origin(), DEFAULT_SERVER);
    }

    #[test]
    fn plain_http_only_for_this_computer_and_onion() {
        assert_eq!(RoomServer::parse("http://rooms.example.org"), Err(ServerError::NotSecure));
        let local = RoomServer::parse("http://localhost:3000").unwrap();
        assert!(local.is_loopback() && !local.is_onion());
        assert_eq!(local.ws_origin(), "ws://localhost:3000");
        assert!(RoomServer::parse("http://127.0.0.1:3000").unwrap().is_loopback());
        assert!(RoomServer::parse("http://[::1]:3000").unwrap().is_loopback());
        let onion =
            RoomServer::parse("http://abcdefghijklmnopqrstuvwxyz234567abcdefghijklmnopqrstuvwxyz2345.onion").unwrap();
        assert!(onion.is_onion() && !onion.is_loopback());
        // A look-alike host is not this computer.
        assert_eq!(RoomServer::parse("http://localhost.example.org"), Err(ServerError::NotSecure));
        assert_eq!(RoomServer::parse("http://127.0.0.1.example.org"), Err(ServerError::NotSecure));
    }

    #[test]
    fn refuses_anything_but_an_origin() {
        assert_eq!(RoomServer::parse("https://user:pw@boostr.live"), Err(ServerError::HasCredentials));
        assert_eq!(RoomServer::parse("https://boostr.live/join/x"), Err(ServerError::HasPath));
        assert_eq!(RoomServer::parse("https://boostr.live/?a=b"), Err(ServerError::HasPath));
        assert_eq!(RoomServer::parse("https://boostr.live/#x"), Err(ServerError::HasPath));
        assert_eq!(RoomServer::parse("javascript://boostr.live"), Err(ServerError::NotAUrl));
        assert_eq!(RoomServer::parse("file:///etc/passwd"), Err(ServerError::NotAUrl));
        assert_eq!(RoomServer::parse(""), Err(ServerError::NotAUrl));
        assert_eq!(RoomServer::parse("https://"), Err(ServerError::NotAUrl));
    }
}
