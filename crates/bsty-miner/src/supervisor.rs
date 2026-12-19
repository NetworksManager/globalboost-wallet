use crate::parser::{parse_line, PoolStats};
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};
use thiserror::Error;
use tokio::io::{AsyncBufReadExt, AsyncRead, BufReader};
use tokio::process::{Child, Command};

const LOG_LINES: usize = 300;

/// How bsty-miner pins its threads to CPUs.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub enum Placement {
    /// One thread per physical core first (P-cores first on hybrid CPUs, spread over
    /// L3 domains), then SMT siblings. bsty-miner's default.
    #[default]
    Physical,
    /// Both SMT siblings of a core before the next core: same threads, fewer cores busy.
    Smt,
    /// No pinning: the operating system places the threads.
    Os,
}

fn yes() -> bool {
    true
}

/// "0-7,16-23" -> number of CPUs, or None if it is not a CPU list.
pub(crate) fn cpu_list_len(list: &str) -> Option<usize> {
    let mut n = 0usize;
    for part in list.split(',').map(str::trim) {
        let (a, b) = match part.split_once('-') {
            Some((a, b)) => (a.trim().parse::<u32>().ok()?, b.trim().parse::<u32>().ok()?),
            None => {
                let v = part.parse::<u32>().ok()?;
                (v, v)
            }
        };
        if a > b || b >= 1024 {
            return None;
        }
        n += (b - a + 1) as usize;
    }
    (n > 0).then_some(n)
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct PoolConfig {
    /// `stratum+tcp://host:port` or `stratum+ssl://host:port`.
    pub url: String,
    /// Usually `ADDRESS.workername`.
    pub user: String,
    /// Usually `x`, or pool options.
    pub password: String,
    pub threads: u32,
    /// 0 (idle, default) to 5 (highest), same meaning as cpuminer `--cpu-priority`.
    pub cpu_priority: u8,
    /// Verify the pool's TLS certificate for stratum+ssl.
    pub tls_verify: bool,
    /// Thread placement (ignored when `cpu_list` is set).
    #[serde(default)]
    pub placement: Placement,
    /// Pin thread i to the i-th CPU of this list, for example "0-7" from a bench sweep.
    #[serde(default)]
    pub cpu_list: Option<String>,
    /// Put the 2 MB scratchpads on 2 MB pages when the system allows it (default on).
    #[serde(default = "yes")]
    pub hugepages: bool,
}

impl PoolConfig {
    pub fn validate(&self) -> Result<(), MinerError> {
        let ok_scheme = self.url.starts_with("stratum+tcp://") || self.url.starts_with("stratum+ssl://");
        if !ok_scheme || self.url.len() < 18 {
            return Err(MinerError::Config("The pool address should look like stratum+tcp://host:port".into()));
        }
        if self.user.trim().is_empty() {
            return Err(MinerError::Config("Enter your pool user name (often your BSTY address).".into()));
        }
        let max = std::thread::available_parallelism().map(|n| n.get() as u32).unwrap_or(1);
        if self.threads == 0 || self.threads > max {
            return Err(MinerError::Config(format!("Threads must be between 1 and {max}.")));
        }
        if self.cpu_priority > 5 {
            return Err(MinerError::Config("CPU priority must be between 0 and 5.".into()));
        }
        if let Some(list) = self.cpu_list.as_deref().map(str::trim).filter(|l| !l.is_empty()) {
            if cpu_list_len(list).is_none() {
                return Err(MinerError::Config(
                    "The CPU list should look like 0-7 or 0,2,4,6 (CPU numbers from 0 to 1023).".into(),
                ));
            }
        }
        Ok(())
    }

    /// Placement flags shared by mining and the bench sweep.
    pub(crate) fn placement_args(placement: Placement, cpu_list: Option<&str>, hugepages: bool) -> Vec<String> {
        let mut a = Vec::new();
        match cpu_list.map(str::trim).filter(|l| !l.is_empty()) {
            Some(list) => {
                a.push("--cpu-list".into());
                a.push(list.replace(' ', ""));
            }
            None => match placement {
                Placement::Physical => {}
                Placement::Smt => a.push("--prefer-smt".into()),
                Placement::Os => a.push("--no-affinity".into()),
            },
        }
        if !hugepages {
            a.push("--no-hugepages".into());
        }
        a
    }

    pub fn args(&self) -> Vec<String> {
        let mut a = vec![
            "-a".into(),
            "yescrypt".into(),
            "-o".into(),
            self.url.clone(),
            "-u".into(),
            self.user.clone(),
            "-p".into(),
            self.password.clone(),
            "-t".into(),
            self.threads.to_string(),
            "--cpu-priority".into(),
            self.cpu_priority.to_string(),
            "--no-console".into(),
        ];
        if self.tls_verify && self.url.starts_with("stratum+ssl://") {
            a.push("--tls-verify".into());
        }
        a.extend(Self::placement_args(self.placement, self.cpu_list.as_deref(), self.hugepages));
        a
    }
}

/// A command for a bundled program that opens no console window on Windows.
pub(crate) fn quiet_command(binary: &Path) -> Command {
    #[allow(unused_mut)]
    let mut cmd = Command::new(binary);
    cmd.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
    #[cfg(windows)]
    {
        // CREATE_NO_WINDOW: no console window pops up behind the wallet.
        cmd.creation_flags(0x0800_0000);
    }
    cmd
}

#[derive(Debug, Error)]
pub enum MinerError {
    #[error("{0}")]
    Config(String),
    #[error("the miner program was not found at {0}")]
    NotFound(String),
    #[error("could not start the miner: {0}")]
    Spawn(String),
    #[error("the miner is already running")]
    AlreadyRunning,
    #[error("{0}")]
    Busy(String),
}

#[derive(Debug, Clone, Serialize, Default)]
pub struct PoolSnapshot {
    pub running: bool,
    pub started_at: Option<u64>,
    pub exit_code: Option<i32>,
    pub threads: u32,
    pub stats: PoolStats,
    pub log_tail: Vec<String>,
}

type Listener = Arc<dyn Fn(&PoolSnapshot) + Send + Sync>;

#[derive(Default)]
struct Shared {
    snapshot: PoolSnapshot,
    log: VecDeque<String>,
}

/// Runs and watches one `bsty-miner` process.
pub struct PoolMiner {
    binary: PathBuf,
    child: tokio::sync::Mutex<Option<Child>>,
    shared: Arc<Mutex<Shared>>,
    listener: Option<Listener>,
}

impl PoolMiner {
    pub fn new(binary: impl AsRef<Path>) -> Self {
        PoolMiner {
            binary: binary.as_ref().to_path_buf(),
            child: tokio::sync::Mutex::new(None),
            shared: Arc::new(Mutex::new(Shared::default())),
            listener: None,
        }
    }

    /// Called (from a background task) whenever the status changes.
    pub fn with_listener(mut self, f: impl Fn(&PoolSnapshot) + Send + Sync + 'static) -> Self {
        self.listener = Some(Arc::new(f));
        self
    }

    pub fn snapshot(&self) -> PoolSnapshot {
        let s = self.shared.lock().unwrap();
        let mut snap = s.snapshot.clone();
        snap.log_tail = s.log.iter().rev().take(60).rev().cloned().collect();
        snap
    }

    pub async fn start(&self, cfg: &PoolConfig) -> Result<(), MinerError> {
        cfg.validate()?;
        let mut guard = self.child.lock().await;
        if let Some(c) = guard.as_mut() {
            if c.try_wait().ok().flatten().is_none() {
                return Err(MinerError::AlreadyRunning);
            }
        }
        if !self.binary.exists() {
            return Err(MinerError::NotFound(self.binary.display().to_string()));
        }
        let mut cmd = quiet_command(&self.binary);
        cmd.args(cfg.args());
        let mut child = cmd.spawn().map_err(|e| MinerError::Spawn(e.to_string()))?;
        {
            let mut s = self.shared.lock().unwrap();
            s.snapshot = PoolSnapshot {
                running: true,
                started_at: Some(SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)),
                threads: cfg.threads,
                ..Default::default()
            };
            s.log.clear();
        }
        if let Some(out) = child.stdout.take() {
            self.spawn_reader(out);
        }
        if let Some(err) = child.stderr.take() {
            self.spawn_reader(err);
        }
        *guard = Some(child);
        self.notify();
        Ok(())
    }

    fn spawn_reader<R: AsyncRead + Unpin + Send + 'static>(&self, stream: R) {
        let shared = self.shared.clone();
        let listener = self.listener.clone();
        tokio::spawn(async move {
            let mut lines = BufReader::new(stream).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                let snap = {
                    let mut s = shared.lock().unwrap();
                    if let Some(ev) = parse_line(&line) {
                        s.snapshot.stats.apply(&ev);
                    }
                    s.log.push_back(line);
                    while s.log.len() > LOG_LINES {
                        s.log.pop_front();
                    }
                    let mut snap = s.snapshot.clone();
                    snap.log_tail = s.log.iter().rev().take(60).rev().cloned().collect();
                    snap
                };
                if let Some(l) = &listener {
                    l(&snap);
                }
            }
        });
    }

    /// Stop the miner. Safe to call when it is not running.
    pub async fn stop(&self) {
        let mut guard = self.child.lock().await;
        if let Some(mut c) = guard.take() {
            let _ = c.start_kill();
            let status = c.wait().await.ok();
            let mut s = self.shared.lock().unwrap();
            s.snapshot.running = false;
            s.snapshot.exit_code = status.and_then(|st| st.code());
            s.snapshot.stats.connected = false;
        }
        drop(guard);
        self.notify();
    }

    /// Refresh `running` if the process exited on its own (bad pool, crash).
    pub async fn poll(&self) -> PoolSnapshot {
        let mut guard = self.child.lock().await;
        if let Some(c) = guard.as_mut() {
            if let Ok(Some(status)) = c.try_wait() {
                let mut s = self.shared.lock().unwrap();
                s.snapshot.running = false;
                s.snapshot.exit_code = status.code();
                s.snapshot.stats.connected = false;
                *guard = None;
            }
        }
        drop(guard);
        self.snapshot()
    }

    fn notify(&self) {
        if let Some(l) = &self.listener {
            l(&self.snapshot());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cfg() -> PoolConfig {
        PoolConfig {
            url: "stratum+tcp://pool.example:3333".into(),
            user: "YEttXw73ax47DKexuaa5CB4vSoPWYAcHZB.rig1".into(),
            password: "x".into(),
            threads: 1,
            cpu_priority: 0,
            tls_verify: true,
            placement: Placement::Physical,
            cpu_list: None,
            hugepages: true,
        }
    }

    #[test]
    fn validates_config() {
        assert!(cfg().validate().is_ok());
        let bad = PoolConfig { url: "http://pool".into(), ..cfg() };
        assert!(bad.validate().is_err());
        let bad = PoolConfig { threads: 0, ..cfg() };
        assert!(bad.validate().is_err());
        assert!(!cfg().args().contains(&"--tls-verify".to_string()), "tls flag only for stratum+ssl");
    }

    #[test]
    fn tuning_flags() {
        let has = |c: &PoolConfig, f: &str| c.args().iter().any(|a| a == f);
        // defaults add nothing, so older settings files mean the same as before
        let c = cfg();
        assert!(!has(&c, "--prefer-smt") && !has(&c, "--no-affinity") && !has(&c, "--no-hugepages"));
        assert!(has(&PoolConfig { placement: Placement::Smt, ..cfg() }, "--prefer-smt"));
        assert!(has(&PoolConfig { placement: Placement::Os, ..cfg() }, "--no-affinity"));
        assert!(has(&PoolConfig { hugepages: false, ..cfg() }, "--no-hugepages"));
        // a CPU list wins over the placement order
        let c = PoolConfig { cpu_list: Some("0-3, 8".into()), placement: Placement::Smt, ..cfg() };
        let a = c.args();
        let i = a.iter().position(|x| x == "--cpu-list").unwrap();
        assert_eq!(a[i + 1], "0-3,8");
        assert!(!has(&c, "--prefer-smt"));
        assert!(c.validate().is_ok());
        assert!(PoolConfig { cpu_list: Some("0-x".into()), ..cfg() }.validate().is_err());
        assert!(PoolConfig { cpu_list: Some("7-3".into()), ..cfg() }.validate().is_err());
        assert!(PoolConfig { cpu_list: Some("".into()), ..cfg() }.validate().is_ok(), "empty means none");
        assert_eq!(cpu_list_len("0-7,16-23"), Some(16));
        assert_eq!(cpu_list_len("2048"), None);
        // older settings without the new fields still load
        let old: PoolConfig = serde_json::from_str(
            r#"{"url":"stratum+tcp://p.example:3333","user":"u","password":"x","threads":2,"cpu_priority":0,"tls_verify":true}"#,
        )
        .unwrap();
        assert!(old.hugepages && old.cpu_list.is_none() && old.placement == Placement::Physical);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn supervises_fake_miner() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("bsty-miner-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let script = dir.join("fake-miner.sh");
        std::fs::write(
            &script,
            "#!/bin/sh\n\
             echo '[19:18:44] Connected to stratum+tcp://pool.example:3333'\n\
             echo '[19:19:04] Hashrate 1.87 kH/s (1m), 1.87 kH/s (15m) | shares 11/11 accepted, 1 stale | efficiency 91.7%'\n\
             sleep 30\n",
        )
        .unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
        let miner = PoolMiner::new(&script);
        miner.start(&cfg()).await.unwrap();
        assert!(matches!(miner.start(&cfg()).await, Err(MinerError::AlreadyRunning)));
        for _ in 0..50 {
            if miner.snapshot().stats.accepted == 11 {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
        let snap = miner.snapshot();
        assert!(snap.running && snap.stats.connected);
        assert_eq!(snap.stats.accepted, 11);
        miner.stop().await;
        assert!(!miner.snapshot().running);
    }

    #[tokio::test]
    async fn missing_binary() {
        let m = PoolMiner::new("/definitely/not/here/bsty-miner");
        assert!(matches!(m.start(&cfg()).await, Err(MinerError::NotFound(_))));
    }
}
