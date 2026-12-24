//! The two sides of a marketplace sale (Ordpool GlobalBoost).
//!
//! **Selling.** The marketplace hands the seller a PSBT with one input (the coin holding the
//! inscription) and one output (the payment to the seller), to be signed
//! `SINGLE|ANYONECANPAY`. Anyone holding the signed offer can complete it, so this is
//! stricter than the transaction editor: the PSBT must have exactly that shape, the coin
//! and its value come from the node (never from the PSBT), the coin must hold a known
//! inscription, and the signature that comes back is checked before it is shown.
//!
//! **Buying.** The marketplace completes a signed offer into a whole transaction and hands
//! it to the buyer. The buyer's signature covers all of it, so what matters is what the
//! transaction does: which inscription it moves and where to, what leaves the wallet, and
//! that nothing else does. Only that one shape is signed here; anything else is for the
//! transaction editor.

use crate::commands::ordinals::{ord_client, refresh_wallet_inscriptions};
use crate::commands::psbt::{analyze, normalize_psbt_text, PsbtView, DUST};
use crate::error::{AppError, AppResult};
use crate::state::AppState;
use bsty_chain::Amount;
use bsty_ordinals::satflow::{self, Destination, InscribedSat};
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

fn refuse_purchase(message: impl Into<String>) -> AppError {
    AppError::new("purchase", message)
}

/// Signature types that cover every input and output.
const COVERS_ALL: [&str; 2] = ["DEFAULT", "ALL"];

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

/// What a website or another program gave the user to run or paste.
pub(crate) struct Pasted {
    pub psbt: String,
    /// The rest of the `walletprocesspsbt` command, or `None` for a bare PSBT.
    pub command: Option<Asked>,
}

pub(crate) struct Asked {
    /// The command's "sign" argument (it signs unless told otherwise).
    pub sign: bool,
    pub sighash: Option<String>,
}

/// Accept a bare PSBT, or a whole `walletprocesspsbt "..." true "SINGLE|ANYONECANPAY"` line
/// (optionally behind `globalboost-cli` and its options). Nothing of it is ever run: the
/// PSBT is taken out, and the caller decides whether what it asks for is acceptable.
pub(crate) fn parse_pasted(text: &str) -> AppResult<Pasted> {
    // Marketplace pages and chat apps sometimes turn quotes into typographic ones.
    let text = text.trim().replace(['\u{201c}', '\u{201d}'], "\"").replace(['\u{2018}', '\u{2019}'], "'");
    let Some(at) = text.find("walletprocesspsbt") else {
        return Ok(Pasted { psbt: normalize_psbt_text(&text)?, command: None });
    };
    let args = words(&text[at + "walletprocesspsbt".len()..])?;
    let Some(psbt) = args.first() else {
        return Err(refuse("The command has no PSBT after walletprocesspsbt."));
    };
    let sign = args.get(1).is_none_or(|s| s == "true");
    Ok(Pasted { psbt: normalize_psbt_text(psbt)?, command: Some(Asked { sign, sighash: args.get(2).cloned() }) })
}

/// The PSBT of a sell offer. A command asking for anything but its signature type is refused.
pub(crate) fn parse_offer_text(text: &str) -> AppResult<String> {
    let Pasted { psbt, command } = parse_pasted(text)?;
    match command {
        None => Ok(psbt),
        Some(c) if !c.sign => Err(refuse("This command does not ask for a signature, so it is not a sell offer.")),
        Some(Asked { sighash: Some(t), .. }) if t == SIGHASH => Ok(psbt),
        Some(Asked { sighash: Some(t), .. }) => {
            Err(refuse(format!("The command asks for signature type {t}. A sell offer uses {SIGHASH}.")))
        }
        Some(_) => Err(refuse(
            "This command has no signature type, so it is not a sell offer. If you are buying, use the Buy tab.",
        )),
    }
}

