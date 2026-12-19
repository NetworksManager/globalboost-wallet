//! Parser for bsty-miner's console output. The formats below are copied from the
//! bsty-miner README ("Output" section), for example:
//!
//! ```text
//! [19:18:44] Hash code path: avx512vl (x86-64 AVX-512VL rotates), SHA-256: SHA-NI, self-test passed
//! [19:18:44] Connected to stratum+tcp://127.0.0.1:39333
//! [19:18:52] accepted: 3/3 (100.00%), share diff 0.08 (pool 0.05), 2.10 kH/s
//! [19:19:04] Hashrate 1.87 kH/s (1m), 1.87 kH/s (15m) | shares 11/11 accepted, 1 stale | efficiency 91.7% | ...
//! ```
//!
//! Since bsty-miner 2b00363 (thread/affinity tuning) startup also reports the CPU, the
//! scratchpad memory against the L3 cache, and how the scratchpads got huge pages:
//!
//! ```text
//! [12:50:00] CPU: 16 logical, 8 physical cores, 1 L3 domain, 16 MB L3, 512 KB L2 per core
//! [12:50:00] Scratchpad memory: 16 x 2 MB = 32 MB (32 MB, L3 is only 16 MB)
//! [12:50:00]   The scratchpads do not fit in the L3 cache: fewer threads may hash faster (for example -t 8). Run --bench-sweep to measure.
//! [12:51:10] Huge pages: not in use, all 2 scratchpads on 4 KB pages. Huge pages are recommended: they raise the hashrate
//! [12:51:10]   Why: vm.nr_hugepages is 0 (0 free) and transparent huge pages are 'never'
//! [12:51:10]   Fix: sudo sysctl -w vm.nr_hugepages=2
//! ```

use serde::Serialize;

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum MinerEvent {
    CodePath {
        path: String,
        sha256: String,
        selftest_passed: bool,
    },
    Connected {
        url: String,
    },
    Disconnected,
    Authorized {
        user: String,
    },
    NewJob {
        height: Option<u64>,
    },
    Share {
        accepted: bool,
        accepted_total: u64,
        submitted_total: u64,
        hashrate: Option<f64>,
        block_candidate: bool,
    },
    Summary {
        hashrate_1m: f64,
        hashrate_15m: Option<f64>,
        accepted: u64,
        submitted: u64,
        stale: u64,
        efficiency: Option<f64>,
    },
    /// "CPU: 16 logical, 8 physical cores, ..." (topology and cache sizes).
    Cpu {
        summary: String,
    },
    /// "Scratchpad memory: 16 x 2 MB = 32 MB (32 MB, L3 is only 16 MB)".
    Memory {
        text: String,
        over_l3: bool,
    },
    /// The miner's advice when the scratchpads do not fit in L3.
    L3Advice {
        suggested_threads: Option<u32>,
    },
    /// "Huge pages: ..." summary.
    HugePages {
        status: HugePageStatus,
        text: String,
    },
    /// "  Why: ..." under a huge page warning.
    HugePagesWhy {
        text: String,
    },
    /// "  Fix: sudo sysctl -w vm.nr_hugepages=8" under a huge page warning.
    HugePagesFix {
        command: String,
    },
    Error {
        message: String,
    },
}

/// How the scratchpads got backed, from the miner's "Huge pages:" line.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum HugePageStatus {
    /// Every scratchpad on 2 MB pages.
    All,
    /// Some on 2 MB pages, some on 4 KB pages.
    Partial,
    /// None: all on 4 KB pages.
    None,
    /// Turned off with --no-hugepages.
    Off,
}

/// Rolling state assembled from events.
#[derive(Debug, Clone, Default, Serialize, PartialEq)]
pub struct PoolStats {
    pub connected: bool,
    pub pool_url: Option<String>,
    pub user: Option<String>,
    pub code_path: Option<String>,
    pub sha256: Option<String>,
    /// Hashes per second.
    pub hashrate: f64,
    pub hashrate_15m: Option<f64>,
    pub accepted: u64,
    pub submitted: u64,
    pub stale: u64,
    pub efficiency: Option<f64>,
    pub block_candidates: u64,
    pub last_error: Option<String>,
    pub height: Option<u64>,
    /// The miner's CPU line (cores, L3 domains, cache sizes).
    pub cpu_summary: Option<String>,
    /// Scratchpad memory against the L3 cache.
    pub memory: Option<String>,
    /// The scratchpads do not fit in the L3 cache.
    pub over_l3: bool,
    /// Thread count the miner suggests when the scratchpads do not fit in L3.
    pub l3_suggested_threads: Option<u32>,
    pub hugepages: Option<HugePageStatus>,
    pub hugepages_text: Option<String>,
    pub hugepages_why: Option<String>,
    /// One-line fix for missing huge pages, for example `sudo sysctl -w vm.nr_hugepages=8`.
    pub hugepages_fix: Option<String>,
}

