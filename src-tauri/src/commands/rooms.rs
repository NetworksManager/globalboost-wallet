//! Commands for video rooms inside the wallet (`crate::rooms`).
//!
//! Two groups, granted to different windows (see `capabilities/`):
//!
//! * `rooms_*`: the wallet's main window opens and closes the room window and asks what
//!   is possible on this system.
//! * `room_bridge_*`: the room window reports what happens in the room, asks to be closed,
//!   and asks the wallet to prove or check an identity. Each of them checks that the caller
//!   really is the room window. None of them can read a key, sign or send, and none returns
//!   an invitation token: the room window only ever sees proofs.
//!
//! Invitations (`rooms_invite_*`) are sealed and opened with the wallet's private notes
//! (`bsty_ordinals::sealed`) and the wallet's messaging key. Nothing here encrypts by itself.

use crate::commands::ordinals::ord_client;
use crate::error::{AppError, AppResult};
use crate::inscriptions;
use crate::rooms::{self, Claim, IssuedInvite, RoomSession, SessionView, Verdict, PLATFORM, WINDOW};
use crate::state::AppState;
use bsty_ordinals::bitcoin::secp256k1::PublicKey;
use bsty_ordinals::flow;
use bsty_ordinals::sealed;
use bsty_rooms::invite::{self, Invite, PayRequest};
use bsty_rooms::policy::{self, Plan, PolicyError};
use bsty_rooms::probe::{self, ProbeError, ServerInfo};
use bsty_rooms::proof;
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

