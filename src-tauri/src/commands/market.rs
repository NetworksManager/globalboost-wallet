//! Marketplace sell offers (Ordpool GlobalBoost).
//!
//! The marketplace hands the seller a PSBT with one input (the coin holding the
//! inscription) and one output (the payment to the seller), to be signed
//! `SINGLE|ANYONECANPAY`. Anyone holding the signed offer can complete it, so this is
//! stricter than the transaction editor: the PSBT must have exactly that shape, the coin
//! and its value come from the node (never from the PSBT), the coin must hold a known
//! inscription, and the signature that comes back is checked before it is shown.

use crate::commands::ordinals::refresh_wallet_inscriptions;
use crate::commands::psbt::{normalize_psbt_text, DUST};
use crate::error::{AppError, AppResult};
use crate::state::AppState;
use bsty_chain::Amount;
use bsty_ordinals::types::InscriptionCard;
use serde::Serialize;
use serde_json::{json, Value};
use tauri::State;

const SIGHASH: &str = "SINGLE|ANYONECANPAY";

#[derive(Serialize)]
pub struct SellOffer {
    /// The normalised base64 PSBT (extracted from the command, if one was pasted).
    pub psbt: String,
    /// The coin being offered, `txid:vout`.
    pub outpoint: String,
    /// Boosts on that coin. They go to the buyer with the inscription.
    pub coin_value: Amount,
    /// The payment output: what the seller is paid.
    pub price: Amount,
    pub payout_address: String,
    /// False when the payment goes to an address this wallet does not own.
    pub payout_mine: bool,
    /// Everything on the coin; all of it is sold together.
    pub inscriptions: Vec<InscriptionCard>,
}

#[derive(Serialize)]
pub struct SignedSellOffer {
    pub psbt: String,
}

fn refuse(message: impl Into<String>) -> AppError {
    AppError::new("sell_offer", message)
}

/// Split a command line into words, honouring single and double quotes.
fn words(s: &str) -> AppResult<Vec<String>> {
    let (mut out, mut word, mut quote, mut started) = (Vec::new(), String::new(), None::<char>, false);
    for c in s.chars() {
        match quote {
            Some(q) if c == q => quote = None,
            Some(_) => word.push(c),
            None if c == '"' || c == '\'' => {
                quote = Some(c);
                started = true;
            }
            None if c.is_whitespace() => {
                if started || !word.is_empty() {
                    out.push(std::mem::take(&mut word));
                    started = false;
                }
            }
            None => word.push(c),
        }
    }
    if quote.is_some() {
        return Err(refuse("The command is cut off (a quote is not closed). Copy all of it."));
    }
    if started || !word.is_empty() {
        out.push(word);
    }
    Ok(out)
}

/// Accept a bare PSBT, or the marketplace's whole `walletprocesspsbt "..." true "SINGLE|ANYONECANPAY"`
/// line (optionally behind `globalboost-cli` and its options). Only the PSBT is taken from
/// it; a command asking for anything but this signature type is refused.
pub(crate) fn parse_offer_text(text: &str) -> AppResult<String> {
    // Marketplace pages and chat apps sometimes turn quotes into typographic ones.
    let text = text.trim().replace(['\u{201c}', '\u{201d}'], "\"").replace(['\u{2018}', '\u{2019}'], "'");
    let Some(at) = text.find("walletprocesspsbt") else {
        return normalize_psbt_text(&text);
    };
    let args = words(&text[at + "walletprocesspsbt".len()..])?;
    let Some(psbt) = args.first() else {
        return Err(refuse("The command has no PSBT after walletprocesspsbt."));
    };
    if args.get(1).is_some_and(|sign| sign != "true") {
        return Err(refuse("This command does not ask for a signature, so it is not a sell offer."));
    }
    match args.get(2) {
        Some(t) if t == SIGHASH => {}
        Some(t) => return Err(refuse(format!("The command asks for signature type {t}. A sell offer uses {SIGHASH}."))),
        None => {
            return Err(refuse(
                "This command has no signature type, so it is not a sell offer. To sign a purchase or a payment, use the Transaction editor.",
            ))
        }
    }
    normalize_psbt_text(psbt)
}

/// The one input and one output of an unsigned offer, as claimed by the PSBT itself.
#[derive(Debug)]
struct Shape {
    txid: String,
    vout: u64,
    claimed_value: Option<Amount>,
    claimed_script: Option<String>,
    price: Amount,
    payout_address: String,
}