/// The PSBT of a purchase. `SINGLE|ANYONECANPAY` would sign away the buyer's coins one by
/// one, so only the signature types that cover the whole transaction are accepted.
fn parse_purchase_text(text: &str) -> AppResult<String> {
    let Pasted { psbt, command } = parse_pasted(text)?;
    match command {
        Some(c) if !c.sign => {
            Err(refuse_purchase("This command does not ask for a signature, so it is not a purchase."))
        }
        Some(Asked { sighash: Some(t), .. }) if t == SIGHASH => Err(refuse_purchase(
            "This is a seller's offer, not a purchase. If you are selling, use the List for sale tab.",
        )),
        Some(Asked { sighash: Some(t), .. }) if !COVERS_ALL.contains(&t.as_str()) => Err(refuse_purchase(format!(
            "The command asks for signature type {t}, which would not cover the whole purchase. Do not sign it."
        ))),
        _ => Ok(psbt),
    }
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

/// Coins of one of this wallet's addresses that go into a purchase.
#[derive(Serialize, Clone)]
pub struct PaidFrom {
    pub address: String,
    pub amount: Amount,
    pub coins: usize,
}

#[derive(Serialize)]
pub struct Purchase {
    /// The normalised base64 PSBT (extracted from the command, if one was pasted).
    pub psbt: String,
    /// Everything on the seller's coin; the buyer receives all of it.
    pub inscriptions: Vec<InscriptionCard>,
    /// What the seller is paid, and where.
    pub price: Amount,
    pub seller_address: String,
    pub paid_from: Vec<PaidFrom>,
    /// Where the inscription goes.
    pub receive_address: String,
    /// False when it goes to an address this wallet does not own.
    pub receive_mine: bool,
    /// False for an address type that wallets may spend like ordinary coins.
    pub receive_taproot: bool,
    pub fee: Amount,
    /// What leaves this wallet for good: the price and the fee.
    pub total: Amount,
    /// What the coins above hold beyond that; it comes straight back.
    pub returned: Amount,
    /// The seller's coin belongs to this wallet too: it would buy from itself.
    pub own_listing: bool,
    /// The whole transaction, as the editor shows it.
    pub view: PsbtView,
}

/// A seller's signature as an offer carries it: 65 bytes ending in 0x83.
fn offer_signature(input: &Value) -> bool {
    let sig = input["taproot_key_path_sig"].as_str().or_else(|| match input["final_scriptwitness"].as_array() {
        Some(w) if w.len() == 1 => w[0].as_str(),
        _ => None,
    });
    sig.is_some_and(|s| s.len() == 130 && s.ends_with("83"))
}

fn has_signature(input: &Value) -> bool {
    ["taproot_key_path_sig", "partial_signatures", "final_scriptwitness", "final_scriptSig", "taproot_script_path_sigs"]
        .iter()
        .any(|k| !input[*k].is_null())
}

/// Which side of a marketplace sale a decoded PSBT is, if any: `"sell"` for an offer waiting
/// for the seller, `"buy"` for a completed offer waiting for the buyer.
pub(crate) fn market_side(raw: &Value) -> Option<&'static str> {
    let inputs = raw["inputs"].as_array()?;
    if inputs.len() == 1 && inputs[0]["sighash"].as_str() == Some(SIGHASH) && !has_signature(&inputs[0]) {
        return Some("sell");
    }
    let offers = inputs.iter().filter(|i| offer_signature(i)).count();
    (offers == 1 && inputs.iter().any(|i| !has_signature(i))).then_some("buy")
}

