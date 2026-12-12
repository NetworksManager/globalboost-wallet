//! Mining from the wallet. Both miners are included with the wallet:
//! * solo: the node's built-in yescrypt miner (GlobalBoost Core 25.1+), which uses the
//!   same optimized proof-of-work code as bsty-miner and pays whole blocks to an address;
//! * pool: bsty-miner, the stratum client, for steadier payouts from a pool.
//!
//! bsty-miner also tunes itself for this CPU: the bench sweep measures thread placements
//! (cores, SMT siblings, L3 domains) and recommends a thread count and CPU list, and
//! `--setup-hugepages` explains (or, with administrator rights, applies) huge pages.

use crate::error::{AppError, AppResult};
use crate::settings::Backend;
use crate::state::AppState;
use bsty_miner::{HugePageSetup, Placement, PoolConfig, PoolSnapshot, SweepOptions, SweepSnapshot};
use bsty_rpc::types::InternalMiner;
use serde::{Deserialize, Serialize};
use tauri::State;

#[derive(Serialize)]
pub struct MinerStatus {
    pub cpus: usize,
    pub solo_supported: bool,
    pub solo: Option<InternalMiner>,
    /// The solo miner's state in plain words ("Mining", "Waiting for the node to finish syncing").
    pub solo_state_text: String,
    pub network_hashrate: Option<f64>,
    pub difficulty: Option<f64>,
    pub height: Option<u64>,
    /// New coins in the next block (before fees), in BSTY.
    pub block_reward: Option<f64>,
    /// Average seconds to find a block solo at the current hashrate.
    pub expected_block_secs: Option<f64>,
    /// Average BSTY per day at the current hashrate (solo: the long-run average).
    pub solo_bsty_per_day: Option<f64>,
    /// Same for pool mining, before the pool's fee.
    pub pool_bsty_per_day: Option<f64>,
    pub node_syncing: bool,
    /// The node's log lines about the built-in miner (blocks found, starts, stops).
    pub solo_log: Vec<String>,
    pub pool: PoolSnapshot,
    pub pool_binary_found: bool,
    /// A bench sweep is measuring (mining is unavailable meanwhile).
    pub sweep_running: bool,
}

/// Average coins per day for `hashrate` against the whole network.
pub fn bsty_per_day(hashrate: f64, network_hashrate: f64, block_reward: f64, blocks_per_day: f64) -> Option<f64> {
    if hashrate <= 0.0 || network_hashrate <= 0.0 {
        return None;
    }
    let share = (hashrate / network_hashrate).min(1.0);
    Some(share * blocks_per_day * block_reward)
}

pub fn solo_state_text(im: Option<&InternalMiner>) -> String {
    let Some(im) = im else { return "Stopped".into() };
    let s = im.state.as_str();
    if let Some(err) = s.strip_prefix("error: ") {
        return format!("Stopped because of an error: {err}");
    }
    match s {
        "mining" => "Mining".into(),
        "starting" => "Starting".into(),
        "stopped" | "" => "Stopped".into(),
        "waiting for peers" => "Waiting for the node to connect to the network".into(),
        "waiting for chain sync" => "Waiting for the node to finish syncing".into(),
        other => {
            let mut c = other.chars();
            c.next().map(|f| f.to_uppercase().collect::<String>() + c.as_str()).unwrap_or_default()
        }
    }
}

/// The log of the node the wallet uses, when it is on this computer.
fn node_log_path(state: &AppState) -> Option<std::path::PathBuf> {
    let s = state.settings();
    let sub = s.node.network.params().data_subdir;
    let dir = match s.node.backend {
        Backend::BundledNode => Some(state.paths.node_datadir.clone()),
        Backend::LocalNode => s.node_datadir(state.paths.home.clone()),
        Backend::RemoteNode => None,
    }?;
    Some(if sub.is_empty() { dir.join("debug.log") } else { dir.join(sub).join("debug.log") })
}