/// The room server from Settings (or the one an invitation names), and how a room would
/// connect right now.
fn server_and_plan(state: &AppState, server: Option<RoomServer>) -> AppResult<(RoomServer, Plan)> {
    let s = state.settings();
    let server = match server {
        Some(server) => server,
        None => RoomServer::parse(&s.boostr.server_url).map_err(server_error)?,
    };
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
    let planned = server_and_plan(&state, None);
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
    /// Join with an invitation opened on this computer (its public name). The room, the
    /// room server and the password come from the invitation, never from the caller.
    #[serde(default)]
    pub invite: Option<String>,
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
    // An invitation decides where to go. It was checked field by field when it was opened.
    let invited: Option<Invite> =
        match req.invite.as_deref() {
            Some(id) => {
                let invite =
                    state.room_invites.lock().unwrap().get(id).cloned().ok_or_else(|| {
                        AppError::new("rooms_invite_unknown", "Open the invitation again, then join.")
                    })?;
                if invite.expired(inscriptions::now()) {
                    return Err(AppError::new("rooms_invite_expired", "This invitation has ended. Ask for a new one."));
                }
                Some(invite)
            }
            None => None,
        };
    let host = req.host && invited.is_none();
    let wanted = invited.as_ref().map(|i| i.room.clone()).or_else(|| req.room.clone());
    let room = match wanted.as_deref().map(str::trim).filter(|r| !r.is_empty()) {
        Some(r) if name::is_clean(r) => r.to_string(),
        Some(_) => {
            return Err(AppError::new(
                "bad_room",
                "Room names can use letters A to Z, numbers, dashes and underscores, up to 80 characters.",
            ))
        }
        None if host => name::random_private(),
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

    let (server, plan) = server_and_plan(state, invited.as_ref().map(Invite::server))?;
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
    let password = match (&invited, host, req.private) {
        (Some(invite), _, _) => invite.password(),
        (None, true, true) => Some(req.password.filter(|p| !p.is_empty()).unwrap_or_else(name::random_password)),
        (None, true, false) => None,
        (None, false, _) => req.password.filter(|p| !p.is_empty()),
    };
    let mut context =
        launch::context(&server, &room, &display_name, host, password.clone(), plan.ice_policy, &s.appearance.theme);
    // The room shows "Send a private tip" when the invitation has an address for it. The
    // address stays here: the room window can only ask for the tip screen to be shown.
    context.tips = invited.as_ref().is_some_and(|i| i.pay.is_some());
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
        host,
        password,
        plan: plan.clone(),
        joined: false,
        presenter: false,
        participants: 0,
        invite: invited,
        issued: Vec::new(),
        fingerprint: None,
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

// ---------------------------------------------------------------------------------------
// Invitations: sealed with the wallet's private notes
// ---------------------------------------------------------------------------------------

/// What the main window shows of an invitation. No token, no password.
#[derive(Debug, Clone, Serialize)]
pub struct InviteView {
    /// Public name of the invitation; pass it to `rooms_open` as `invite`.
    pub id: String,
    pub room: String,
    /// Origin of the room server the invitation names.
    pub server: String,
    /// It is the room server from Settings.
    pub server_is_yours: bool,
    /// The host's messaging key and the name the host gave.
    pub host_key: String,
    pub host_name: String,
    pub note: String,
    pub created: u64,
    pub expires: u64,
    pub expired: bool,
    pub has_password: bool,
    /// The room's link on that server, for joining from a web browser instead.
    pub link: String,
    /// Where to pay the host, and what the host asks for joining (0: tips only).
    pub pay: Option<PayRequest>,
    /// The inscription it came from, when it came as a private note on the chain.
    pub inscription: Option<String>,
}

fn invite_view(state: &AppState, invite: &Invite, inscription: Option<String>) -> InviteView {
    let yours =
        RoomServer::parse(&state.settings().boostr.server_url).map(|s| s.origin() == invite.server).unwrap_or(false);
    InviteView {
        id: invite.id(),
        room: invite.room.clone(),
        server: invite.server.clone(),
        server_is_yours: yours,
        host_key: invite.host_key.clone(),
        host_name: invite.host_name.clone(),
        note: invite.note.clone(),
        created: invite.created,
        expires: invite.expires,
        expired: invite.expired(inscriptions::now()),
        has_password: !invite.password.is_empty(),
        link: invite.server().join_url(&invite.room).unwrap_or_default(),
        pay: invite.pay.clone(),
        inscription,
    }
}

fn invite_error(e: invite::InviteError) -> AppError {
    let code = match e {
        invite::InviteError::NotAnInvite | invite::InviteError::NotArmored => "rooms_not_invite",
        _ => "rooms_invite_invalid",
    };
    AppError::new(code, format!("{}.", capitalize(&e.to_string())))
}

fn capitalize(s: &str) -> String {
    let mut chars = s.chars();
    match chars.next() {
        Some(first) => first.to_uppercase().collect::<String>() + chars.as_str(),
        None => String::new(),
    }
}

/// Keep an opened invitation for `rooms_open` (memory only, at most 64).
fn remember(state: &AppState, invite: &Invite) {
    let mut known = state.room_invites.lock().unwrap();
    if known.len() >= 64 {
        known.clear();
    }
    known.insert(invite.id(), invite.clone());
}

/// Open sealed bytes with this wallet's messaging key and read them as an invitation.
fn open_sealed(key: &sealed::MessagingKey, body: &[u8]) -> AppResult<Invite> {
    if !sealed::is_sealed(body) {
        return Err(AppError::new("rooms_not_invite", "This is not a sealed invitation."));
    }
    let plain = sealed::open(body, &sealed::Unlock::Key(key)).map_err(|e| match e {
        sealed::SealError::NotForYou => AppError::new(
            "rooms_invite_not_for_you",
            "This invitation was sealed for another wallet. Open the wallet it was sent to.",
        ),
        other => AppError::new("rooms_invite_invalid", format!("The invitation could not be opened: {other}.")),
    })?;
    Invite::from_note(&plain.content_type, &plain.body).map_err(invite_error)
}

/// Seal an invitation as a private note that the invited person and the host can open.
/// Padded, so its size says nothing about the room name or the note inside.
fn seal_invite(invite: &Invite, recipient: PublicKey, own: PublicKey) -> AppResult<Vec<u8>> {
    let plain = sealed::Plain { content_type: invite::CONTENT_TYPE.into(), body: invite.to_json(), metadata: None };
    sealed::seal(&plain, &sealed::Lock::Recipients(vec![recipient, own]), true)
        .map_err(|e| AppError::new("rooms_invite_invalid", e.to_string()))
}

#[derive(Deserialize)]
pub struct CreateInviteRequest {
    /// The invited person's messaging key (`gbmsg1...`).
    pub key: String,
    /// What to call them in the lobby ("Alice"). Stays on this computer.
    #[serde(default)]
    pub label: String,
    /// A line for them to read.
    #[serde(default)]
    pub note: String,
    /// Hours until the wallet stops offering to join. 0: no end. Default 24.
    #[serde(default)]
    pub hours: Option<u32>,
    /// Put a fresh receive address of this wallet into the invitation, so the invited
    /// person can send a tip.
    #[serde(default)]
    pub tip: bool,
    /// Ask for this many boosts for joining (also adds the address). The host checks the
    /// payment and admits the person; nothing is enforced by a server.
    #[serde(default)]
    pub ask_boosts: Option<u64>,
}

#[derive(Serialize)]
pub struct InviteCreated {
    pub id: String,
    pub label: String,
    /// The invitation sealed for the invited person (and this wallet), as text to paste
    /// anywhere: only their wallet can open it.
    pub sealed_text: String,
    /// For sending it as a private note on the chain with the wallet's inscribe flow, which
    /// seals it again itself: the content type and the content, and who may read it.
    pub content_type: &'static str,
    pub body_base64: String,
    pub recipient: String,
}

/// Make an invitation to the room this wallet hosts, for one person.
///
/// Needs the wallet's messaging key (so the invitation says who invites, and so this wallet
/// can read its own invitation later): the node asks for the wallet password if it is locked.
#[tauri::command]
pub async fn rooms_invite_create(state: State<'_, AppState>, req: CreateInviteRequest) -> AppResult<InviteCreated> {
    let (server, room, password, host_name) = {
        let slot = state.room.lock().unwrap();
        let session = slot.as_ref().filter(|s| s.host).ok_or_else(|| {
            AppError::new(
                "rooms_not_hosting",
                "Start a private room first. Invitations are for a room that is open in this wallet.",
            )
        })?;
        (session.server.clone(), session.room.clone(), session.password.clone(), session.name.clone())
    };
    let recipient =
        sealed::decode_public(&req.key).map_err(|e| AppError::new("recipient", capitalize(&e.to_string())))?;
    let recipient_key = sealed::encode_public(&recipient);
    let own = flow::messaging_key(&state.wallet_rpc()?).await?;
    let host_key = sealed::encode_public(&own.public());
    if recipient_key == host_key {
        return Err(AppError::new(
            "recipient",
            "That is your own messaging key. Enter the key of the person you invite.",
        ));
    }
    let hours = req.hours.unwrap_or(24).min(24 * 30);
    let label = match req.label.trim() {
        "" => format!("{}\u{2026}{}", &recipient_key[..10], &recipient_key[recipient_key.len() - 6..]),
        l => launch::clean_display_name(l),
    };
    // One new address per invitation: payments from different people never share an
    // address, and the address is only ever written inside the sealed invitation.
    let ask = req.ask_boosts.filter(|a| *a > 0);
    let pay = if req.tip || ask.is_some() {
        let address = state.wallet_rpc()?.get_new_address(&format!("Video room: {label}"), "bech32").await?;
        Some(PayRequest { address, amount: ask.unwrap_or(0) })
    } else {
        None
    };
    let details = invite::Details {
        server: &server,
        room: &room,
        password: password.as_deref(),
        host_key: &host_key,
        host_name: &host_name,
        note: &req.note,
        pay: pay.clone(),
    };
    let invite = Invite::new(details, inscriptions::now(), u64::from(hours) * 3600).map_err(invite_error)?;
    let body = invite.to_json();
    let sealed_bytes = seal_invite(&invite, recipient, own.public())?;

    {
        let mut slot = state.room.lock().unwrap();
        let session = slot
            .as_mut()
            .filter(|s| s.host && s.room == room)
            .ok_or_else(|| AppError::new("rooms_not_hosting", "The room was closed. Start it again, then invite."))?;
        if session.issued.len() >= 64 {
            return Err(AppError::new("rooms_too_many_invites", "At most 64 invitations per room."));
        }
        session.issued.push(IssuedInvite {
            id: invite.id(),
            token: invite.token.clone(),
            label: label.clone(),
            key: recipient_key.clone(),
            pay,
        });
    }
    use base64::Engine;
    Ok(InviteCreated {
        id: invite.id(),
        label,
        sealed_text: invite::armor(&sealed_bytes),
        content_type: invite::CONTENT_TYPE,
        body_base64: base64::engine::general_purpose::STANDARD.encode(body),
        recipient: recipient_key,
    })
}

/// Open a sealed invitation that arrived as text (`gbinvite:...`).
#[tauri::command]
pub async fn rooms_invite_open(state: State<'_, AppState>, text: String) -> AppResult<InviteView> {
    let body = invite::dearmor(&text).map_err(invite_error)?;
    // Refuse what is not a private note before asking the wallet (and the user) for its key.
    if !sealed::is_sealed(&body) {
        return Err(AppError::new("rooms_not_invite", "This is not a sealed invitation."));
    }
    let key = flow::messaging_key(&state.wallet_rpc()?).await?;
    let invite = open_sealed(&key, &body)?;
    remember(&state, &invite);
    Ok(invite_view(&state, &invite, None))
}

#[derive(Serialize)]
pub struct BrowserInvite {
    pub url: String,
    /// To type on the room page: the browser knows nothing about the invitation.
    pub password: Option<String>,
}

/// Join an invitation's room in the system web browser instead: opens its link there and
/// hands the room password to the main window to show. The fallback where a room cannot
/// open inside the wallet. The browser does not use the wallet's Tor, and nobody is
/// verified there; the UI says so before calling this.
#[tauri::command]
pub fn rooms_invite_browser(state: State<'_, AppState>, id: String) -> AppResult<BrowserInvite> {
    if !state.settings().boostr.enabled {
        return Err(AppError::new("boostr_off", "Video rooms are turned off. Turn them on in Settings > Video rooms."));
    }
    let invite = state
        .room_invites
        .lock()
        .unwrap()
        .get(&id)
        .cloned()
        .ok_or_else(|| AppError::new("rooms_invite_unknown", "Open the invitation again, then join."))?;
    if invite.expired(inscriptions::now()) {
        return Err(AppError::new("rooms_invite_expired", "This invitation has ended. Ask for a new one."));
    }
    let url = invite
        .server()
        .join_url(&invite.room)
        .ok_or_else(|| AppError::new("bad_room", "That room name cannot be used."))?;
    open::that_detached(&url).map_err(|e| {
        AppError::new("open_failed", format!("Could not open your web browser ({e}). Copy the room link instead."))
    })?;
    tracing::info!("opened an invitation's room in the browser");
    Ok(BrowserInvite { url, password: invite.password() })
}

/// Sealed content of an inscription: from this wallet's own records, else from the Ordinals server.
async fn inscription_body(state: &AppState, id: &str) -> AppResult<Vec<u8>> {
    use bsty_ordinals::envelope::InscriptionId;
    use std::str::FromStr;
    let id = InscriptionId::from_str(id).map_err(|e| AppError::new("inscription_id", e.to_string()))?.to_string();
    if let Some((_, body)) =
        crate::commands::inscribe::load_records(state).ok().and_then(|r| inscriptions::local_content(&r, &id))
    {
        return Ok(body);
    }
    let content = ord_client(state)?.content(&id).await?;
    if content.truncated {
        return Err(AppError::new("too_large", "This note is too large to be an invitation."));
    }
    Ok(content.bytes)
}

/// Open an invitation that arrived as a private note on the chain (an inscription).
#[tauri::command]
pub async fn rooms_invite_open_note(state: State<'_, AppState>, id: String) -> AppResult<InviteView> {
    let body = inscription_body(&state, &id).await?;
    let key = flow::messaging_key(&state.wallet_rpc()?).await?;
    let invite = open_sealed(&key, &body)?;
    remember(&state, &invite);
    Ok(invite_view(&state, &invite, Some(id)))
}

/// Look through the private notes on this wallet's coins for room invitations.
///
/// Opens each sealed note with the wallet's messaging key (derived once). Notes that are
/// not invitations, or not for this wallet, are skipped silently: they are the user's
/// other private notes and are not shown or kept.
#[tauri::command]
pub async fn rooms_invites_scan(state: State<'_, AppState>) -> AppResult<Vec<InviteView>> {
    let cards: Vec<String> = state
        .wallet_inscriptions
        .read()
        .unwrap()
        .iter()
        .filter(|c| c.content_type.as_deref() == Some(sealed::CONTENT_TYPE))
        .map(|c| c.id.clone())
        .take(100)
        .collect();
    if cards.is_empty() {
        return Ok(Vec::new());
    }
    let key = flow::messaging_key(&state.wallet_rpc()?).await?;
    let mut found = Vec::new();
    for id in cards {
        let Ok(body) = inscription_body(&state, &id).await else { continue };
        let Ok(invite) = open_sealed(&key, &body) else { continue };
        remember(&state, &invite);
        found.push(invite_view(&state, &invite, Some(id)));
    }
    found.sort_by_key(|invite| std::cmp::Reverse(invite.created));
    Ok(found)
}

/// What has arrived at the address of one invitation.
#[derive(Serialize)]
pub struct InvitePayment {
    pub id: String,
    /// Boosts at the address now, unconfirmed included.
    pub received: i64,
    /// Of those, in a block.
    pub confirmed: i64,
}

/// Host: what has been paid to the addresses of this room's invitations. For the host to
/// look at before admitting someone who was asked to pay; the room window never sees it.
#[tauri::command]
pub async fn rooms_invite_payments(state: State<'_, AppState>) -> AppResult<Vec<InvitePayment>> {
    let wanted: Vec<(String, String)> = {
        let slot = state.room.lock().unwrap();
        let Some(session) = slot.as_ref().filter(|s| s.host) else { return Ok(Vec::new()) };
        session.issued.iter().filter_map(|i| Some((i.id.clone(), i.pay.as_ref()?.address.clone()))).collect()
    };
    if wanted.is_empty() {
        return Ok(Vec::new());
    }
    let coins = state.wallet_rpc()?.list_unspent(0, true).await?;
    Ok(payments(&wanted, coins.iter().map(|c| (c.address.as_deref(), c.amount.to_boost(), c.confirmations))))
}

/// Sum the wallet's coins per invitation address.
fn payments<'a>(
    wanted: &[(String, String)],
    coins: impl Iterator<Item = (Option<&'a str>, i64, i64)> + Clone,
) -> Vec<InvitePayment> {
    wanted
        .iter()
        .map(|(id, address)| {
            let at = coins.clone().filter(|(a, _, _)| *a == Some(address.as_str()));
            InvitePayment {
                id: id.clone(),
                received: at.clone().map(|(_, amount, _)| amount).sum(),
                confirmed: at.filter(|(_, _, confirmations)| *confirmations > 0).map(|(_, amount, _)| amount).sum(),
            }
        })
        .collect()
}

// ---------------------------------------------------------------------------------------
// Requests from the room window: it can ask, the main window shows, the user decides
// ---------------------------------------------------------------------------------------

/// What the room window may ask the wallet to show. Neither carries an address or an
/// amount: a tip goes to the address inside the invitation, which the room never sees.
#[derive(Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum RoomRequest {
    /// "Send a private tip" was pressed in the room.
    Tip,
    /// Keep a chat message as a private note.
    Pin { text: String, from: String },
}

pub const MAX_PIN_CHARS: usize = 4000;
const REQUEST_GAP: std::time::Duration = std::time::Duration::from_secs(3);

/// A chat message as the wallet will show and keep it: line breaks and tabs stay; other
/// control characters go, and so do the characters that reorder text on screen, so what
/// the user reads in the wallet is what gets kept. At most [`MAX_PIN_CHARS`] characters.
pub fn clean_pin_text(text: &str) -> String {
    let reorders = |c: char| matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}' | '\u{200e}' | '\u{200f}');
    let cleaned: String = text
        .chars()
        .filter(|c| (!c.is_control() || matches!(c, '\n' | '\t')) && !reorders(*c))
        .take(MAX_PIN_CHARS)
        .collect();
    cleaned.trim().to_string()
}

