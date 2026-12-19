//! CPU tuning with bsty-miner's own tools.
//!
//! * [`BenchSweep`] runs `bsty-miner --bench-sweep`, which measures thread placements
//!   chosen from the CPU topology and L3 size, and turns its report into a
//!   [`SweepResult`]: the thread count and CPU list to mine with, and what pinning and
//!   huge pages are worth on this machine.
//! * [`hugepage_setup`] runs `bsty-miner --setup-hugepages`, which explains how to give
//!   the scratchpads 2 MB pages on this system (and applies it when the wallet has
//!   root or administrator rights).
//!
//! The report format is bsty-miner's (commit 2b00363), for example:
//!
//! ```text
//! [12:53:31]   [1/2]   1 core                                 1.05 kH/s (1.05 kH/s per thread), CPUs 0
//! [12:53:58]   [check] 2 threads, pinning off                 2.07 kH/s (1.04 kH/s per thread), CPUs any
//!
//! Thread sweep results (avx512vl, 2 MB pages, 10 s per step):
//!   ...
//!     pinning off (OS scheduler)  2.07 kH/s     pinning is worth +0.8%
//!     huge pages off (4 KB pages) 2.06 kH/s     huge pages are worth +1.2%
//!
//! Recommended: 2 threads, 2.09 kH/s, on CPUs 0-1: 2 cores (all CPUs)
//!   Scratchpads: 2 x 2 MB = 4 MB, 4 MB of 504 MB L3
//!
//! Launch command:
//!   ./bsty-miner -o stratum+tcp://POOL_HOST:PORT -u YOUR_BSTY_ADDRESS.WORKER -p x -t 2 --cpu-list 0-1
//! ```

use crate::parser::{parse_hashrate, parse_line, strip_timestamp, PoolStats};
use crate::supervisor::{cpu_list_len, quiet_command, MinerError, Placement, PoolConfig};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::io::{AsyncBufReadExt, AsyncRead, BufReader};
use tokio::process::Child;

fn yes() -> bool {
    true
}
fn default_step() -> u32 {
    15
}
fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

/// What to measure.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct SweepOptions {
    /// Seconds per step (bsty-miner's `--bench-time`), 2 to 60. Each step also has 3 s of
    /// warm-up. Longer steps are less noisy.
    #[serde(default = "default_step")]
    pub step_secs: u32,
    /// Placement order for the counts the sweep tries.
    #[serde(default)]
    pub placement: Placement,
    /// Only measure inside this CPU list.
    #[serde(default)]
    pub cpu_list: Option<String>,
    #[serde(default = "yes")]
    pub hugepages: bool,
}

impl Default for SweepOptions {
    fn default() -> Self {
        SweepOptions { step_secs: default_step(), placement: Placement::Physical, cpu_list: None, hugepages: true }
    }
}

impl SweepOptions {
    pub fn validate(&self) -> Result<(), MinerError> {
        if !(2..=60).contains(&self.step_secs) {
            return Err(MinerError::Config("Choose between 2 and 60 seconds per step.".into()));
        }
        if let Some(l) = self.cpu_list.as_deref().map(str::trim).filter(|l| !l.is_empty()) {
            if cpu_list_len(l).is_none() {
                return Err(MinerError::Config("The CPU list should look like 0-7 or 0,2,4,6.".into()));
            }
        }
        Ok(())
    }

    pub fn args(&self) -> Vec<String> {
        let mut a = vec![
            "--bench-sweep".to_string(),
            "--bench-time".into(),
            self.step_secs.to_string(),
            "--no-color".into(),
            "--no-console".into(),
        ];
        a.extend(PoolConfig::placement_args(self.placement, self.cpu_list.as_deref(), self.hugepages));
        a
    }
}

/// One measured placement.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct SweepStep {
    /// Position and total ("[3/7]"); None for the checks at the end.
    pub step: Option<u32>,
    pub steps: Option<u32>,
    /// A check at the best placement (pinning off, huge pages off).
    pub check: bool,
    pub label: String,
    /// Hashes per second.
    pub hashrate: f64,
    pub per_thread: f64,
    /// "0-7", or "any" when not pinned.
    pub cpus: String,
}

