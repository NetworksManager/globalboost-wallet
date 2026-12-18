//! Video rooms inside the wallet.
//!
//! A room opens in its own window (label `room`). That window is served from the `gbroom`
//! scheme by [`protocol`], out of a table of files embedded in the app at build time: the
//! room client of `vendor/mirotalk`, a fork of MiroTalk P2P without recording. Like the
//! Studio window it is kept apart from the wallet:
//!
//! * its Content-Security-Policy lets it reach one outside host, the room server, for
//!   signaling (`bsty_rooms::csp`); audio and video go peer to peer over WebRTC;
//! * its capability file (`capabilities/room.json`) grants only the `room_bridge_*`
//!   commands, none of which can read keys, sign or send. What the room asks for (a tip, an
//!   invitation, pinning a message) is handed to the main window, where the user decides;
//! * it has its own storage that is thrown away when it closes, cannot navigate anywhere
//!   else, cannot open other windows, and has no `MediaRecorder` (see `bsty_rooms::launch`);
//! * while Tor is on it gets the wallet's Tor proxy, or it does not open
//!   (`bsty_rooms::policy`).
//!
//! The existing way to meet, a room opened in the system browser
//! (`commands/boostr.rs`), stays as it was and is the fallback wherever a room cannot be
//! opened inside the wallet.

use crate::error::{AppError, AppResult};
use crate::state::AppState;
use bsty_rooms::invite::PayRequest;
use bsty_rooms::policy::{Plan, Platform};
use bsty_rooms::proof::{self, ProofError, Role};
use bsty_rooms::{assets, csp, launch, RoomServer};
use serde::Serialize;
use std::sync::OnceLock;
use tauri::http::{Method, Request, Response, StatusCode};
use tauri::{AppHandle, Emitter, Manager, Runtime, UriSchemeContext};

include!(concat!(env!("OUT_DIR"), "/room_assets.rs"));

/// Label of the room window. One room at a time.
pub const WINDOW: &str = "room";

/// What this build's web view can do for Tor (see `bsty_rooms::policy`).
///
/// * Windows (WebView2): the window takes a proxy, and WebRTC can be told to stay inside it.
/// * Linux (WebKitGTK): the window takes a proxy; WebRTC cannot be confined.
/// * macOS (WKWebView): a proxy needs macOS 14 and the `rooms-macos-proxy` build feature.
pub const PLATFORM: Platform = Platform {
    window_proxy: cfg!(any(windows, target_os = "linux", feature = "rooms-macos-proxy")),
    webrtc_follows_proxy: cfg!(windows),
    // Set to true once a packet capture on Windows shows that, with relays only, nothing
    // leaves outside the Tor proxy (docs/VIDEO_ROOMS.md, "Tested"). Until then the setting
    // is applied and the user is still told the relay may see their IP address.
    confinement_confirmed: false,
};

/// The room that is open. Memory only.
pub struct RoomSession {
    pub room: String,
    pub server: RoomServer,
    pub name: String,
    pub host: bool,
    /// Room password: generated here for a room this wallet hosts, from the invitation otherwise.
    pub password: Option<String>,
    pub plan: Plan,
    /// Policy sent with every file of the room window.
    pub csp: String,
    pub joined: bool,
    pub presenter: bool,
    pub participants: u32,
    /// Joining with an invitation: its token proves to the host who is knocking.
    pub invite: Option<bsty_rooms::Invite>,
    /// Hosting: the invitations issued for this room, to check who is knocking.
    pub issued: Vec<IssuedInvite>,
    /// Fingerprint of the WebRTC certificate of this visit. Set once by the room window;
    /// proofs are only ever made for this one certificate.
    pub fingerprint: Option<String>,
}

/// An invitation this wallet issued for the room it hosts. Memory only: it ends with the room.
#[derive(Debug, Clone)]
pub struct IssuedInvite {
    /// Public name of the invitation (`bsty_rooms::proof::invite_id`).
    pub id: String,
    pub token: String,
    /// What the host called the invited person.
    pub label: String,
    /// The invited person's messaging key (`gbmsg1...`).
    pub key: String,
    /// The address made for this invitation, and what was asked for joining.
    pub pay: Option<PayRequest>,
}

/// What the main window is told about the open room.
#[derive(Debug, Clone, Serialize)]
pub struct SessionView {
    pub room: String,
    /// Origin of the room server.
    pub server: String,
    /// Link for people who join from a web browser.
    pub link: String,
    pub name: String,
    pub host: bool,
    /// Only for a room this wallet hosts (it goes into invitations).
    pub password: Option<String>,
    pub joined: bool,
    pub presenter: bool,
    pub participants: u32,
    pub plan: Plan,
    /// Joined with an invitation: who the invitation says it is from.
    pub invited_by: Option<InvitedBy>,
    /// Hosting: who was invited to this room from this wallet (the label and the messaging key).
    pub invitations: Vec<IssuedView>,
    /// Joined with an invitation that has an address to pay the host (a tip, or what was
    /// asked for joining). The room window is never given it.
    pub pay: Option<PayRequest>,
}

