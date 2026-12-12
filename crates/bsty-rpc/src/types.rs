//! Typed replies for the RPC calls the wallet uses. Amounts are converted from
//! GlobalBoost Core's decimal numbers to integer boosts on the way in.
//! Unknown fields are ignored and most fields default, so newer node versions
//! that add fields keep working.

use bsty_chain::Amount;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;

fn boosts<'de, D: Deserializer<'de>>(d: D) -> Result<Amount, D::Error> {
    let v = f64::deserialize(d)?;
    Ok(Amount::from_core(v))
}

fn opt_boosts<'de, D: Deserializer<'de>>(d: D) -> Result<Option<Amount>, D::Error> {
    let v = Option::<f64>::deserialize(d)?;
    Ok(v.map(Amount::from_core))
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct BlockchainInfo {
    pub chain: String,
    pub blocks: u64,
    pub headers: u64,
    pub bestblockhash: String,
    pub difficulty: f64,
    pub time: u64,
    pub mediantime: u64,
    pub verificationprogress: f64,
    pub initialblockdownload: bool,
    pub size_on_disk: u64,
    pub pruned: bool,
    pub warnings: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct NetworkEntry {
    pub name: String,
    pub limited: bool,
    pub reachable: bool,
    pub proxy: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct NetworkInfo {
    pub version: u64,
    pub subversion: String,
    pub protocolversion: u64,
    pub connections: u32,
    pub connections_in: u32,
    pub connections_out: u32,
    pub networkactive: bool,
    pub networks: Vec<NetworkEntry>,
    pub relayfee: f64,
    pub warnings: Value,
}

impl NetworkInfo {
    /// True when the node can reach onion peers (it has a Tor proxy configured).
    pub fn onion_reachable(&self) -> bool {
        self.networks.iter().any(|n| n.name == "onion" && n.reachable)
    }

    /// True when the node can only talk to peers through a proxy (Tor) or private
    /// overlays: every reachable IPv4/IPv6 network has a proxy set. Transactions it
    /// relays then do not reveal the computer's IP address to peers.
    pub fn peers_only_via_proxy(&self) -> bool {
        self.networkactive
            && self
                .networks
                .iter()
                .filter(|n| n.name == "ipv4" || n.name == "ipv6")
                .all(|n| !n.reachable || !n.proxy.trim().is_empty())
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct WalletInfo {
    pub walletname: String,
    pub walletversion: u64,
    pub format: String,
    pub txcount: u64,
    pub keypoolsize: u64,
    /// Present only for encrypted wallets: 0 when locked, otherwise unlock expiry time.
    pub unlocked_until: Option<u64>,
    pub private_keys_enabled: bool,
    pub avoid_reuse: bool,
    pub scanning: Value,
    pub descriptors: bool,
    pub external_signer: bool,
}

impl WalletInfo {
    pub fn is_encrypted(&self) -> bool {
        self.unlocked_until.is_some()
    }
    pub fn is_locked(&self) -> bool {
        self.unlocked_until == Some(0)
    }
    pub fn is_watch_only(&self) -> bool {
        !self.private_keys_enabled
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct BalanceSet {
    #[serde(deserialize_with = "boosts")]
    pub trusted: Amount,
    #[serde(deserialize_with = "boosts")]
    pub untrusted_pending: Amount,
    #[serde(deserialize_with = "boosts")]
    pub immature: Amount,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct Balances {
    pub mine: BalanceSet,
    #[serde(default)]
    pub watchonly: Option<BalanceSet>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Unspent {
    pub txid: String,
    pub vout: u32,
    #[serde(default)]
    pub address: Option<String>,
    #[serde(default)]
    pub label: Option<String>,
    #[serde(rename = "scriptPubKey", default)]
    pub script_pub_key: String,
    #[serde(deserialize_with = "boosts")]
    pub amount: Amount,
    pub confirmations: i64,
    #[serde(default)]
    pub spendable: bool,
    #[serde(default)]
    pub solvable: bool,
    #[serde(default)]
    pub safe: bool,
    #[serde(default)]
    pub desc: Option<String>,
    #[serde(default)]
    pub reused: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LockedOutpoint {
    pub txid: String,
    pub vout: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WalletTx {
    #[serde(default)]
    pub address: Option<String>,
    pub category: String,
    #[serde(deserialize_with = "boosts")]
    pub amount: Amount,
    #[serde(default)]
    pub label: Option<String>,
    #[serde(default)]
    pub vout: u32,
    #[serde(default, deserialize_with = "opt_boosts")]
    pub fee: Option<Amount>,
    pub confirmations: i64,
    #[serde(default)]
    pub generated: bool,
    #[serde(default)]
    pub blockhash: Option<String>,
    #[serde(default)]
    pub blockheight: Option<u64>,
    #[serde(default)]
    pub blocktime: Option<u64>,
    pub txid: String,
    pub time: u64,
    #[serde(default, rename = "bip125-replaceable")]
    pub bip125_replaceable: Option<String>,
    #[serde(default)]
    pub abandoned: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct InternalMiner {
    pub generate: bool,
    pub genproclimit: i64,
    pub hashespersec: f64,
    pub state: String,
    pub address: String,
    pub blocksfound: u64,
    pub blocksstale: u64,
    pub lastblockhash: Option<String>,
    pub lastblockheight: Option<u64>,
    pub lastblocktime: Option<u64>,
    pub totalhashes: u64,
    pub codepath: String,
    pub sha256: String,
    pub uptime: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct MiningInfo {
    pub blocks: u64,
    pub difficulty: f64,
    pub networkhashps: f64,
    pub pooledtx: u64,
    pub chain: String,
    /// Present on GlobalBoost Core 25.1+ (built-in miner). `None` on older nodes.
    pub internalminer: Option<InternalMiner>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FundedPsbt {
    pub psbt: String,
    #[serde(deserialize_with = "boosts")]
    pub fee: Amount,
    pub changepos: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProcessedPsbt {
    pub psbt: String,
    pub complete: bool,
    #[serde(default)]
    pub hex: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FinalizedPsbt {
    #[serde(default)]
    pub psbt: Option<String>,
    #[serde(default)]
    pub hex: Option<String>,
    pub complete: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct DescriptorInfo {
    pub descriptor: String,
    pub checksum: String,
    pub isrange: bool,
    pub issolvable: bool,
    pub hasprivatekeys: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct ImportResult {
    pub success: bool,
    pub warnings: Vec<String>,
    pub error: Option<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct AddressInfo {
    pub address: String,
    #[serde(rename = "scriptPubKey")]
    pub script_pub_key: String,
    pub ismine: bool,
    pub iswatchonly: bool,
    pub solvable: bool,
    pub desc: Option<String>,
    pub ischange: bool,
    pub labels: Vec<String>,
    pub hdkeypath: Option<String>,
    pub hdmasterfingerprint: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct FeeEstimate {
    /// BSTY per kvB.
    pub feerate: Option<f64>,
    pub blocks: u32,
    pub errors: Vec<String>,
}

impl FeeEstimate {
    pub fn sat_per_vbyte(&self) -> Option<f64> {
        self.feerate.map(|r| ((r * 100_000_000.0 / 1000.0) * 100.0).round() / 100.0)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct Signer {
    pub fingerprint: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct MempoolAccept {
    pub txid: String,
    pub allowed: Option<bool>,
    #[serde(rename = "reject-reason")]
    pub reject_reason: Option<String>,
    pub vsize: Option<u64>,
}

// ---- decodepsbt (subset the wallet reads; the raw JSON is also kept for display) ----

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct ScriptPubKey {
    pub hex: String,
    pub address: Option<String>,
    #[serde(rename = "type")]
    pub kind: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct TxOut {
    #[serde(deserialize_with = "boosts")]
    pub value: Amount,
    pub n: u32,
    #[serde(rename = "scriptPubKey")]
    pub script_pub_key: ScriptPubKey,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct TxIn {
    pub txid: Option<String>,
    pub vout: Option<u32>,
    pub sequence: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct DecodedTx {
    pub txid: String,
    pub version: i64,
    pub locktime: u64,
    pub vsize: u64,
    pub vin: Vec<TxIn>,
    pub vout: Vec<TxOut>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct WitnessUtxo {
    #[serde(deserialize_with = "boosts")]
    pub amount: Amount,
    #[serde(rename = "scriptPubKey")]
    pub script_pub_key: ScriptPubKey,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct PsbtInput {
    pub witness_utxo: Option<WitnessUtxo>,
    pub non_witness_utxo: Option<DecodedTx>,
    pub partial_signatures: Option<Value>,
    #[serde(rename = "final_scriptSig")]
    pub final_scriptsig: Option<Value>,
    pub final_scriptwitness: Option<Vec<String>>,
    pub taproot_key_path_sig: Option<String>,
    pub bip32_derivs: Option<Vec<Value>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct PsbtOutput {
    pub bip32_derivs: Option<Vec<Value>>,
    pub taproot_bip32_derivs: Option<Vec<Value>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct DecodedPsbt {
    pub tx: DecodedTx,
    pub inputs: Vec<PsbtInput>,
    pub outputs: Vec<PsbtOutput>,
    #[serde(deserialize_with = "opt_boosts")]
    pub fee: Option<Amount>,
}

impl DecodedPsbt {
    /// Value of input `i`, from the witness UTXO or the full previous transaction.
    pub fn input_value(&self, i: usize) -> Option<Amount> {
        let input = self.inputs.get(i)?;
        if let Some(w) = &input.witness_utxo {
            return Some(w.amount);
        }
        let prev = input.non_witness_utxo.as_ref()?;
        let vout = self.tx.vin.get(i)?.vout? as usize;
        prev.vout.get(vout).map(|o| o.value)
    }

    pub fn is_input_signed(&self, i: usize) -> bool {
        self.inputs.get(i).is_some_and(|inp| {
            inp.final_scriptsig.is_some()
                || inp.final_scriptwitness.is_some()
                || inp.taproot_key_path_sig.is_some()
                || inp.partial_signatures.as_ref().is_some_and(|p| p.as_object().is_some_and(|o| !o.is_empty()))
        })
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct AnalyzePsbt {
    pub inputs: Vec<Value>,
    pub estimated_vsize: Option<u64>,
    pub estimated_feerate: Option<f64>,
    #[serde(deserialize_with = "opt_boosts")]
    pub fee: Option<Amount>,
    pub next: String,
    pub error: Option<String>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_core_amounts_into_boosts() {
        let u: Unspent = serde_json::from_str(
            r#"{"txid":"ab","vout":1,"address":"gb1q...","scriptPubKey":"0014","amount":0.30000000,
                "confirmations":12,"spendable":true,"solvable":true,"safe":true,"desc":"wpkh(...)"}"#,
        )
        .unwrap();
        assert_eq!(u.amount, Amount(30_000_000));
        let b: Balances =
            serde_json::from_str(r#"{"mine":{"trusted":1.5,"untrusted_pending":0,"immature":347}}"#).unwrap();
        assert_eq!(b.mine.immature, Amount(34_700_000_000));
    }

    #[test]
    fn mining_info_with_internal_miner() {
        let m: MiningInfo = serde_json::from_str(
            r#"{"blocks":10,"difficulty":0.5,"networkhashps":1200.0,"pooledtx":0,"chain":"main",
               "internalminer":{"generate":true,"genproclimit":4,"hashespersec":2100.5,"state":"mining",
               "address":"gb1q","blocksfound":2,"blocksstale":0,"totalhashes":100,"codepath":"avx2",
               "sha256":"shani","uptime":30}}"#,
        )
        .unwrap();
        let im = m.internalminer.unwrap();
        assert!(im.generate);
        assert_eq!(im.state, "mining");
    }

    #[test]
    fn signed_input_detected_with_core_field_names() {
        // GlobalBoost Core writes "final_scriptSig" (capital S) and "final_scriptwitness".
        let p: DecodedPsbt = serde_json::from_str(
            r#"{"tx":{"txid":"ab","vin":[{"txid":"cd","vout":0,"sequence":4294967293},{"txid":"ef","vout":1,"sequence":4294967293}],"vout":[]},
               "inputs":[{"final_scriptSig":{"asm":"","hex":"00"}},{"final_scriptwitness":["30440220"]}],"outputs":[]}"#,
        )
        .unwrap();
        assert!(p.is_input_signed(0) && p.is_input_signed(1));
    }

    #[test]
    fn proxy_only_peers() {
        let n = |json: &str| serde_json::from_str::<NetworkInfo>(json).unwrap();
        let tor = n(r#"{"networkactive":true,"networks":[
            {"name":"ipv4","limited":false,"reachable":true,"proxy":"127.0.0.1:9050"},
            {"name":"ipv6","limited":false,"reachable":true,"proxy":"127.0.0.1:9050"},
            {"name":"onion","limited":false,"reachable":true,"proxy":"127.0.0.1:9050"}]}"#);
        assert!(tor.peers_only_via_proxy());
        let onion_only = n(r#"{"networkactive":true,"networks":[
            {"name":"ipv4","limited":true,"reachable":false,"proxy":""},
            {"name":"onion","limited":false,"reachable":true,"proxy":"127.0.0.1:9050"}]}"#);
        assert!(onion_only.peers_only_via_proxy());
        let clear = n(r#"{"networkactive":true,"networks":[
            {"name":"ipv4","limited":false,"reachable":true,"proxy":""}]}"#);
        assert!(!clear.peers_only_via_proxy());
    }

    #[test]
    fn wallet_lock_state() {
        let w: WalletInfo =
            serde_json::from_str(r#"{"walletname":"a","unlocked_until":0,"private_keys_enabled":true}"#).unwrap();
        assert!(w.is_encrypted() && w.is_locked());
        let w: WalletInfo = serde_json::from_str(r#"{"walletname":"a","private_keys_enabled":false}"#).unwrap();
        assert!(!w.is_encrypted() && w.is_watch_only());
    }
}
