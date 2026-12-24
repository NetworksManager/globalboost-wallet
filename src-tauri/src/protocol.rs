//! Custom URI schemes.
//!
//! * `ordcontent://` serves inscription content for the sandboxed viewer. Only
//!   `/content/<id>` and ord's recursive `/r/...` endpoints are allowed, fetched
//!   from the configured Ordpool server (through Tor when on). Responses carry a
//!   strict Content-Security-Policy so content cannot reach the network or the wallet.
//!   The policy's `sandbox` directive gives every document an opaque origin even if it
//!   is opened outside the viewer's sandboxed iframe, and a Permissions-Policy turns
//!   off camera, microphone, location and similar features.
//!   HTML documents are adjusted for the viewer (see `htmlview`).
//!   `/viewer/pdf` is the wallet's own PDF page, shown in the same kind of frame, and
//!   `/viewer/page.js` the small script added to HTML inscriptions.
//!   Three local sources are served the same way, from memory and never from the
//!   network: `/draft/<draft>/<n>` (preview before inscribing), `/unsealed/<token>`
//!   (a private note opened on this computer) and `/content/<id>` of an inscription this
//!   wallet created that the Ordinals server has not indexed yet.
//! * `studio://` serves the bundled GlobalBoost Studio. Its policy lets it talk to
//!   model servers on this computer and nothing else, and its window has no access
//!   to wallet commands (see capabilities/).

use crate::commands::ordinals::ord_client;
use crate::htmlview;
use crate::state::AppState;
use tauri::http::{Request, Response, StatusCode};
use tauri::{Manager, Runtime, UriSchemeContext, UriSchemeResponder};

const CONTENT_CSP: &str =
    "default-src 'self' ordcontent: http://ordcontent.localhost 'unsafe-eval' 'unsafe-inline' data: blob:; \
     connect-src 'self' ordcontent: http://ordcontent.localhost; form-action 'none'; base-uri 'none'; \
     object-src 'none'; worker-src 'none'; manifest-src 'none'; sandbox allow-scripts";

const PERMISSIONS: &str = "camera=(), microphone=(), geolocation=(), usb=(), serial=(), hid=(), bluetooth=(), \
     payment=(), clipboard-read=(), clipboard-write=(), display-capture=(), fullscreen=(), publickey-credentials-get=()";

/// The wallet's own PDF page (see build.rs). Stricter than inscription content: it gets
/// the bytes by message and may not load or connect to anything.
static PDF_VIEWER: &str = include_str!(concat!(env!("OUT_DIR"), "/pdfview.html"));
const PDF_CSP: &str = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; \
     img-src data: blob:; font-src data: blob:; form-action 'none'; base-uri 'none'; sandbox allow-scripts";

fn pdf_viewer() -> Response<Vec<u8>> {
    Response::builder()
        .status(StatusCode::OK)
        .header("Content-Type", "text/html; charset=utf-8")
        .header("Content-Security-Policy", PDF_CSP)
        .header("Permissions-Policy", PERMISSIONS)
        .header("X-Content-Type-Options", "nosniff")
        .header("Referrer-Policy", "no-referrer")
        .body(PDF_VIEWER.as_bytes().to_vec())
        .unwrap()
}

/// Who may use a response from inside a sealed frame.
#[derive(Clone, Copy, PartialEq)]
enum Reach {
    /// What is on the chain, readable by anyone. HTML inscriptions are built from other
    /// inscriptions, and a sealed page has an origin of its own ("null"), so it can only
    /// load them when the answer allows every origin. The explorer sends the same headers.
    OnChain,
    /// Drafts and opened private notes: shown in their own frame, never handed to a page.
    Private,
}

fn content(state: &AppState, ct: String, body: Vec<u8>, reach: Reach) -> Response<Vec<u8>> {
    // Never let content claim to be something the viewer would treat specially.
    let ct = if ct.len() > 200 || ct.contains(['\r', '\n']) { "application/octet-stream".to_string() } else { ct };
    let body = if htmlview::is_html(&ct) { htmlview::page(body, &state.settings().ordinals.server_url) } else { body };
    let answer = Response::builder()
        .status(StatusCode::OK)
        .header("Content-Type", ct)
        .header("Content-Security-Policy", CONTENT_CSP)
        .header("Permissions-Policy", PERMISSIONS)
        .header("X-Content-Type-Options", "nosniff")
        .header("Referrer-Policy", "no-referrer");
    match reach {
        Reach::OnChain => answer
            .header("Access-Control-Allow-Origin", "*")
            .header("Cross-Origin-Resource-Policy", "cross-origin")
            .header("Cache-Control", "max-age=3600"),
        Reach::Private => {
            answer.header("Cross-Origin-Resource-Policy", "same-origin").header("Cache-Control", "no-store")
        }
    }
    .body(body)
    .unwrap()
}

