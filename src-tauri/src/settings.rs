//! User settings, stored as JSON in the app's config folder. Contains no private
//! keys. The RPC password, when one is used, is kept here; prefer cookie auth or
//! an rpcauth user with limited rights (see docs/SECURITY.md).

use bsty_ai::EndpointScope;
use bsty_chain::Network;
use bsty_tor::TorMode;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
// The variant names are the saved settings format ("local_node", ...), so keep them.
#[allow(clippy::enum_variant_names)]
pub enum Backend {
    /// GlobalBoost Core running on this computer (cookie auth from its data folder).
    LocalNode,
    /// A GlobalBoost Core node elsewhere: home server, VPS or .onion.
    RemoteNode,
    /// The globalboostd bundled with the wallet, started and stopped by the app.
    BundledNode,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct NodeSettings {
    pub backend: Backend,
    pub network: Network,
    /// Data folder of a local node. Empty: the platform default.
    pub datadir: String,
    /// For remote nodes: http://host:8225 or http://xyz.onion:8225
    pub url: String,
    pub rpc_user: String,
    pub rpc_password: String,
    /// Built-in node: MiB of old blocks to keep (pruning). 0 keeps every block.
    pub prune_mib: u32,
    pub wallet: String,
}

impl Default for NodeSettings {
    fn default() -> Self {
        NodeSettings {
            // New installs start with the built-in node: nothing else to install.
            backend: Backend::BundledNode,
            network: Network::Mainnet,
            datadir: String::new(),
            url: String::new(),
            rpc_user: String::new(),
            rpc_password: String::new(),
            prune_mib: bsty_node::DEFAULT_PRUNE_MIB,
            wallet: String::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct TorSettings {
    pub mode: TorMode,
    /// External proxy, e.g. 127.0.0.1:9150 (Tor Browser) or 127.0.0.1:9050 (tor service).
    pub external_proxy: String,
}

impl Default for TorSettings {
    fn default() -> Self {
        TorSettings { mode: TorMode::Off, external_proxy: "127.0.0.1:9050".into() }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct AppearanceSettings {
    /// "dark" (default) or "light"
    pub theme: String,
    /// 1.0 = 18 px base text. Range 0.9 to 2.0.
    pub font_scale: f32,
    /// Whole-interface zoom, for very large displays or low vision. 1.0 to 1.75.
    pub ui_scale: f32,
    /// Maximum contrast (pure black/white, thicker focus rings).
    pub high_contrast: bool,
    pub reduce_motion: bool,
    /// Show advanced controls (raw PSBT, descriptors, script types) by default.
    pub advanced_mode: bool,
    /// Units for amounts: "BSTY" or "boosts".
    pub unit: String,
}

impl Default for AppearanceSettings {
    fn default() -> Self {
        AppearanceSettings {
            theme: "dark".into(),
            font_scale: 1.0,
            ui_scale: 1.0,
            high_contrast: false,
            reduce_motion: false,
            advanced_mode: false,
            unit: "BSTY".into(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct OrdinalsSettings {
    pub enabled: bool,
    pub server_url: String,
    /// Freeze UTXOs that hold inscriptions so normal sends never spend them.
    pub protect_inscriptions: bool,
    /// Refuse to broadcast inscription transactions unless the node reaches its peers
    /// only through Tor (so the network cannot link them to this computer's IP address).
    pub broadcast_tor_only: bool,
    /// Boosts sent along with each new inscription.
    pub default_postage: u64,
}

impl Default for OrdinalsSettings {
    fn default() -> Self {
        OrdinalsSettings {
            enabled: true,
            server_url: bsty_ordinals::client::DEFAULT_ORDPOOL_URL.into(),
            protect_inscriptions: true,
            broadcast_tor_only: false,
            default_postage: bsty_ordinals::transfer::DEFAULT_POSTAGE,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct AiSettings {
    pub scope: EndpointScope,
    pub default_endpoint: String,
    pub default_model: String,
    /// Off unless the user turns it on. Searches go through Tor when Tor is on.
    pub web_search: bool,
    pub searxng_url: String,
}

impl Default for AiSettings {
    fn default() -> Self {
        AiSettings {
            scope: EndpointScope::ThisComputer,
            default_endpoint: "http://localhost:11434/v1".into(),
            default_model: String::new(),
            web_search: false,
            searxng_url: String::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct MinerSettings {
    pub threads: u32,
    pub pool_url: String,
    pub pool_user: String,
    pub pool_password: String,
    pub cpu_priority: u8,
    /// Pool mining: how bsty-miner pins its threads.
    pub placement: bsty_miner::Placement,
    /// Pool mining: pin to these CPUs ("0-7"), empty for the placement order.
    pub cpu_list: String,
    /// Pool mining: 2 MB pages for the scratchpads.
    pub hugepages: bool,
    /// Seconds per step for the bench sweep.
    pub sweep_step_secs: u32,
    /// The last bench sweep recommendation the user applied.
    pub last_sweep: Option<bsty_miner::SweepResult>,
}

impl Default for MinerSettings {
    fn default() -> Self {
        let cpus = std::thread::available_parallelism().map(|n| n.get() as u32).unwrap_or(2);
        MinerSettings {
            threads: (cpus / 2).max(1),
            pool_url: String::new(),
            pool_user: String::new(),
            pool_password: "x".into(),
            cpu_priority: 0,
            placement: bsty_miner::Placement::Physical,
            cpu_list: String::new(),
            hugepages: true,
            sweep_step_secs: 15,
            last_sweep: None,
        }
    }
}

/// Video rooms. Private rooms open inside the wallet with the bundled room client
/// (`crate::rooms`); any room can also be opened in the system browser.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct BoostrSettings {
    /// Show the Meet on Boostr screen and the call buttons next to addresses.
    pub enabled: bool,
    /// Explain what is shared and ask before each room opens.
    pub confirm_before_open: bool,
    /// Open rooms inside the wallet when this system and the room server allow it.
    pub in_app: bool,
    /// The room server (signaling): `https://host`. Anyone can run one, see docs/VIDEO_ROOMS.md.
    pub server_url: String,
    /// What audio and video do while Tor is on: relays only (default) or direct.
    pub tor_media: bsty_rooms::TorMedia,
    /// Name shown to the other participants. Empty: "Guest".
    pub display_name: String,
    /// Join with the camera on.
    pub camera_on: bool,
    /// Join with the microphone on.
    pub microphone_on: bool,
}

impl Default for BoostrSettings {
    fn default() -> Self {
        BoostrSettings {
            enabled: true,
            confirm_before_open: true,
            in_app: true,
            server_url: bsty_rooms::server::DEFAULT_SERVER.into(),
            tor_media: bsty_rooms::TorMedia::Relay,
            display_name: String::new(),
            camera_on: true,
            microphone_on: true,
        }
    }
}

/// Privacy choices that apply to every transaction.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct PrivacySettings {
    /// Refuse to broadcast any transaction unless the node reaches peers only through Tor.
    pub broadcast_tor_only: bool,
    /// Use PayJoin (BIP78) when a payment request offers it (`pj=`).
    pub payjoin: bool,
    /// If PayJoin fails, send the ordinary transaction instead (the receiver may broadcast
    /// it anyway, so this is the expected behaviour).
    pub payjoin_fallback: bool,
}

impl Default for PrivacySettings {
    fn default() -> Self {
        PrivacySettings { broadcast_tor_only: false, payjoin: true, payjoin_fallback: true }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct Settings {
    pub version: u32,
    pub first_run_done: bool,
    pub node: NodeSettings,
    pub tor: TorSettings,
    pub appearance: AppearanceSettings,
    pub ordinals: OrdinalsSettings,
    pub ai: AiSettings,
    pub miner: MinerSettings,
    pub boostr: BoostrSettings,
    pub privacy: PrivacySettings,
}

impl Settings {
    pub fn load(path: &Path) -> Settings {
        match std::fs::read_to_string(path) {
            Ok(s) => serde_json::from_str(&s).unwrap_or_else(|e| {
                tracing::warn!("settings file unreadable ({e}); using defaults and keeping a copy");
                let _ = std::fs::copy(path, path.with_extension("json.bad"));
                Settings::default()
            }),
            Err(_) => Settings::default(),
        }
    }

    /// Write atomically (temp file + rename) so a crash never leaves a half-written file.
    pub fn save(&self, path: &Path) -> std::io::Result<()> {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let tmp = path.with_extension("json.tmp");
        std::fs::write(&tmp, serde_json::to_vec_pretty(self)?)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600))?;
        }
        std::fs::rename(tmp, path)
    }

    pub fn clamp(mut self) -> Settings {
        let a = &mut self.appearance;
        a.font_scale = a.font_scale.clamp(0.9, 2.0);
        a.ui_scale = a.ui_scale.clamp(1.0, 1.75);
        if a.theme != "light" {
            a.theme = "dark".into();
        }
        // "sats" was the name before the smallest unit became a boost; keep that choice.
        if a.unit == "sats" {
            a.unit = "boosts".into();
        }
        if a.unit != "boosts" {
            a.unit = "BSTY".into();
        }
        self.miner.cpu_priority = self.miner.cpu_priority.min(5);
        self.miner.sweep_step_secs = self.miner.sweep_step_secs.clamp(2, 60);
        let list_ok = {
            let l = self.miner.cpu_list.trim();
            l.is_empty() || l.chars().all(|c| c.is_ascii_digit() || c == ',' || c == '-' || c == ' ')
        };
        if !list_ok {
            self.miner.cpu_list.clear();
        }
        self.ordinals.default_postage =
            self.ordinals.default_postage.clamp(bsty_ordinals::transfer::DUST_LIMIT, 1_000_000);
        if self.node.prune_mib > 0 {
            self.node.prune_mib = self.node.prune_mib.max(bsty_node::MIN_PRUNE_MIB);
        }
        // The room server is kept as its origin; anything that is not an acceptable server
        // address goes back to the default instead of being used half-understood.
        self.boostr.server_url = match bsty_rooms::RoomServer::parse(&self.boostr.server_url) {
            Ok(server) => server.origin(),
            Err(_) => bsty_rooms::server::DEFAULT_SERVER.into(),
        };
        self.boostr.display_name = match self.boostr.display_name.trim() {
            "" => String::new(),
            name => bsty_rooms::launch::clean_display_name(name),
        };
        self
    }

    /// Data folder of the local node (explicit or platform default).
    pub fn node_datadir(&self, home: Option<PathBuf>) -> Option<PathBuf> {
        if !self.node.datadir.trim().is_empty() {
            return Some(PathBuf::from(self.node.datadir.trim()));
        }
        let home = home?;
        Some(if cfg!(target_os = "windows") {
            std::env::var_os("APPDATA").map(PathBuf::from).unwrap_or(home.join("AppData/Roaming")).join("GlobalBoost")
        } else if cfg!(target_os = "macos") {
            home.join("Library/Application Support/GlobalBoost")
        } else {
            home.join(".globalboost")
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defaults_are_dark_large_and_private() {
        let s = Settings::default();
        assert_eq!(s.appearance.theme, "dark");
        assert_eq!(s.appearance.font_scale, 1.0);
        assert!(!s.ai.web_search);
        assert_eq!(s.ai.scope, EndpointScope::ThisComputer);
        assert!(s.ordinals.protect_inscriptions);
    }

    #[test]
    fn tolerant_of_missing_fields_and_clamps() {
        let s: Settings = serde_json::from_str(r#"{"appearance":{"font_scale":9,"theme":"neon"}}"#).unwrap();
        let s = s.clamp();
        assert_eq!(s.appearance.font_scale, 2.0);
        assert_eq!(s.appearance.theme, "dark");
        assert_eq!(s.node.network, Network::Mainnet);
    }

    #[test]
    fn a_saved_sats_unit_becomes_boosts() {
        let s: Settings = serde_json::from_str(r#"{"appearance":{"unit":"sats"}}"#).unwrap();
        assert_eq!(s.clamp().appearance.unit, "boosts");
        let s: Settings = serde_json::from_str(r#"{"appearance":{"unit":"boosts"}}"#).unwrap();
        assert_eq!(s.clamp().appearance.unit, "boosts");
    }

    #[test]
    fn video_rooms_default_to_private_choices_and_a_valid_server() {
        let s = Settings::default();
        assert!(s.boostr.in_app);
        assert_eq!(s.boostr.server_url, "https://boostr.globalboost.ai");
        assert_eq!(
            s.boostr.tor_media,
            bsty_rooms::TorMedia::Relay,
            "with Tor on, relays only unless the user chooses otherwise"
        );
        // Settings saved before in-app rooms existed keep working.
        let old: Settings = serde_json::from_str(r#"{"boostr":{"enabled":true,"confirm_before_open":false}}"#).unwrap();
        let old = old.clamp();
        assert!(old.boostr.in_app && !old.boostr.confirm_before_open);
        assert_eq!(old.boostr.server_url, "https://boostr.globalboost.ai");
        // A server address is normalized; a bad one never survives.
        let s: Settings = serde_json::from_str(
            r#"{"boostr":{"server_url":" Rooms.Example.org/ ","display_name":"  Bruce\u0007  P.  "}}"#,
        )
        .unwrap();
        let s = s.clamp();
        assert_eq!(s.boostr.server_url, "https://rooms.example.org");
        assert_eq!(s.boostr.display_name, "Bruce P.");
        for bad in
            ["http://rooms.example.org", "https://user:pw@x.org", "javascript:alert(1)", "https://x.org/join/y", ""]
        {
            let s: Settings = serde_json::from_value(serde_json::json!({ "boostr": { "server_url": bad } })).unwrap();
            assert_eq!(s.clamp().boostr.server_url, "https://boostr.globalboost.ai", "{bad}");
        }
    }

    #[test]
    fn save_and_load() {
        let p = std::env::temp_dir().join(format!("gbw-settings-{}.json", std::process::id()));
        let mut s = Settings::default();
        s.appearance.theme = "light".into();
        s.save(&p).unwrap();
        assert_eq!(Settings::load(&p).appearance.theme, "light");
        let _ = std::fs::remove_file(p);
    }
}
