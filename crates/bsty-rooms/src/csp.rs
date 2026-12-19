//! Content-Security-Policy of the room window.
//!
//! The room page is served by the app from the `gbroom` scheme. This policy is the reason
//! the page can talk to exactly one outside host, the room server, however the page is
//! written and whatever arrives in a chat message:
//!
//! * scripts, styles, fonts and workers: only files bundled with the app;
//! * connections (signaling, the server's small settings API): only the room server, plus
//!   the app's own IPC;
//! * images: bundled files, images made in the page, and the room server (stock avatars).
//!   An avatar address that points anywhere else does not load, so a participant cannot
//!   make everyone's app fetch a tracking image;
//! * no frames, no plugins, no form posts. A shared YouTube link does not load here.
//!
//! WebRTC media is not governed by CSP (browsers apply no CSP to peer connections); that is
//! what [`crate::policy`] is for.

use crate::server::RoomServer;
use crate::SCHEME;

/// The policy for pages served from the room scheme, for a room on `server`.
pub fn room_csp(server: &RoomServer) -> String {
    // Both spellings of "this app": the custom scheme, and its http form on Windows.
    let own = format!("'self' {SCHEME}: http://{SCHEME}.localhost");
    let http = server.origin();
    let ws = server.ws_origin();
    [
        format!("default-src {own}"),
        // 'unsafe-inline': upstream uses inline event handlers and style attributes throughout.
        // 'wasm-unsafe-eval': the bundled noise suppression (RNNoise) is WebAssembly.
        // No 'unsafe-eval': nothing may turn text into code.
        format!("script-src {own} 'unsafe-inline' 'wasm-unsafe-eval' blob:"),
        format!("style-src {own} 'unsafe-inline'"),
        format!("img-src {own} data: blob: {http}"),
        format!("media-src {own} data: blob: mediastream:"),
        format!("font-src {own} data:"),
        format!("connect-src {own} {http} {ws} ipc: http://ipc.localhost data: blob:"),
        format!("worker-src {own} blob:"),
        "frame-src 'none'".to_string(),
        "object-src 'none'".to_string(),
        format!("base-uri {own}"),
        "form-action 'none'".to_string(),
        "frame-ancestors 'none'".to_string(),
    ]
    .join("; ")
}

/// What the room window may use. Camera, microphone, screen sharing, speakers and
/// fullscreen are the point of the window; everything else stays off.
pub const PERMISSIONS_POLICY: &str =
    "camera=(self), microphone=(self), display-capture=(self), speaker-selection=(self), \
     fullscreen=(self), picture-in-picture=(self), autoplay=(self), clipboard-write=(self), \
     geolocation=(), usb=(), serial=(), hid=(), bluetooth=(), payment=(), publickey-credentials-get=(), \
     clipboard-read=(), midi=(), xr-spatial-tracking=()";

#[cfg(test)]
mod tests {
    use super::*;

    fn directive<'a>(csp: &'a str, name: &str) -> &'a str {
        csp.split("; ").find(|d| d.starts_with(&format!("{name} "))).unwrap_or_else(|| panic!("{name} missing"))
    }

    #[test]
    fn only_the_room_server_is_reachable() {
        let csp = room_csp(&RoomServer::parse("https://boostr.live").unwrap());
        let connect = directive(&csp, "connect-src");
        assert!(connect.contains(" https://boostr.live ") && connect.contains(" wss://boostr.live "));
        // Every https/wss source in the whole policy is the room server.
        for word in csp.split([' ', ';']) {
            if word.starts_with("https://") || word.starts_with("wss://") || word.starts_with("ws://") {
                assert!(word == "https://boostr.live" || word == "wss://boostr.live", "{word}");
            }
        }
        assert!(!csp.contains('*'), "no wildcard source");
        assert!(!csp.contains("'unsafe-eval'"));
        assert!(csp.contains("'wasm-unsafe-eval'"));
    }

    #[test]
    fn scripts_fonts_and_frames_are_local_or_nothing() {
        let csp = room_csp(&RoomServer::parse("https://rooms.example.org:8443").unwrap());
        for name in ["script-src", "style-src", "font-src", "worker-src", "default-src", "base-uri"] {
            assert!(!directive(&csp, name).contains("example.org"), "{name} must not name the server");
        }
        assert_eq!(directive(&csp, "frame-src"), "frame-src 'none'");
        assert_eq!(directive(&csp, "object-src"), "object-src 'none'");
        assert_eq!(directive(&csp, "form-action"), "form-action 'none'");
        assert_eq!(directive(&csp, "frame-ancestors"), "frame-ancestors 'none'");
        assert!(directive(&csp, "img-src").ends_with(" https://rooms.example.org:8443"));
        assert!(directive(&csp, "connect-src").contains("wss://rooms.example.org:8443"));
    }

    #[test]
    fn http_servers_get_ws() {
        let csp = room_csp(&RoomServer::parse("http://localhost:3000").unwrap());
        assert!(directive(&csp, "connect-src").contains(" http://localhost:3000 ws://localhost:3000 "));
    }

    #[test]
    fn permissions_allow_the_call_and_nothing_else() {
        for on in ["camera=(self)", "microphone=(self)", "display-capture=(self)"] {
            assert!(PERMISSIONS_POLICY.contains(on));
        }
        for off in ["geolocation=()", "usb=()", "payment=()", "clipboard-read=()"] {
            assert!(PERMISSIONS_POLICY.contains(off));
        }
    }
}
