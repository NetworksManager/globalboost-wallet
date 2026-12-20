//! Video rooms in the system browser. A room is `<room server>/join/<room>`, by default
//! https://boostr.globalboost.ai/join/<room>. This is the way to meet that needs nothing from the
//! system's web view, and the fallback wherever a room cannot open inside the wallet
//! (`crate::rooms`). Camera and microphone permissions then stay with the browser.
//!
//! The UI turns what people type into a clean room name (src/lib/boostr.ts). This side
//! accepts only names that are already clean and builds the link itself from the room
//! server in Settings (validated by `bsty_rooms::RoomServer`), so this command can never
//! open anything other than a room on that server.

use crate::error::{AppError, AppResult};
use crate::state::AppState;
use tauri::State;

pub const JOIN_BASE: &str = "https://boostr.globalboost.ai/join/";
pub const MAX_ROOM_LEN: usize = 80;

/// The room link for a clean room name: 1 to 80 of A-Z, a-z, 0-9, `-` and `_`.
/// Every BSTY address already fits.
pub fn room_url(room: &str) -> AppResult<String> {
    let clean = !room.is_empty()
        && room.len() <= MAX_ROOM_LEN
        && room.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
    if !clean {
        return Err(AppError::new(
            "bad_room",
            "Room names can use letters A to Z, numbers, dashes and underscores, up to 80 characters.",
        ));
    }
    Ok(format!("{JOIN_BASE}{room}"))
}

/// The room link on the room server from Settings. The server address is validated again
/// here (https, or http only for this computer or .onion; no path, no credentials).
pub fn room_url_on(server: &str, room: &str) -> AppResult<String> {
    room_url(room)?; // the same rule and message for names
    let server = bsty_rooms::RoomServer::parse(server).map_err(|e| AppError::new("rooms_bad_server", e.to_string()))?;
    server.join_url(room).ok_or_else(|| AppError::new("bad_room", "That room name cannot be used."))
}

/// Open a Boostr room in the default browser. Works with the wallet locked or closed:
/// only the room name leaves the app, and it goes to the browser, not to the node.
#[tauri::command]
pub fn open_boostr_room(state: State<'_, AppState>, room: String) -> AppResult<String> {
    let settings = state.settings();
    if !settings.boostr.enabled {
        return Err(AppError::new("boostr_off", "Video rooms are turned off. Turn them on in Settings > Video rooms."));
    }
    let url = room_url_on(&settings.boostr.server_url, &room)?;
    open::that_detached(&url).map_err(|e| {
        AppError::new("open_failed", format!("Could not open your web browser ({e}). Copy the room link instead."))
    })?;
    // The room name is not logged: it can be an address.
    tracing::info!("opened a Boostr room in the browser");
    Ok(url)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(serde::Deserialize)]
    struct Vectors {
        vectors: Vec<Vector>,
    }
    #[derive(serde::Deserialize)]
    struct Vector {
        input: String,
        room: Option<String>,
    }

    /// The same vectors the UI tests use: whatever the UI produces, the backend accepts,
    /// and raw input with characters that are not URL-safe is refused. (The UI also
    /// trims leading and trailing dashes; such names are still safe, so both accept them.)
    #[test]
    fn accepts_what_the_ui_produces_and_nothing_raw() {
        let v: Vectors = serde_json::from_str(include_str!("../../../src/lib/boostr-vectors.json")).unwrap();
        assert!(v.vectors.len() > 20);
        let safe = |s: &str| s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
        for t in v.vectors {
            if let Some(room) = &t.room {
                assert_eq!(room_url(room).unwrap(), format!("{JOIN_BASE}{room}"), "{room}");
                if !safe(&t.input) {
                    assert!(room_url(&t.input).is_err(), "raw input should be refused: {:?}", t.input);
                }
            } else {
                assert!(room_url(&t.input).is_err(), "{:?}", t.input);
            }
        }
    }

    #[test]
    fn the_default_link_is_on_the_default_room_server() {
        assert_eq!(JOIN_BASE, format!("{}/join/", bsty_rooms::server::DEFAULT_SERVER));
    }

    #[test]
    fn links_use_the_room_server_from_settings_and_nothing_else() {
        assert_eq!(room_url_on("https://boostr.live", "Team-Sync").unwrap(), "https://boostr.live/join/Team-Sync");
        assert_eq!(
            room_url_on("https://rooms.example.org:8443/", "a").unwrap(),
            "https://rooms.example.org:8443/join/a"
        );
        assert_eq!(room_url_on("http://localhost:3000", "a").unwrap(), "http://localhost:3000/join/a");
        for bad_server in [
            "http://rooms.example.org",
            "https://user:pw@rooms.example.org",
            "https://rooms.example.org/x",
            "javascript:alert(1)",
            "file:///etc/passwd",
            "",
        ] {
            assert_eq!(room_url_on(bad_server, "a").unwrap_err().code, "rooms_bad_server", "{bad_server}");
        }
        for bad_room in ["a/b", "../x", "a?b", "a#b", ""] {
            assert_eq!(room_url_on("https://boostr.live", bad_room).unwrap_err().code, "bad_room", "{bad_room}");
        }
    }

    #[test]
    fn address_rooms_keep_the_address_exactly() {
        for a in [
            "YEttXw73ax47DKexuaa5CB4vSoPWYAcHZB",
            "gb1qw508d6qejxtdg4y5r3zarvary0c5xw7k2j3wsu",
            "gb1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqjyrlsq",
        ] {
            assert_eq!(room_url(a).unwrap(), format!("{JOIN_BASE}{a}"));
        }
    }

    #[test]
    fn refuses_anything_that_could_change_the_link() {
        for bad in [
            "",
            "a/b",
            "a.b",
            "..",
            "a?b=c",
            "a#b",
            "a%2Fb",
            "a b",
            "a\nb",
            "é",
            "@evil.example",
            "a\\b",
            &"a".repeat(81),
        ] {
            assert!(room_url(bad).is_err(), "{bad:?}");
        }
        assert!(room_url(&"a".repeat(80)).is_ok());
    }
}
