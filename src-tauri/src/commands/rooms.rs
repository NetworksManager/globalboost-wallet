//! Commands for video rooms inside the wallet (`crate::rooms`).
//!
//! Two groups, granted to different windows (see `capabilities/`):
//!
//! * `rooms_*`: the wallet's main window opens and closes the room window and asks what
//!   is possible on this system.
//! * `room_bridge_*`: the room window reports what happens in the room and asks to be
//!   closed. Each of them checks that the caller really is the room window. None of them
//!   can read a key, sign or send.

use crate::error::{AppError, AppResult};
use crate::rooms::{self, RoomSession, SessionView, PLATFORM, WINDOW};
use crate::state::AppState;
use bsty_rooms::policy::{self, Plan, PolicyError};
use bsty_rooms::probe::{self, ProbeError, ServerInfo};
use bsty_rooms::{csp, launch, name, RoomServer};
use bsty_tor::TorMode;
use serde::{Deserialize, Serialize};
use std::sync::atomic::Ordering;
use tauri::{AppHandle, Emitter, Manager, Runtime, State, Webview};

/// The system web view cannot make calls (found out by the room window itself).
fn no_webrtc() -> AppError {
    AppError::new(
        "rooms_no_webrtc",
        "The web view of this system has no WebRTC, so calls cannot run inside the wallet here (common on Linux). Rooms open in your web browser.",
    )
}

fn server_error(e: bsty_rooms::server::ServerError) -> AppError {
    AppError::new("rooms_bad_server", e.to_string())
}

fn policy_error(e: PolicyError) -> AppError {
    let code = match e {
        PolicyError::NoProxyHere => "rooms_tor_unsupported",
        PolicyError::OnionNeedsTor => "rooms_onion_needs_tor",
    };
    AppError::new(code, e.to_string())
}

fn probe_error(e: ProbeError) -> AppError {
    let code = match e {
        ProbeError::Unreachable(_) => "rooms_server_unreachable",
        ProbeError::NotPrivateBuild => "rooms_server_not_private",
        ProbeError::Records => "rooms_server_records",
        ProbeError::OnionNeedsTor => "rooms_onion_needs_tor",
    };
    AppError::new(code, e.to_string())
}

/// The room server from Settings, and how a room would connect right now.
fn server_and_plan(state: &AppState) -> AppResult<(RoomServer, Plan)> {
    let s = state.settings();
    let server = RoomServer::parse(&s.boostr.server_url).map_err(server_error)?;
    let plan = policy::plan(s.tor.mode != TorMode::Off, s.boostr.tor_media, PLATFORM, &server).map_err(policy_error)?;
    Ok((server, plan))
}

#[derive(Serialize)]
pub struct RoomsOverview {
    /// The room client is part of this build.
    pub bundled: bool,
    /// Settings: rooms are on, and "open rooms inside the wallet" is on.
    pub enabled: bool,
    pub in_app: bool,
    /// Origin of the room server from Settings (as typed, if it is not valid).
    pub server: String,
    /// How a room would connect right now, with the facts to tell the user.
    pub plan: Option<Plan>,
    /// Why a room cannot open inside the wallet right now (the browser still works).
    pub blocked: Option<AppError>,
    /// The room that is open, if any.
    pub session: Option<SessionView>,
}

/// What is possible right now, for the Video rooms screen. Makes no network request.
#[tauri::command]
pub fn rooms_overview(state: State<'_, AppState>) -> RoomsOverview {
    let s = state.settings();
    let planned = server_and_plan(&state);
    let blocked = if !rooms::bundled() {
        Some(AppError::new(
            "rooms_not_bundled",
            "This build of the wallet does not include in-app video rooms. Rooms open in your web browser.",
        ))
    } else if state.room_no_webrtc.load(Ordering::Relaxed) {
        Some(no_webrtc())
    } else {
        planned.as_ref().err().cloned()
    };
    RoomsOverview {
        bundled: rooms::bundled(),
        enabled: s.boostr.enabled,
        in_app: s.boostr.in_app,
        server: planned.as_ref().map(|(server, _)| server.origin()).unwrap_or_else(|_| s.boostr.server_url.clone()),
        plan: planned.ok().map(|(_, plan)| plan),
        blocked,
        session: state.room.lock().unwrap().as_ref().map(RoomSession::view),
    }
}

