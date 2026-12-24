//! Typed wrappers for the node and wallet RPCs the app uses.

use crate::client::RpcClient;
use crate::error::RpcError;
use crate::types::*;
use bsty_chain::Amount;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

/// A transaction output reference (`txid:vout`).
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
pub struct OutPoint {
    pub txid: String,
    pub vout: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Recipient {
    pub address: String,
    pub amount: Amount,
}

/// Options for `walletcreatefundedpsbt`. With `add_inputs = false` only the inputs
/// the user picked (coin control) are used.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FundOptions {
    pub add_inputs: bool,
    /// Explicit fee rate in boost/vB. When `None`, `conf_target` is used.
    pub fee_rate_sat_vb: Option<f64>,
    pub conf_target: Option<u32>,
    /// Indexes of recipients that pay the fee ("send max" / subtract fee).
    pub subtract_fee_from: Vec<usize>,
    pub change_address: Option<String>,
    /// legacy, p2sh-segwit, bech32 or bech32m.
    pub change_type: Option<String>,
    /// Signal opt-in Replace-By-Fee so the fee can be bumped later.
    pub replaceable: bool,
    /// Place change at this output index (keeps the recipient at index 0).
    pub change_position: Option<u32>,
    pub include_watching: bool,
    /// nLockTime. GlobalBoost Core's own sends use the current height (anti-fee-sniping),
    /// so a transaction with it looks like any other wallet payment. `None` = 0.
    pub locktime: Option<u32>,
}

impl Default for FundOptions {
    fn default() -> Self {
        FundOptions {
            add_inputs: true,
            fee_rate_sat_vb: None,
            conf_target: Some(6),
            subtract_fee_from: vec![],
            change_address: None,
            change_type: None,
            replaceable: true,
            change_position: None,
            include_watching: false,
            locktime: None,
        }
    }
}

/// GlobalBoost Core accepts amounts as strings, which keeps all 8 decimals exact.
fn amount_json(a: Amount) -> Value {
    json!(a.to_core_string())
}

impl RpcClient {
    // ---------------------------------------------------------------- node
    pub async fn get_blockchain_info(&self) -> Result<BlockchainInfo, RpcError> {
        self.call("getblockchaininfo", json!([])).await
    }

    pub async fn get_network_info(&self) -> Result<NetworkInfo, RpcError> {
        self.call("getnetworkinfo", json!([])).await
    }

    pub async fn get_mining_info(&self) -> Result<MiningInfo, RpcError> {
        self.call("getmininginfo", json!([])).await
    }

    pub async fn uptime(&self) -> Result<u64, RpcError> {
        self.call("uptime", json!([])).await
    }

    pub async fn estimate_smart_fee(&self, blocks: u32) -> Result<FeeEstimate, RpcError> {
        self.call("estimatesmartfee", json!([blocks, "economical"])).await
    }

    pub async fn send_raw_transaction(&self, hex: &str) -> Result<String, RpcError> {
        self.call("sendrawtransaction", json!([hex])).await
    }

    pub async fn test_mempool_accept(&self, hex: &str) -> Result<Vec<MempoolAccept>, RpcError> {
        self.call("testmempoolaccept", json!([[hex]])).await
    }

    /// Test several raw transactions together, parents before children (a commit and
    /// its reveals). Nothing is broadcast.
    pub async fn test_mempool_accept_package(&self, hexes: &[String]) -> Result<Vec<MempoolAccept>, RpcError> {
        self.call("testmempoolaccept", json!([hexes])).await
    }

    /// Raw hex of any transaction the node can find (mempool, wallet, or `-txindex`).
    pub async fn get_raw_transaction(&self, txid: &str) -> Result<String, RpcError> {
        self.call("getrawtransaction", json!([txid, false])).await
    }

    /// The unspent output at `txid:vout`, or `None` when it is spent or unknown.
    pub async fn get_tx_out(&self, txid: &str, vout: u32, include_mempool: bool) -> Result<Option<Value>, RpcError> {
        self.call("gettxout", json!([txid, vout, include_mempool])).await
    }

    /// Mempool entry of a transaction, or an RPC error -5 when it is not in the mempool.
    pub async fn get_mempool_entry(&self, txid: &str) -> Result<Value, RpcError> {
        self.call("getmempoolentry", json!([txid])).await
    }

    pub async fn decode_psbt(&self, psbt: &str) -> Result<(DecodedPsbt, Value), RpcError> {
        let raw: Value = self.call("decodepsbt", json!([psbt])).await?;
        let typed = serde_json::from_value(raw.clone()).map_err(|e| RpcError::Decode { detail: e.to_string() })?;
        Ok((typed, raw))
    }