fn shape(raw: &Value) -> AppResult<Shape> {
    let empty = vec![];
    let vin = raw["tx"]["vin"].as_array().unwrap_or(&empty);
    let vout = raw["tx"]["vout"].as_array().unwrap_or(&empty);
    if vin.len() != 1 || vout.len() != 1 {
        return Err(refuse(format!(
            "A sell offer has exactly one input (your inscription) and one output (your payment). This PSBT has {} and {}. Do not sign it this way; open it in the Transaction editor to see what it does.",
            vin.len(),
            vout.len()
        )));
    }
    let input = &raw["inputs"][0];
    let signed = [
        "taproot_key_path_sig",
        "partial_signatures",
        "final_scriptwitness",
        "final_scriptSig",
        "taproot_script_path_sigs",
    ]
    .iter()
    .any(|k| !input[*k].is_null());
    if signed {
        return Err(refuse("This offer is already signed. Paste the unsigned PSBT from the marketplace."));
    }
    if let Some(t) = input["sighash"].as_str() {
        if t != SIGHASH {
            return Err(refuse(format!("This PSBT asks for signature type {t}. A sell offer uses {SIGHASH}.")));
        }
    }
    let txid = vin[0]["txid"].as_str().ok_or_else(|| refuse("The PSBT does not say which coin it spends."))?;
    let n = vin[0]["vout"].as_u64().ok_or_else(|| refuse("The PSBT does not say which coin it spends."))?;
    let amount = |v: &Value| v.as_f64().map(Amount::from_core);
    let utxo = &input["witness_utxo"];
    let price = amount(&vout[0]["value"]).ok_or_else(|| refuse("The payment output has no amount."))?;
    let payout_address = vout[0]["scriptPubKey"]["address"]
        .as_str()
        .ok_or_else(|| refuse("The payment output is not a standard address."))?;
    Ok(Shape {
        txid: txid.to_string(),
        vout: n,
        claimed_value: amount(&utxo["amount"]),
        claimed_script: utxo["scriptPubKey"]["hex"].as_str().map(String::from),
        price,
        payout_address: payout_address.to_string(),
    })
}

async fn review(state: &AppState, text: &str) -> AppResult<SellOffer> {
    let psbt = parse_offer_text(text)?;
    let node = state.node()?;
    let wallet = state.wallet_rpc()?;
    let (_, raw) = node.decode_psbt(&psbt).await.map_err(|e| AppError {
        detail: Some(e.to_string()),
        ..refuse("The node could not read this PSBT. It may be incomplete; copy all of it from the marketplace.")
    })?;
    let s = shape(&raw)?;

    // What the coin really is, from the node (mempool included, so a coin being spent is gone).
    let coin: Value = node.call("gettxout", json!([s.txid, s.vout, true])).await?;
    if coin.is_null() {
        return Err(refuse(
            "The coin in this offer has already been spent or moved. Prepare a new offer on the marketplace.",
        ));
    }
    let value = coin["value"]
        .as_f64()
        .map(Amount::from_core)
        .ok_or_else(|| refuse("The node did not report the coin's value."))?;
    let script = coin["scriptPubKey"]["hex"].as_str().unwrap_or_default();
    let owner = coin["scriptPubKey"]["address"].as_str().unwrap_or_default();
    if coin["scriptPubKey"]["type"].as_str() != Some("witness_v1_taproot") {
        return Err(refuse(
            "The inscription has to sit on a Taproot (gb1p...) address to be listed. Send it to one first.",
        ));
    }
    if !wallet.get_address_info(owner).await?.ismine {
        return Err(refuse(
            "This wallet does not own the coin in this offer. Open the wallet that holds the inscription.",
        ));
    }
    if s.claimed_value != Some(value) || s.claimed_script.as_deref() != Some(script) {
        return Err(refuse(
            "The PSBT is incomplete or describes your coin wrongly (amount or address). Prepare a new offer.",
        ));
    }
    if s.price.to_boost() < DUST {
        return Err(refuse(format!("The price is below {DUST} boosts.")));
    }
    if s.price < value {
        return Err(refuse(
            "The price is less than the boosts on the coin itself, which go to the buyer. You would be paying the buyer. Raise the price.",
        ));
    }

    // Refresh the list first so an inscription that just arrived is not missed.
    let outpoint = format!("{}:{}", s.txid, s.vout);
    refresh_wallet_inscriptions(state).await?;
    let inscriptions: Vec<InscriptionCard> = state
        .wallet_inscriptions
        .read()
        .unwrap()
        .iter()
        .filter(|c| c.satpoint().is_some_and(|p| format!("{}:{}", p.txid, p.vout) == outpoint))
        .cloned()
        .collect();
    if inscriptions.is_empty() {
        return Err(refuse(
            "This wallet knows of no inscription on the coin in this offer, so it will not sign it away.",
        ));
    }
    let payout_mine = wallet.get_address_info(&s.payout_address).await?.ismine;
    Ok(SellOffer {
        psbt,
        outpoint,
        coin_value: value,
        price: s.price,
        payout_address: s.payout_address,
        payout_mine,
        inscriptions,
    })
}