/// The sweep's recommendation.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(default)]
pub struct SweepResult {
    pub threads: u32,
    /// Hashes per second at the recommended placement.
    pub hashrate: f64,
    /// CPUs to pin to (`--cpu-list`), None when not pinned.
    pub cpu_list: Option<String>,
    /// The OS scheduler measured clearly faster than pinning (`--no-affinity`).
    pub not_pinned: bool,
    /// Huge pages measured clearly slower (`--no-hugepages`); rare.
    pub no_hugepages: bool,
    /// `--impl` the sweep was told to use.
    pub impl_name: Option<String>,
    /// Hash code path the sweep used, e.g. avx512vl.
    pub code_path: Option<String>,
    /// "8 cores (one thread per core)".
    pub placement_label: Option<String>,
    /// What pinning is worth at the best placement, in percent.
    pub pinning_gain_pct: Option<f64>,
    /// What huge pages are worth at the best placement, in percent.
    pub hugepages_gain_pct: Option<f64>,
    /// "16 x 2 MB = 32 MB, 32 MB of 32 MB L3".
    pub scratchpad_note: Option<String>,
    /// A placement with fewer threads that came within 1%.
    pub fewer_threads_note: Option<String>,
    /// Other advice lines (huge pages missing, sweep without huge pages).
    pub notes: Vec<String>,
    pub launch_command: String,
    /// The results table as printed.
    pub table: Vec<String>,
    /// When it was measured (Unix seconds), filled in by the runner.
    pub measured_at: Option<u64>,
}

/// "+2.7%" -> 2.7
fn parse_pct(s: &str) -> Option<f64> {
    let s = s.trim();
    let end = s.find('%')?;
    s[..end].trim().trim_start_matches('+').parse().ok()
}

/// Split a command line printed by bsty-miner (sh or cmd quoting) into arguments.
fn split_args(cmd: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut have = false;
    let mut chars = cmd.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '\'' => {
                have = true;
                for d in chars.by_ref() {
                    if d == '\'' {
                        break;
                    }
                    cur.push(d);
                }
            }
            '"' => {
                have = true;
                while let Some(d) = chars.next() {
                    if d == '"' {
                        if chars.peek() == Some(&'"') {
                            chars.next();
                            cur.push('"');
                            continue;
                        }
                        break;
                    }
                    cur.push(d);
                }
            }
            '\\' if chars.peek() == Some(&'\'') => {
                chars.next();
                cur.push('\'');
                have = true;
            }
            c if c.is_whitespace() => {
                if have {
                    out.push(std::mem::take(&mut cur));
                    have = false;
                }
            }
            c => {
                cur.push(c);
                have = true;
            }
        }
    }
    if have {
        out.push(cur);
    }
    out
}

/// One progress line of a sweep ("[3/7] ..." or "[check] ...").
pub fn parse_sweep_step(line: &str) -> Option<SweepStep> {
    let l = strip_timestamp(line);
    let (pos, rest) = if let Some(r) = l.strip_prefix("[check]") {
        (None, r)
    } else {
        let inner = l.strip_prefix('[')?;
        let end = inner.find(']')?;
        let (a, b) = inner[..end].split_once('/')?;
        (Some((a.trim().parse().ok()?, b.trim().parse().ok()?)), &inner[end + 1..])
    };
    let (left, cpus) = rest.rsplit_once(", CPUs ")?;
    let (left, per) = left.rsplit_once(" (")?;
    let per_thread = parse_hashrate(per.strip_suffix(" per thread)")?)?;
    let (left, unit) = left.trim_end().rsplit_once(' ')?;
    let (label, num) = left.trim_end().rsplit_once(' ')?;
    let hashrate = parse_hashrate(&format!("{num} {unit}"))?;
    Some(SweepStep {
        step: pos.map(|p: (u32, u32)| p.0),
        steps: pos.map(|p| p.1),
        check: pos.is_none(),
        label: label.trim().to_string(),
        hashrate,
        per_thread,
        cpus: cpus.trim().to_string(),
    })
}