#[tauri::command]
pub async fn miner_status(state: State<'_, AppState>) -> AppResult<MinerStatus> {
    let pool = state.pool_miner.poll().await;
    let params = state.network().params();
    let mut st = MinerStatus {
        cpus: std::thread::available_parallelism().map(|n| n.get()).unwrap_or(1),
        solo_supported: false,
        solo: None,
        solo_state_text: "Stopped".into(),
        network_hashrate: None,
        difficulty: None,
        height: None,
        block_reward: None,
        expected_block_secs: None,
        solo_bsty_per_day: None,
        pool_bsty_per_day: None,
        node_syncing: false,
        solo_log: Vec::new(),
        pool,
        pool_binary_found: state.sidecar("bsty-miner").exists(),
        sweep_running: state.bench_sweep.running(),
    };
    if let Ok(node) = state.node() {
        if let Ok(info) = node.get_mining_info().await {
            st.solo_supported = info.internalminer.is_some();
            st.network_hashrate = Some(info.networkhashps);
            st.difficulty = Some(info.difficulty);
            st.height = Some(info.blocks);
            let reward = params.block_subsidy(info.blocks + 1).to_boost() as f64 / 100_000_000.0;
            st.block_reward = Some(reward);
            if let Some(im) = &info.internalminer {
                if im.hashespersec > 0.0 && info.networkhashps > 0.0 {
                    st.expected_block_secs =
                        Some(params.target_spacing_secs as f64 * info.networkhashps / im.hashespersec);
                }
                if im.generate {
                    st.solo_bsty_per_day =
                        bsty_per_day(im.hashespersec, info.networkhashps, reward, params.blocks_per_day());
                }
            }
            if st.pool.running {
                st.pool_bsty_per_day =
                    bsty_per_day(st.pool.stats.hashrate, info.networkhashps, reward, params.blocks_per_day());
            }
            st.solo_state_text = solo_state_text(info.internalminer.as_ref());
            st.solo = info.internalminer;
        }
        if let Ok(bc) = node.get_blockchain_info().await {
            st.node_syncing = bc.initialblockdownload;
        }
    }
    if let Some(log) = node_log_path(&state) {
        st.solo_log = bsty_node::read_log_tail(&log, 4000)
            .into_iter()
            .filter(|l| l.contains("InternalMiner:"))
            .map(|l| l.replace("InternalMiner: ", ""))
            .collect::<Vec<_>>();
        let n = st.solo_log.len();
        st.solo_log.drain(..n.saturating_sub(30));
    }
    Ok(st)
}

/// Start solo mining. Without an address, a new one labelled "Mining" is created. This
/// works while the wallet is locked: making an address needs no private key.
#[tauri::command]
pub async fn solo_start(state: State<'_, AppState>, threads: i32, address: Option<String>) -> AppResult<String> {
    let node = state.node()?;
    if state.bench_sweep.running() {
        return Err(sweep_busy());
    }
    let cpus = std::thread::available_parallelism().map(|n| n.get() as i32).unwrap_or(1);
    if threads < 1 || threads > cpus {
        return Err(AppError::new("threads", format!("Choose between 1 and {cpus} threads.")));
    }
    let address = match address.filter(|a| !a.trim().is_empty()) {
        Some(a) => {
            let a = a.trim().to_string();
            bsty_chain::Address::parse(&a, state.network())?;
            a
        }
        None => {
            state
                .wallet_rpc()
                .map_err(|_| {
                    AppError::new(
                        "no_wallet",
                        "Open a wallet to mine to a new address in it, or enter the address to mine to.",
                    )
                })?
                .get_new_address("Mining", "bech32")
                .await?
        }
    };
    node.set_generate(true, threads, Some(&address)).await?;
    let mut s = state.settings.write().unwrap();
    s.miner.threads = threads as u32;
    let _ = s.save(&state.paths.settings_file);
    Ok(address)
}

#[tauri::command]
pub async fn solo_stop(state: State<'_, AppState>) -> AppResult<()> {
    state.node()?.set_generate(false, 0, None).await?;
    Ok(())
}