/// The seller's input: the one input that is already signed, as an offer. Every other
/// input has to be waiting for the buyer, for a signature over the whole transaction.
fn seller_input(raw: &Value) -> AppResult<usize> {
    let empty = vec![];
    let inputs = raw["inputs"].as_array().unwrap_or(&empty);
    if market_side(raw) == Some("sell") {
        return Err(refuse_purchase(
            "This is a seller's offer, not a purchase. If you are selling, use the List for sale tab.",
        ));
    }
    if !inputs.is_empty() && inputs.iter().all(has_signature) {
        return Err(refuse_purchase("This purchase is already signed. Paste it into the marketplace to send it."));
    }
    let signed: Vec<usize> = (0..inputs.len()).filter(|i| has_signature(&inputs[*i])).collect();
    let [seller] = signed[..] else {
        return Err(refuse_purchase(
            "This is not a marketplace purchase: it needs exactly one input signed by the seller. Open it in the Transaction editor to see what it does.",
        ));
    };
    if !offer_signature(&inputs[seller]) {
        return Err(refuse_purchase(
            "The seller's input is not signed as a marketplace offer. Open this in the Transaction editor to see what it does.",
        ));
    }
    if let Some(t) =
        inputs.iter().filter_map(|i| i["sighash"].as_str()).find(|t| !COVERS_ALL.contains(t) && *t != SIGHASH)
    {
        return Err(refuse_purchase(format!(
            "This asks for signature type {t}, which would not cover the whole purchase."
        )));
    }
    if inputs.iter().enumerate().any(|(i, x)| i != seller && x["sighash"].as_str() == Some(SIGHASH)) {
        return Err(refuse_purchase(
            "This asks you to sign your own coins as if they were for sale, which would give them away. Do not sign it.",
        ));
    }
    Ok(seller)
}

struct Flow {
    /// The output that receives the seller's coin.
    receive: usize,
    total: Amount,
    returned: Amount,
}

/// Follow the money and the inscriptions (at `offsets` in the seller's coin). The inputs'
/// values must already be confirmed by the node.
fn follow(view: &PsbtView, seller: usize, offsets: &[u64]) -> AppResult<Flow> {
    let values: Vec<u64> =
        view.inputs.iter().map(|i| i.amount.map(|a| a.to_boost() as u64)).collect::<Option<_>>().ok_or_else(|| {
            refuse_purchase("The PSBT does not say how much its coins hold. Prepare the purchase again.")
        })?;
    let outs: Vec<u64> = view.outputs.iter().map(|o| o.amount.to_boost() as u64).collect();
    // The seller's signature is for the output at the same position: the price.
    let Some(price) = view.outputs.get(seller) else {
        return Err(refuse_purchase("The seller's payment is missing from this transaction."));
    };
    let mut landed = std::collections::BTreeSet::new();
    for offset in offsets {
        match satflow::destination(&values, &outs, InscribedSat { input_index: seller, offset: *offset }) {
            Ok(Destination::Output { index, .. }) => landed.insert(Some(index)),
            _ => landed.insert(None),
        };
    }
    let landed: Vec<_> = landed.into_iter().collect();
    let receive = match landed[..] {
        [Some(k)] if k != seller => k,
        [Some(_)] => return Err(refuse_purchase("The inscription would stay with the seller. Do not sign this.")),
        [None] => return Err(refuse_purchase("The inscription would be lost as a network fee. Do not sign this.")),
        _ => return Err(refuse_purchase("The inscriptions on this coin would be split up. Do not sign this.")),
    };
    if outs[receive] != values[seller] {
        return Err(refuse_purchase(
            "The output for the inscription does not hold what was on the seller's coin. Open this in the Transaction editor to see what it does.",
        ));
    }
    if let Some(i) = view.inputs.iter().enumerate().find(|(k, i)| *k != seller && !i.mine).map(|(k, _)| k) {
        return Err(refuse_purchase(format!(
            "Coin #{i} of this purchase is not in this wallet. Open the wallet you are paying from, or prepare the purchase again with one of its addresses."
        )));
    }
    // Nothing may leave besides the price, the inscription's own coin and the fee.
    if let Some(o) = view.outputs.iter().find(|o| o.index != seller && o.index != receive && !o.mine) {
        return Err(refuse_purchase(format!(
            "This also pays {} to {}, which is not part of the purchase. Do not sign it here; open it in the Transaction editor to see what it does.",
            format_args!("{} BSTY", o.amount.format_coins(2, true)),
            o.address.as_deref().unwrap_or("an unknown script")
        )));
    }
    let paid: i64 = view
        .inputs
        .iter()
        .enumerate()
        .filter(|(k, _)| *k != seller)
        .filter_map(|(_, i)| i.amount)
        .map(|a| a.to_boost())
        .sum();
    let returned: i64 =
        view.outputs.iter().filter(|o| o.index != seller && o.index != receive).map(|o| o.amount.to_boost()).sum();
    let total = paid - returned;
    if view.fee.map(|f| f.to_boost() + price.amount.to_boost()) != Some(total) {
        return Err(refuse_purchase("The amounts in this purchase do not add up. Do not sign it."));
    }
    Ok(Flow { receive, total: Amount::from_boost(total), returned: Amount::from_boost(returned) })
}