/// The recommendation at the end of a sweep (bsty-miner's stdout). None if the sweep
/// did not get that far.
pub fn parse_sweep_report(text: &str) -> Option<SweepResult> {
    let lines: Vec<&str> = text.lines().collect();
    let mut r = SweepResult::default();
    let mut found = false;
    let mut in_table = false;
    for (i, raw) in lines.iter().enumerate() {
        let t = raw.trim();
        if let Some(rest) = t.strip_prefix("Thread sweep results (") {
            r.code_path = rest.split(',').next().map(|s| s.trim().to_string());
            r.table.clear();
            r.table.push(t.to_string());
            in_table = true;
            continue;
        }
        if in_table {
            if t.is_empty() {
                in_table = false;
            } else {
                r.table.push(raw.trim_end().to_string());
            }
        }
        if let Some(p) = t.find("pinning is worth ") {
            r.pinning_gain_pct = parse_pct(&t[p + 17..]);
        }
        if let Some(p) = t.find("huge pages are worth ") {
            r.hugepages_gain_pct = parse_pct(&t[p + 21..]);
        }
        if let Some(rest) = t.strip_prefix("Recommended: ") {
            let mut parts = rest.splitn(3, ", ");
            let Some(n) = parts.next().and_then(|p| p.split_whitespace().next()).and_then(|n| n.parse().ok()) else {
                continue;
            };
            found = true;
            r.threads = n;
            r.hashrate = parts.next().and_then(parse_hashrate).unwrap_or(0.0);
            if let Some(tail) = parts.next() {
                if let Some(on) = tail.strip_prefix("on CPUs ") {
                    let (list, label) = on.split_once(": ").unwrap_or((on, ""));
                    r.cpu_list = Some(list.trim().to_string());
                    r.placement_label = Some(label.trim().to_string()).filter(|l| !l.is_empty());
                } else if tail.starts_with("not pinned") {
                    r.not_pinned = true;
                }
            }
        }
        if let Some(rest) = t.strip_prefix("Scratchpads: ") {
            r.scratchpad_note = Some(rest.to_string());
        }
        if t.contains("came within 1%") {
            r.fewer_threads_note = Some(t.to_string());
        }
        if t.starts_with("Huge pages: only")
            || t.starts_with("Enable them")
            || t.starts_with("Huge pages were off")
            || t.starts_with("See ")
        {
            r.notes.push(t.to_string());
        }
        if t == "Launch command:" {
            if let Some(cmd) = lines[i + 1..].iter().map(|l| l.trim()).find(|l| !l.is_empty()) {
                r.launch_command = cmd.to_string();
            }
        }
    }
    if !found {
        return None;
    }
    // The launch command is what the user would run: read the settings from it.
    let args = split_args(&r.launch_command);
    let mut it = args.iter().skip(1);
    while let Some(a) = it.next() {
        match a.as_str() {
            "-t" | "--threads" => {
                if let Some(n) = it.next().and_then(|n| n.parse().ok()) {
                    r.threads = n;
                }
            }
            "--cpu-list" => r.cpu_list = it.next().cloned(),
            "--no-affinity" => {
                r.not_pinned = true;
                r.cpu_list = None;
            }
            "--no-hugepages" => r.no_hugepages = true,
            "--impl" => r.impl_name = it.next().cloned(),
            _ => {}
        }
    }
    Some(r)
}

/// The state of the current (or last) sweep.
#[derive(Debug, Clone, Serialize, Default)]
pub struct SweepSnapshot {
    pub running: bool,
    pub started_at: Option<u64>,
    pub finished_at: Option<u64>,
    pub options: Option<SweepOptions>,
    pub steps: Vec<SweepStep>,
    pub result: Option<SweepResult>,
    pub error: Option<String>,
    pub cancelled: bool,
    /// Startup lines (CPU, scratchpad memory against L3, huge pages), read the same way
    /// as the pool miner's.
    pub stats: PoolStats,
    pub log_tail: Vec<String>,
}

