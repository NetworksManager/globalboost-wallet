//! What the room page is told when it starts.
//!
//! The room window is created with a small start-up script that runs before any script of
//! the page. It does two things:
//!
//! 1. It removes the browser's recording interface (`MediaRecorder`) from the window. The
//!    bundled room client contains no recording code (see `vendor/mirotalk/GLOBALBOOST.md`);
//!    this makes sure that nothing else running in that window can record either.
//! 2. It defines `window.__GB_ROOM_CONTEXT__`, read by `public/js/gbBridge.js`: the room
//!    server, the display name, the room password from the invitation, and the connection
//!    policy from [`crate::policy`]. The context never contains a key.

use crate::policy::IcePolicy;
use crate::server::RoomServer;
use crate::SCHEME;
use serde::Serialize;

pub const MAX_NAME_LEN: usize = 64;

/// How this participant enters the room.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct LaunchContext {
    /// Format version of this object.
    pub v: u8,
    pub room: String,
    /// Origin of the room server, `https://host[:port]`.
    pub server: String,
    pub name: String,
    /// This participant created the room: lock it with `password` once inside.
    pub host: bool,
    /// Room password (from the wallet when hosting, from the invitation when invited).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub password: Option<String>,
    pub ice_policy: IcePolicy,
    /// "dark" or "light", as in the wallet.
    pub theme: String,
    /// The invitation this visit uses has an address to pay the host: the room shows a
    /// "Send a private tip" button. The address itself stays in the wallet.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub tips: bool,
}

/// A display name fit to show to others: no control characters, trimmed, at most 64 characters.
pub fn clean_display_name(input: &str) -> String {
    let cleaned: String = input.chars().filter(|c| !c.is_control()).collect();
    let cleaned = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    let cut: String = cleaned.chars().take(MAX_NAME_LEN).collect();
    if cut.is_empty() {
        "Guest".to_string()
    } else {
        cut
    }
}

/// JSON that is safe to place inside JavaScript source: `<`, `>`, `&` and the two line
/// separators JSON allows but old JavaScript does not are written as `\u` escapes.
fn js_json(value: &impl Serialize) -> String {
    let json = serde_json::to_string(value).expect("launch context serializes");
    let mut out = String::with_capacity(json.len() + 16);
    for c in json.chars() {
        match c {
            '<' => out.push_str("\\u003c"),
            '>' => out.push_str("\\u003e"),
            '&' => out.push_str("\\u0026"),
            '\u{2028}' => out.push_str("\\u2028"),
            '\u{2029}' => out.push_str("\\u2029"),
            c => out.push(c),
        }
    }
    out
}

/// The start-up script of the room window.
pub fn init_script(context: &LaunchContext) -> String {
    format!(
        r#"(function () {{
  'use strict';
  // Only the room page gets the context: not a page this window might be sent to.
  var own = location.protocol === '{scheme}:' || location.hostname === '{scheme}.localhost';
  // No recording interface in this window, whatever code runs in it.
  try {{
    Object.defineProperty(window, 'MediaRecorder', {{ value: undefined, writable: false, configurable: false }});
  }} catch (e) {{}}
  if (!own) return;
  Object.defineProperty(window, '__GB_ROOM_CONTEXT__', {{
    value: Object.freeze({json}),
    writable: false,
    configurable: false,
    enumerable: false
  }});
}})();"#,
        scheme = SCHEME,
        json = js_json(context)
    )
}

