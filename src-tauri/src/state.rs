use crate::error::{AppError, AppResult};
use crate::labels::LabelStore;
use crate::settings::Settings;
use bsty_chain::Network;
use bsty_miner::{BenchSweep, PoolMiner};
use bsty_ordinals::InscriptionCard;
use bsty_rpc::RpcClient;
use bsty_tor::{TorMode, TorState, TorStatus};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex, RwLock};

pub struct Paths {
    pub settings_file: PathBuf,
    pub labels_dir: PathBuf,
    /// Arti state and cache. Only read when the embedded Tor client is compiled in.
    #[cfg_attr(not(feature = "tor-embedded"), allow(dead_code))]
    pub tor_dir: PathBuf,
    pub node_datadir: PathBuf,
    pub log_dir: PathBuf,
    /// Records of inscriptions this wallet created (no keys inside).
    pub inscriptions_dir: PathBuf,
    /// Folder holding bundled sidecar binaries (bsty-miner, globalboostd).
    pub bin_dir: PathBuf,
    pub home: Option<PathBuf>,
}

pub enum TorRuntime {
    Off,
    #[cfg(feature = "tor-embedded")]
    Builtin(bsty_tor::embedded::EmbeddedTor),
    External {
        proxy_url: String,
        ok: bool,
        error: Option<String>,
    },
}

impl TorRuntime {
    pub fn status(&self) -> TorStatus {
        match self {
            TorRuntime::Off => TorStatus::default(),
            #[cfg(feature = "tor-embedded")]
            TorRuntime::Builtin(t) => t.status(),
            TorRuntime::External { proxy_url, ok, error } => TorStatus {
                mode: TorMode::External,
                state: if *ok {
                    TorState::Ready
                } else {
                    TorState::Error { message: error.clone().unwrap_or_else(|| "Tor proxy not reachable".into()) }
                },
                proxy_url: ok.then(|| proxy_url.clone()),
            },
        }
    }
}

pub struct AppState {
    pub paths: Paths,
    pub settings: RwLock<Settings>,
    pub rpc: RwLock<Option<RpcClient>>,
    pub network: RwLock<Network>,
    pub wallet: RwLock<Option<String>>,
    pub labels: Mutex<LabelStore>,
    pub tor: tokio::sync::Mutex<TorRuntime>,
    pub tor_status: RwLock<TorStatus>,
    pub pool_miner: Arc<PoolMiner>,
    /// `bsty-miner --bench-sweep` runs (CPU tuning).
    pub bench_sweep: Arc<BenchSweep>,
    /// PayJoin endpoints of prepared payments, by transaction id. Memory only.
    pub payjoin: Mutex<HashMap<String, crate::payjoin::Target>>,
    /// The GlobalBoost Core node bundled with the wallet (globalboostd).
    pub node_manager: bsty_node::ManagedNode,
    /// Rebuild the built-in node's database on its next start (back to keeping all blocks, or repair).
    pub node_reindex_next: AtomicBool,
    pub ai_jobs: Mutex<HashMap<String, Arc<AtomicBool>>>,
    /// Inscriptions found on the open wallet's outputs (Ordpool plus the wallet's own scan).
    pub wallet_inscriptions: RwLock<Vec<InscriptionCard>>,
    /// Unsigned inscription drafts with their session keys. Memory only.
    pub inscribe_drafts: Mutex<HashMap<String, crate::inscriptions::Draft>>,
    /// Scheduled broadcasts running in this process.
    pub inscribe_jobs: Mutex<std::collections::HashSet<String>>,
    /// Serializes read-modify-write of the records file.
    pub records_lock: Mutex<()>,
    /// Opened private notes (token -> content type, plain bytes). Memory only.
    pub unsealed: Mutex<HashMap<String, (String, Vec<u8>)>>,
    /// New inscriptions found in the transactions that created wallet coins, by txid.
    pub genesis_cache: Mutex<crate::inscriptions::GenesisCache>,
    /// The video room open in the room window, if any. Memory only.
    pub room: Mutex<Option<crate::rooms::RoomSession>>,
    /// The room window found that this system's web view has no WebRTC: rooms open in the
    /// browser from then on (until the app restarts).
    pub room_no_webrtc: AtomicBool,
    /// Room invitations opened on this computer, by their public name. Memory only.
    pub room_invites: Mutex<HashMap<String, bsty_rooms::Invite>>,
    /// When the room window last asked the wallet to show something (one request at a time).
    pub room_request_at: Mutex<Option<std::time::Instant>>,
}

impl AppState {
    pub fn settings(&self) -> Settings {
        self.settings.read().unwrap().clone()
    }

    pub fn network(&self) -> Network {
        *self.network.read().unwrap()
    }

    pub fn node(&self) -> AppResult<RpcClient> {
        self.rpc.read().unwrap().clone().ok_or_else(AppError::not_connected)
    }

    pub fn wallet_rpc(&self) -> AppResult<RpcClient> {
        let node = self.node()?;
        let name = self.wallet.read().unwrap().clone().ok_or_else(AppError::no_wallet)?;
        Ok(node.for_wallet(&name))
    }

    pub fn wallet_name(&self) -> Option<String> {
        self.wallet.read().unwrap().clone()
    }

    /// The SOCKS proxy every outgoing connection must use, if Tor is on and ready.
    /// When Tor is on but not ready, returns an error so nothing leaks around it.
    pub fn proxy(&self) -> AppResult<Option<String>> {
        let s = self.tor_status.read().unwrap().clone();
        match s.mode {
            TorMode::Off => Ok(None),
            _ if s.is_ready() => Ok(s.proxy_url),
            _ => Err(AppError::new(
                "tor_not_ready",
                "Tor is turned on but not connected yet. The wallet waits for Tor rather than connecting without it.",
            )),
        }
    }

    pub fn labels_path(&self, wallet: &str) -> PathBuf {
        let safe: String =
            wallet.chars().map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' }).collect();
        let safe = if safe.is_empty() { "default".to_string() } else { safe };
        self.paths.labels_dir.join(format!("{}-{safe}.jsonl", self.network()))
    }

    pub fn sidecar(&self, name: &str) -> PathBuf {
        let exe = if cfg!(windows) { format!("{name}.exe") } else { name.to_string() };
        self.paths.bin_dir.join(exe)
    }
}