#[derive(Default)]
struct Shared {
    snapshot: SweepSnapshot,
    stdout: Vec<String>,
    log: Vec<String>,
}

type Listener = Arc<dyn Fn(&SweepSnapshot) + Send + Sync>;

/// Runs one `bsty-miner --bench-sweep` at a time.
pub struct BenchSweep {
    binary: PathBuf,
    child: Arc<tokio::sync::Mutex<Option<Child>>>,
    shared: Arc<Mutex<Shared>>,
    listener: Option<Listener>,
}

fn snapshot_of(s: &Shared) -> SweepSnapshot {
    let mut snap = s.snapshot.clone();
    snap.log_tail = s.log.iter().rev().take(80).rev().cloned().collect();
    snap
}

impl BenchSweep {
    pub fn new(binary: impl AsRef<Path>) -> Self {
        BenchSweep {
            binary: binary.as_ref().to_path_buf(),
            child: Arc::new(tokio::sync::Mutex::new(None)),
            shared: Arc::new(Mutex::new(Shared::default())),
            listener: None,
        }
    }

    /// Called (from a background task) whenever the sweep makes progress.
    pub fn with_listener(mut self, f: impl Fn(&SweepSnapshot) + Send + Sync + 'static) -> Self {
        self.listener = Some(Arc::new(f));
        self
    }

    pub fn snapshot(&self) -> SweepSnapshot {
        snapshot_of(&self.shared.lock().unwrap())
    }

    pub fn running(&self) -> bool {
        self.shared.lock().unwrap().snapshot.running
    }

    pub async fn start(&self, opts: &SweepOptions) -> Result<(), MinerError> {
        opts.validate()?;
        let mut guard = self.child.lock().await;
        if let Some(c) = guard.as_mut() {
            if c.try_wait().ok().flatten().is_none() {
                return Err(MinerError::Busy("A bench sweep is already running.".into()));
            }
        }
        if !self.binary.exists() {
            return Err(MinerError::NotFound(self.binary.display().to_string()));
        }
        let mut cmd = quiet_command(&self.binary);
        cmd.args(opts.args());
        let mut child = cmd.spawn().map_err(|e| MinerError::Spawn(e.to_string()))?;
        {
            let mut s = self.shared.lock().unwrap();
            *s = Shared::default();
            s.snapshot.running = true;
            s.snapshot.started_at = Some(now());
            s.snapshot.options = Some(opts.clone());
        }
        let done = Arc::new(AtomicUsize::new(0));
        if let Some(out) = child.stdout.take() {
            self.spawn_reader(out, true, done.clone());
        }
        if let Some(err) = child.stderr.take() {
            self.spawn_reader(err, false, done);
        }
        *guard = Some(child);
        drop(guard);
        self.notify();
        Ok(())
    }