/// Who an invitation says it is from. A private note does not prove its sender: the key is
/// for the user to compare with the one they know.
#[derive(Debug, Clone, Serialize)]
pub struct InvitedBy {
    pub key: String,
    pub name: String,
}

/// A claim as it travels through the room server: the invitation's public name, the
/// fingerprint of the WebRTC certificate of one visit, and the proof (`bsty_rooms::proof`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, serde::Deserialize)]
pub struct Claim {
    pub id: String,
    pub fp: String,
    pub proof: String,
}

/// What the wallet says about a claim.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct Verdict {
    pub ok: bool,
    /// Who it is, in this wallet's words: the label the host gave the invited person, or the
    /// name in the invitation. Empty when not verified.
    pub label: String,
    /// Host: this invitation asked for a payment to join. Only the fact: amounts and what
    /// has arrived are shown in the wallet's main window, never to the room window.
    pub asked: bool,
}

/// An issued invitation as the main window sees it. No token.
#[derive(Debug, Clone, Serialize)]
pub struct IssuedView {
    pub id: String,
    pub label: String,
    pub key: String,
    /// This wallet's address made for the invitation, and what was asked for joining.
    pub pay: Option<PayRequest>,
}

impl RoomSession {
    pub fn view(&self) -> SessionView {
        SessionView {
            room: self.room.clone(),
            server: self.server.origin(),
            link: self.server.join_url(&self.room).unwrap_or_default(),
            name: self.name.clone(),
            host: self.host,
            password: if self.host { self.password.clone() } else { None },
            joined: self.joined,
            presenter: self.presenter,
            participants: self.participants,
            plan: self.plan.clone(),
            invited_by: self.invite.as_ref().map(|i| InvitedBy { key: i.host_key.clone(), name: i.host_name.clone() }),
            invitations: self
                .issued
                .iter()
                .map(|i| IssuedView {
                    id: i.id.clone(),
                    label: i.label.clone(),
                    key: i.key.clone(),
                    pay: i.pay.clone(),
                })
                .collect(),
            pay: self.invite.as_ref().and_then(|i| i.pay.clone()),
        }
    }
}

// Identity. The room window gets proofs and verdicts from here, never a token. A proof is
// good for one room and one certificate (`bsty_rooms::proof`), and this wallet makes them
// for a single certificate per visit: the first one the room window names.
impl RoomSession {
    /// Remember the certificate of this visit. A second, different one is refused, so the
    /// room window cannot be used to make proofs for certificates of its choosing.
    fn bind_fingerprint(&mut self, fingerprint: &str) -> Result<String, ProofError> {
        let fp = proof::normalize_fingerprint(fingerprint)?;
        match &self.fingerprint {
            Some(known) if *known != fp => Err(ProofError::OtherCertificate),
            _ => {
                self.fingerprint = Some(fp.clone());
                Ok(fp)
            }
        }
    }

    /// The room window names its certificate. A guest who joined with an invitation gets
    /// the claim to show; a host, or a guest without an invitation, gets none.
    pub fn guest_claim(&mut self, fingerprint: &str) -> Result<Option<Claim>, ProofError> {
        let fp = self.bind_fingerprint(fingerprint)?;
        let Some(invite) = &self.invite else { return Ok(None) };
        let made = proof::prove(Role::Guest, &invite.token, &self.room, &fp)?;
        Ok(Some(Claim { id: invite.id(), fp, proof: made }))
    }

    /// Host: is this claim from someone this wallet invited to this room?
    pub fn verify_guest(&self, claim: &Claim) -> Verdict {
        if !self.host {
            return Verdict::default();
        }
        match self.issued.iter().find(|i| i.id == claim.id) {
            Some(issued) if proof::verify(Role::Guest, &issued.token, &self.room, &claim.fp, &claim.proof) => Verdict {
                ok: true,
                label: issued.label.clone(),
                asked: issued.pay.as_ref().is_some_and(|pay| pay.amount > 0),
            },
            _ => Verdict::default(),
        }
    }

    /// Host: the claim to answer a guest with, for the invitation they showed.
    pub fn host_claim(&self, invite_id: &str) -> Option<Claim> {
        if !self.host {
            return None;
        }
        let fp = self.fingerprint.as_ref()?;
        let issued = self.issued.iter().find(|i| i.id == invite_id)?;
        let made = proof::prove(Role::Host, &issued.token, &self.room, fp).ok()?;
        Some(Claim { id: issued.id.clone(), fp: fp.clone(), proof: made })
    }