#[tauri::command]
pub async fn pool_start(state: State<'_, AppState>, config: PoolConfig) -> AppResult<PoolSnapshot> {
    config.validate()?;
    if !state.sidecar("bsty-miner").exists() {
        return Err(AppError::new(
            "no_miner_binary",
            "This copy of the wallet does not include bsty-miner. Install the wallet from the official release, which includes it.",
        ));
    }
    if state.bench_sweep.running() {
        return Err(sweep_busy());
    }
    state.pool_miner.start(&config).await?;
    {
        let mut s = state.settings.write().unwrap();
        s.miner.pool_url = config.url.clone();
        s.miner.pool_user = config.user.clone();
        s.miner.pool_password = config.password.clone();
        s.miner.threads = config.threads;
        s.miner.cpu_priority = config.cpu_priority;
        s.miner.placement = config.placement;
        s.miner.cpu_list = config.cpu_list.clone().unwrap_or_default();
        s.miner.hugepages = config.hugepages;
        let _ = s.save(&state.paths.settings_file);
    }
    Ok(state.pool_miner.snapshot())
}

#[tauri::command]
pub async fn pool_stop(state: State<'_, AppState>) -> AppResult<PoolSnapshot> {
    state.pool_miner.stop().await;
    Ok(state.pool_miner.snapshot())
}

fn sweep_busy() -> AppError {
    AppError::new("sweep_running", "A bench sweep is measuring. Wait for it to finish, or stop it, then start mining.")
}

fn no_miner() -> AppError {
    AppError::new(
        "no_miner_binary",
        "This copy of the wallet does not include bsty-miner. Install the wallet from the official release, which includes it.",
    )
}

/// Measure thread placements with `bsty-miner --bench-sweep`. Takes a few minutes and every
/// CPU, so mining must be stopped. Progress arrives as `miner-sweep` events.
#[tauri::command]
pub async fn miner_sweep_start(state: State<'_, AppState>, options: SweepOptions) -> AppResult<SweepSnapshot> {
    if !state.sidecar("bsty-miner").exists() {
        return Err(no_miner());
    }
    if state.pool_miner.poll().await.running {
        return Err(AppError::new(
            "mining",
            "Stop pool mining first: the bench sweep needs every CPU to measure fairly.",
        ));
    }
    if let Ok(node) = state.node() {
        if let Ok(info) = node.get_mining_info().await {
            if info.internalminer.is_some_and(|m| m.generate) {
                return Err(AppError::new(
                    "mining",
                    "Stop solo mining first: the bench sweep needs every CPU to measure fairly.",
                ));
            }
        }
    }
    {
        let mut s = state.settings.write().unwrap();
        s.miner.sweep_step_secs = options.step_secs;
        let _ = s.save(&state.paths.settings_file);
    }
    state.bench_sweep.start(&options).await?;
    Ok(state.bench_sweep.snapshot())
}

#[tauri::command]
pub async fn miner_sweep_status(state: State<'_, AppState>) -> AppResult<SweepSnapshot> {
    Ok(state.bench_sweep.snapshot())
}

#[tauri::command]
pub async fn miner_sweep_cancel(state: State<'_, AppState>) -> AppResult<SweepSnapshot> {
    state.bench_sweep.cancel().await;
    Ok(state.bench_sweep.snapshot())
}

/// The miner's tuning settings, as the Miner page edits them.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MinerTuning {
    pub threads: u32,
    pub placement: Placement,
    pub cpu_list: String,
    pub hugepages: bool,
}

fn tuning_of(s: &crate::settings::MinerSettings) -> MinerTuning {
    MinerTuning { threads: s.threads, placement: s.placement, cpu_list: s.cpu_list.clone(), hugepages: s.hugepages }
}