fn query_escape(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for b in value.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// Address the room window loads. `windows`: web views there have no custom schemes, so the
/// scheme is spelled `http://gbroom.localhost`.
///
/// The room and the name travel in the query, which is how the room client takes them
/// ("direct join"); the password does not (it is in the launch context).
pub fn page_url(windows: bool, room: &str, name: &str, audio: bool, video: bool) -> Option<String> {
    if !crate::name::is_clean(room) {
        return None;
    }
    let base = if windows { format!("http://{SCHEME}.localhost") } else { format!("{SCHEME}://localhost") };
    Some(format!(
        "{base}/join?room={room}&name={name}&audio={audio}&video={video}&screen=0&notify=0&hide=0",
        name = query_escape(&clean_display_name(name)),
        audio = audio as u8,
        video = video as u8,
    ))
}

/// Whether the room window may load this address: only its own scheme (either spelling).
/// Everything else, including the room server's own web pages, is refused; a participant
/// who leaves closes the window instead.
pub fn may_navigate(url: &str) -> bool {
    let Ok(u) = url::Url::parse(url) else { return false };
    match u.scheme() {
        s if s == SCHEME => u.host_str() == Some("localhost"),
        "http" => u.host_str() == Some(&format!("{SCHEME}.localhost")) && u.port().is_none(),
        "about" => url == "about:blank",
        _ => false,
    }
}

/// Command line of the room window's web view on Windows (WebView2).
///
/// Setting any argument there replaces everything the Tauri runtime would have passed,
/// **including the proxy**. So this is the whole list, always: the runtime's two defaults,
/// the proxy when the room goes through Tor, no DNS lookups ahead of time (they would go
/// to the system's resolver, not through the proxy), and with relays only the switch that
/// keeps WebRTC from sending anything outside the proxy.
///
/// `proxy` is the wallet's SOCKS5 proxy on this computer, as host and port.
pub fn webview2_args(proxy: Option<(&str, u16)>, confine_webrtc: bool) -> String {
    let mut args = String::from(
        "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --autoplay-policy=no-user-gesture-required",
    );
    if let Some((host, port)) = proxy {
        // A host that could break out of the argument is refused by `window_proxy_url`
        // before this is called (loopback addresses only); keep only what an address has.
        let host: String =
            host.chars().filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | ':' | '[' | ']')).collect();
        args.push_str(&format!(" --proxy-server=socks5://{host}:{port} --dns-prefetch-disable"));
        if confine_webrtc {
            args.push_str(" --force-webrtc-ip-handling-policy=disable_non_proxied_udp");
        }
    }
    args
}

/// Which data folder the room window's web view uses. WebView2 wants a folder of its own
/// for every different command line, so each way of connecting has one.
pub fn webview_data_folder(proxied: bool, confine_webrtc: bool) -> &'static str {
    match (proxied, confine_webrtc) {
        (false, _) => "room-webview",
        (true, false) => "room-webview-tor",
        (true, true) => "room-webview-tor-relays",
    }
}

