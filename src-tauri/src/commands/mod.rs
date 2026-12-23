//! Tauri commands: the only way the UI can reach the node, the network or the disk.
//! Every command validates its input; none accepts a private key except
//! `import_paper_wallet`, which passes it straight to GlobalBoost Core.

pub mod ai;
pub mod app;
pub mod boostr;
pub mod content;
pub mod inscribe;
pub mod labels;
pub mod market;
pub mod miner;
pub mod multisig;
pub mod node;
pub mod ordinals;
pub mod payjoin;
pub mod privacy;
pub mod psbt;
pub mod rooms;
pub mod tor;
pub mod wallet;
