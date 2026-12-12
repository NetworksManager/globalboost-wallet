//! Mining support.
//!
//! * **Solo** mining uses the yescrypt miner built into GlobalBoost Core 25.1+
//!   (`setgenerate` / `getmininginfo`); see `bsty-rpc`.
//! * **Pool** mining runs the bundled `bsty-miner` binary (GlobalBoost/bsty-miner)
//!   as a child process. This crate starts and stops it, keeps the last log lines
//!   and turns its status lines into a [`PoolStats`] snapshot the UI can show.

//! * **Tuning**: [`BenchSweep`] runs `bsty-miner --bench-sweep` and turns its report into a
//!   [`SweepResult`] (threads, CPU list, what pinning and huge pages are worth);
//!   [`hugepage_setup`] runs `--setup-hugepages` and returns its advice.

mod parser;
mod supervisor;
mod sweep;

pub use parser::{parse_hashrate, parse_line, HugePageStatus, MinerEvent, PoolStats};
pub use supervisor::{MinerError, Placement, PoolConfig, PoolMiner, PoolSnapshot};
pub use sweep::{
    hugepage_setup, parse_sweep_report, parse_sweep_step, BenchSweep, HugePageSetup, SweepOptions, SweepResult,
    SweepSnapshot, SweepStep,
};