/// Ask the room server from Settings whether it is the no-recording build. Goes through
/// Tor when Tor is on (and waits for Tor rather than connecting without it).
#[tauri::command]
pub async fn rooms_check_server(state: State<'_, AppState>) -> AppResult<ServerInfo> {
    let server = RoomServer::parse(&state.settings().boostr.server_url).map_err(server_error)?;
    let proxy = state.proxy()?;
    probe::probe(&server, proxy.as_deref()).await.map_err(probe_error)
}

#[derive(Deserialize)]
pub struct OpenRoomRequest {
    /// Room to join. Empty: start a new private room with a name that is hard to guess.
    #[serde(default)]
    pub room: Option<String>,
    /// This wallet starts the room and will be its host.
    #[serde(default)]
    pub host: bool,
    /// Room password from an invitation (joining), or none. A hosted private room gets a
    /// generated one.
    #[serde(default)]
    pub password: Option<String>,
    /// Lock a hosted room with a password. On unless the room is meant to be open
    /// (a room named after an address, for example).
    #[serde(default = "yes")]
    pub private: bool,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default = "yes")]
    pub audio: bool,
    #[serde(default = "yes")]
    pub video: bool,
}

fn yes() -> bool {
    true
}

/// Open a room inside the wallet.
///
/// Refuses, with a code the UI turns into "open in your browser instead", when rooms are
/// off, when the room server is not the no-recording build, or when Tor is on and this
/// system cannot send the room window through Tor.
#[tauri::command]
pub async fn rooms_open<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    req: OpenRoomRequest,
) -> AppResult<SessionView> {
    open_room(&app, &state, req).await
}

pub async fn open_room<R: Runtime>(
    app: &AppHandle<R>,
    state: &AppState,
    req: OpenRoomRequest,
) -> AppResult<SessionView> {
    let s = state.settings();
    if !s.boostr.enabled {
        return Err(AppError::new("boostr_off", "Video rooms are turned off. Turn them on in Settings > Video rooms."));
    }
    if !s.boostr.in_app {
        return Err(AppError::new(
            "rooms_in_app_off",
            "Opening rooms inside the wallet is turned off in Settings > Video rooms.",
        ));
    }
    if !rooms::bundled() {
        return Err(AppError::new(
            "rooms_not_bundled",
            "This build of the wallet does not include in-app video rooms.",
        ));
    }
    if state.room_no_webrtc.load(Ordering::Relaxed) {
        return Err(no_webrtc());
    }
    let room = match req.room.as_deref().map(str::trim).filter(|r| !r.is_empty()) {
        Some(r) if name::is_clean(r) => r.to_string(),
        Some(_) => {
            return Err(AppError::new(
                "bad_room",
                "Room names can use letters A to Z, numbers, dashes and underscores, up to 80 characters.",
            ))
        }
        None if req.host => name::random_private(),
        None => return Err(AppError::new("bad_room", "Enter the room to join.")),
    };

    // One room at a time. Asking for the room that is already open brings it to the front.
    if let Some(open) = state.room.lock().unwrap().as_ref() {
        if open.room == room {
            if let Some(w) = app.get_webview_window(WINDOW) {
                let _ = w.set_focus();
            }
            return Ok(open.view());
        }
        return Err(AppError::new("rooms_busy", "You are in another room. Leave it first, then open this one."));
    }

    let (server, plan) = server_and_plan(state)?;
    // Tor on but still starting: an error, never a direct connection.
    let proxy = state.proxy()?;
    probe::probe(&server, proxy.as_deref()).await.map_err(probe_error)?;

    let window_proxy = match (&proxy, plan.proxy_window) {
        (Some(p), true) => Some(rooms::window_proxy_url(p).ok_or_else(|| {
            AppError::new("rooms_tor_unsupported", "The Tor proxy address cannot be used for the room window.")
        })?),
        (None, true) => return Err(AppError::new("tor_not_ready", "Tor is turned on but not connected yet.")),
        _ => None,
    };

    let display_name = launch::clean_display_name(req.name.as_deref().unwrap_or(&s.boostr.display_name));
    let password = match (req.host, req.private) {
        (true, true) => Some(req.password.filter(|p| !p.is_empty()).unwrap_or_else(name::random_password)),
        (true, false) => None,
        (false, _) => req.password.filter(|p| !p.is_empty()),
    };
    let context = launch::context(
        &server,
        &room,
        &display_name,
        req.host,
        password.clone(),
        plan.ice_policy,
        &s.appearance.theme,
    );
    let script = launch::init_script(&context);
    #[cfg(feature = "rooms-smoke")]
    let script = format!("{script}\n{}", rooms::SMOKE_SCRIPT);
    let page = launch::page_url(cfg!(windows), &room, &display_name, req.audio, req.video)
        .ok_or_else(|| AppError::new("bad_room", "That room name cannot be used."))?;

    let session = RoomSession {
        room,
        csp: csp::room_csp(&server),
        server,
        name: display_name,
        host: req.host,
        password,
        plan: plan.clone(),
        joined: false,
        presenter: false,
        participants: 0,
    };
    let view = session.view();
    {
        let mut slot = state.room.lock().unwrap();
        if slot.is_some() {
            return Err(AppError::new("rooms_busy", "You are in another room. Leave it first, then open this one."));
        }
        *slot = Some(session);
    }
    if let Err(e) = rooms::open_window(app, script, page, window_proxy, plan.confine_webrtc) {
        state.room.lock().unwrap().take();
        return Err(e);
    }
    // The room name is not logged: it can be an address.
    tracing::info!(
        over_tor = plan.proxy_window,
        relays_only = matches!(plan.ice_policy, policy::IcePolicy::Relay),
        "video room opened in the wallet"
    );
    Ok(view)
}