/// Build the context for a room on `server`.
pub fn context(
    server: &RoomServer,
    room: &str,
    name: &str,
    host: bool,
    password: Option<String>,
    ice_policy: IcePolicy,
    theme: &str,
) -> LaunchContext {
    LaunchContext {
        v: 1,
        room: room.to_string(),
        server: server.origin(),
        name: clean_display_name(name),
        host,
        password: password.filter(|p| !p.is_empty()),
        ice_policy,
        theme: if theme == "light" { "light".into() } else { "dark".into() },
        tips: false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ctx(name: &str, password: Option<&str>) -> LaunchContext {
        context(
            &RoomServer::parse("https://boostr.live").unwrap(),
            "gb-room",
            name,
            true,
            password.map(String::from),
            IcePolicy::Relay,
            "neon",
        )
    }

    #[test]
    fn the_windows_web_view_is_always_told_about_the_proxy() {
        // No Tor: the defaults the runtime would use, and nothing about a proxy.
        let direct = webview2_args(None, false);
        assert!(direct.starts_with("--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection"));
        assert!(direct.contains("--autoplay-policy=no-user-gesture-required"));
        assert!(!direct.contains("proxy") && !direct.contains("webrtc"));
        // A confinement request without a proxy changes nothing: there is nothing to confine to.
        assert_eq!(webview2_args(None, true), direct);

        // Tor on: the proxy is in the list whether or not WebRTC is confined. Passing custom
        // arguments drops the runtime's own proxy argument, so leaving it out here would
        // send the room around Tor.
        for confine in [false, true] {
            let args = webview2_args(Some(("127.0.0.1", 9150)), confine);
            assert!(args.contains(" --proxy-server=socks5://127.0.0.1:9150"), "{args}");
            assert!(args.contains(" --dns-prefetch-disable"));
            assert_eq!(args.contains("--force-webrtc-ip-handling-policy=disable_non_proxied_udp"), confine);
            assert!(args.starts_with(&direct));
        }
        // Nothing but an address gets into the command line.
        let odd = webview2_args(Some(("127.0.0.1 --remote-debugging-port=9222", 1)), false);
        assert!(!odd.contains(" --remote-debugging-port"));
        assert_eq!(webview2_args(Some(("[::1]", 9050)), false).matches("socks5://[::1]:9050").count(), 1);

        // One data folder per command line.
        let folders =
            [webview_data_folder(false, false), webview_data_folder(true, false), webview_data_folder(true, true)];
        assert_eq!(folders, ["room-webview", "room-webview-tor", "room-webview-tor-relays"]);
        assert_eq!(webview_data_folder(false, true), "room-webview");
    }

    #[test]
    fn context_has_what_the_page_needs_and_no_empty_password() {
        let c = ctx("  Bruce \u{7} Porter  ", Some("secret"));
        let v: serde_json::Value = serde_json::to_value(&c).unwrap();
        assert_eq!(v["server"], "https://boostr.live");
        assert_eq!(v["name"], "Bruce Porter");
        assert_eq!(v["ice_policy"], "relay");
        assert_eq!(v["theme"], "dark");
        assert_eq!(v["password"], "secret");
        assert_eq!(v["host"], true);
        assert!(serde_json::to_value(ctx("x", Some(""))).unwrap().get("password").is_none());
        assert!(serde_json::to_value(ctx("x", None)).unwrap().get("password").is_none());
    }

    #[test]
    fn display_names() {
        assert_eq!(clean_display_name(""), "Guest");
        assert_eq!(clean_display_name("\n\t "), "Guest");
        assert_eq!(clean_display_name(&"é".repeat(100)).chars().count(), MAX_NAME_LEN);
        assert_eq!(clean_display_name("a\u{0}b\r\nc"), "abc");
    }

    #[test]
    fn the_script_cannot_be_broken_out_of() {
        let c = ctx("</script><script>alert(1)</script>\u{2028}&", Some("\"); alert(1); (\""));
        let script = init_script(&c);
        assert!(!script.contains("</script>"));
        assert!(!script.contains('\u{2028}'));
        assert!(script.contains("\\u003c/script\\u003e"));
        // The password is a JSON string inside the object, with its quotes escaped.
        assert!(script.contains(r#""password":"\"); alert(1); (\"""#));
        assert!(script.contains("'MediaRecorder'"));
        assert!(script.contains("Object.freeze({\"v\":1,"));
    }

    #[test]
    fn page_addresses() {
        assert_eq!(
            page_url(false, "gb-room", "Bruce P.", true, false).unwrap(),
            "gbroom://localhost/join?room=gb-room&name=Bruce%20P.&audio=1&video=0&screen=0&notify=0&hide=0"
        );
        assert!(page_url(true, "gb-room", "x", true, true)
            .unwrap()
            .starts_with("http://gbroom.localhost/join?room=gb-room&name=x&"));
        assert_eq!(page_url(false, "a/b", "x", true, true), None);
        // A name cannot add parameters.
        let u = page_url(false, "r", "x&room=other#frag", true, true).unwrap();
        assert!(u.contains("name=x%26room%3Dother%23frag&audio=1"));
    }

    #[test]
    fn the_window_stays_on_its_own_pages() {
        for ok in ["gbroom://localhost/join?room=a", "http://gbroom.localhost/js/client.js", "about:blank"] {
            assert!(may_navigate(ok), "{ok}");
        }
        for no in [
            "https://boostr.live/join/a",
            "https://gbroom.localhost/",
            "http://gbroom.localhost:8080/",
            "http://gbroom.localhost.evil.example/",
            "gbroom://evil.example/join",
            "http://localhost/",
            "file:///etc/passwd",
            "javascript:alert(1)",
            "data:text/html,x",
            "about:srcdoc",
            "tauri://localhost/",
            "not a url",
        ] {
            assert!(!may_navigate(no), "{no}");
        }
    }
}