/// The request as the main window is told about it.
fn request_event(session: &RoomSession, request: RoomRequest) -> AppResult<serde_json::Value> {
    match request {
        RoomRequest::Tip => {
            let invite = session.invite.as_ref();
            let pay = invite.and_then(|i| i.pay.as_ref()).ok_or_else(|| {
                AppError::new(
                    "rooms_no_tip",
                    "This room has no address for tips. The host can add one to an invitation.",
                )
            })?;
            Ok(serde_json::json!({
                "kind": "tip",
                "name": invite.map(|i| i.host_name.clone()).unwrap_or_default(),
                "address": pay.address,
                "amount": pay.amount,
            }))
        }
        RoomRequest::Pin { text, from } => {
            let text = clean_pin_text(&text);
            if text.is_empty() {
                return Err(AppError::new("rooms_empty_pin", "There is no text in this message to keep."));
            }
            Ok(serde_json::json!({ "kind": "pin", "text": text, "from": launch::clean_display_name(&from) }))
        }
    }
}

/// The room window asks the wallet to show something to the user: the tip screen, or a
/// chat message to keep as a private note. This command sends nothing and inscribes
/// nothing. It tells the main window, which shows the request and lets the user decide,
/// with the wallet's usual Send or Inscribe screens after that.
#[tauri::command]
pub fn room_bridge_request<R: Runtime>(
    app: AppHandle<R>,
    webview: Webview<R>,
    state: State<'_, AppState>,
    request: RoomRequest,
) -> AppResult<()> {
    only_room_window(&webview)?;
    let event = {
        let slot = state.room.lock().unwrap();
        let session = slot.as_ref().ok_or_else(|| AppError::new("rooms_closed", "The room is closed."))?;
        request_event(session, request)?
    };
    // One request at a time, so a page cannot flood the wallet with dialogs.
    {
        let mut last = state.room_request_at.lock().unwrap();
        if last.is_some_and(|at| at.elapsed() < REQUEST_GAP) {
            return Err(AppError::new(
                "rooms_request_busy",
                "One moment: the wallet is still showing your last request.",
            ));
        }
        *last = Some(std::time::Instant::now());
    }
    app.emit_to("main", "room-request", event)
        .map_err(|e| AppError::new("rooms_request_failed", format!("The wallet window could not be reached: {e}")))?;
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.unminimize();
        let _ = main.show();
        let _ = main.set_focus();
    }
    Ok(())
}