    fn spawn_reader<R: AsyncRead + Unpin + Send + 'static>(&self, stream: R, is_stdout: bool, done: Arc<AtomicUsize>) {
        let shared = self.shared.clone();
        let listener = self.listener.clone();
        let child = self.child.clone();
        tokio::spawn(async move {
            let mut lines = BufReader::new(stream).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                let snap = {
                    let mut s = shared.lock().unwrap();
                    if let Some(ev) = parse_line(&line) {
                        s.snapshot.stats.apply(&ev);
                    }
                    if let Some(step) = parse_sweep_step(&line) {
                        s.snapshot.steps.push(step);
                    }
                    if is_stdout {
                        s.stdout.push(line.clone());
                    }
                    s.log.push(line);
                    snapshot_of(&s)
                };
                if let Some(l) = &listener {
                    l(&snap);
                }
            }
            // The second stream to end finishes the sweep.
            if done.fetch_add(1, Ordering::SeqCst) != 1 {
                return;
            }
            let code = match child.lock().await.take() {
                Some(mut c) => c.wait().await.ok().and_then(|s| s.code()),
                None => None,
            };
            let snap = {
                let mut s = shared.lock().unwrap();
                let text = s.stdout.join("\n");
                let cancelled = s.snapshot.cancelled;
                s.snapshot.running = false;
                s.snapshot.finished_at = Some(now());
                match parse_sweep_report(&text) {
                    Some(mut r) if !cancelled => {
                        r.measured_at = Some(now());
                        s.snapshot.result = Some(r);
                    }
                    _ if cancelled => {}
                    _ => {
                        let last = s.log.iter().rev().find(|l| !l.trim().is_empty()).cloned().unwrap_or_default();
                        s.snapshot.error = Some(match code {
                            Some(c) if c != 0 => format!("The bench sweep stopped (exit code {c}): {last}"),
                            _ => format!("The bench sweep ended without a recommendation: {last}"),
                        });
                    }
                }
                snapshot_of(&s)
            };
            if let Some(l) = &listener {
                l(&snap);
            }
        });
    }

    /// Stop a running sweep. Safe to call when none runs.
    pub async fn cancel(&self) {
        {
            let mut s = self.shared.lock().unwrap();
            if !s.snapshot.running {
                return;
            }
            s.snapshot.cancelled = true;
        }
        if let Some(c) = self.child.lock().await.as_mut() {
            let _ = c.start_kill();
        }
    }

    fn notify(&self) {
        if let Some(l) = &self.listener {
            l(&self.snapshot());
        }
    }
}

/// What `--setup-hugepages` said.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct HugePageSetup {
    /// The advice as printed (without the miner's banner and log lines).
    pub output: String,
    /// "Test allocation: 2 of 2 scratchpads on 2 MB pages": (2, 2).
    pub test_huge: Option<u32>,
    pub test_total: Option<u32>,
    /// The miner changed a system setting (it had root or administrator rights).
    pub changed: bool,
    pub exit_code: Option<i32>,
}

pub(crate) fn parse_hugepage_setup(stdout: &str, stderr: &str, exit_code: Option<i32>) -> HugePageSetup {
    let mut kept = Vec::new();
    for (i, l) in stdout.lines().chain(stderr.lines()).enumerate() {
        let t = l.trim_start();
        if (i == 0 && t.starts_with("bsty-miner ")) || t.starts_with('[') {
            continue;
        }
        kept.push(l.trim_end());
    }
    while kept.first().is_some_and(|l| l.is_empty()) {
        kept.remove(0);
    }
    let output = kept.join("\n").trim_end().to_string();
    let mut test = None;
    if let Some(line) = output.lines().find(|l| l.starts_with("Test allocation: ")) {
        let mut w = line["Test allocation: ".len()..].split_whitespace();
        let a = w.next().and_then(|n| n.parse().ok());
        let b = w.nth(1).and_then(|n| n.parse().ok());
        test = a.zip(b);
    }
    let changed = output.lines().any(|l| {
        (l.starts_with("Reserved ") && l.contains("(was ")) || l.starts_with("Granted \"Lock pages in memory\"")
    });
    HugePageSetup { output, test_huge: test.map(|t| t.0), test_total: test.map(|t| t.1), changed, exit_code }
}