impl PoolStats {
    pub fn apply(&mut self, e: &MinerEvent) {
        match e {
            MinerEvent::CodePath { path, sha256, .. } => {
                self.code_path = Some(path.clone());
                self.sha256 = Some(sha256.clone());
            }
            MinerEvent::Connected { url } => {
                self.connected = true;
                self.pool_url = Some(url.clone());
                self.last_error = None;
            }
            MinerEvent::Disconnected => self.connected = false,
            MinerEvent::Authorized { user } => self.user = Some(user.clone()),
            MinerEvent::NewJob { height } => {
                if height.is_some() {
                    self.height = *height;
                }
            }
            MinerEvent::Share { accepted_total, submitted_total, hashrate, block_candidate, .. } => {
                self.accepted = *accepted_total;
                self.submitted = *submitted_total;
                if let Some(h) = hashrate {
                    self.hashrate = *h;
                }
                if *block_candidate {
                    self.block_candidates += 1;
                }
            }
            MinerEvent::Summary { hashrate_1m, hashrate_15m, accepted, submitted, stale, efficiency } => {
                self.hashrate = *hashrate_1m;
                self.hashrate_15m = *hashrate_15m;
                self.accepted = *accepted;
                self.submitted = *submitted;
                self.stale = *stale;
                self.efficiency = *efficiency;
            }
            MinerEvent::Cpu { summary } => self.cpu_summary = Some(summary.clone()),
            MinerEvent::Memory { text, over_l3 } => {
                self.memory = Some(text.clone());
                self.over_l3 = *over_l3;
                if !over_l3 {
                    self.l3_suggested_threads = None;
                }
            }
            MinerEvent::L3Advice { suggested_threads } => self.l3_suggested_threads = *suggested_threads,
            MinerEvent::HugePages { status, text } => {
                self.hugepages = Some(*status);
                self.hugepages_text = Some(text.clone());
                self.hugepages_why = None;
                self.hugepages_fix = None;
            }
            MinerEvent::HugePagesWhy { text } => self.hugepages_why = Some(text.clone()),
            MinerEvent::HugePagesFix { command } => self.hugepages_fix = Some(command.clone()),
            MinerEvent::Error { message } => self.last_error = Some(message.clone()),
        }
    }
}

/// "2.10 kH/s" -> 2100.0. Accepts H/s, kH/s, MH/s, GH/s.
pub fn parse_hashrate(s: &str) -> Option<f64> {
    let s = s.trim();
    let (num, unit) = s.split_once(char::is_whitespace)?;
    let v: f64 = num.trim().parse().ok()?;
    let mult = match unit.trim().trim_end_matches(',') {
        "H/s" => 1.0,
        "kH/s" | "KH/s" => 1e3,
        "MH/s" => 1e6,
        "GH/s" => 1e9,
        _ => return None,
    };
    Some(v * mult)
}

pub(crate) fn strip_timestamp(line: &str) -> &str {
    let t = line.trim();
    if t.starts_with('[') {
        if let Some(end) = t.find(']') {
            return t[end + 1..].trim();
        }
    }
    t
}

/// "3/3" -> (3, 3)
fn ratio(s: &str) -> Option<(u64, u64)> {
    let (a, b) = s.trim().split_once('/')?;
    Some((a.trim().parse().ok()?, b.trim().parse().ok()?))
}