    pub async fn analyze_psbt(&self, psbt: &str) -> Result<AnalyzePsbt, RpcError> {
        self.call("analyzepsbt", json!([psbt])).await
    }

    pub async fn combine_psbt(&self, psbts: &[String]) -> Result<String, RpcError> {
        self.call("combinepsbt", json!([psbts])).await
    }

    pub async fn finalize_psbt(&self, psbt: &str) -> Result<FinalizedPsbt, RpcError> {
        self.call("finalizepsbt", json!([psbt, true])).await
    }

    /// Finalize but keep it a PSBT (`psbt` is set, `hex` is not), as PayJoin sends it.
    pub async fn finalize_psbt_keep(&self, psbt: &str) -> Result<FinalizedPsbt, RpcError> {
        self.call("finalizepsbt", json!([psbt, false])).await
    }

    pub async fn utxo_update_psbt(&self, psbt: &str) -> Result<String, RpcError> {
        self.call("utxoupdatepsbt", json!([psbt])).await
    }

    pub async fn create_psbt(
        &self,
        inputs: &[OutPoint],
        outputs: &[Recipient],
        locktime: u32,
        replaceable: bool,
    ) -> Result<String, RpcError> {
        let ins: Vec<Value> = inputs.iter().map(|u| json!({"txid": u.txid, "vout": u.vout})).collect();
        let outs: Vec<Value> = outputs.iter().map(|r| json!({ r.address.clone(): amount_json(r.amount) })).collect();
        self.call("createpsbt", json!([ins, outs, locktime, replaceable])).await
    }

    pub async fn get_descriptor_info(&self, descriptor: &str) -> Result<DescriptorInfo, RpcError> {
        self.call("getdescriptorinfo", json!([descriptor])).await
    }

    pub async fn derive_addresses(&self, descriptor: &str, range: Option<(u32, u32)>) -> Result<Vec<String>, RpcError> {
        match range {
            Some((a, b)) => self.call("deriveaddresses", json!([descriptor, [a, b]])).await,
            None => self.call("deriveaddresses", json!([descriptor])).await,
        }
    }

    pub async fn enumerate_signers(&self) -> Result<Vec<Signer>, RpcError> {
        let v: Value = self.call("enumeratesigners", json!([])).await?;
        serde_json::from_value(v.get("signers").cloned().unwrap_or(json!([])))
            .map_err(|e| RpcError::Decode { detail: e.to_string() })
    }

    // ------------------------------------------------------ wallet management
    pub async fn list_wallets(&self) -> Result<Vec<String>, RpcError> {
        self.call("listwallets", json!([])).await
    }

    /// Wallets present in the node's wallet folder (loaded or not).
    pub async fn list_wallet_dir(&self) -> Result<Vec<String>, RpcError> {
        let v: Value = self.call("listwalletdir", json!([])).await?;
        Ok(v.get("wallets")
            .and_then(Value::as_array)
            .map(|a| a.iter().filter_map(|w| w.get("name")?.as_str().map(String::from)).collect())
            .unwrap_or_default())
    }

    pub async fn load_wallet(&self, name: &str) -> Result<Value, RpcError> {
        self.call("loadwallet", json!([name])).await
    }

    pub async fn unload_wallet(&self, name: &str) -> Result<Value, RpcError> {
        self.call("unloadwallet", json!([name])).await
    }

    /// Create a descriptor wallet. `passphrase` encrypts it on creation (recommended).
    /// `blank` + `disable_private_keys` gives a watch-only wallet for multisig or hardware.
    pub async fn create_wallet(
        &self,
        name: &str,
        disable_private_keys: bool,
        blank: bool,
        passphrase: Option<&str>,
        external_signer: bool,
    ) -> Result<Value, RpcError> {
        self.call(
            "createwallet",
            json!([name, disable_private_keys, blank, passphrase.unwrap_or(""), false, true, true, external_signer]),
        )
        .await
    }

    // --------------------------------------------------------------- wallet
    pub async fn get_wallet_info(&self) -> Result<WalletInfo, RpcError> {
        self.wallet_call("getwalletinfo", json!([])).await
    }

    pub async fn get_balances(&self) -> Result<Balances, RpcError> {
        self.wallet_call("getbalances", json!([])).await
    }

    pub async fn list_unspent(&self, min_conf: u32, include_unsafe: bool) -> Result<Vec<Unspent>, RpcError> {
        self.wallet_call("listunspent", json!([min_conf, 9_999_999, [], include_unsafe])).await
    }

    pub async fn list_lock_unspent(&self) -> Result<Vec<LockedOutpoint>, RpcError> {
        self.wallet_call("listlockunspent", json!([])).await
    }

