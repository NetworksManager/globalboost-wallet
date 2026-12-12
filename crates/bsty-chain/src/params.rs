use serde::{Deserialize, Serialize};
use std::fmt;
use std::str::FromStr;

/// The four chains GlobalBoost Core knows about.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Network {
    Mainnet,
    Testnet,
    Signet,
    Regtest,
}

impl Network {
    pub const ALL: [Network; 4] = [Network::Mainnet, Network::Testnet, Network::Signet, Network::Regtest];

    pub fn params(self) -> &'static ChainParams {
        match self {
            Network::Mainnet => &MAINNET,
            Network::Testnet => &TESTNET,
            Network::Signet => &SIGNET,
            Network::Regtest => &REGTEST,
        }
    }

    /// The `chain` value GlobalBoost Core reports in `getblockchaininfo`.
    pub fn core_chain_name(self) -> &'static str {
        match self {
            Network::Mainnet => "main",
            Network::Testnet => "test",
            Network::Signet => "signet",
            Network::Regtest => "regtest",
        }
    }

    pub fn from_core_chain_name(name: &str) -> Option<Network> {
        Network::ALL.into_iter().find(|n| n.core_chain_name() == name)
    }
}

impl fmt::Display for Network {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Network::Mainnet => "mainnet",
            Network::Testnet => "testnet",
            Network::Signet => "signet",
            Network::Regtest => "regtest",
        })
    }
}

impl FromStr for Network {
    type Err = String;
    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s.to_ascii_lowercase().as_str() {
            "mainnet" | "main" => Ok(Network::Mainnet),
            "testnet" | "test" | "testnet3" => Ok(Network::Testnet),
            "signet" => Ok(Network::Signet),
            "regtest" => Ok(Network::Regtest),
            other => Err(format!("unknown network '{other}'")),
        }
    }
}

/// Consensus and encoding constants for one GlobalBoost chain.
#[derive(Debug, Clone, Serialize)]
pub struct ChainParams {
    pub network: Network,
    /// Version byte of legacy pay-to-public-key-hash addresses (`Y...` / `X...` on mainnet).
    pub p2pkh_prefix: u8,
    /// Version byte of pay-to-script-hash addresses.
    pub p2sh_prefix: u8,
    /// Version byte of Wallet Import Format private keys written by GlobalBoost Core 25+.
    pub wif_prefix: u8,
    /// WIF version bytes used by GlobalBoost-Y 0.16 / 0.17. Readable, never written.
    pub legacy_wif_prefixes: &'static [u8],
    /// Human readable part of SegWit and Taproot addresses.
    pub bech32_hrp: &'static str,
    pub xpub_version: [u8; 4],
    pub xprv_version: [u8; 4],
    pub p2p_port: u16,
    pub rpc_port: u16,
    pub onion_port: u16,
    /// Sub-directory of the data directory (`""` for mainnet).
    pub data_subdir: &'static str,
    pub coinbase_maturity: u32,
    /// Height Taproot became enforceable (mainnet: min_activation_height 443000).
    pub taproot_min_height: u32,
    pub segwit_height: u32,
    pub ticker: &'static str,
    pub uri_scheme: &'static str,
    /// Blocks between reward halvings (`consensus.nSubsidyHalvingInterval`).
    pub halving_interval: u32,
    /// Target seconds between blocks (`consensus.nPowTargetSpacing`).
    pub target_spacing_secs: u32,
}

/// Blocks below this height paid 347 BSTY on every network (`GetBlockSubsidy`).
pub const EARLY_REWARD_HEIGHT: u64 = 17_291;

impl ChainParams {
    /// New coins in the block at `height`, the same rule as GlobalBoost Core's
    /// `GetBlockSubsidy`: 347 BSTY below height 17,291, then 50 BSTY halving every
    /// `halving_interval` blocks (counted from height 0).
    pub fn block_subsidy(&self, height: u64) -> crate::Amount {
        const COIN: i64 = 100_000_000;
        let halvings = height / self.halving_interval as u64;
        if halvings >= 64 {
            return crate::Amount::from_boost(0);
        }
        if height < EARLY_REWARD_HEIGHT {
            return crate::Amount::from_boost(347 * COIN);
        }
        crate::Amount::from_boost((50 * COIN) >> halvings)
    }

    pub fn blocks_per_day(&self) -> f64 {
        86_400.0 / self.target_spacing_secs as f64
    }
}

pub static MAINNET: ChainParams = ChainParams {
    network: Network::Mainnet,
    p2pkh_prefix: 77,
    p2sh_prefix: 139,
    wif_prefix: 128,
    legacy_wif_prefixes: &[0xD0, 0xCD],
    bech32_hrp: "gb",
    xpub_version: [0x04, 0x88, 0xB2, 0x1E],
    xprv_version: [0x04, 0x88, 0xAD, 0xE4],
    p2p_port: 8226,
    rpc_port: 8225,
    onion_port: 8227,
    data_subdir: "",
    coinbase_maturity: 100,
    taproot_min_height: 443_000,
    segwit_height: 239_904,
    ticker: "BSTY",
    uri_scheme: "globalboost",
    halving_interval: 240000,
    target_spacing_secs: 600,
};