    /// Guest: is this claim from whoever sent the invitation this visit uses?
    pub fn verify_host(&self, claim: &Claim) -> Verdict {
        match &self.invite {
            Some(invite)
                if claim.id == invite.id()
                    && proof::verify(Role::Host, &invite.token, &self.room, &claim.fp, &claim.proof) =>
            {
                Verdict { ok: true, label: invite.host_name.clone(), asked: false }
            }
            _ => Verdict::default(),
        }
    }
}

/// Whether the room client is part of this build.
pub fn bundled() -> bool {
    !ROOM_ASSETS.is_empty()
}

/// An embedded file of the room client, by its path under `public/`.
pub fn asset(rel: &str) -> Option<&'static [u8]> {
    ROOM_ASSETS.binary_search_by(|(path, _)| (*path).cmp(rel)).ok().map(|i| ROOM_ASSETS[i].1)
}

/// The room page, prepared once (see `assets::room_page_html`).
fn room_page() -> Option<&'static [u8]> {
    static PAGE: OnceLock<Option<Vec<u8>>> = OnceLock::new();
    PAGE.get_or_init(|| {
        let raw = std::str::from_utf8(asset(assets::ROOM_PAGE)?).ok()?;
        Some(assets::room_page_html(raw).into_bytes())
    })
    .as_deref()
}

/// Shown for a moment on Linux while camera, microphone and WebRTC are switched on for the
/// window (`open_window`). No script, nothing to load.
const START_PAGE: &str = "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><title>Video room</title>\
<style>html{background:#060d20;color:#e8eefc;font:18px system-ui,sans-serif}body{display:grid;place-items:center;height:100vh;margin:0}</style>\
</head><body><p>Opening the room\u{2026}</p></body></html>";
const START_CSP: &str = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";

fn plain(status: StatusCode, message: &str) -> Response<Vec<u8>> {
    Response::builder()
        .status(status)
        .header("Content-Type", "text/plain; charset=utf-8")
        .header("Content-Security-Policy", "default-src 'none'")
        .header("X-Content-Type-Options", "nosniff")
        .body(message.as_bytes().to_vec())
        .unwrap()
}

/// Answer one request of the `gbroom` scheme. Only the room window is served, only while a
/// room is open, only GET, and only files embedded in the app.
pub fn serve(label: &str, session_csp: Option<&str>, method: &Method, path: &str) -> Response<Vec<u8>> {
    if label != WINDOW {
        return plain(StatusCode::FORBIDDEN, "only the room window");
    }
    if method != Method::GET {
        return plain(StatusCode::METHOD_NOT_ALLOWED, "GET only");
    }
    let Some(policy) = session_csp else {
        return plain(StatusCode::FORBIDDEN, "no room is open");
    };
    let file = |content_type: &str, policy: &str, body: Vec<u8>| {
        Response::builder()
            .status(StatusCode::OK)
            .header("Content-Type", content_type)
            .header("Content-Security-Policy", policy)
            .header("Permissions-Policy", csp::PERMISSIONS_POLICY)
            .header("X-Content-Type-Options", "nosniff")
            .header("Referrer-Policy", "no-referrer")
            .header("Cross-Origin-Resource-Policy", "same-origin")
            .header("Cache-Control", "no-store")
            .body(body)
            .unwrap()
    };
    if path.split(['?', '#']).next() == Some("/start") {
        return file("text/html; charset=utf-8", START_CSP, START_PAGE.as_bytes().to_vec());
    }
    let Some(rel) = assets::resolve(path) else {
        return plain(StatusCode::NOT_FOUND, "not found");
    };
    let body = if rel == assets::ROOM_PAGE { room_page() } else { asset(&rel) };
    match body {
        Some(bytes) => file(assets::content_type(&rel), policy, bytes.to_vec()),
        None => plain(StatusCode::NOT_FOUND, "not found"),
    }
}

/// Handler of the `gbroom` scheme.
pub fn protocol<R: Runtime>(ctx: UriSchemeContext<'_, R>, request: Request<Vec<u8>>) -> Response<Vec<u8>> {
    let state = ctx.app_handle().state::<AppState>();
    let policy = state.room.lock().unwrap().as_ref().map(|s| s.csp.clone());
    let path = match request.uri().query() {
        Some(q) => format!("{}?{q}", request.uri().path()),
        None => request.uri().path().to_string(),
    };
    #[cfg(feature = "rooms-smoke")]
    if let Some(message) = path.strip_prefix("/smoke?m=") {
        eprintln!("ROOM-PAGE {message}");
    }
    serve(ctx.webview_label(), policy.as_deref(), request.method(), &path)
}