pub fn parse_line(line: &str) -> Option<MinerEvent> {
    let l = strip_timestamp(line);
    if let Some(rest) = l.strip_prefix("CPU: ") {
        return Some(MinerEvent::Cpu { summary: rest.trim().to_string() });
    }
    if let Some(rest) = l.strip_prefix("Scratchpad memory:") {
        let text = rest.trim().to_string();
        return Some(MinerEvent::Memory { over_l3: text.contains("L3 is only"), text });
    }
    if l.starts_with("The scratchpads do not fit in the L3 cache") {
        let suggested_threads = l
            .split("-t ")
            .nth(1)
            .and_then(|s| s.split(|c: char| !c.is_ascii_digit()).next())
            .and_then(|n| n.parse().ok());
        return Some(MinerEvent::L3Advice { suggested_threads });
    }
    if let Some(rest) = l.strip_prefix("Huge pages:") {
        let text = rest.trim().to_string();
        let status = if text.starts_with("all ") {
            HugePageStatus::All
        } else if text.starts_with("only ") {
            HugePageStatus::Partial
        } else if text.starts_with("off") {
            HugePageStatus::Off
        } else {
            HugePageStatus::None
        };
        return Some(MinerEvent::HugePages { status, text });
    }
    if let Some(rest) = l.strip_prefix("Why: ") {
        return Some(MinerEvent::HugePagesWhy { text: rest.trim().to_string() });
    }
    if let Some(rest) = l.strip_prefix("Fix: ") {
        return Some(MinerEvent::HugePagesFix { command: rest.trim().to_string() });
    }
    if let Some(rest) = l.strip_prefix("Hash code path:") {
        // "avx512vl (x86-64 ...), SHA-256: SHA-NI, self-test passed"
        let path = rest.split_whitespace().next().unwrap_or("").trim_end_matches(',').to_string();
        let sha256 = rest
            .split("SHA-256:")
            .nth(1)
            .and_then(|s| s.split(',').next())
            .map(|s| s.trim().to_string())
            .unwrap_or_default();
        return Some(MinerEvent::CodePath { path, sha256, selftest_passed: rest.contains("self-test passed") });
    }
    if let Some(url) = l.strip_prefix("Connected to ") {
        return Some(MinerEvent::Connected { url: url.trim().to_string() });
    }
    if l.contains("connection closed") || l.starts_with("Disconnected") {
        return Some(MinerEvent::Disconnected);
    }
    if let Some(user) = l.strip_prefix("Authorized as ") {
        return Some(MinerEvent::Authorized { user: user.trim().to_string() });
    }
    if let Some(rest) = l.strip_prefix("New job") {
        let height = rest
            .split("block ")
            .nth(1)
            .and_then(|s| s.split(|c: char| !c.is_ascii_digit()).next())
            .and_then(|n| n.parse().ok());
        return Some(MinerEvent::NewJob { height });
    }
    for (prefix, accepted) in [("accepted:", true), ("rejected:", false)] {
        if let Some(rest) = l.strip_prefix(prefix) {
            let mut parts = rest.split(',');
            let first = parts.next().unwrap_or("");
            let (acc, sub) = ratio(first.split('(').next().unwrap_or("")).unwrap_or((0, 0));
            let hashrate = rest.split(',').find_map(|p| parse_hashrate(p.split("BLOCK").next().unwrap_or(p)));
            return Some(MinerEvent::Share {
                accepted,
                accepted_total: acc,
                submitted_total: sub,
                hashrate,
                block_candidate: rest.contains("BLOCK CANDIDATE"),
            });
        }
    }
    if let Some(rest) = l.strip_prefix("Hashrate ") {
        let sections: Vec<&str> = rest.split('|').map(str::trim).collect();
        let rates: Vec<f64> = sections
            .first()
            .map(|s| s.split(',').filter_map(|p| parse_hashrate(p.split('(').next().unwrap_or(""))).collect())
            .unwrap_or_default();
        let (mut accepted, mut submitted, mut stale, mut efficiency) = (0, 0, 0, None);
        for s in &sections[1..] {
            if let Some(r) = s.strip_prefix("shares ") {
                if let Some((a, b)) = ratio(r.split_whitespace().next().unwrap_or("")) {
                    accepted = a;
                    submitted = b;
                }
                stale = r
                    .split(',')
                    .find(|p| p.contains("stale"))
                    .and_then(|p| p.split_whitespace().next())
                    .and_then(|n| n.parse().ok())
                    .unwrap_or(0);
            } else if let Some(e) = s.strip_prefix("efficiency ") {
                efficiency = e.trim_end_matches('%').trim().parse().ok();
            }
        }
        return Some(MinerEvent::Summary {
            hashrate_1m: rates.first().copied().unwrap_or(0.0),
            hashrate_15m: rates.get(1).copied(),
            accepted,
            submitted,
            stale,
            efficiency,
        });
    }
    let lower = l.to_ascii_lowercase();
    if lower.contains("error") || lower.contains("failed") || lower.contains("refus") {
        return Some(MinerEvent::Error { message: l.to_string() });
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    // Lines copied verbatim from the bsty-miner README.
    const SAMPLE: &str = "\
[19:18:44] Hash code path: avx512vl (x86-64 AVX-512VL rotates), SHA-256: SHA-NI, self-test passed
[19:18:44] 2 mining threads, CPUs: 0,1, priority 0
[19:18:44] Connected to stratum+tcp://127.0.0.1:39333
[19:18:44] Authorized as SbstyTestAddress.rig1
[19:18:44] Stratum difficulty set to 0.05
[19:18:44] New job 1: block 1500001, diff 0.05 (clean)
[19:18:52] accepted: 3/3 (100.00%), share diff 0.08 (pool 0.05), 2.10 kH/s
[19:18:55] Stratum connection closed by pool
[19:18:57] Connected to stratum+tcp://127.0.0.1:39333
[19:19:01] accepted: 9/9 (100.00%), share diff 4.246 (pool 0.05), 1.83 kH/s  BLOCK CANDIDATE
[19:19:04] Hashrate 1.87 kH/s (1m), 1.87 kH/s (15m) | shares 11/11 accepted, 1 stale | efficiency 91.7% | pool-side est. 1.80 kH/s | up 0m20s";

    #[test]
    fn parses_readme_output() {
        let mut stats = PoolStats::default();
        for line in SAMPLE.lines() {
            if let Some(e) = parse_line(line) {
                stats.apply(&e);
            }
        }
        assert!(stats.connected);
        assert_eq!(stats.code_path.as_deref(), Some("avx512vl"));
        assert_eq!(stats.sha256.as_deref(), Some("SHA-NI"));
        assert_eq!(stats.user.as_deref(), Some("SbstyTestAddress.rig1"));
        assert_eq!(stats.height, Some(1_500_001));
        assert_eq!(stats.block_candidates, 1);
        assert_eq!((stats.accepted, stats.submitted, stats.stale), (11, 11, 1));
        assert!((stats.hashrate - 1870.0).abs() < 1e-6);
        assert_eq!(stats.efficiency, Some(91.7));
    }

    #[test]
    fn share_line() {
        let e = parse_line("[19:18:52] accepted: 3/3 (100.00%), share diff 0.08 (pool 0.05), 2.10 kH/s").unwrap();
        assert_eq!(
            e,
            MinerEvent::Share {
                accepted: true,
                accepted_total: 3,
                submitted_total: 3,
                hashrate: Some(2100.0),
                block_candidate: false
            }
        );
    }

    #[test]
    fn hashrate_units() {
        assert_eq!(parse_hashrate("950 H/s"), Some(950.0));
        assert_eq!(parse_hashrate("1.5 MH/s"), Some(1_500_000.0));
        assert_eq!(parse_hashrate("fast"), None);
    }

    // Startup lines from bsty-miner 2b00363 (real output, see the module comment).
    #[test]
    fn parses_tuning_lines() {
        let mut st = PoolStats::default();
        for line in "\
[12:50:00] CPU: 16 logical, 8 physical cores, 1 L3 domain, 16 MB L3, 512 KB L2 per core
[12:50:00] Scratchpad memory: 16 x 2 MB = 32 MB (32 MB, L3 is only 16 MB)
[12:50:00]   The scratchpads do not fit in the L3 cache: fewer threads may hash faster (for example -t 8). Run --bench-sweep to measure.
[12:51:10] Huge pages: not in use, all 2 scratchpads on 4 KB pages. Huge pages are recommended: they raise the hashrate
[12:51:10]   Why: vm.nr_hugepages is 0 (0 free) and transparent huge pages are 'never'
[12:51:10]   Fix: sudo sysctl -w vm.nr_hugepages=2
[12:51:10]   bsty-miner --setup-hugepages explains each step; --bench-sweep measures the gain on this PC"
            .lines()
        {
            if let Some(e) = parse_line(line) {
                st.apply(&e);
            }
        }
        assert_eq!(
            st.cpu_summary.as_deref(),
            Some("16 logical, 8 physical cores, 1 L3 domain, 16 MB L3, 512 KB L2 per core")
        );
        assert!(st.over_l3);
        assert_eq!(st.l3_suggested_threads, Some(8));
        assert_eq!(st.hugepages, Some(HugePageStatus::None));
        assert_eq!(st.hugepages_fix.as_deref(), Some("sudo sysctl -w vm.nr_hugepages=2"));
        assert!(st.hugepages_why.as_deref().unwrap().contains("nr_hugepages is 0"));
        assert_eq!(st.last_error, None, "advice lines are not errors");

        let e = parse_line("[12:50:22] Huge pages: all 2 scratchpads on 2 MB pages (1 hugetlb, 1 THP)").unwrap();
        st.apply(&e);
        assert_eq!(st.hugepages, Some(HugePageStatus::All));
        assert_eq!(st.hugepages_fix, None, "a new summary clears the old fix");
        let e = parse_line("[12:51:15] Huge pages: only 1 of 2 scratchpads on 2 MB pages (1 hugetlb); the 1 on 4 KB pages lower the hashrate").unwrap();
        assert!(matches!(e, MinerEvent::HugePages { status: HugePageStatus::Partial, .. }));
        let e = parse_line("[12:50:37] Huge pages: off (--no-hugepages), 2 scratchpads on 4 KB pages").unwrap();
        assert!(matches!(e, MinerEvent::HugePages { status: HugePageStatus::Off, .. }));
        let e = parse_line("[12:50:00] Scratchpad memory: 2 x 2 MB = 4 MB (4 MB of 504 MB L3)").unwrap();
        st.apply(&e);
        assert!(!st.over_l3);
        assert_eq!(st.l3_suggested_threads, None);
    }

    #[test]
    fn ignores_noise() {
        assert_eq!(parse_line("[19:18:44] 2 mining threads, CPUs: 0,1, priority 0"), None);
    }
}