pub static TESTNET: ChainParams = ChainParams {
    network: Network::Testnet,
    p2pkh_prefix: 65,
    p2sh_prefix: 196,
    wif_prefix: 193,
    legacy_wif_prefixes: &[],
    bech32_hrp: "tb",
    xpub_version: [0x04, 0x35, 0x87, 0xCF],
    xprv_version: [0x04, 0x35, 0x83, 0x94],
    p2p_port: 18226,
    rpc_port: 18225,
    onion_port: 18227,
    data_subdir: "testnet3",
    coinbase_maturity: 100,
    taproot_min_height: 0,
    segwit_height: 834_624,
    ticker: "tBSTY",
    uri_scheme: "globalboost",
    halving_interval: 210000,
    target_spacing_secs: 600,
};

pub static SIGNET: ChainParams = ChainParams {
    network: Network::Signet,
    p2pkh_prefix: 111,
    p2sh_prefix: 196,
    wif_prefix: 239,
    legacy_wif_prefixes: &[],
    bech32_hrp: "tb",
    xpub_version: [0x04, 0x35, 0x87, 0xCF],
    xprv_version: [0x04, 0x35, 0x83, 0x94],
    p2p_port: 38226,
    rpc_port: 38225,
    onion_port: 38227,
    data_subdir: "signet",
    coinbase_maturity: 100,
    taproot_min_height: 0,
    segwit_height: 1,
    ticker: "sBSTY",
    uri_scheme: "globalboost",
    halving_interval: 240000,
    target_spacing_secs: 600,
};

pub static REGTEST: ChainParams = ChainParams {
    network: Network::Regtest,
    p2pkh_prefix: 111,
    p2sh_prefix: 196,
    wif_prefix: 239,
    legacy_wif_prefixes: &[],
    bech32_hrp: "gbrt",
    xpub_version: [0x04, 0x35, 0x87, 0xCF],
    xprv_version: [0x04, 0x35, 0x83, 0x94],
    p2p_port: 18444,
    rpc_port: 18443,
    onion_port: 18445,
    data_subdir: "regtest",
    coinbase_maturity: 100,
    taproot_min_height: 0,
    segwit_height: 0,
    ticker: "rBSTY",
    uri_scheme: "globalboost",
    halving_interval: 150,
    target_spacing_secs: 600,
};

impl ChainParams {
    /// Name of the default data directory folder on each platform.
    /// Windows: `%APPDATA%\GlobalBoost`, macOS: `~/Library/Application Support/GlobalBoost`,
    /// Linux and others: `~/.globalboost`.
    pub fn default_datadir_name() -> &'static str {
        if cfg!(any(target_os = "windows", target_os = "macos")) {
            "GlobalBoost"
        } else {
            ".globalboost"
        }
    }

    /// Path of the RPC cookie relative to the data directory.
    pub fn cookie_relative_path(&self) -> String {
        if self.data_subdir.is_empty() {
            ".cookie".to_string()
        } else {
            format!("{}/.cookie", self.data_subdir)
        }
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn block_subsidy_matches_core() {
        let m = Network::Mainnet.params();
        // 347 BSTY before height 17,291 on every network.
        assert_eq!(m.block_subsidy(1).to_boost(), 347 * 100_000_000);
        assert_eq!(m.block_subsidy(17_290).to_boost(), 347 * 100_000_000);
        assert_eq!(m.block_subsidy(17_291).to_boost(), 50 * 100_000_000);
        // Halvings count from height 0 every 240,000 blocks.
        assert_eq!(m.block_subsidy(239_999).to_boost(), 50 * 100_000_000);
        assert_eq!(m.block_subsidy(240_000).to_boost(), 25 * 100_000_000);
        assert_eq!(m.block_subsidy(470_312).to_boost(), 25 * 100_000_000);
        assert_eq!(m.block_subsidy(480_000).to_boost(), 1_250_000_000);
        assert_eq!(m.block_subsidy(240_000 * 64).to_boost(), 0);
        // Regtest halves every 150 blocks, but the 347 rule comes first (as in Core).
        assert_eq!(Network::Regtest.params().block_subsidy(200).to_boost(), 347 * 100_000_000);
        assert_eq!(m.blocks_per_day(), 144.0);
    }

    use super::*;

    #[test]
    fn ports_match_globalboost_core() {
        assert_eq!(MAINNET.rpc_port, 8225);
        assert_eq!(MAINNET.p2p_port, 8226);
        assert_eq!(TESTNET.rpc_port, 18225);
        assert_eq!(REGTEST.rpc_port, 18443);
    }

    #[test]
    fn network_names_round_trip() {
        for n in Network::ALL {
            assert_eq!(Network::from_core_chain_name(n.core_chain_name()), Some(n));
            assert_eq!(n.to_string().parse::<Network>().unwrap(), n);
        }
    }

    #[test]
    fn cookie_paths() {
        assert_eq!(MAINNET.cookie_relative_path(), ".cookie");
        assert_eq!(TESTNET.cookie_relative_path(), "testnet3/.cookie");
    }
}