/// The inscriptions on the coin being bought, from the Ordinals server (or this wallet's
/// own scan when the coin is its own).
async fn on_coin(state: &AppState, txid: &str, vout: u32) -> AppResult<Vec<(InscriptionCard, u64)>> {
    let at = |c: &InscriptionCard| c.satpoint().filter(|sp| sp.txid == txid && sp.vout == vout).map(|sp| sp.offset);
    let own: Vec<_> =
        state.wallet_inscriptions.read().unwrap().iter().filter_map(|c| Some((c.clone(), at(c)?))).collect();
    if !own.is_empty() {
        return Ok(own);
    }
    let unknown = |e: String| {
        AppError {
        detail: Some(e),
        ..refuse_purchase(
            "The wallet could not check which inscription is on this coin, because the Ordinals server did not answer. Try again in a moment.",
        )
    }
    };
    let client = ord_client(state)?;
    let held = client.output_inscriptions(txid, vout).await.map_err(|e| unknown(e.to_string()))?;
    let mut out = Vec::new();
    for (id, offset) in held {
        let d = client.inscription(&id).await.map_err(|e| unknown(e.to_string()))?;
        out.push((
            InscriptionCard {
                id,
                number: d.number,
                content_type: d.content_type,
                kind: d.kind,
                content_length: d.content_length,
                genesis_height: d.genesis.height,
                genesis_time: d.genesis.time,
                location: Some(format!("{txid}:{vout}:{offset}")),
                output_value: d.output_value,
                address: d.address,
                brc20: d.brc20,
                local: false,
            },
            offset,
        ));
    }
    Ok(out)
}