/// Use the last bench sweep's recommendation: its thread count, CPU list (or no pinning
/// when the OS measured faster) and huge page choice. Returns the saved tuning.
#[tauri::command]
pub async fn miner_use_sweep(state: State<'_, AppState>) -> AppResult<MinerTuning> {
    let r = state.bench_sweep.snapshot().result.ok_or_else(|| {
        AppError::new("no_sweep", "Run a bench sweep first. Its recommendation appears when it finishes.")
    })?;
    let mut s = state.settings.write().unwrap();
    s.miner.threads = r.threads.max(1);
    s.miner.cpu_list = r.cpu_list.clone().unwrap_or_default();
    if r.not_pinned {
        s.miner.placement = Placement::Os;
    } else if r.cpu_list.is_none() {
        s.miner.placement = Placement::Physical;
    }
    s.miner.hugepages = !r.no_hugepages;
    s.miner.last_sweep = Some(r);
    s.save(&state.paths.settings_file)?;
    Ok(tuning_of(&s.miner))
}

/// Save the tuning controls without starting the miner.
#[tauri::command]
pub async fn miner_tuning_save(state: State<'_, AppState>, tuning: MinerTuning) -> AppResult<MinerTuning> {
    let cpus = std::thread::available_parallelism().map(|n| n.get() as u32).unwrap_or(1);
    if tuning.threads == 0 || tuning.threads > cpus {
        return Err(AppError::new("threads", format!("Choose between 1 and {cpus} threads.")));
    }
    // Same checks as starting the pool miner with these settings.
    PoolConfig {
        url: "stratum+tcp://check.invalid:3333".into(),
        user: "check".into(),
        password: "x".into(),
        threads: tuning.threads,
        cpu_priority: 0,
        tls_verify: true,
        placement: tuning.placement,
        cpu_list: Some(tuning.cpu_list.clone()),
        hugepages: tuning.hugepages,
    }
    .validate()?;
    let mut s = state.settings.write().unwrap();
    s.miner.threads = tuning.threads;
    s.miner.placement = tuning.placement;
    s.miner.cpu_list = tuning.cpu_list.trim().to_string();
    s.miner.hugepages = tuning.hugepages;
    s.save(&state.paths.settings_file)?;
    Ok(tuning_of(&s.miner))
}

/// Run `bsty-miner --setup-hugepages` for this thread count. It explains the steps for this
/// system and tests an allocation. If the wallet runs with root or administrator rights,
/// bsty-miner also applies them (reserves the pages, or grants "Lock pages in memory").
#[tauri::command]
pub async fn miner_hugepage_setup(state: State<'_, AppState>, threads: u32) -> AppResult<HugePageSetup> {
    let bin = state.sidecar("bsty-miner");
    if !bin.exists() {
        return Err(no_miner());
    }
    Ok(bsty_miner::hugepage_setup(&bin, threads).await?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn earnings_are_the_share_of_daily_rewards() {
        // 2 kH/s against a 200 kH/s network: 1% of 144 blocks of 25 BSTY = 36 BSTY/day.
        let v = bsty_per_day(2_000.0, 200_000.0, 25.0, 144.0).unwrap();
        assert!((v - 36.0).abs() < 1e-9);
        // Never more than every block.
        assert_eq!(bsty_per_day(10.0, 1.0, 25.0, 144.0), Some(3600.0));
        assert_eq!(bsty_per_day(0.0, 1.0, 25.0, 144.0), None);
        assert_eq!(bsty_per_day(1.0, 0.0, 25.0, 144.0), None);
    }

    #[test]
    fn miner_states_in_plain_words() {
        let mut im = InternalMiner { state: "waiting for chain sync".into(), ..Default::default() };
        assert_eq!(solo_state_text(Some(&im)), "Waiting for the node to finish syncing");
        im.state = "waiting for peers".into();
        assert_eq!(solo_state_text(Some(&im)), "Waiting for the node to connect to the network");
        im.state = "mining".into();
        assert_eq!(solo_state_text(Some(&im)), "Mining");
        im.state = "error: optimized hash disagrees".into();
        assert_eq!(solo_state_text(Some(&im)), "Stopped because of an error: optimized hash disagrees");
        assert_eq!(solo_state_text(None), "Stopped");
    }
}