/// The signature must be there, be 65 bytes and end in 0x83 (SINGLE|ANYONECANPAY).
fn check_signed(raw: &Value) -> AppResult<()> {
    match raw["inputs"][0]["taproot_key_path_sig"].as_str() {
        Some(sig) if sig.len() == 130 && sig.ends_with("83") => Ok(()),
        Some(_) => Err(refuse("The signature came back with the wrong signature type. Nothing was released.")),
        None => Err(refuse(
            "The wallet could not sign this offer. A watch-only wallet, or a coin it has no key for, cannot list.",
        )),
    }
}

#[tauri::command]
pub async fn market_review_offer(state: State<'_, AppState>, text: String) -> AppResult<SellOffer> {
    review(&state, &text).await
}

/// Check the offer again and sign it. `expected` is the PSBT the user reviewed, and
/// `allow_external_payout` that they accepted a payment address outside this wallet.
#[tauri::command]
pub async fn market_sign_offer(
    state: State<'_, AppState>,
    expected: String,
    allow_external_payout: bool,
) -> AppResult<SignedSellOffer> {
    let offer = review(&state, &expected).await?;
    if !offer.payout_mine && !allow_external_payout {
        return Err(refuse("The payment goes to an address outside this wallet. Confirm that this is what you want."));
    }
    let signed = state.wallet_rpc()?.wallet_sign_sell_offer(&offer.psbt).await?;
    let (_, raw) = state.node()?.decode_psbt(&signed.psbt).await?;
    check_signed(&raw)?;
    Ok(SignedSellOffer { psbt: signed.psbt })
}

#[cfg(test)]
mod tests {
    use super::*;

    const P: &str = "cHNidP8BAA==";

    #[test]
    fn reads_bare_psbts_and_marketplace_commands() {
        for text in [
            P.to_string(),
            format!("walletprocesspsbt \"{P}\" true \"SINGLE|ANYONECANPAY\""),
            format!("$ globalboost-cli -rpcwallet=\"My Wallet\" walletprocesspsbt '{P}' true 'SINGLE|ANYONECANPAY'\n"),
            format!("walletprocesspsbt \u{201c}{P}\u{201d} true \u{201c}SINGLE|ANYONECANPAY\u{201d}"),
            "walletprocesspsbt \"cHNidP8B\n  AA==\" true \"SINGLE|ANYONECANPAY\" true false".to_string(),
        ] {
            assert_eq!(parse_offer_text(&text).unwrap(), P, "{text}");
        }
    }

    #[test]
    fn refuses_other_commands() {
        for text in [
            format!("walletprocesspsbt \"{P}\""),
            format!("walletprocesspsbt \"{P}\" true \"ALL\""),
            format!("walletprocesspsbt \"{P}\" true \"NONE|ANYONECANPAY\""),
            format!("walletprocesspsbt \"{P}\" false \"SINGLE|ANYONECANPAY\""),
            format!("walletprocesspsbt \"{P}"),
            "walletprocesspsbt".to_string(),
            "hello".to_string(),
        ] {
            assert!(parse_offer_text(&text).is_err(), "{text}");
        }
    }

    fn decoded(inputs: usize, outputs: usize, extra: Value) -> Value {
        let mut input =
            json!({"witness_utxo": {"amount": 0.0001, "scriptPubKey": {"hex": "5120aa"}}, "sighash": SIGHASH});
        input.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
        json!({
            "tx": {
                "vin": vec![json!({"txid": "ab", "vout": 0}); inputs],
                "vout": vec![json!({"value": 25.0, "scriptPubKey": {"address": "gb1qexample"}}); outputs],
            },
            "inputs": vec![input; inputs],
        })
    }

    #[test]
    fn only_one_input_and_one_output() {
        let s = shape(&decoded(1, 1, json!({}))).unwrap();
        assert_eq!((s.price.to_boost(), s.claimed_value.unwrap().to_boost()), (2_500_000_000, 10_000));
        // A second input of ours signed this way could be taken without payment.
        for (i, o) in [(2, 1), (2, 2), (1, 2), (1, 0)] {
            assert!(shape(&decoded(i, o, json!({}))).is_err(), "{i} inputs, {o} outputs");
        }
    }

    #[test]
    fn refuses_signed_or_other_sighash() {
        assert!(shape(&decoded(1, 1, json!({"sighash": "ALL"}))).is_err());
        assert!(shape(&decoded(1, 1, json!({"taproot_key_path_sig": "00"}))).is_err());
        assert!(check_signed(&decoded(1, 1, json!({"taproot_key_path_sig": format!("{}83", "0".repeat(128))}))).is_ok());
        assert!(check_signed(&decoded(1, 1, json!({"taproot_key_path_sig": "0".repeat(128)}))).is_err());
        assert!(check_signed(&decoded(1, 1, json!({}))).is_err());
    }
}
