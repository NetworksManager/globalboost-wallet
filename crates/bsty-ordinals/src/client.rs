use crate::types::*;
use futures_util::StreamExt;
use serde::de::DeserializeOwned;
use std::time::Duration;
use thiserror::Error;

/// Public instance run by GlobalBoost. Users can point the wallet at their own.
pub const DEFAULT_ORDPOOL_URL: &str = "https://ordpool.globalboost.ai";

/// Largest inscription body the wallet will load for preview.
pub const MAX_CONTENT_BYTES: usize = 8 * 1024 * 1024;

#[derive(Debug, Error, Clone, serde::Serialize)]
pub enum OrdpoolError {
    #[error("could not reach the Ordinals server: {0}")]
    Transport(String),
    #[error("not found")]
    NotFound,
    #[error("Ordinals server error {status}: {message}")]
    Server { status: u16, message: String },
    #[error("unexpected reply from the Ordinals server: {0}")]
    Decode(String),
    #[error("{0}")]
    Invalid(String),
}

impl From<reqwest::Error> for OrdpoolError {
    fn from(e: reqwest::Error) -> Self {
        OrdpoolError::Transport(e.to_string())
    }
}

#[derive(Clone, Debug)]
pub struct OrdpoolClient {
    http: reqwest::Client,
    base: String,
}

fn valid_inscription_id(id: &str) -> bool {
    // <64 hex txid>i<index>
    match id.split_once('i') {
        Some((txid, idx)) => {
            txid.len() == 64
                && txid.chars().all(|c| c.is_ascii_hexdigit())
                && !idx.is_empty()
                && idx.chars().all(|c| c.is_ascii_digit())
        }
        None => false,
    }
}

impl OrdpoolClient {
    /// `proxy`: a `socks5h://` URL when Tor is on.
    pub fn new(base_url: &str, proxy: Option<&str>) -> Result<Self, OrdpoolError> {
        let base = base_url.trim_end_matches('/').to_string();
        let parsed = url::Url::parse(&base).map_err(|e| OrdpoolError::Invalid(format!("bad server URL: {e}")))?;
        if parsed.host_str().is_some_and(|h| h.ends_with(".onion")) && proxy.is_none() {
            return Err(OrdpoolError::Invalid("Onion servers need Tor. Turn on Tor in Settings.".into()));
        }
        let mut b = reqwest::Client::builder()
            .timeout(Duration::from_secs(if proxy.is_some() { 60 } else { 20 }))
            .user_agent("GlobalBoostWallet")
            .no_proxy();
        if let Some(p) = proxy {
            b = b.proxy(reqwest::Proxy::all(p).map_err(|e| OrdpoolError::Invalid(e.to_string()))?);
        }
        Ok(OrdpoolClient { http: b.build()?, base })
    }

    pub fn base_url(&self) -> &str {
        &self.base
    }

    async fn get<T: DeserializeOwned>(&self, path: &str) -> Result<T, OrdpoolError> {
        let resp = self.http.get(format!("{}{}", self.base, path)).header("Accept", "application/json").send().await?;
        let status = resp.status().as_u16();
        if status == 404 {
            return Err(OrdpoolError::NotFound);
        }
        let text = resp.text().await?;
        if status >= 400 {
            let message = serde_json::from_str::<serde_json::Value>(&text)
                .ok()
                .and_then(|v| v.get("message").and_then(|m| m.as_str()).map(String::from))
                .unwrap_or_else(|| text.chars().take(200).collect());
            return Err(OrdpoolError::Server { status, message });
        }
        serde_json::from_str(&text).map_err(|e| OrdpoolError::Decode(format!("{path}: {e}")))
    }

    pub async fn status(&self) -> Result<serde_json::Value, OrdpoolError> {
        self.get("/api/v1/status").await
    }

    pub async fn inscriptions(
        &self,
        page: u32,
        limit: u32,
        kind: Option<&str>,
    ) -> Result<InscriptionsPage, OrdpoolError> {
        let mut path = format!("/api/v1/inscriptions?page={page}&limit={}", limit.clamp(1, 200));
        if let Some(k) = kind {
            if !k.chars().all(|c| c.is_ascii_alphanumeric()) {
                return Err(OrdpoolError::Invalid("bad kind filter".into()));
            }
            path.push_str(&format!("&kind={k}"));
        }
        self.get(&path).await
    }