/// Developer check only (cargo feature `rooms-smoke`): the room page reports script errors and
/// what the web view offers by asking for `/smoke?m=...`, which [`protocol`] prints.
#[cfg(feature = "rooms-smoke")]
pub const SMOKE_SCRIPT: &str = r#"
(function () {
  var send = function (m) { try { fetch('/smoke?m=' + encodeURIComponent(String(m).slice(0, 600))); } catch (e) {} };
  window.addEventListener('error', function (e) { send('error: ' + e.message + ' @' + String(e.filename || '').split('/').pop() + ':' + e.lineno); });
  window.addEventListener('unhandledrejection', function (e) { send('rejection: ' + ((e.reason && (e.reason.message || e.reason.name)) || e.reason)); });
  var error = console.error;
  console.error = function () { send('console.error: ' + Array.prototype.map.call(arguments, String).join(' ')); return error.apply(console, arguments); };
  window.addEventListener('load', function () {
    setTimeout(function () {
      send('caps: RTCPeerConnection=' + typeof RTCPeerConnection + ' mediaDevices=' + typeof navigator.mediaDevices +
        ' getUserMedia=' + typeof (navigator.mediaDevices || {}).getUserMedia + ' secure=' + window.isSecureContext +
        ' MediaRecorder=' + typeof MediaRecorder + ' ua=' + navigator.userAgent);
    }, 1500);
    setInterval(function () {
      try {
        var states = Object.keys(peerConnections).map(function (id) { var pc = peerConnections[id]; return pc.signalingState + '/' + pc.iceGatheringState + '/' + pc.iceConnectionState + '/' + pc.connectionState; });
        send('peers: ' + JSON.stringify(states));
      } catch (e) {}
    }, 5000);
  });
})();
"#;

/// The wallet's `socks5h://` proxy address in the form web views take.
pub fn window_proxy_url(proxy: &str) -> Option<url::Url> {
    let rest = proxy.strip_prefix("socks5h://").or_else(|| proxy.strip_prefix("socks5://"))?;
    let url = url::Url::parse(&format!("socks5://{rest}")).ok()?;
    // Only a proxy on this computer: the wallet's own Tor, or Tor Browser / the tor service.
    matches!(url.host_str(), Some("127.0.0.1") | Some("localhost") | Some("[::1]")).then_some(url)
}

/// What the room window may be allowed by the web view: the camera, the microphone and
/// sharing the screen. The user agreed to those in the wallet before the room opened, and
/// the operating system still asks on its own the first time. Everything else is refused.
pub fn permission(kind: &tauri::webview::PermissionKind) -> tauri::webview::PermissionResponse {
    use tauri::webview::{PermissionKind, PermissionResponse};
    match kind {
        PermissionKind::Camera | PermissionKind::Microphone | PermissionKind::DisplayCapture => {
            PermissionResponse::Allow
        }
        _ => PermissionResponse::Deny,
    }
}

/// Open the room window for the session stored in `state.room`.
pub fn open_window<R: Runtime>(
    app: &AppHandle<R>,
    script: String,
    page: String,
    proxy: Option<url::Url>,
    confine_webrtc: bool,
) -> AppResult<()> {
    use tauri::webview::NewWindowResponse;
    use tauri::{WebviewUrl, WebviewWindowBuilder};

    let fail = |e: String| AppError {
        code: "rooms_window".into(),
        message: "The room window could not be opened.".into(),
        detail: Some(e),
    };
    // Linux: the page is loaded after the web view's media settings are switched on (below).
    let first =
        if cfg!(target_os = "linux") { format!("{}://localhost/start", bsty_rooms::SCHEME) } else { page.clone() };
    let first = url::Url::parse(&first).map_err(|e| fail(e.to_string()))?;

    let mut builder = WebviewWindowBuilder::new(app, WINDOW, WebviewUrl::CustomProtocol(first))
        .title("Video room - GlobalBoost Wallet")
        .inner_size(1240.0, 820.0)
        .min_inner_size(760.0, 540.0)
        .center()
        .initialization_script(script)
        // Storage of its own, gone when the window closes: nothing of a call is kept, and the
        // proxy below applies to this window only (not to the wallet or the Studio window).
        .incognito(true)
        .on_navigation(|url| launch::may_navigate(url.as_str()))
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .on_permission_request(|_, kind| permission(&kind));
    if let Ok(dir) = app.path().app_local_data_dir() {
        builder = builder.data_directory(dir.join(launch::webview_data_folder(proxy.is_some(), confine_webrtc)));
    }
    // Windows (WebView2): the whole command line, proxy included. Giving WebView2 any
    // argument of our own drops the proxy argument the runtime would add, so it is never
    // left to the runtime. Other systems ignore this and take the proxy from `proxy_url`.
    let endpoint = proxy.as_ref().and_then(|p| Some((p.host_str()?, p.port()?)));
    if proxy.is_some() && endpoint.is_none() {
        return Err(AppError::new(
            "rooms_tor_unsupported",
            "The Tor proxy address cannot be used for the room window.",
        ));
    }
    builder = builder.additional_browser_args(&launch::webview2_args(endpoint, confine_webrtc));

    #[cfg(any(not(target_os = "macos"), feature = "rooms-macos-proxy"))]
    if let Some(proxy) = proxy {
        builder = builder.proxy_url(proxy);
    }
    #[cfg(all(target_os = "macos", not(feature = "rooms-macos-proxy")))]
    if proxy.is_some() {
        // `bsty_rooms::policy` already refuses this case; never open a room around Tor.
        return Err(AppError::new("rooms_tor_unsupported", bsty_rooms::policy::PolicyError::NoProxyHere.to_string()));
    }

    let window = builder.build().map_err(|e| fail(e.to_string()))?;

    // WebKitGTK keeps camera, microphone and WebRTC off unless the app turns them on for the
    // view. Do that first, then load the room, so the page never sees them missing.
    #[cfg(target_os = "linux")]
    window
        .with_webview(move |webview| {
            use webkit2gtk::{SettingsExt, WebViewExt};
            let view = webview.inner();
            if let Some(settings) = WebViewExt::settings(&view) {
                settings.set_enable_media_stream(true);
                settings.set_enable_webrtc(true);
                settings.set_enable_mediasource(true);
                settings.set_media_playback_requires_user_gesture(false);
            }
            view.load_uri(&page);
        })
        .map_err(|e| fail(e.to_string()))?;
    #[cfg(not(target_os = "linux"))]
    let _ = &window;

    Ok(())
}