    /// Freeze (`unlock = false`) or unfreeze outputs. `persistent` survives node restarts.
    pub async fn lock_unspent(&self, unlock: bool, outpoints: &[OutPoint], persistent: bool) -> Result<bool, RpcError> {
        let list: Vec<Value> = outpoints.iter().map(|u| json!({"txid": u.txid, "vout": u.vout})).collect();
        self.wallet_call("lockunspent", json!([unlock, list, persistent])).await
    }

    pub async fn list_transactions(&self, count: u32, skip: u32) -> Result<Vec<WalletTx>, RpcError> {
        self.wallet_call("listtransactions", json!(["*", count, skip, true])).await
    }

    pub async fn get_transaction(&self, txid: &str) -> Result<Value, RpcError> {
        self.wallet_call("gettransaction", json!([txid, true, true])).await
    }

    pub async fn get_new_address(&self, label: &str, address_type: &str) -> Result<String, RpcError> {
        self.wallet_call("getnewaddress", json!([label, address_type])).await
    }

    pub async fn get_address_info(&self, address: &str) -> Result<AddressInfo, RpcError> {
        self.wallet_call("getaddressinfo", json!([address])).await
    }

    pub async fn set_label(&self, address: &str, label: &str) -> Result<Value, RpcError> {
        self.wallet_call("setlabel", json!([address, label])).await
    }

    pub async fn wallet_passphrase(&self, passphrase: &str, timeout_secs: u64) -> Result<Value, RpcError> {
        self.wallet_call("walletpassphrase", json!([passphrase, timeout_secs])).await
    }

    pub async fn wallet_lock(&self) -> Result<Value, RpcError> {
        self.wallet_call("walletlock", json!([])).await
    }

    pub async fn encrypt_wallet(&self, passphrase: &str) -> Result<Value, RpcError> {
        self.wallet_call("encryptwallet", json!([passphrase])).await
    }

    pub async fn backup_wallet(&self, destination: &str) -> Result<Value, RpcError> {
        self.wallet_call("backupwallet", json!([destination])).await
    }

    pub async fn import_descriptors(&self, requests: Vec<Value>) -> Result<Vec<ImportResult>, RpcError> {
        self.wallet_call("importdescriptors", json!([requests])).await
    }

    pub async fn list_descriptors(&self, private: bool) -> Result<Value, RpcError> {
        self.wallet_call("listdescriptors", json!([private])).await
    }

    pub async fn wallet_display_address(&self, address: &str) -> Result<Value, RpcError> {
        self.wallet_call("walletdisplayaddress", json!([address])).await
    }

    pub async fn wallet_create_funded_psbt(
        &self,
        inputs: &[OutPoint],
        recipients: &[Recipient],
        opts: &FundOptions,
    ) -> Result<FundedPsbt, RpcError> {
        if recipients.is_empty() {
            return Err(RpcError::Refused { reason: "Add at least one recipient.".into() });
        }
        let ins: Vec<Value> = inputs.iter().map(|u| json!({"txid": u.txid, "vout": u.vout})).collect();
        // An array of single-key objects keeps the order the user entered.
        let outs: Vec<Value> = recipients.iter().map(|r| json!({ r.address.clone(): amount_json(r.amount) })).collect();
        let mut o = Map::new();
        o.insert("add_inputs".into(), json!(opts.add_inputs));
        o.insert("includeWatching".into(), json!(opts.include_watching));
        o.insert("replaceable".into(), json!(opts.replaceable));
        o.insert("lockUnspents".into(), json!(false));
        if let Some(fr) = opts.fee_rate_sat_vb {
            if !(fr.is_finite() && fr > 0.0 && fr <= 10_000.0) {
                return Err(RpcError::Refused { reason: format!("Fee rate {fr} boost/vB looks wrong.") });
            }
            o.insert("fee_rate".into(), json!(fr));
        } else if let Some(t) = opts.conf_target {
            o.insert("conf_target".into(), json!(t));
            o.insert("estimate_mode".into(), json!("economical"));
        }
        if !opts.subtract_fee_from.is_empty() {
            o.insert("subtractFeeFromOutputs".into(), json!(opts.subtract_fee_from));
        }
        if let Some(c) = &opts.change_address {
            o.insert("changeAddress".into(), json!(c));
        } else if let Some(t) = &opts.change_type {
            o.insert("change_type".into(), json!(t));
        }
        if let Some(p) = opts.change_position {
            o.insert("changePosition".into(), json!(p));
        }
        let locktime = opts.locktime.unwrap_or(0);
        self.wallet_call("walletcreatefundedpsbt", json!([ins, outs, locktime, Value::Object(o), true])).await
    }