    pub async fn inscription(&self, id_or_number: &str) -> Result<InscriptionDetail, OrdpoolError> {
        let ok_number =
            id_or_number.trim_start_matches('-').chars().all(|c| c.is_ascii_digit()) && !id_or_number.is_empty();
        if !valid_inscription_id(id_or_number) && !ok_number {
            return Err(OrdpoolError::Invalid("An inscription id looks like <txid>i0".into()));
        }
        self.get(&format!("/api/v1/inscription/{id_or_number}")).await
    }

    pub async fn transfers(&self, id: &str) -> Result<Vec<Transfer>, OrdpoolError> {
        if !valid_inscription_id(id) {
            return Err(OrdpoolError::Invalid("bad inscription id".into()));
        }
        self.get(&format!("/api/v1/inscription/{id}/transfers")).await
    }

    /// Inscriptions currently held by an address. Note: this tells the server which
    /// addresses you are interested in. Use your own Ordpool or Tor for privacy.
    pub async fn address_inscriptions(&self, address: &str) -> Result<Vec<InscriptionCard>, OrdpoolError> {
        if !address.chars().all(|c| c.is_ascii_alphanumeric()) || address.len() > 100 {
            return Err(OrdpoolError::Invalid("bad address".into()));
        }
        self.get(&format!("/api/v1/address/{address}/inscriptions?limit=200")).await
    }

    /// Ids of the inscriptions on one transaction output, lowest number first, with their
    /// offset in it. Asked by output, so it also works for an address holding very many.
    pub async fn output_inscriptions(&self, txid: &str, vout: u32) -> Result<Vec<(String, u64)>, OrdpoolError> {
        if txid.len() != 64 || !txid.chars().all(|c| c.is_ascii_hexdigit()) {
            return Err(OrdpoolError::Invalid("bad transaction id".into()));
        }
        #[derive(serde::Deserialize)]
        struct Held {
            id: String,
            offset: Option<u64>,
        }
        #[derive(serde::Deserialize)]
        struct Out {
            n: u32,
            #[serde(default)]
            inscriptions: Vec<Held>,
        }
        #[derive(serde::Deserialize)]
        struct Tx {
            vout: Vec<Out>,
        }
        let tx: Tx = self.get(&format!("/api/v1/tx/{txid}")).await?;
        Ok(tx
            .vout
            .into_iter()
            .filter(|o| o.n == vout)
            .flat_map(|o| o.inscriptions)
            .filter(|h| valid_inscription_id(&h.id))
            .map(|h| (h.id, h.offset.unwrap_or(0)))
            .collect())
    }

    pub async fn mempool(&self) -> Result<MempoolSummary, OrdpoolError> {
        self.get("/api/v1/mempool").await
    }

    pub async fn mempool_recent(&self) -> Result<Vec<MempoolTx>, OrdpoolError> {
        self.get("/api/v1/mempool/recent").await
    }

    pub async fn recommended_fees(&self) -> Result<RecommendedFees, OrdpoolError> {
        self.get("/api/v1/fees/recommended").await
    }

    pub async fn latest_blocks(&self) -> Result<serde_json::Value, OrdpoolError> {
        self.get("/api/v1/blocks").await
    }

    /// Fetch raw content, capped at [`MAX_CONTENT_BYTES`]. Never executed by the wallet;
    /// the UI shows it in the sandboxed viewer.
    pub async fn content(&self, id: &str) -> Result<Content, OrdpoolError> {
        self.proxy_path(&format!("/content/{id}")).await
    }

    /// Fetch an allowed path for the sandboxed `ordcontent://` protocol: inscription
    /// content and ord's recursive endpoints, nothing else.
    pub async fn proxy_path(&self, path: &str) -> Result<Content, OrdpoolError> {
        self.proxy_path_capped(path, MAX_CONTENT_BYTES).await
    }