// ---------------------------------------------------------------------------------------
// Identity in the room: proofs for the room window, never tokens
// ---------------------------------------------------------------------------------------
//
// The logic is in `crate::rooms` (`RoomSession::guest_claim` and friends), where it is
// tested. These commands only check the caller and lock the session.

fn identity_error(e: proof::ProofError) -> AppError {
    AppError::new("rooms_identity", e.to_string())
}

/// The room window names the WebRTC certificate of this visit. A guest who joined with an
/// invitation gets the claim to show the host; everyone else gets nothing.
#[tauri::command]
pub fn room_bridge_identity<R: Runtime>(
    webview: Webview<R>,
    state: State<'_, AppState>,
    fingerprint: String,
) -> AppResult<Option<Claim>> {
    only_room_window(&webview)?;
    let mut slot = state.room.lock().unwrap();
    let Some(session) = slot.as_mut() else { return Ok(None) };
    session.guest_claim(&fingerprint).map_err(identity_error)
}

/// Host: is this claim from someone this wallet invited to this room?
#[tauri::command]
pub fn room_bridge_verify<R: Runtime>(
    webview: Webview<R>,
    state: State<'_, AppState>,
    claim: Claim,
) -> AppResult<Verdict> {
    only_room_window(&webview)?;
    Ok(state.room.lock().unwrap().as_ref().map(|s| s.verify_guest(&claim)).unwrap_or_default())
}

