//! Inscribing with GlobalBoost Core: fund and sign the commit with the wallet's own keys,
//! build and sign the reveals, test everything together, then broadcast.
//!
//! The app's Inscribe screen and the regtest integration test both drive this module, so
//! the code that is tested against a real node is the code users run.
//!
//! ```text
//! prepare()   Core funds the commit (coin control or the wallet's own selection,
//!             never touching inscribed or frozen coins). Nothing is signed. The reveals
//!             are built against the unsigned commit for review.
//! sign()      Core signs the commit. The reveals are rebuilt against the final commit,
//!             each signed by its session key (wiped at once), and parent and fee-carrier
//!             inputs are signed by Core.
//! test()      testmempoolaccept on the whole package.
//! broadcast() commit first, then the reveals in order.
//! ```

use crate::envelope::{Inscription, InscriptionId};
use crate::inscribe::{
    psbt_base64, psbt_from_base64, recovery_psbt, script_kind, tx_from_hex, tx_to_hex, Batch, BatchRequest,
    InscribeError, ItemRequest, ParentSpec, RecoveryInput, RecoveryKey,
};
use crate::transfer::ScriptKind;
use bitcoin::{Amount, OutPoint, ScriptBuf, Transaction, TxOut, Txid};
use bsty_chain::{Address, Network};
use bsty_rpc::types::MempoolAccept;
use bsty_rpc::{FundOptions, Recipient, RpcClient, RpcError};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use std::str::FromStr;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum FlowError {
    #[error(transparent)]
    Rpc(#[from] RpcError),
    #[error(transparent)]
    Inscribe(#[from] InscribeError),
    #[error("{0}")]
    Refused(String),
}

impl FlowError {
    fn refused(m: impl Into<String>) -> FlowError {
        FlowError::Refused(m.into())
    }
}

/// One inscription to create. `destination: None` sends it to a new Taproot address of
/// this wallet.
#[derive(Debug, Clone)]
pub struct ItemPlan {
    pub inscription: Inscription,
    pub destination: Option<String>,
}

#[derive(Debug, Clone)]
pub struct PrepareOptions {
    pub items: Vec<ItemPlan>,
    pub postage: u64,
    /// boost/vB for the commit and every reveal.
    pub fee_rate: f64,
    /// Parent inscription held by this wallet, with its current boost point.
    pub parent: Option<(InscriptionId, OutPoint, u64)>,
    /// Coin control for the commit. Empty: the wallet picks uninscribed coins itself.
    pub inputs: Vec<OutPoint>,
    /// Outpoints that must never fund the commit (coins holding inscriptions).
    pub exclude: BTreeSet<OutPoint>,
    /// Reinscribe: put the new inscription on the boost of an inscription this wallet holds
    /// (id, its output, offset of the boost). One inscription, no parent.
    pub reinscribe: Option<(InscriptionId, OutPoint, u64)>,
}

/// A prepared batch: unsigned commit and reveal previews, session keys in memory.
#[derive(Debug)]
pub struct Prepared {
    pub batch: Batch,
    pub network: Network,
    /// Base64 PSBT from `walletcreatefundedpsbt`, not signed.
    pub commit_psbt: String,
    pub commit_fee: u64,
    /// Reveal PSBTs built against the unsigned commit (txids may change when the commit
    /// spends legacy coins; [`sign`] rebuilds them against the final commit).
    pub reveal_previews: Vec<String>,
    /// Destination addresses in item order.
    pub destinations: Vec<String>,
}

/// Fully signed transactions, ready to test and broadcast. Holds no key.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Signed {
    pub commit_hex: String,
    pub commit_txid: String,
    pub reveal_hexes: Vec<String>,
    pub reveal_txids: Vec<String>,
    /// `<reveal txid>i0` for each inscription.
    pub inscription_ids: Vec<String>,
    /// Sweep the commit outputs back with Core if a reveal never confirms.
    pub recovery: Vec<RecoveryInput>,
    /// Where the parent sits after the last reveal.
    pub parent_location: Option<String>,
    pub commit_fee: u64,
    pub reveal_fees: Vec<u64>,
    /// Signed PSBTs (commit, then reveals) for the review screen. Not stored.
    #[serde(skip, default)]
    pub review_psbts: Vec<String>,
}

impl Signed {
    /// Commit first, then reveals: the order `testmempoolaccept` and broadcasting need.
    pub fn package(&self) -> Vec<String> {
        std::iter::once(self.commit_hex.clone()).chain(self.reveal_hexes.iter().cloned()).collect()
    }
}

fn script_of(address: &str, network: Network) -> Result<ScriptBuf, FlowError> {
    let a = Address::parse(address, network).map_err(|e| FlowError::refused(e.to_string()))?;
    Ok(ScriptBuf::from_bytes(a.script_pubkey()))
}

fn address_of(script: &ScriptBuf, network: Network) -> Result<String, FlowError> {
    Address::from_script(script.as_bytes(), network)
        .map(|a| a.encode())
        .ok_or_else(|| FlowError::refused("an output script has no address form"))
}

fn kind_of_address(addr: &str, network: Network) -> ScriptKind {
    Address::parse(addr, network)
        .map(|a| script_kind(&ScriptBuf::from_bytes(a.script_pubkey())))
        .unwrap_or(ScriptKind::P2pkh)
}

/// An output this wallet can spend, found even when it is frozen (`listunspent` hides
/// frozen coins, and coins holding inscriptions are frozen by the wallet).
async fn owned_output(wallet: &RpcClient, outpoint: OutPoint, what: &str) -> Result<(TxOut, String), FlowError> {
    let missing = || FlowError::refused(format!("The {what} is not on a coin this wallet can spend."));
    let v = wallet.get_tx_out(&outpoint.txid.to_string(), outpoint.vout, true).await?.ok_or_else(missing)?;
    let spk = &v["scriptPubKey"];
    let address = spk["address"].as_str().ok_or_else(missing)?.to_string();
    let info = wallet.get_address_info(&address).await?;
    if !info.ismine {
        return Err(missing());
    }
    let script = ScriptBuf::from_bytes(hex::decode(spk["hex"].as_str().unwrap_or("")).map_err(|_| missing())?);
    let value = bsty_chain::Amount::from_core(v["value"].as_f64().ok_or_else(missing)?).to_boost() as u64;
    Ok((TxOut { value: Amount::from_sat(value), script_pubkey: script }, address))
}

/// A fresh Taproot key of this wallet, as the internal key of the commit outputs.
pub async fn recovery_key(wallet: &RpcClient) -> Result<RecoveryKey, FlowError> {
    let addr = wallet.get_new_address("Inscription recovery key (do not use)", "bech32m").await?;
    let info = wallet.get_address_info(&addr).await?;
    let desc = info.desc.ok_or_else(|| {
        FlowError::refused("GlobalBoost Core did not describe the new address. Inscribing needs a descriptor wallet.")
    })?;
    Ok(RecoveryKey::from_descriptor(&desc)?)
}

/// Fund the commit with GlobalBoost Core and build reveal previews. Nothing is signed.
pub async fn prepare(wallet: &RpcClient, network: Network, opts: PrepareOptions) -> Result<Prepared, FlowError> {
    if opts.items.is_empty() {
        return Err(InscribeError::NoItems.into());
    }
    if let Some(bad) = opts.inputs.iter().find(|o| opts.exclude.contains(o)) {
        return Err(FlowError::refused(format!(
            "The coin {}:{} holds an inscription and cannot pay for a new one.",
            bad.txid, bad.vout
        )));
    }
    let recovery = recovery_key(wallet).await?;

    // Destinations: given addresses, or fresh Taproot addresses of this wallet.
    let mut destinations = Vec::new();
    let mut items = Vec::new();
    for item in &opts.items {
        let addr = match &item.destination {
            Some(a) => Address::parse(a, network).map_err(|e| FlowError::refused(e.to_string()))?.encode(),
            None => wallet.get_new_address("Inscription", "bech32m").await?,
        };
        items.push(ItemRequest { inscription: item.inscription.clone(), destination: script_of(&addr, network)? });
        destinations.push(addr);
    }

    // Parent: must be an output of this wallet; it comes back to a fresh Taproot address.
    let (parent, carrier_scripts) = match opts.parent {
        None => (None, vec![]),
        Some((id, outpoint, offset)) => {
            let (txout, _) = owned_output(wallet, outpoint, "parent inscription").await?;
            let script = txout.script_pubkey.clone();
            let ret = wallet.get_new_address("Parent inscription", "bech32m").await?;
            let mut carriers = Vec::new();
            for _ in &items {
                let a = wallet.get_new_address("Inscription fee carrier", "bech32m").await?;
                carriers.push(script_of(&a, network)?);
            }
            let spec = ParentSpec {
                id,
                outpoint,
                txout,
                offset,
                kind: script_kind(&script),
                return_script: script_of(&ret, network)?,
            };
            if offset >= spec.txout.value.to_sat() {
                return Err(FlowError::refused("The parent's boost point is outside its coin."));
            }
            (Some(spec), carriers)
        }
    };

    let batch = Batch::prepare(BatchRequest {
        items,
        postage: opts.postage,
        fee_rate: opts.fee_rate,
        recovery,
        parent: parent.clone(),
        carrier_scripts,
    })?;

    // Commit outputs as recipients, in order; change goes last.
    let outs = batch.commit_outputs();
    let recipients: Vec<Recipient> = outs
        .iter()
        .map(|o| {
            Ok(Recipient {
                address: address_of(&o.script_pubkey, network)?,
                amount: bsty_chain::Amount::from_boost(o.value.to_sat() as i64),
            })
        })
        .collect::<Result<_, FlowError>>()?;
    let needed: u64 = outs.iter().map(|o| o.value.to_sat()).sum();

    let mut exclude = opts.exclude.clone();
    if let Some(p) = &parent {
        exclude.insert(p.outpoint);
    }
    let (commit_psbt, commit_fee) = match opts.reinscribe {
        Some((_, outpoint, offset)) => {
            if batch.items.len() != 1 || parent.is_some() {
                return Err(FlowError::refused("Reinscribe one inscription at a time, without a parent."));
            }
            reinscription_commit(wallet, network, &batch, &exclude, outpoint, offset, opts.fee_rate).await?
        }
        None => {
            let selection: Vec<OutPoint> = if !opts.inputs.is_empty() {
                opts.inputs.clone()
            } else {
                select_funding(wallet, network, &exclude, needed, opts.fee_rate, outs.len()).await?
            };
            fund_commit(wallet, &selection, &recipients, opts.fee_rate).await?
        }
    };

    // Check what Core built: our outputs exactly, nothing from the exclude list.
    let psbt = psbt_from_base64(&commit_psbt)?;
    let commit = &psbt.unsigned_tx;
    let allowed = opts.reinscribe.map(|(_, o, _)| o);
    if let Some(i) =
        commit.input.iter().find(|i| exclude.contains(&i.previous_output) && Some(i.previous_output) != allowed)
    {
        return Err(FlowError::refused(format!("Refusing to spend {} (it holds an inscription).", i.previous_output)));
    }
    let at = batch.locate(commit)?;
    let expected_extra = if opts.reinscribe.is_some() { 2 } else { 1 };
    if commit.output.len() > outs.len() + expected_extra {
        return Err(FlowError::refused("The commit transaction has unexpected outputs."));
    }
    let mut reveal_previews = Vec::new();
    let mut parent_input = parent.as_ref().map(|p| (p.outpoint, p.txout.clone()));
    for i in 0..batch.items.len() {
        let r = batch.reveal_psbt(i, &at, parent_input.clone())?;
        if parent.is_some() {
            parent_input =
                Some((OutPoint { txid: r.unsigned_tx.compute_txid(), vout: 1 }, r.unsigned_tx.output[1].clone()));
        }
        reveal_previews.push(psbt_base64(&r));
    }
    Ok(Prepared { batch, network, commit_psbt, commit_fee, reveal_previews, destinations })
}

/// GlobalBoost Core funds the commit from exactly `selection`; change goes last.
async fn fund_commit(
    wallet: &RpcClient,
    selection: &[OutPoint],
    recipients: &[Recipient],
    fee_rate: f64,
) -> Result<(String, u64), FlowError> {
    let height = wallet.get_blockchain_info().await?.blocks as u32;
    let fund = FundOptions {
        locktime: Some(height),
        add_inputs: false,
        fee_rate_sat_vb: Some(fee_rate),
        conf_target: None,
        change_type: Some("bech32m".into()),
        change_position: Some(recipients.len() as u32),
        replaceable: true,
        ..Default::default()
    };
    let ins: Vec<bsty_rpc::OutPoint> =
        selection.iter().map(|o| bsty_rpc::OutPoint { txid: o.txid.to_string(), vout: o.vout }).collect();
    let funded = wallet.wallet_create_funded_psbt(&ins, recipients, &fund).await?;
    Ok((funded.psbt, funded.fee.to_boost() as u64))
}

/// Reinscription commit: GlobalBoost Core shuffles the inputs it funds, so this one is
/// laid out explicitly with the transfer planner. The inscribed boost must start the commit
/// output, so the reveal puts the new inscription on that same boost.
async fn reinscription_commit(
    wallet: &RpcClient,
    network: Network,
    batch: &Batch,
    exclude: &BTreeSet<OutPoint>,
    outpoint: OutPoint,
    offset: u64,
    fee_rate: f64,
) -> Result<(String, u64), FlowError> {
    use crate::transfer::{plan, Candidate, TransferRequest, DUST_LIMIT};
    if offset != 0 && offset < DUST_LIMIT {
        return Err(FlowError::refused(format!(
            "The inscribed boost is {offset} boosts into its coin; too few to split off. Send the inscription to yourself first, then reinscribe."
        )));
    }
    let unspent = wallet.list_unspent(1, false).await?;
    let candidate = |u: &bsty_rpc::types::Unspent| -> Option<Candidate> {
        Some(Candidate {
            txid: u.txid.clone(),
            vout: u.vout,
            value: u.amount.to_boost() as u64,
            kind: kind_of_address(u.address.as_deref()?, network),
            inscribed: OutPoint::from_str(&format!("{}:{}", u.txid, u.vout))
                .map(|o| exclude.contains(&o))
                .unwrap_or(true),
        })
    };
    let (txout, address) = owned_output(wallet, outpoint, "inscription to reinscribe").await?;
    let inscribed = Candidate {
        txid: outpoint.txid.to_string(),
        vout: outpoint.vout,
        value: txout.value.to_sat(),
        kind: kind_of_address(&address, network),
        inscribed: true,
    };
    let funding: Vec<Candidate> = unspent.iter().filter(|u| u.spendable && u.safe).filter_map(candidate).collect();
    let item = &batch.items[0];
    let change = wallet.get_new_address("Inscription change", "bech32m").await?;
    let p = plan(&TransferRequest {
        inscription_utxo: inscribed,
        offset,
        recipient: address_of(&item.commit_script, network)?,
        recipient_kind: ScriptKind::P2tr,
        change_address: change,
        change_kind: ScriptKind::P2tr,
        postage: item.commit_value,
        fee_rate_sat_vb: fee_rate,
        funding,
    })
    .map_err(|e| FlowError::refused(e.to_string()))?;
    let pre_offset: u64 = p.outputs[..p.recipient_index].iter().map(|o| o.value).sum();
    if p.outputs[p.recipient_index].value != item.commit_value || pre_offset != offset {
        return Err(FlowError::refused(
            "Internal check failed: the inscribed boost would not start the commit output.",
        ));
    }
    let ins: Vec<bsty_rpc::OutPoint> =
        p.inputs.iter().map(|c| bsty_rpc::OutPoint { txid: c.txid.clone(), vout: c.vout }).collect();
    let outs: Vec<Recipient> = p
        .outputs
        .iter()
        .map(|o| Recipient { address: o.address.clone(), amount: bsty_chain::Amount::from_boost(o.value as i64) })
        .collect();
    let height = wallet.get_blockchain_info().await?.blocks as u32;
    let psbt = wallet.create_psbt(&ins, &outs, height, true).await?;
    let filled = wallet.wallet_process_psbt(&psbt, false).await?;
    Ok((filled.psbt, p.fee))
}

/// This wallet's messaging key for private inscriptions: derived from GlobalBoost Core's
/// deterministic signature with the wallet's first legacy key over [`crate::sealed::KEY_MESSAGE`].
/// Needs an unlocked wallet that holds its keys.
pub async fn messaging_key(wallet: &RpcClient) -> Result<crate::sealed::MessagingKey, FlowError> {
    let v = wallet.list_descriptors(false).await?;
    let desc = v
        .get("descriptors")
        .and_then(|d| d.as_array())
        .and_then(|list| {
            list.iter().find(|d| {
                d.get("desc").and_then(|s| s.as_str()).is_some_and(|s| s.starts_with("pkh("))
                    && d.get("active").and_then(|a| a.as_bool()) == Some(true)
                    && d.get("internal").and_then(|a| a.as_bool()) != Some(true)
            })
        })
        .and_then(|d| d.get("desc")?.as_str().map(String::from))
        .ok_or_else(|| {
            FlowError::refused(
                "This wallet has no legacy key to derive a messaging key from. Use a passphrase for private notes.",
            )
        })?;
    let addr = wallet
        .derive_addresses(&desc, Some((0, 0)))
        .await?
        .into_iter()
        .next()
        .ok_or_else(|| FlowError::refused("GlobalBoost Core derived no address."))?;
    let sig = wallet.sign_message(&addr, crate::sealed::KEY_MESSAGE).await?;
    crate::sealed::MessagingKey::from_core_signature(&sig)
        .map_err(|e| FlowError::refused(format!("Could not derive the messaging key: {e}")))
}

/// Pick uninscribed, unfrozen, confirmed coins, native SegWit first (their txids do not
/// change when signed), largest first, until the outputs and an estimated fee are covered.
async fn select_funding(
    wallet: &RpcClient,
    network: Network,
    exclude: &BTreeSet<OutPoint>,
    needed: u64,
    fee_rate: f64,
    n_outputs: usize,
) -> Result<Vec<OutPoint>, FlowError> {
    let mut coins: Vec<(OutPoint, u64, ScriptKind)> = wallet
        .list_unspent(1, false)
        .await?
        .into_iter()
        .filter(|u| u.spendable && u.solvable && u.safe)
        .filter_map(|u| {
            let op = OutPoint { txid: Txid::from_str(&u.txid).ok()?, vout: u.vout };
            let kind = u.address.as_deref().map(|a| kind_of_address(a, network)).unwrap_or(ScriptKind::P2pkh);
            (!exclude.contains(&op)).then_some((op, u.amount.to_boost() as u64, kind))
        })
        .collect();
    coins.sort_by_key(|(_, v, k)| (!matches!(k, ScriptKind::P2tr | ScriptKind::P2wpkh), std::cmp::Reverse(*v)));
    let mut picked = Vec::new();
    let mut total = 0u64;
    let mut weight = 42 + (n_outputs as u64 + 1) * 172;
    for (op, v, k) in coins {
        picked.push(op);
        total += v;
        weight += k.input_weight();
        let fee = (weight.div_ceil(4) as f64 * fee_rate).ceil() as u64;
        if total >= needed + fee + crate::transfer::DUST_LIMIT {
            return Ok(picked);
        }
    }
    Err(FlowError::refused(format!(
        "Not enough spendable coins without inscriptions: about {} boosts are needed. Coins need one confirmation.",
        needed
    )))
}

/// Sign the commit with GlobalBoost Core, then build and sign every reveal.
/// Session keys are wiped as soon as their reveal is signed.
pub async fn sign(wallet: &RpcClient, prepared: &mut Prepared) -> Result<Signed, FlowError> {
    let processed = wallet.wallet_process_psbt(&prepared.commit_psbt, true).await?;
    let mut review_psbts = vec![processed.psbt.clone()];
    if !processed.complete {
        return Err(FlowError::refused(
            "This wallet could not sign the commit by itself (multisig or watch-only). Inscribing needs a wallet that holds its keys or a hardware signer set up in GlobalBoost Core.",
        ));
    }
    let fin = wallet.finalize_psbt(&processed.psbt).await?;
    let commit_hex =
        fin.hex.filter(|_| fin.complete).ok_or_else(|| FlowError::refused("The commit could not be finalized."))?;
    let commit: Transaction = tx_from_hex(&commit_hex)?;
    let at = prepared.batch.locate(&commit)?;

    let parent = prepared.batch.parent.clone();
    let mut parent_input = parent.as_ref().map(|p| (p.outpoint, p.txout.clone()));
    let mut reveal_hexes = Vec::new();
    let mut reveal_txids = Vec::new();
    for i in 0..prepared.batch.items.len() {
        let mut psbt = prepared.batch.reveal_psbt(i, &at, parent_input.clone())?;
        prepared.batch.sign_reveal(i, &mut psbt)?;
        let tx = if parent.is_some() {
            // Parent and fee carrier belong to the wallet: GlobalBoost Core signs them.
            let p = wallet.wallet_process_psbt(&psbt_base64(&psbt), true).await?;
            if !p.complete {
                return Err(FlowError::refused("GlobalBoost Core did not sign the parent inscription's input."));
            }
            review_psbts.push(p.psbt.clone());
            let f = wallet.finalize_psbt(&p.psbt).await?;
            tx_from_hex(
                &f.hex.filter(|_| f.complete).ok_or_else(|| FlowError::refused("A reveal could not be finalized."))?,
            )?
        } else {
            review_psbts.push(psbt_base64(&psbt));
            psbt.extract_tx().map_err(|e| InscribeError::Psbt(e.to_string()))?
        };
        // The signed reveal must still be the planned one.
        let parsed = crate::envelope::parse_transaction(&tx);
        if parsed.len() != 1 || parsed[0].input != 0 || parsed[0].inscription != prepared.batch.items[i].inscription {
            return Err(FlowError::refused(
                "Internal check failed: the signed reveal does not hold the planned inscription.",
            ));
        }
        if parent.is_some() {
            parent_input = Some((OutPoint { txid: tx.compute_txid(), vout: 1 }, tx.output[1].clone()));
        }
        reveal_txids.push(tx.compute_txid().to_string());
        reveal_hexes.push(tx_to_hex(&tx));
    }
    prepared.batch.wipe_keys();
    Ok(Signed {
        commit_txid: at.txid.to_string(),
        commit_hex,
        inscription_ids: reveal_txids.iter().map(|t| format!("{t}i0")).collect(),
        reveal_txids,
        reveal_hexes,
        recovery: prepared.batch.recovery_info(&at),
        parent_location: parent_input
            .map(|(o, _)| format!("{}:{}:{}", o.txid, o.vout, parent.as_ref().map(|p| p.offset).unwrap_or(0))),
        commit_fee: prepared.commit_fee,
        reveal_fees: prepared.batch.items.iter().map(|i| i.reveal_fee).collect(),
        review_psbts,
    })
}

/// `testmempoolaccept` for the commit and all reveals together.
pub async fn test(node: &RpcClient, signed: &Signed) -> Result<Vec<MempoolAccept>, FlowError> {
    let results = node.test_mempool_accept_package(&signed.package()).await?;
    if let Some(bad) = results.iter().find(|r| r.allowed == Some(false)) {
        return Err(FlowError::refused(format!(
            "The node would reject transaction {}: {}",
            bad.txid,
            bad.reject_reason.clone().unwrap_or_default()
        )));
    }
    Ok(results)
}

/// Send the commit, then each reveal. Returns the txids that were accepted; on error the
/// commit may already be out, which [`recovery_psbt_for`] can undo.
pub async fn broadcast(node: &RpcClient, signed: &Signed) -> Result<Vec<String>, FlowError> {
    let mut sent = Vec::new();
    for hex in signed.package() {
        sent.push(node.send_raw_transaction(&hex).await?);
    }
    Ok(sent)
}

/// A PSBT that sweeps unrevealed commit outputs back to a new address of this wallet.
/// It goes through the normal review screen and is signed by GlobalBoost Core.
pub async fn recovery_psbt_for(
    wallet: &RpcClient,
    network: Network,
    inputs: &[RecoveryInput],
    fee_rate: f64,
) -> Result<String, FlowError> {
    // Only outputs that still exist can be swept.
    let mut live = Vec::new();
    for r in inputs {
        let (txid, vout) = r.outpoint.split_once(':').ok_or_else(|| FlowError::refused("bad outpoint"))?;
        let vout: u32 = vout.parse().map_err(|_| FlowError::refused("bad outpoint"))?;
        if wallet.get_tx_out(txid, vout, true).await?.is_some() {
            live.push(r.clone());
        }
    }
    if live.is_empty() {
        return Err(FlowError::refused(
            "Nothing to recover: the commit outputs were already revealed or swept, or the commit was never broadcast.",
        ));
    }
    let to = wallet.get_new_address("Recovered from an unrevealed inscription", "bech32m").await?;
    let psbt = recovery_psbt(&live, script_of(&to, network)?, fee_rate)?;
    Ok(psbt_base64(&psbt))
}