async fn review_purchase(state: &AppState, text: &str) -> AppResult<Purchase> {
    let psbt = parse_purchase_text(text)?;
    let node = state.node()?;
    let wallet = state.wallet_rpc()?;
    let (_, raw) = node.decode_psbt(&psbt).await.map_err(|e| AppError {
        detail: Some(e.to_string()),
        ..refuse_purchase(
            "The node could not read this PSBT. It may be incomplete; copy all of it from the marketplace.",
        )
    })?;
    let seller = seller_input(&raw)?;

    // Every coin as the node knows it (mempool included, so a coin being spent is gone).
    for (i, vin) in raw["tx"]["vin"].as_array().into_iter().flatten().enumerate() {
        let coin: Value = node.call("gettxout", json!([vin["txid"], vin["vout"], true])).await?;
        if coin.is_null() {
            return Err(refuse_purchase(if i == seller {
                "This inscription has just been sold or moved, so it cannot be bought with this. Your coins are untouched."
            } else {
                "One of your coins in this purchase has already been spent. Prepare the purchase again on the marketplace."
            }));
        }
        let claimed = &raw["inputs"][i]["witness_utxo"];
        if claimed["amount"].as_f64().map(Amount::from_core) != coin["value"].as_f64().map(Amount::from_core)
            || claimed["scriptPubKey"]["hex"] != coin["scriptPubKey"]["hex"]
        {
            return Err(refuse_purchase(
                "The PSBT is incomplete or describes a coin wrongly (amount or address). Prepare the purchase again.",
            ));
        }
    }

    let vin = &raw["tx"]["vin"][seller];
    let (txid, vout) = (vin["txid"].as_str().unwrap_or_default(), vin["vout"].as_u64().unwrap_or_default() as u32);
    // Know what this wallet holds, so its own inscriptions are never spent as payment.
    refresh_wallet_inscriptions(state).await?;
    let held = on_coin(state, txid, vout).await?;
    if held.is_empty() {
        return Err(refuse_purchase(
            "The Ordinals server knows of no inscription on the seller's coin. You would be paying for an ordinary coin.",
        ));
    }
    let view = analyze(state, &psbt).await?;
    let locked = wallet.list_lock_unspent().await?;
    for (i, input) in view.inputs.iter().enumerate().filter(|(i, _)| *i != seller) {
        if !input.inscriptions.is_empty() {
            return Err(refuse_purchase(
                "This would spend one of your own inscriptions as payment. Pay from an address that holds plain coins.",
            ));
        }
        if locked.iter().any(|l| format!("{}:{}", l.txid, l.vout) == input.outpoint) {
            return Err(refuse_purchase(format!(
                "Coin #{i} of this purchase is frozen in this wallet. Unfreeze it on the Coins screen, or pay from another address."
            )));
        }
    }
    if let Some(w) = view.warnings.iter().find(|w| w.level == "danger") {
        return Err(refuse_purchase(w.message.clone()));
    }
    let offsets: Vec<u64> = held.iter().map(|(_, o)| *o).collect();
    let flow = follow(&view, seller, &offsets)?;
    let mut paid_from: Vec<PaidFrom> = Vec::new();
    for i in view.inputs.iter().enumerate().filter(|(k, _)| *k != seller).map(|(_, i)| i) {
        let (address, amount) = (i.address.clone().unwrap_or_default(), i.amount.unwrap_or(Amount::ZERO));
        match paid_from.iter_mut().find(|p| p.address == address) {
            Some(p) => {
                p.amount = p.amount + amount;
                p.coins += 1;
            }
            None => paid_from.push(PaidFrom { address, amount, coins: 1 }),
        }
    }
    let receive = &view.outputs[flow.receive];
    let seller_address = view.outputs[seller].address.clone();
    Ok(Purchase {
        psbt,
        inscriptions: held.into_iter().map(|(c, _)| c).collect(),
        price: view.outputs[seller].amount,
        seller_address: seller_address.ok_or_else(|| refuse_purchase("The seller's payment has no address."))?,
        paid_from,
        receive_address: receive
            .address
            .clone()
            .ok_or_else(|| refuse_purchase("The inscription would go to an output without an address."))?,
        receive_mine: receive.mine,
        receive_taproot: receive.script_type == "witness_v1_taproot",
        fee: view.fee.unwrap_or(Amount::ZERO),
        total: flow.total,
        returned: flow.returned,
        own_listing: view.inputs[seller].mine,
        view,
    })
}

#[tauri::command]
pub async fn market_review_purchase(state: State<'_, AppState>, text: String) -> AppResult<Purchase> {
    review_purchase(&state, &text).await
}

#[derive(Serialize)]
pub struct SignedPurchase {
    pub psbt: String,
}