/// The wallet's own script for HTML inscriptions.
fn page_script() -> Response<Vec<u8>> {
    Response::builder()
        .status(StatusCode::OK)
        .header("Content-Type", "text/javascript; charset=utf-8")
        .header("Content-Security-Policy", "default-src 'none'")
        .header("X-Content-Type-Options", "nosniff")
        .header("Cross-Origin-Resource-Policy", "cross-origin")
        .body(htmlview::SCRIPT.as_bytes().to_vec())
        .unwrap()
}

/// Content held by this app: draft previews, opened private notes, and inscriptions
/// this wallet created (read back from their signed reveals).
pub(crate) fn local(state: &AppState, path: &str) -> Option<(String, Vec<u8>)> {
    if let Some(rest) = path.strip_prefix("/draft/") {
        let (id, n) = rest.split_once('/')?;
        let drafts = state.inscribe_drafts.lock().unwrap();
        return drafts.get(id)?.previews.get(n.parse::<usize>().ok()?).cloned();
    }
    if let Some(token) = path.strip_prefix("/unsealed/") {
        return state.unsealed.lock().unwrap().get(token).cloned();
    }
    let id = path.strip_prefix("/content/")?;
    let records = crate::commands::inscribe::load_records(state).ok()?;
    crate::inscriptions::local_content(&records, id)
}

const STUDIO_CSP: &str = "default-src 'self' studio: http://studio.localhost 'unsafe-inline' data: blob:; \
     connect-src 'self' http://localhost:* http://127.0.0.1:* http://[::1]:*; \
     img-src 'self' data: blob:; frame-ancestors 'none'; form-action 'none'";

static STUDIO_HTML: &[u8] = include_bytes!("../resources/studio/globalboost-studio.html");

fn text(status: StatusCode, msg: &str) -> Response<Vec<u8>> {
    Response::builder()
        .status(status)
        .header("Content-Type", "text/plain; charset=utf-8")
        .header("Content-Security-Policy", "default-src 'none'")
        .body(msg.as_bytes().to_vec())
        .unwrap()
}

pub fn ordcontent<R: Runtime>(ctx: UriSchemeContext<'_, R>, request: Request<Vec<u8>>, responder: UriSchemeResponder) {
    let app = ctx.app_handle().clone();
    let path = match request.uri().query() {
        Some(q) => format!("{}?{q}", request.uri().path()),
        None => request.uri().path().to_string(),
    };
    if request.method() != tauri::http::Method::GET {
        responder.respond(text(StatusCode::METHOD_NOT_ALLOWED, "GET only"));
        return;
    }
    if path == "/viewer/pdf" {
        responder.respond(pdf_viewer());
        return;
    }
    if path == htmlview::SCRIPT_PATH {
        responder.respond(page_script());
        return;
    }
    tauri::async_runtime::spawn(async move {
        let state = app.state::<AppState>();
        let p = path.split('?').next().unwrap_or("").to_string();
        if p.starts_with("/draft/") || p.starts_with("/unsealed/") {
            let resp = match local(&state, &p) {
                Some((ct, body)) => content(&state, ct, body, Reach::Private),
                None => text(StatusCode::NOT_FOUND, "not found"),
            };
            responder.respond(resp);
            return;
        }
        let resp = match ord_client(&state) {
            Err(e) => match local(&state, &p) {
                Some((ct, body)) => content(&state, ct, body, Reach::OnChain),
                None => text(StatusCode::SERVICE_UNAVAILABLE, &e.message),
            },
            Ok(client) => match client.proxy_path(&path).await {
                // Never show a cut-off file as if it were the whole one.
                Ok(c) if c.truncated => text(StatusCode::PAYLOAD_TOO_LARGE, "too large to preview"),
                Ok(c) => content(&state, c.content_type, c.bytes, Reach::OnChain),
                Err(bsty_ordinals::OrdpoolError::Invalid(_)) => text(StatusCode::FORBIDDEN, "not allowed"),
                Err(e) => match local(&state, &p) {
                    Some((ct, body)) => content(&state, ct, body, Reach::OnChain),
                    None if matches!(e, bsty_ordinals::OrdpoolError::NotFound) => {
                        text(StatusCode::NOT_FOUND, "not found")
                    }
                    None => text(StatusCode::BAD_GATEWAY, &e.to_string()),
                },
            },
        };
        responder.respond(resp);
    });
}

pub fn studio<R: Runtime>(_ctx: UriSchemeContext<'_, R>, request: Request<Vec<u8>>) -> Response<Vec<u8>> {
    match request.uri().path() {
        "/" | "/index.html" => Response::builder()
            .status(StatusCode::OK)
            .header("Content-Type", "text/html; charset=utf-8")
            .header("Content-Security-Policy", STUDIO_CSP)
            .header("X-Content-Type-Options", "nosniff")
            .header("Referrer-Policy", "no-referrer")
            .body(STUDIO_HTML.to_vec())
            .unwrap(),
        _ => text(StatusCode::NOT_FOUND, "not found"),
    }
}