    /// [`Self::proxy_path`] with another size cap (saving a file too large to preview).
    pub async fn proxy_path_capped(&self, path: &str, max_bytes: usize) -> Result<Content, OrdpoolError> {
        if !is_allowed_content_path(path) {
            return Err(OrdpoolError::Invalid("path not allowed".into()));
        }
        let resp = self.http.get(format!("{}{}", self.base, path)).send().await?;
        let status = resp.status().as_u16();
        if status == 404 {
            return Err(OrdpoolError::NotFound);
        }
        if status >= 400 {
            return Err(OrdpoolError::Server { status, message: "content unavailable".into() });
        }
        let content_type = resp
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("application/octet-stream")
            .to_string();
        let mut bytes = Vec::new();
        let mut truncated = false;
        let mut stream = resp.bytes_stream();
        while let Some(chunk) = stream.next().await {
            let chunk = chunk?;
            if bytes.len() + chunk.len() > max_bytes {
                truncated = true;
                break;
            }
            bytes.extend_from_slice(&chunk);
        }
        Ok(Content { content_type, bytes, truncated })
    }
}

/// Paths the content proxy may fetch. Everything is GET-only.
pub fn is_allowed_content_path(path: &str) -> bool {
    let p = path.split('?').next().unwrap_or("");
    if p.contains("..") || p.contains("//") {
        return false;
    }
    if let Some(id) = p.strip_prefix("/content/") {
        return valid_inscription_id(id);
    }
    // ord's recursive endpoints. These are protocol paths that inscriptions request
    // literally (for example `/r/sat/<number>`), so they keep ord's names even though the
    // wallet calls the smallest unit a boost.
    const RECURSIVE: [&str; 7] = [
        "/r/blockheight",
        "/r/blockhash",
        "/r/blocktime",
        "/r/inscription/",
        "/r/metadata/",
        "/r/children/",
        "/r/sat/",
    ];
    RECURSIVE.iter().any(|r| p == *r || (r.ends_with('/') && p.starts_with(r)) || p.starts_with("/r/blockhash/"))
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: &str = "6fb976ab49dcec017f1e201e84395983204ae1a7c2abf7ced0a85d692e442799i0";

    #[test]
    fn content_paths() {
        assert!(is_allowed_content_path(&format!("/content/{ID}")));
        assert!(is_allowed_content_path("/r/blockheight"));
        assert!(is_allowed_content_path(&format!("/r/children/{ID}")));
        assert!(is_allowed_content_path("/r/sat/1234567890"), "ord's recursive sat endpoint");
        assert!(!is_allowed_content_path("/r/boost/1234567890"), "not an ord endpoint");
        assert!(!is_allowed_content_path("/api/v1/address/Yabc"));
        assert!(!is_allowed_content_path("/content/../api"));
        assert!(!is_allowed_content_path("/content/notanid"));
    }

    #[test]
    fn ids() {
        assert!(valid_inscription_id(ID));
        assert!(!valid_inscription_id("abc"));
        assert!(!valid_inscription_id(&ID.replace("i0", "ix")));
    }

    #[test]
    fn onion_needs_proxy() {
        assert!(OrdpoolClient::new("http://abc.onion", None).is_err());
        assert!(OrdpoolClient::new("http://abc.onion", Some("socks5h://127.0.0.1:9150")).is_ok());
    }

    #[test]
    fn reads_ordpools_sat_field_as_boost() {
        let json = r#"{"id":"x","number":7,"contentType":null,"contentEncoding":null,"contentLength":null,"kind":"text",
            "contentAvailable":true,"genesis":{"height":1,"time":2,"txid":"t","fee":0},"location":null,"lost":false,
            "address":null,"outputValue":null,"sat":2351200000000,"satInfo":null,"metaprotocol":null}"#;
        let d: crate::types::InscriptionDetail = serde_json::from_str(json).unwrap();
        assert_eq!(d.boost, Some(serde_json::json!(2351200000000u64)));
        assert!(serde_json::to_value(&d).unwrap().get("boost").is_some(), "shown to the UI as boost");
    }

    #[test]
    fn decodes_inscription_card() {
        let c: InscriptionCard = serde_json::from_str(&format!(
            r#"{{"id":"{ID}","number":12,"contentType":"image/png","kind":"image","contentLength":2048,
               "genesisHeight":450100,"genesisTime":1700000000,
               "location":"{}:0:0","outputValue":10000,"address":"gb1p...","brc20":null}}"#,
            &ID[..64]
        ))
        .unwrap();
        let sp = c.satpoint().unwrap();
        assert_eq!((sp.vout, sp.offset), (0, 0));
    }
}