/// The room window went away (closed by the user, by leaving, or with the wallet).
pub fn closed<R: Runtime>(app: &AppHandle<R>) {
    if let Some(state) = app.try_state::<AppState>() {
        let had = state.room.lock().unwrap().take().is_some();
        if had {
            // The room name is not logged: it can be an address.
            tracing::info!("video room closed");
        }
    }
    let _ = app.emit_to("main", "room-event", serde_json::json!({ "kind": "closed" }));
}

#[cfg(test)]
mod tests {
    use super::*;

    const CSP: &str = "default-src 'self'";

    fn header<'a>(r: &'a Response<Vec<u8>>, name: &str) -> &'a str {
        r.headers().get(name).map(|v| v.to_str().unwrap()).unwrap_or("")
    }

    const HOST_KEY: &str = "gbmsg1qgp5kmrfvdjk2un9v3jhgctyv4kxzmtpwfhxzarfdahzqctjv5s8xmmxv3jkuerswgxm8qg";
    const FP_GUEST: &str =
        "A0:A1:A2:A3:A4:A5:A6:A7:A8:A9:AA:AB:AC:AD:AE:AF:B0:B1:B2:B3:B4:B5:B6:B7:B8:B9:BA:BB:BC:BD:BE:BF";
    const FP_HOST: &str =
        "10:11:12:13:14:15:16:17:18:19:1A:1B:1C:1D:1E:1F:20:21:22:23:24:25:26:27:28:29:2A:2B:2C:2D:2E:2F";
    const FP_OTHER: &str =
        "00:01:02:03:04:05:06:07:08:09:0A:0B:0C:0D:0E:0F:00:01:02:03:04:05:06:07:08:09:0A:0B:0C:0D:0E:0F";

    fn session(room: &str, host: bool, invite: Option<bsty_rooms::Invite>) -> RoomSession {
        let server = RoomServer::parse("https://rooms.example.org").unwrap();
        let plan = bsty_rooms::policy::plan(false, bsty_rooms::policy::TorMedia::Relay, PLATFORM, &server)
            .expect("a direct room");
        RoomSession {
            room: room.into(),
            csp: csp::room_csp(&server),
            server,
            name: if host { "Bruce".into() } else { "Guest".into() },
            host,
            password: Some("k3v9q2m7xatpw4n8c2hs".into()),
            plan,
            joined: true,
            presenter: host,
            participants: 2,
            invite,
            issued: Vec::new(),
            fingerprint: None,
        }
    }

    /// The host invites someone to its room, as `rooms_invite_create` does.
    fn invite(host: &mut RoomSession, label: &str) -> bsty_rooms::Invite {
        let details = bsty_rooms::invite::Details {
            server: &host.server,
            room: &host.room,
            password: host.password.as_deref(),
            host_key: HOST_KEY,
            host_name: &host.name,
            note: "",
            pay: None,
        };
        let invite = bsty_rooms::Invite::new(details, 1_766_000_000, 3600).unwrap();
        host.issued.push(IssuedInvite {
            id: invite.id(),
            token: invite.token.clone(),
            label: label.into(),
            key: "gbmsg1guest".into(),
            pay: None,
        });
        invite
    }

    /// The capability files are the wall between the room window and the wallet: the room
    /// window gets every `room_bridge_*` command and nothing else, and the main window gets
    /// none of them.
    #[test]
    fn the_room_window_is_granted_the_bridge_commands_and_nothing_else() {
        let permissions = |file: &str| -> Vec<String> {
            let json: serde_json::Value = serde_json::from_str(file).unwrap();
            json["permissions"]
                .as_array()
                .unwrap()
                .iter()
                .map(|p| p.as_str().expect("plain permission names only").to_string())
                .collect()
        };
        let room: serde_json::Value = serde_json::from_str(include_str!("../capabilities/room.json")).unwrap();
        assert_eq!(room["windows"], serde_json::json!([WINDOW]));
        let mut granted = permissions(include_str!("../capabilities/room.json"));
        granted.sort();
        assert_eq!(
            granted,
            [
                "allow-room-bridge-close",
                "allow-room-bridge-event",
                "allow-room-bridge-host-proof",
                "allow-room-bridge-identity",
                "allow-room-bridge-request",
                "allow-room-bridge-verify",
                "allow-room-bridge-verify-host",
            ]
        );
        // Every bridge command the app builds is in that list, so none is left ungranted
        // and none is granted by another route.
        let built: Vec<String> = include_str!("../build.rs")
            .lines()
            .filter_map(|line| line.trim().strip_prefix("\"room_bridge_")?.strip_suffix("\","))
            .map(|name| format!("allow-room-bridge-{}", name.replace('_', "-")))
            .collect();
        assert_eq!(built.len(), granted.len());
        assert!(built.iter().all(|command| granted.contains(command)), "{built:?}");
        let main = permissions(include_str!("../capabilities/main.json"));
        assert!(!main.iter().any(|p| p.contains("room-bridge")), "the wallet's own window has no use for them");
        assert!(main.iter().any(|p| p == "allow-rooms-open"));
        let main_json: serde_json::Value = serde_json::from_str(include_str!("../capabilities/main.json")).unwrap();
        assert!(!main_json["windows"].as_array().unwrap().iter().any(|w| w == WINDOW));
    }

    #[test]
    fn host_and_invited_guest_verify_each_other() {
        let mut host = session("gb-room", true, None);
        let alice = invite(&mut host, "Alice");
        let mut guest = session("gb-room", false, Some(alice));

        // The host's room window names its certificate and gets no claim of its own.
        assert_eq!(host.guest_claim(FP_HOST).unwrap(), None);
        // The guest's gets the claim to show.
        let claim = guest.guest_claim(&FP_GUEST.to_lowercase()).unwrap().expect("joined with an invitation");
        assert_eq!(claim.fp, FP_GUEST, "normalized");
        assert_eq!(host.verify_guest(&claim), Verdict { ok: true, label: "Alice".into(), asked: false });
        // An invitation that asked for a payment says so, and nothing about amounts.
        host.issued[0].pay =
            Some(PayRequest { address: "gb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx".into(), amount: 5 });
        assert!(host.verify_guest(&claim).asked);
        assert!(!serde_json::to_string(&host.verify_guest(&claim)).unwrap().contains("gb1q"));
        host.issued[0].pay =
            Some(PayRequest { address: "gb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx".into(), amount: 0 });
        assert!(!host.verify_guest(&claim).asked, "a tip address asks for nothing");

        // The host answers for the same invitation, with its own certificate.
        let answer = host.host_claim(&claim.id).expect("an invitation of this room");
        assert_eq!((answer.id.as_str(), answer.fp.as_str()), (claim.id.as_str(), FP_HOST));
        assert_eq!(guest.verify_host(&answer), Verdict { ok: true, label: "Bruce".into(), asked: false });

        // A guest claim is not a host claim, and the other way round.
        assert!(!guest.verify_host(&claim).ok);
        assert!(!host.verify_guest(&answer).ok);
        // Nothing a session says contains the token.
        let token = &guest.invite.as_ref().unwrap().token;
        for text in [serde_json::to_string(&claim).unwrap(), serde_json::to_string(&answer).unwrap()] {
            assert!(!text.contains(token.as_str()));
        }
        for view in [serde_json::to_string(&host.view()).unwrap(), serde_json::to_string(&guest.view()).unwrap()] {
            assert!(!view.contains(token.as_str()), "the main window never gets a token either");
        }
    }

    #[test]
    fn a_claim_is_for_one_room_one_certificate_and_one_invitation() {
        let mut host = session("gb-room", true, None);
        let alice = invite(&mut host, "Alice");
        let bob = invite(&mut host, "Bob");
        let mut guest = session("gb-room", false, Some(alice.clone()));
        let claim = guest.guest_claim(FP_GUEST).unwrap().unwrap();

        // Moved to another certificate: somebody replaying it on their own connection.
        assert!(!host.verify_guest(&Claim { fp: FP_OTHER.into(), ..claim.clone() }).ok);
        // Shown under another invitation's name.
        assert!(!host.verify_guest(&Claim { id: bob.id(), ..claim.clone() }).ok);
        // An unknown invitation, or a malformed proof.
        assert!(!host.verify_guest(&Claim { id: "0000000000000000".into(), ..claim.clone() }).ok);
        assert!(!host.verify_guest(&Claim { proof: "zz".into(), ..claim.clone() }).ok);

        // The same invitation in another room of the same host proves nothing there.
        let mut elsewhere = session("gb-other", true, None);
        elsewhere.issued = host.issued.clone();
        assert!(!elsewhere.verify_guest(&claim).ok);

        // Only a host checks guests, and only a host answers.
        let mut bystander = session("gb-room", false, None);
        bystander.issued = host.issued.clone();
        bystander.fingerprint = Some(FP_OTHER.into());
        assert!(!bystander.verify_guest(&claim).ok);
        assert_eq!(bystander.host_claim(&claim.id), None);
        // A guest without an invitation shows nothing and trusts nobody as host.
        let mut plain = session("gb-room", false, None);
        assert_eq!(plain.guest_claim(FP_OTHER).unwrap(), None);
        host.guest_claim(FP_HOST).unwrap();
        assert!(!plain.verify_host(&host.host_claim(&claim.id).unwrap()).ok);
        // Bob's wallet does not accept the host's answer to Alice.
        let bobs = session("gb-room", false, Some(bob));
        assert!(!bobs.verify_host(&host.host_claim(&alice.id()).unwrap()).ok);
    }

    #[test]
    fn proofs_are_made_for_one_certificate_per_visit() {
        let mut host = session("gb-room", true, None);
        let alice = invite(&mut host, "Alice");
        assert_eq!(host.host_claim(&alice.id()), None, "no certificate named yet");
        let mut guest = session("gb-room", false, Some(alice.clone()));
        let first = guest.guest_claim(FP_GUEST).unwrap().unwrap();
        // Asking again for the same certificate is fine; for another one it is refused.
        assert_eq!(guest.guest_claim(FP_GUEST).unwrap().unwrap(), first);
        assert_eq!(guest.guest_claim(FP_OTHER), Err(ProofError::OtherCertificate));
        assert_eq!(guest.guest_claim("not a fingerprint"), Err(ProofError::BadFingerprint));
        assert_eq!(guest.fingerprint.as_deref(), Some(FP_GUEST));
        host.guest_claim(FP_HOST).unwrap();
        assert_eq!(host.guest_claim(FP_OTHER), Err(ProofError::OtherCertificate));
        assert_eq!(host.host_claim(&alice.id()).unwrap().fp, FP_HOST);
        assert_eq!(host.host_claim("0000000000000000"), None, "not an invitation of this room");
    }

    #[test]
    fn the_room_client_is_embedded_sorted_and_complete() {
        assert!(bundled(), "vendor/mirotalk/public is part of the build");
        assert!(ROOM_ASSETS.windows(2).all(|w| w[0].0 < w[1].0), "sorted for binary search");
        for needed in [
            assets::ROOM_PAGE,
            "js/client.js",
            "js/gbBridge.js",
            "js/gbPrivate.js",
            "css/client.css",
            "lang/en.json",
            "vendor/socket.io/socket.io.min.js",
            "vendor/webrtc-adapter/adapter.js",
            "vendor/fontawesome/webfonts/fa-solid-900.woff2",
        ] {
            assert!(asset(needed).is_some_and(|b| !b.is_empty()), "{needed}");
        }
        for absent in ["views/landing.html", "views/login.html", "sw.js", "js/pwa.js", "sponsors/Hetzner.png"] {
            assert!(asset(absent).is_none(), "{absent}");
        }
    }

    /// The same promise as `vendor/mirotalk/tests/test-gbNoRecording.js`, checked on the bytes
    /// that are actually inside the app.
    #[test]
    fn nothing_embedded_can_record() {
        let forbidden = [
            "MediaRecorder",
            "recordStreamBtn",
            "startStreamRecording",
            "snapshotRoom",
            "takeSnapshot",
            "getWhisperTranscription",
            "FixWebmDuration",
            "html2canvas",
            "stats.mirotalk.com",
        ];
        for (path, bytes) in ROOM_ASSETS {
            // Third-party libraries are pinned by hash in vendor/MANIFEST.json and never record;
            // pdf.js mentions none of these names either, but binary assets are skipped.
            if !(path.ends_with(".js") || path.ends_with(".html") || path.ends_with(".css") || path.ends_with(".json"))
            {
                continue;
            }
            let text = String::from_utf8_lossy(bytes);
            for word in forbidden {
                assert!(!text.contains(word), "{path} contains {word}");
            }
        }
        for gone in
            ["js/helpers.js", "js/fixWebmDuration.js", "js/whisperTranscription.js", "js/stats.js", "js/translate.js"]
        {
            assert!(asset(gone).is_none(), "{gone}");
        }
        let page = String::from_utf8_lossy(room_page().unwrap());
        assert!(!page.contains("tabRecording") && !page.contains("fa-record-vinyl"));
    }

    #[test]
    fn nothing_embedded_is_loaded_from_another_host() {
        let page = String::from_utf8_lossy(room_page().unwrap());
        for tag in page.split('<').filter(|t| t.starts_with("script") || t.starts_with("link") || t.starts_with("img"))
        {
            assert!(
                !tag.contains("src=\"http") && !tag.contains("href=\"http"),
                "<{}",
                tag.chars().take(120).collect::<String>()
            );
        }
        assert!(!page.contains("manifest.webmanifest") && !page.contains("{{OG_"), "prepared like the server would");
    }

    #[test]
    fn serves_only_the_room_window_and_only_while_a_room_is_open() {
        let ok = serve(WINDOW, Some(CSP), &Method::GET, "/join?room=a&name=b");
        assert_eq!(ok.status(), StatusCode::OK);
        assert_eq!(header(&ok, "Content-Type"), "text/html; charset=utf-8");
        assert_eq!(header(&ok, "Content-Security-Policy"), CSP);
        assert_eq!(header(&ok, "X-Content-Type-Options"), "nosniff");
        assert!(header(&ok, "Permissions-Policy").contains("camera=(self)"));
        assert!(String::from_utf8_lossy(ok.body()).contains("gbBridge.js"));

        assert_eq!(serve("main", Some(CSP), &Method::GET, "/join").status(), StatusCode::FORBIDDEN);
        assert_eq!(serve("studio", Some(CSP), &Method::GET, "/js/client.js").status(), StatusCode::FORBIDDEN);
        assert_eq!(serve(WINDOW, None, &Method::GET, "/join").status(), StatusCode::FORBIDDEN);
        assert_eq!(serve(WINDOW, Some(CSP), &Method::POST, "/join").status(), StatusCode::METHOD_NOT_ALLOWED);
    }

    #[test]
    fn serves_embedded_files_and_nothing_else() {
        let js = serve(WINDOW, Some(CSP), &Method::GET, "/js/client.js");
        assert_eq!(js.status(), StatusCode::OK);
        assert_eq!(header(&js, "Content-Type"), "text/javascript; charset=utf-8");
        assert_eq!(serve(WINDOW, Some(CSP), &Method::GET, "/js/rnnoise.wasm").status(), StatusCode::OK);
        for missing in [
            "/views/landing.html",
            "/js/../views/login.html",
            "/sw.js",
            "/brand",
            "/socket.io/socket.io.js",
            "/etc/passwd",
            "/js/nope.js",
        ] {
            let r = serve(WINDOW, Some(CSP), &Method::GET, missing);
            assert_eq!(r.status(), StatusCode::NOT_FOUND, "{missing}");
            assert_eq!(header(&r, "Content-Security-Policy"), "default-src 'none'");
        }
        let start = serve(WINDOW, Some(CSP), &Method::GET, "/start");
        assert_eq!(start.status(), StatusCode::OK);
        assert_eq!(header(&start, "Content-Security-Policy"), START_CSP);
        assert!(!String::from_utf8_lossy(start.body()).contains("<script"));
    }

    #[test]
    fn only_a_local_tor_proxy_is_given_to_the_window() {
        assert_eq!(window_proxy_url("socks5h://127.0.0.1:9150").unwrap().as_str(), "socks5://127.0.0.1:9150");
        assert_eq!(window_proxy_url("socks5://localhost:9050").unwrap().as_str(), "socks5://localhost:9050");
        assert!(window_proxy_url("socks5h://proxy.example.org:1080").is_none());
        assert!(window_proxy_url("http://127.0.0.1:8080").is_none());
        assert!(window_proxy_url("").is_none());
    }

    #[test]
    fn the_window_may_use_camera_microphone_and_screen_only() {
        use tauri::webview::{PermissionKind, PermissionResponse};
        for kind in [PermissionKind::Camera, PermissionKind::Microphone, PermissionKind::DisplayCapture] {
            assert!(matches!(permission(&kind), PermissionResponse::Allow));
        }
        for kind in [PermissionKind::Geolocation, PermissionKind::Notifications, PermissionKind::ClipboardRead] {
            assert!(matches!(permission(&kind), PermissionResponse::Deny));
        }
    }
}