/// Run `bsty-miner --setup-hugepages -t <threads>`. With root or administrator rights the
/// miner applies the setting; otherwise it only explains it and tests an allocation.
pub async fn hugepage_setup(binary: &Path, threads: u32) -> Result<HugePageSetup, MinerError> {
    if !binary.exists() {
        return Err(MinerError::NotFound(binary.display().to_string()));
    }
    let mut cmd = quiet_command(binary);
    cmd.args(["--setup-hugepages", "-t", &threads.max(1).to_string(), "--no-color", "--no-console"]);
    let child = cmd.spawn().map_err(|e| MinerError::Spawn(e.to_string()))?;
    let out = tokio::time::timeout(Duration::from_secs(120), child.wait_with_output())
        .await
        .map_err(|_| MinerError::Spawn("the huge page check did not finish".into()))?
        .map_err(|e| MinerError::Spawn(e.to_string()))?;
    Ok(parse_hugepage_setup(
        &String::from_utf8_lossy(&out.stdout),
        &String::from_utf8_lossy(&out.stderr),
        out.status.code(),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    // Real output of bsty-miner 2b00363 on a 2-vCPU VM (--bench-sweep --bench-time 10).
    const REPORT: &str = "\
bsty-miner 1.0.0 - GlobalBoost-Y (BSTY) yescrypt CPU miner
[2026-12-12 12:53:18] CPU: 2 logical, 2 physical cores, 1 L3 domain, 504 MB L3, 2 MB L2 per core
[2026-12-12 12:53:18] Scratchpad memory: 2 x 2 MB = 4 MB (4 MB of 504 MB L3)
[2026-12-12 12:53:18] Huge pages: all 2 scratchpads on 2 MB pages (2 THP)
[2026-12-12 12:53:18] Thread sweep with avx512vl: 2 placements plus checks, 10 s each and 3 s warm-up, about 52 s (--bench-time sets the step length)
[2026-12-12 12:53:31]   [1/2]   1 core                                 1.05 kH/s (1.05 kH/s per thread), CPUs 0
[2026-12-12 12:53:45]   [2/2]   2 cores (all CPUs)                     2.09 kH/s (1.04 kH/s per thread), CPUs 0-1
[2026-12-12 12:53:58]   [check] 2 threads, pinning off                 2.07 kH/s (1.04 kH/s per thread), CPUs any
[2026-12-12 12:54:11]   [check] best placement, huge pages off         2.06 kH/s (1.03 kH/s per thread), CPUs 0-1
[2026-12-12 12:54:11] Best: -t 2 (2.09 kH/s)

Thread sweep results (avx512vl, 2 MB pages, 10 s per step):
  threads  hashrate      per thread    vs best  CPUs              placement
        1  1.05 kH/s     1.05 kH/s       50.2%  0                 1 core
        2  2.09 kH/s     1.04 kH/s      100.0%  0-1               2 cores (all CPUs)  <- best
  Checks at the best placement (2 threads):
    pinning off (OS scheduler)  2.07 kH/s     pinning is worth +0.8%
    huge pages off (4 KB pages) 2.06 kH/s     huge pages are worth +1.2%

Recommended: 2 threads, 2.09 kH/s, on CPUs 0-1: 2 cores (all CPUs)
  Scratchpads: 2 x 2 MB = 4 MB, 4 MB of 504 MB L3

Launch command:
  ./bsty-miner -o stratum+tcp://POOL_HOST:PORT -u YOUR_BSTY_ADDRESS.WORKER -p x -t 2 --cpu-list 0-1
  (put in your pool and BSTY address; pass -o/-u/-p to the sweep to have them filled in)";

    #[test]
    fn reads_steps() {
        let steps: Vec<SweepStep> = REPORT.lines().filter_map(parse_sweep_step).collect();
        assert_eq!(steps.len(), 4);
        assert_eq!(steps[1].label, "2 cores (all CPUs)");
        assert_eq!((steps[1].step, steps[1].steps, steps[1].check), (Some(2), Some(2), false));
        assert!((steps[1].hashrate - 2090.0).abs() < 1e-6 && (steps[1].per_thread - 1040.0).abs() < 1e-6);
        assert_eq!(steps[1].cpus, "0-1");
        assert!(steps[2].check && steps[2].cpus == "any" && steps[2].label == "2 threads, pinning off");
        let sub =
            parse_sweep_step("[12:00:00]   [3/9]   6P + 4E cores + 3 SMT  983.6 H/s (75.7 H/s per thread), CPUs 0-12")
                .unwrap();
        assert_eq!(sub.label, "6P + 4E cores + 3 SMT");
        assert!((sub.hashrate - 983.6).abs() < 1e-9);
        assert_eq!(parse_sweep_step("[12:00:00] Best: -t 2 (2.09 kH/s)"), None);
    }

    #[test]
    fn reads_recommendation() {
        let r = parse_sweep_report(REPORT).unwrap();
        assert_eq!(r.threads, 2);
        assert!((r.hashrate - 2090.0).abs() < 1e-6);
        assert_eq!(r.cpu_list.as_deref(), Some("0-1"));
        assert_eq!(r.placement_label.as_deref(), Some("2 cores (all CPUs)"));
        assert_eq!(r.code_path.as_deref(), Some("avx512vl"));
        assert_eq!(r.pinning_gain_pct, Some(0.8));
        assert_eq!(r.hugepages_gain_pct, Some(1.2));
        assert_eq!(r.scratchpad_note.as_deref(), Some("2 x 2 MB = 4 MB, 4 MB of 504 MB L3"));
        assert!(!r.not_pinned && !r.no_hugepages && r.notes.is_empty());
        assert!(r.launch_command.ends_with("-t 2 --cpu-list 0-1"));
        assert_eq!(r.table.len(), 7);
    }

    #[test]
    fn reads_other_outcomes() {
        // unpinned wins, with quoted pool options and a fallback note
        let text = "\
Recommended: 1 thread, 1.04 kH/s, not pinned (the OS scheduler measured 2.4% faster here)
  Huge pages: only 1 of 2 scratchpads got 2 MB pages, so these numbers are lower than they could be.
  Enable them (sudo sysctl -w vm.nr_hugepages=2) and run the sweep again to measure the gain.

Launch command:
  ./bsty-miner -o stratum+tcp://pool.example:3333 -u 'Sabc.rig 1' -p 'a -t 9' -t 1 --no-affinity --impl sse2";
        let r = parse_sweep_report(text).unwrap();
        assert_eq!(r.threads, 1);
        assert!(r.not_pinned && r.cpu_list.is_none());
        assert_eq!(r.impl_name.as_deref(), Some("sse2"));
        assert_eq!(r.notes.len(), 2);
        // Windows quoting
        let r = parse_sweep_report(
            "Recommended: 8 threads, 8.10 kH/s, on CPUs 0-7: 8 cores\n\nLaunch command:\n  \"C:\\Mining Tools\\bsty-miner.exe\" -o stratum+tcp://p:1 -u a -p \"x\"\"y\" -t 8 --cpu-list 0-7 --no-hugepages\n",
        )
        .unwrap();
        assert_eq!((r.threads, r.cpu_list.as_deref(), r.no_hugepages), (8, Some("0-7"), true));
        assert_eq!(split_args("a 'b c' \"d\"\"e\" 'it'\\''s'"), vec!["a", "b c", "d\"e", "it's"]);
        assert_eq!(parse_sweep_report("[12:00] Thread sweep with avx: 5 placements"), None);
    }

    #[test]
    fn sweep_arguments() {
        let o = SweepOptions { step_secs: 8, ..Default::default() };
        assert_eq!(o.args(), vec!["--bench-sweep", "--bench-time", "8", "--no-color", "--no-console"]);
        let o = SweepOptions { placement: Placement::Smt, hugepages: false, ..Default::default() };
        assert!(o.args().contains(&"--prefer-smt".to_string()) && o.args().contains(&"--no-hugepages".to_string()));
        assert!(SweepOptions { step_secs: 1, ..Default::default() }.validate().is_err());
        assert!(SweepOptions { cpu_list: Some("a".into()), ..Default::default() }.validate().is_err());
    }

    #[test]
    fn reads_hugepage_setup() {
        let out = "bsty-miner 1.0.0 - GlobalBoost-Y (BSTY) yescrypt CPU miner\n[2026-12-12 12:51:51] CPU: 2 logical\nHuge pages for 2 mining threads: 2 x 2 MB = 4 MB\n\nExplicit 2 MB huge pages (vm.nr_hugepages): 0 reserved, 0 free\n\nReserve 2 pages (needs root; lasts until reboot):\n  sudo sysctl -w vm.nr_hugepages=2\n\nTest allocation: 2 of 2 scratchpads on 2 MB pages (2 THP)\n";
        let h = parse_hugepage_setup(out, "", Some(0));
        assert!(h.output.starts_with("Huge pages for 2 mining threads"));
        assert!(!h.output.contains("CPU: 2 logical"));
        assert_eq!((h.test_huge, h.test_total, h.changed), (Some(2), Some(2), false));
        let h =
            parse_hugepage_setup("Reserved 6 pages of 2 MB (was 0). This lasts until the next reboot.\n", "", Some(0));
        assert!(h.changed);
    }

    /// With the real miner: `GBW_BSTY_MINER=/path/to/bsty-miner cargo test -p bsty-miner live_`
    fn live_binary() -> Option<PathBuf> {
        let p = PathBuf::from(std::env::var("GBW_BSTY_MINER").ok()?);
        p.exists().then_some(p)
    }

    #[cfg(target_os = "linux")]
    fn running_as_root() -> bool {
        std::fs::read_to_string("/proc/self/status")
            .ok()
            .and_then(|s| s.lines().find(|l| l.starts_with("Uid:")).map(|l| l.split_whitespace().nth(1) == Some("0")))
            .unwrap_or(false)
    }
    #[cfg(not(target_os = "linux"))]
    fn running_as_root() -> bool {
        false
    }

    #[tokio::test]
    async fn live_bench_sweep() {
        let Some(bin) = live_binary() else { return eprintln!("GBW_BSTY_MINER not set, skipping") };
        let seen = Arc::new(AtomicUsize::new(0));
        let s2 = seen.clone();
        let sweep = BenchSweep::new(&bin).with_listener(move |_| {
            s2.fetch_add(1, Ordering::SeqCst);
        });
        sweep.start(&SweepOptions { step_secs: 2, ..Default::default() }).await.unwrap();
        assert!(matches!(sweep.start(&SweepOptions::default()).await, Err(MinerError::Busy(_))));
        for _ in 0..600 {
            if !sweep.running() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(500)).await;
        }
        let snap = sweep.snapshot();
        assert!(!snap.running, "sweep did not finish in time");
        assert_eq!(snap.error, None);
        let r = snap.result.expect("recommendation");
        let cpus = std::thread::available_parallelism().map(|n| n.get() as u32).unwrap_or(1);
        assert!(r.threads >= 1 && r.threads <= cpus, "threads {}", r.threads);
        assert!(r.hashrate > 0.0 && r.launch_command.contains("-t "));
        assert!(snap.steps.iter().any(|s| !s.check));
        assert!(snap.stats.code_path.is_some() && snap.stats.memory.is_some() && snap.stats.hugepages.is_some());
        assert!(seen.load(Ordering::SeqCst) > 3);
        eprintln!("recommended {} threads, {:.0} H/s, {}", r.threads, r.hashrate, r.launch_command);
    }

    #[tokio::test]
    async fn live_cancel_sweep() {
        let Some(bin) = live_binary() else { return eprintln!("GBW_BSTY_MINER not set, skipping") };
        let sweep = BenchSweep::new(&bin);
        sweep.start(&SweepOptions { step_secs: 30, ..Default::default() }).await.unwrap();
        tokio::time::sleep(Duration::from_secs(2)).await;
        sweep.cancel().await;
        for _ in 0..100 {
            if !sweep.running() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        let snap = sweep.snapshot();
        assert!(!snap.running && snap.cancelled && snap.result.is_none() && snap.error.is_none());
    }

    #[tokio::test]
    async fn live_hugepage_advice() {
        let Some(bin) = live_binary() else { return eprintln!("GBW_BSTY_MINER not set, skipping") };
        if running_as_root() {
            return eprintln!("running as root: --setup-hugepages would change the system, skipping");
        }
        let h = hugepage_setup(&bin, 1).await.unwrap();
        eprintln!("{}", h.output);
        assert!(h.output.starts_with("Huge pages for 1 mining thread"));
        assert!(!h.changed);
    }
}