    /// Sign what this wallet can sign. Returns the updated PSBT; `complete` when every input is signed.
    pub async fn wallet_process_psbt(&self, psbt: &str, sign: bool) -> Result<ProcessedPsbt, RpcError> {
        self.wallet_call("walletprocesspsbt", json!([psbt, sign, "DEFAULT", true])).await
    }

    /// Sign a marketplace sell offer: `SINGLE|ANYONECANPAY`, so the signature covers one
    /// input and the output at the same position and a buyer can add the rest. Only call
    /// this for a PSBT checked to have exactly that one input and output: on any other
    /// input the wallet owns, this signature type would give the coin away.
    /// No key derivation paths (the offer is published) and not finalised.
    pub async fn wallet_sign_sell_offer(&self, psbt: &str) -> Result<ProcessedPsbt, RpcError> {
        self.wallet_call("walletprocesspsbt", json!([psbt, true, "SINGLE|ANYONECANPAY", false, false])).await
    }

    /// Sign this wallet's inputs of a marketplace purchase, covering the whole transaction
    /// (`DEFAULT`: every input and output). Finalised like the marketplace's own command
    /// does, and without key derivation paths, because the result is pasted into a website.
    pub async fn wallet_sign_purchase(&self, psbt: &str) -> Result<ProcessedPsbt, RpcError> {
        self.wallet_call("walletprocesspsbt", json!([psbt, true, "DEFAULT", false, true])).await
    }

    /// Sign a message with the key of a legacy address (deterministic, RFC 6979).
    pub async fn sign_message(&self, address: &str, message: &str) -> Result<String, RpcError> {
        self.wallet_call("signmessage", json!([address, message])).await
    }

    pub async fn psbt_bump_fee(&self, txid: &str, fee_rate_sat_vb: f64) -> Result<Value, RpcError> {
        self.wallet_call("psbtbumpfee", json!([txid, {"fee_rate": fee_rate_sat_vb}])).await
    }

    // ---------------------------------------------------------------- mining
    /// Start (threads > 0) or stop the node's built-in yescrypt miner (GlobalBoost Core 25.1+).
    pub async fn set_generate(&self, generate: bool, threads: i32, address: Option<&str>) -> Result<Value, RpcError> {
        match address {
            Some(a) if generate => self.call("setgenerate", json!([true, threads, a])).await,
            _ => self.call("setgenerate", json!([generate, threads])).await,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::client::test_server;
    use crate::{Auth, RpcConfig};

    #[tokio::test]
    async fn funded_psbt_keeps_output_order_and_coin_control() {
        let (url, mut rx) = test_server::spawn(vec![(
            200,
            r#"{"result":{"psbt":"cHNidP8=","fee":0.0000141,"changepos":1},"error":null,"id":1}"#.into(),
        )])
        .await;
        let c = RpcClient::new(&RpcConfig {
            url,
            auth: Auth::UserPass { user: "u".into(), password: "p".into() },
            proxy: None,
            timeout_secs: 10,
        })
        .unwrap()
        .for_wallet("main");
        let opts = FundOptions {
            add_inputs: false,
            fee_rate_sat_vb: Some(2.5),
            change_position: Some(1),
            ..Default::default()
        };
        let r = c
            .wallet_create_funded_psbt(
                &[OutPoint { txid: "aa".repeat(32), vout: 1 }],
                &[
                    Recipient { address: "gb1qfirst".into(), amount: Amount(150_000_000) },
                    Recipient { address: "Ysecond".into(), amount: Amount(30_000_000) },
                ],
                &opts,
            )
            .await
            .unwrap();
        assert_eq!(r.fee, Amount(1410));
        let req = rx.recv().await.unwrap();
        let p = &req.body["params"];
        assert_eq!(p[0][0]["vout"], 1);
        assert_eq!(p[1][0]["gb1qfirst"], "1.50000000");
        assert_eq!(p[1][1]["Ysecond"], "0.30000000");
        assert_eq!(p[3]["add_inputs"], false);
        assert_eq!(p[3]["fee_rate"], 2.5);
        assert_eq!(p[3]["changePosition"], 1);
        assert!(p[3].get("conf_target").is_none());
    }

    #[test]
    fn amounts_serialize_exactly() {
        assert_eq!(amount_json(Amount(30_000_000)), json!("0.30000000"));
        assert_eq!(amount_json(Amount(1)), json!("0.00000001"));
        assert_eq!(amount_json(Amount(2_099_999_997_690_000)), json!("20999999.97690000"));
    }
}