/// Close the room window (leaving the room).
#[tauri::command]
pub fn rooms_close<R: Runtime>(app: AppHandle<R>) -> AppResult<()> {
    if let Some(w) = app.get_webview_window(WINDOW) {
        w.close().map_err(|e| AppError::new("rooms_window", e.to_string()))?;
    } else {
        rooms::closed(&app);
    }
    Ok(())
}

fn only_room_window<R: Runtime>(webview: &Webview<R>) -> AppResult<()> {
    if webview.label() == WINDOW {
        Ok(())
    } else {
        Err(AppError::new("forbidden", "Only the room window can do this."))
    }
}

/// What the room window may report. Anything else is dropped.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
pub struct EventDetail {
    presenter: bool,
    count: u32,
}

/// The room window reports: `joined`, `participants`, `left`, `no_relay`, `unsupported`. The
/// main window gets a `room-event` with the session as it is now. Untrusted input: only
/// these kinds, only numbers and booleans.
#[tauri::command]
pub fn room_bridge_event<R: Runtime>(
    app: AppHandle<R>,
    webview: Webview<R>,
    state: State<'_, AppState>,
    kind: String,
    detail: Option<EventDetail>,
) -> AppResult<()> {
    only_room_window(&webview)?;
    if kind == "unsupported" {
        // No WebRTC in this web view: remember it, tell the main window, close the room window.
        state.room_no_webrtc.store(true, Ordering::Relaxed);
        #[cfg(feature = "rooms-smoke")]
        eprintln!("ROOM-EVENT unsupported");
        tracing::warn!("this system's web view has no WebRTC: rooms open in the browser");
        let error = no_webrtc();
        let _ =
            app.emit_to("main", "room-event", serde_json::json!({ "kind": "unsupported", "message": error.message }));
        return rooms_close(app);
    }
    let detail = detail.unwrap_or_default();
    let view = {
        let mut slot = state.room.lock().unwrap();
        let Some(session) = slot.as_mut() else { return Ok(()) };
        match kind.as_str() {
            "joined" => {
                session.joined = true;
                session.presenter = detail.presenter;
                session.participants = session.participants.max(1);
            }
            "participants" => session.participants = detail.count.min(10_000),
            "left" => session.joined = false,
            "no_relay" => {}
            _ => return Ok(()),
        }
        session.view()
    };
    #[cfg(feature = "rooms-smoke")]
    eprintln!("ROOM-EVENT {kind} {}", serde_json::to_string(&view).unwrap_or_default());
    let _ = app.emit_to("main", "room-event", serde_json::json!({ "kind": kind, "session": view }));
    Ok(())
}

/// The participant left the room: close the room window.
#[tauri::command]
pub fn room_bridge_close<R: Runtime>(app: AppHandle<R>, webview: Webview<R>) -> AppResult<()> {
    only_room_window(&webview)?;
    rooms_close(app)
}