/// Host: the claim to show a guest this wallet invited, for this visit's certificate.
#[tauri::command]
pub fn room_bridge_host_proof<R: Runtime>(
    webview: Webview<R>,
    state: State<'_, AppState>,
    invite_id: String,
) -> AppResult<Option<Claim>> {
    only_room_window(&webview)?;
    Ok(state.room.lock().unwrap().as_ref().and_then(|s| s.host_claim(&invite_id)))
}

/// Guest: is this claim from the host who sent the invitation this visit uses?
#[tauri::command]
pub fn room_bridge_verify_host<R: Runtime>(
    webview: Webview<R>,
    state: State<'_, AppState>,
    claim: Claim,
) -> AppResult<Verdict> {
    only_room_window(&webview)?;
    Ok(state.room.lock().unwrap().as_ref().map(|s| s.verify_host(&claim)).unwrap_or_default())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn key(seed: u8) -> sealed::MessagingKey {
        sealed::MessagingKey::from_seed(&[seed; 32]).unwrap()
    }

    fn an_invite(host: &sealed::MessagingKey) -> Invite {
        let server = RoomServer::parse("https://rooms.example.org").unwrap();
        let host_key = sealed::encode_public(&host.public());
        let details = invite::Details {
            server: &server,
            room: "gb-k3v9q2m7xatpw4n8c2hs5d",
            password: Some("k3v9q2m7xatpw4n8c2hs"),
            host_key: &host_key,
            host_name: "Bruce",
            note: "About the invoice",
            pay: None,
        };
        Invite::new(details, 1_766_000_000, 86_400).unwrap()
    }

    /// An invitation travels as an ordinary private note: sealed by the wallet's existing
    /// code, opened only by the invited wallet and the host's own.
    #[test]
    fn an_invitation_is_a_private_note_only_the_invited_wallet_and_the_host_open() {
        let (host, alice, eve) = (key(1), key(2), key(3));
        let invite = an_invite(&host);
        let note = seal_invite(&invite, alice.public(), host.public()).unwrap();
        assert!(sealed::is_sealed(&note));
        assert_eq!(sealed::recipient_count(&note), Some(2));
        let text = String::from_utf8(note.clone()).unwrap_or_default();
        for secret in [invite.token.as_str(), invite.password.as_str(), invite.room.as_str(), "rooms.example.org"] {
            assert!(!text.contains(secret), "nothing readable in the sealed note");
        }

        // As text, through any channel, and back.
        let armored = invite::armor(&note);
        assert!(armored.starts_with(invite::ARMOR_PREFIX));
        assert!(!armored.contains(invite.token.as_str()));
        let body = invite::dearmor(&format!("  {armored}\n")).unwrap();
        assert_eq!(body, note);

        assert_eq!(open_sealed(&alice, &body).unwrap(), invite);
        assert_eq!(open_sealed(&host, &body).unwrap(), invite, "the host can read its own invitation");
        assert_eq!(open_sealed(&eve, &body).unwrap_err().code, "rooms_invite_not_for_you");
    }

    #[test]
    fn payments_are_counted_per_invitation_address() {
        let wanted = vec![("a".to_string(), "gb1qalice".to_string()), ("b".to_string(), "gb1qbob".to_string())];
        let coins = [
            (Some("gb1qalice"), 300_000_000, 0),
            (Some("gb1qalice"), 200_000_000, 3),
            (Some("gb1qother"), 900_000_000, 10),
            (None, 50, 1),
        ];
        let found = payments(&wanted, coins.iter().copied());
        assert_eq!((found[0].id.as_str(), found[0].received, found[0].confirmed), ("a", 500_000_000, 200_000_000));
        assert_eq!((found[1].id.as_str(), found[1].received, found[1].confirmed), ("b", 0, 0));
    }

    /// The room window can only ask. What it asks is turned into something for the main
    /// window to show; an address or an amount never comes from the room.
    #[test]
    fn room_requests_carry_no_address_from_the_room_and_only_clean_text() {
        let server = RoomServer::parse("https://rooms.example.org").unwrap();
        let plan = policy::plan(false, policy::TorMedia::Relay, PLATFORM, &server).unwrap();
        let mut invite = an_invite(&key(1));
        let mut session = RoomSession {
            room: invite.room.clone(),
            csp: csp::room_csp(&server),
            server,
            name: "Guest".into(),
            host: false,
            password: None,
            plan,
            joined: true,
            presenter: false,
            participants: 2,
            invite: Some(invite.clone()),
            issued: Vec::new(),
            fingerprint: None,
        };
        // No address in the invitation: there is nothing to tip to, whatever the room says.
        assert_eq!(request_event(&session, RoomRequest::Tip).unwrap_err().code, "rooms_no_tip");
        invite.pay = Some(PayRequest { address: "gb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx".into(), amount: 0 });
        session.invite = Some(invite);
        let tip = request_event(&session, RoomRequest::Tip).unwrap();
        assert_eq!(tip["kind"], "tip");
        assert_eq!(tip["address"], "gb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx");
        assert_eq!(tip["name"], "Bruce");
        // The request type has no field for an address or an amount.
        let parsed: RoomRequest =
            serde_json::from_str(r#"{"kind":"tip","address":"gb1qattacker","amount":1}"#).unwrap();
        assert_eq!(request_event(&session, parsed).unwrap()["address"], "gb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx");
        assert!(serde_json::from_str::<RoomRequest>(r#"{"kind":"send","address":"gb1q"}"#).is_err());

        let pin = request_event(
            &session,
            RoomRequest::Pin {
                text: "  line one\nline\u{0007} two\u{202e}\t!  ".into(),
                from: " Al\u{0000}ice ".into(),
            },
        )
        .unwrap();
        assert_eq!(pin["text"], "line one\nline two\t!");
        assert_eq!(pin["from"], "Alice");
        let long = request_event(&session, RoomRequest::Pin { text: "x".repeat(10_000), from: String::new() }).unwrap();
        assert_eq!(long["text"].as_str().unwrap().len(), MAX_PIN_CHARS);
        let empty = RoomRequest::Pin { text: " \n ".into(), from: "A".into() };
        assert_eq!(request_event(&session, empty).unwrap_err().code, "rooms_empty_pin");
    }

    #[test]
    fn other_private_notes_and_other_content_are_not_invitations() {
        let alice = key(2);
        let other =
            sealed::Plain { content_type: "text/plain;charset=utf-8".into(), body: b"hello".to_vec(), metadata: None };
        let note = sealed::seal(&other, &sealed::Lock::Recipients(vec![alice.public()]), true).unwrap();
        assert_eq!(open_sealed(&alice, &note).unwrap_err().code, "rooms_not_invite");
        assert_eq!(
            open_sealed(&alice, b"{\"type\":\"globalboost-room-invite\"}").unwrap_err().code,
            "rooms_not_invite"
        );

        // A sealed note with the right type and content that breaks the rules is refused whole.
        let mut forged = an_invite(&key(1));
        forged.server = "https://rooms.example.org/somewhere?x=1".into();
        let plain = sealed::Plain { content_type: invite::CONTENT_TYPE.into(), body: forged.to_json(), metadata: None };
        let note = sealed::seal(&plain, &sealed::Lock::Recipients(vec![alice.public()]), true).unwrap();
        assert_eq!(open_sealed(&alice, &note).unwrap_err().code, "rooms_invite_invalid");
        assert_eq!(invite::dearmor("not an invitation").map_err(invite_error).unwrap_err().code, "rooms_not_invite");
    }
}
