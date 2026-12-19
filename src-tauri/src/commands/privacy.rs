//! Broadcast privacy: whether the node announces transactions only through Tor.
//!
//! The node relays privately when every clearnet network it can reach goes through a
//! proxy (the wallet's Tor for the built-in node, or `-proxy` on your own node). Then
//! peers cannot link a transaction to this computer's IP address. "Only broadcast over
//! Tor" (Settings > Privacy, per transaction in the editor, and Settings > Ordinals for
//! inscriptions) refuses to broadcast otherwise.

use crate::error::AppResult;
use crate::state::AppState;
use serde::Serialize;
use tauri::State;

#[derive(Serialize, Clone, Debug)]
pub struct BroadcastPrivacy {
    pub tor_on: bool,
    /// The node only reaches peers through a proxy (Tor). `None` when it could not be checked.
    pub node_relays_privately: Option<bool>,
    /// "Only broadcast over Tor" applies to this broadcast.
    pub tor_only: bool,
    pub can_broadcast: bool,
    pub message: String,
}

/// The message and verdict for a node state; `what` names the transactions ("this
/// transaction", "these inscription transactions").
pub fn verdict(tor_on: bool, node_private: Option<bool>, tor_only: bool, what: &str) -> BroadcastPrivacy {
    let can = !tor_only || node_private == Some(true);
    let message = match (node_private, tor_only) {
        (Some(true), _) => format!(
            "Your node reaches its peers only through Tor, so the network does not see your IP address when it announces {what}."
        ),
        (Some(false), true) => "Your node connects to peers directly. \"Only broadcast over Tor\" is on, so broadcasting is blocked until the node uses Tor (turn on Tor and use the built-in node, or set -proxy for your own node).".into(),
        (Some(false), false) => format!(
            "Your node connects to peers directly, so peers can link {what} to your IP address. Turn on Tor with the built-in node to hide it."
        ),
        (None, true) => "Could not check how your node connects to peers, so \"Only broadcast over Tor\" blocks broadcasting for now.".into(),
        (None, false) => "Could not check how your node connects to peers.".into(),
    };
    BroadcastPrivacy { tor_on, node_relays_privately: node_private, tor_only, can_broadcast: can, message }
}

pub async fn privacy_check(state: &AppState, tor_only: bool, what: &str) -> BroadcastPrivacy {
    let tor_on = state.settings().tor.mode != bsty_tor::TorMode::Off;
    let node_private = match state.node() {
        Ok(n) => n.get_network_info().await.ok().map(|i| i.peers_only_via_proxy()),
        Err(_) => None,
    };
    verdict(tor_on, node_private, tor_only, what)
}

/// For the editor: how a broadcast would leave this computer. `tor_only` is this
/// transaction's choice; Settings > Privacy turns it on for every transaction.
#[tauri::command]
pub async fn broadcast_privacy(state: State<'_, AppState>, tor_only: Option<bool>) -> AppResult<BroadcastPrivacy> {
    let always = state.settings().privacy.broadcast_tor_only;
    Ok(privacy_check(&state, always || tor_only.unwrap_or(false), "this transaction").await)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blocks_only_when_asked_and_not_private() {
        assert!(verdict(true, Some(true), true, "x").can_broadcast);
        assert!(!verdict(false, Some(false), true, "x").can_broadcast);
        assert!(verdict(false, Some(false), false, "x").can_broadcast);
        assert!(!verdict(true, None, true, "x").can_broadcast, "unknown counts as not private");
        assert!(verdict(true, Some(true), false, "this transaction").message.contains("announces this transaction"));
    }
}
