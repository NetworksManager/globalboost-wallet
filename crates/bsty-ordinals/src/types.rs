//! Shapes returned by the Ordpool GlobalBoost API (`backend/src/api/routes/*.ts`).

use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct InscriptionCard {
    pub id: String,
    pub number: i64,
    pub content_type: Option<String>,
    /// image, text, html, svg, json, audio, video, model, pdf or other
    pub kind: String,
    pub content_length: Option<u64>,
    pub genesis_height: Option<u64>,
    pub genesis_time: Option<u64>,
    /// Boost point (ord's "satpoint") `txid:vout:offset`, `None` when the inscription was lost.
    pub location: Option<String>,
    pub output_value: Option<u64>,
    #[serde(default)]
    pub address: Option<String>,
    #[serde(default)]
    pub brc20: Option<Value>,
    /// Found by the wallet in its own transactions and not (yet) reported by the
    /// Ordinals server, so `number` is not known (0).
    #[serde(default)]
    pub local: bool,
}

impl InscriptionCard {
    /// Split the boost point into (txid, vout, offset).
    pub fn satpoint(&self) -> Option<SatPoint> {
        self.location.as_deref().and_then(SatPoint::parse)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct SatPoint {
    pub txid: String,
    pub vout: u32,
    pub offset: u64,
}

impl SatPoint {
    pub fn parse(s: &str) -> Option<SatPoint> {
        let mut it = s.split(':');
        let txid = it.next()?.to_string();
        let vout = it.next()?.parse().ok()?;
        let offset = it.next()?.parse().ok()?;
        if txid.len() != 64 || !txid.chars().all(|c| c.is_ascii_hexdigit()) || it.next().is_some() {
            return None;
        }
        Some(SatPoint { txid, vout, offset })
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InscriptionsPage {
    pub total: u64,
    pub page: u64,
    pub limit: u64,
    pub inscriptions: Vec<InscriptionCard>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Genesis {
    pub txid: String,
    pub height: Option<u64>,
    pub time: Option<u64>,
    pub fee: Option<u64>,
    pub input: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Location {
    pub txid: String,
    pub vout: u32,
    pub offset: u64,
    pub satpoint: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Relative {
    pub id: String,
    pub number: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InscriptionDetail {
    pub id: String,
    pub number: i64,
    pub content_type: Option<String>,
    pub content_encoding: Option<String>,
    pub content_length: Option<u64>,
    pub kind: String,
    pub content_available: bool,
    #[serde(default)]
    pub content_truncated: bool,
    pub genesis: Genesis,
    pub location: Option<Location>,
    pub lost: bool,
    pub address: Option<String>,
    pub output_value: Option<u64>,
    /// The inscribed boost's number. Ordpool (like ord) names this field `sat`; the wallet
    /// reads either name and passes it on as `boost`.
    #[serde(alias = "sat")]
    pub boost: Option<Value>,
    pub sat_info: Option<Value>,
    pub metaprotocol: Option<String>,
    #[serde(default)]
    pub parents: Vec<Relative>,
    #[serde(default)]
    pub children: Vec<Relative>,
    pub delegate: Option<String>,
    pub pointer: Option<Value>,
    pub rune: Option<Value>,
    pub brc20: Option<Value>,
    pub transfer_count: Option<u64>,
    pub confirmations: Option<u64>,
    pub previous: Option<String>,
    pub next: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Transfer {
    pub kind: String,
    pub txid: String,
    pub height: Option<u64>,
    pub time: Option<u64>,
    pub satpoint: Option<String>,
    pub address: Option<String>,
    pub value: Option<u64>,
    pub lost: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct RecommendedFees {
    pub fastest_fee: f64,
    pub half_hour_fee: f64,
    pub hour_fee: f64,
    pub economy_fee: f64,
    pub minimum_fee: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct ProjectedBlock {
    pub index: u32,
    pub tx_count: u64,
    pub vsize: u64,
    pub weight: u64,
    pub total_fees: u64,
    pub median_fee: f64,
    pub fee_range: Vec<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct MempoolSummary {
    pub count: u64,
    pub vsize: u64,
    pub total_fees: u64,
    pub min_fee_rate: f64,
    pub projected_blocks: Vec<ProjectedBlock>,
    pub recommended: RecommendedFees,
    pub histogram: Vec<(f64, u64)>,
    pub updated_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct MempoolTx {
    pub txid: String,
    pub vsize: u64,
    pub fee: u64,
    pub fee_rate: f64,
    pub time: u64,
    pub value: u64,
    pub inscriptions: u64,
}

/// Raw inscription content fetched for the safe viewer.
#[derive(Debug, Clone, Serialize)]
pub struct Content {
    pub content_type: String,
    pub bytes: Vec<u8>,
    pub truncated: bool,
}
