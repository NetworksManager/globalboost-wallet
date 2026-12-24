//! Inscription content as bytes, for what the UI cannot load straight from
//! `ordcontent://`: text shown as text, PDF pages, audio and video, and saving a copy.
//! It reads the same three local sources and the same Ordpool paths as the protocol.

use crate::commands::ordinals::ord_client;
use crate::error::{AppError, AppResult};
use crate::state::AppState;
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use serde::Serialize;
use tauri::State;

#[derive(Serialize)]
pub struct ContentBytes {
    pub content_type: String,
    pub body_base64: String,
    pub size: usize,
}

/// Saving to a file allows more than previewing does.
const MAX_SAVE_BYTES: usize = 64 * 1024 * 1024;

/// `path` is `/content/<id>`, `/draft/<draft>/<n>` or `/unsealed/<token>`.
async fn load(state: &AppState, path: &str, max_bytes: usize) -> AppResult<(String, Vec<u8>)> {
    let missing = || AppError::new("not_found", "That content is not available any more.");
    if path.starts_with("/draft/") || path.starts_with("/unsealed/") {
        return crate::protocol::local(state, path).ok_or_else(missing);
    }
    if !path.starts_with("/content/") || !bsty_ordinals::client::is_allowed_content_path(path) || path.contains('?') {
        return Err(AppError::new("not_allowed", "That is not an inscription content path."));
    }
    let fetched = match ord_client(state) {
        Ok(c) => c.proxy_path_capped(path, max_bytes).await.map_err(AppError::from),
        Err(e) => Err(e),
    };
    match fetched {
        Ok(c) if c.truncated => Err(AppError::new(
            "too_large",
            format!("This content is larger than the wallet loads here ({} MB).", max_bytes / 1024 / 1024),
        )),
        Ok(c) => Ok((c.content_type, c.bytes)),
        // Inscriptions this wallet made that the server has not indexed yet.
        Err(e) => crate::protocol::local(state, path).ok_or(e),
    }
}

#[tauri::command]
pub async fn ord_content(state: State<'_, AppState>, path: String) -> AppResult<ContentBytes> {
    let (content_type, body) = load(&state, &path, bsty_ordinals::client::MAX_CONTENT_BYTES).await?;
    Ok(ContentBytes { content_type, size: body.len(), body_base64: B64.encode(body) })
}

/// Save a copy where the user chose in the save dialog.
#[tauri::command]
pub async fn ord_save_content(state: State<'_, AppState>, path: String, destination: String) -> AppResult<()> {
    let (_, body) = load(&state, &path, MAX_SAVE_BYTES).await?;
    std::fs::write(destination, body)?;
    Ok(())
}