/// Check the purchase again and sign this wallet's side of it. `expected` is the PSBT the
/// user reviewed, and `allow_external_receive` that they accepted an inscription address
/// outside this wallet. Nothing is broadcast: the signed PSBT goes back to the marketplace.
#[tauri::command]
pub async fn market_sign_purchase(
    state: State<'_, AppState>,
    expected: String,
    allow_external_receive: bool,
) -> AppResult<SignedPurchase> {
    let p = review_purchase(&state, &expected).await?;
    if !p.receive_mine && !allow_external_receive {
        return Err(refuse_purchase(
            "The inscription goes to an address outside this wallet. Confirm that this is what you want.",
        ));
    }
    let node = state.node()?;
    let signed = state.wallet_rpc()?.wallet_sign_purchase(&p.psbt).await?;
    // The node's own verdict on the finished transaction, the seller's signature included.
    let done = node.finalize_psbt(&signed.psbt).await?;
    let Some(hex) = done.hex.filter(|_| done.complete) else {
        let (_, raw) = node.decode_psbt(&signed.psbt).await?;
        let ours = raw["inputs"].as_array().is_some_and(|i| i.iter().all(has_signature));
        return Err(refuse_purchase(if ours {
            "The seller's signature does not fit this purchase: the price or the seller's address was changed. Nothing was released."
        } else {
            "The wallet could not sign this purchase. A watch-only wallet, or a coin it has no key for, cannot pay."
        }));
    };
    let verdict = node.test_mempool_accept(&hex).await?;
    if let Some(v) = verdict.first().filter(|v| v.allowed != Some(true)) {
        return Err(AppError {
            detail: v.reject_reason.clone(),
            ..refuse_purchase(format!(
                "The network would not accept this purchase ({}). Nothing was sent. Prepare it again on the marketplace.",
                v.reject_reason.as_deref().unwrap_or("no reason given")
            ))
        });
    }
    Ok(SignedPurchase { psbt: signed.psbt })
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
    fn reads_purchases_but_not_sell_offers() {
        for text in [
            P.to_string(),
            format!("walletprocesspsbt \"{P}\""),
            format!("walletprocesspsbt \"{P}\" true"),
            format!("walletprocesspsbt '{P}' true 'ALL'"),
        ] {
            assert_eq!(parse_purchase_text(&text).unwrap(), P, "{text}");
        }
        for text in [
            format!("walletprocesspsbt \"{P}\" true \"SINGLE|ANYONECANPAY\""),
            format!("walletprocesspsbt \"{P}\" true \"NONE\""),
            format!("walletprocesspsbt \"{P}\" false"),
            "hello".to_string(),
        ] {
            assert!(parse_purchase_text(&text).is_err(), "{text}");
        }
    }

    #[test]
    fn tells_the_two_sides_of_a_sale_apart() {
        let offer = format!("{}83", "0".repeat(128));
        let of = |inputs: Value| json!({ "inputs": inputs });
        assert_eq!(market_side(&of(json!([{"sighash": SIGHASH}]))), Some("sell"));
        assert_eq!(market_side(&of(json!([{"sighash": SIGHASH, "taproot_key_path_sig": offer}]))), None);
        for sold in [json!({"taproot_key_path_sig": offer}), json!({"final_scriptwitness": [offer]})] {
            let raw = of(json!([{}, {}, sold, {}]));
            assert_eq!(market_side(&raw), Some("buy"));
            assert_eq!(seller_input(&raw).unwrap(), 2);
        }
        // An ordinary payment, or a cosigner's signature.
        assert_eq!(market_side(&of(json!([{}, {}]))), None);
        assert_eq!(market_side(&of(json!([{}, {"taproot_key_path_sig": "0".repeat(128)}]))), None);
        for raw in [
            json!([{}, {}]),
            json!([{}, {"taproot_key_path_sig": offer}, {"taproot_key_path_sig": offer}]),
            json!([{"taproot_key_path_sig": offer}]),
            json!([{"sighash": SIGHASH}, {"taproot_key_path_sig": offer}]),
            json!([{"sighash": "NONE"}, {"taproot_key_path_sig": offer}]),
        ] {
            assert!(seller_input(&of(raw.clone())).is_err(), "{raw}");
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
