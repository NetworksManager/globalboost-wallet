//! Inscriptions this wallet created: drafts in memory and signed records on disk.
//!
//! A **draft** holds the prepared batch, including the single-use session keys. It lives
//! only in memory, is wiped when signed, discarded or after [`DRAFT_TTL`], and is never
//! written to disk.
//!
//! A **record** is written once the transactions are signed. It holds no key: the signed
//! commit and reveals (so a scheduled broadcast survives a restart and the content can be
//! shown before an indexer has it), what each inscription is, and the public data GlobalBoost
//! Core needs to sweep the commit outputs back if a reveal never confirms. Records are
//! stored per network and wallet in the app data folder (owner-only permissions on Unix)
//! and can be exported and imported as JSON.

use bsty_ordinals::flow::{Prepared, Signed};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// Unsigned drafts (and their session keys) are dropped after this long.
pub const DRAFT_TTL: Duration = Duration::from_secs(30 * 60);

pub fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

pub fn random_id() -> String {
    use bsty_ordinals::bitcoin::secp256k1::rand::RngCore;
    let mut b = [0u8; 12];
    bsty_ordinals::bitcoin::secp256k1::rand::thread_rng().fill_bytes(&mut b);
    hex::encode(b)
}

/// What one inscription in a batch is, for the review screen and the records list.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ItemMeta {
    /// Content type written on chain (`application/x-bsty-sealed` for private notes).
    pub content_type: Option<String>,
    /// Bytes of content on chain.
    pub size: u64,
    pub destination: String,
    pub destination_mine: bool,
    pub private: bool,
    /// Private notes: the real content type (kept on this computer only).
    #[serde(default)]
    pub inner_content_type: Option<String>,
    /// Private notes: number of messaging keys that can open it, 0 for a passphrase.
    #[serde(default)]
    pub recipients: usize,
    #[serde(default)]
    pub metaprotocol: Option<String>,
    #[serde(default)]
    pub has_metadata: bool,
    #[serde(default)]
    pub parent: Option<String>,
    #[serde(default)]
    pub delegate: Option<String>,
    #[serde(default)]
    pub reinscribes: Option<String>,
    /// Filled once signed.
    #[serde(default)]
    pub inscription_id: Option<String>,
}

pub struct Draft {
    pub id: String,
    pub wallet: String,
    pub created: Instant,
    pub prepared: Prepared,
    pub signed: Option<Signed>,
    pub items: Vec<ItemMeta>,
    /// Plain content for the local preview (`ordcontent://localhost/draft/<id>/<n>`),
    /// including private notes before they are sealed. Memory only.
    pub previews: Vec<(String, Vec<u8>)>,
}

impl Draft {
    pub fn expired(&self) -> bool {
        self.signed.is_none() && self.created.elapsed() > DRAFT_TTL
    }
}

impl Drop for Draft {
    fn drop(&mut self) {
        self.prepared.batch.wipe_keys();
        for (_, body) in &mut self.previews {
            body.iter_mut().for_each(|b| *b = 0);
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum RecordStatus {
    /// Signed, not sent.
    Signed,
    /// Will be broadcast at `broadcast_at` while the app is open.
    Scheduled,
    /// Commit and reveals were accepted by the node.
    Broadcast,
    /// Broadcasting failed; see `error`.
    Failed,
    /// The commit outputs were swept back to the wallet.
    Recovered,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Record {
    pub id: String,
    pub wallet: String,
    pub network: String,
    pub created_at: u64,
    pub status: RecordStatus,
    #[serde(default)]
    pub broadcast_at: Option<u64>,
    #[serde(default)]
    pub sent_at: Option<u64>,
    #[serde(default)]
    pub error: Option<String>,
    pub items: Vec<ItemMeta>,
    pub signed: Signed,
}

#[derive(Debug, Default, Serialize, Deserialize)]
pub struct RecordFile {
    pub version: u32,
    pub records: Vec<Record>,
}

pub fn records_path(dir: &Path, network: &str, wallet: &str) -> PathBuf {
    let safe: String =
        wallet.chars().map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' }).collect();
    let safe = if safe.is_empty() { "default".to_string() } else { safe };
    dir.join(format!("{network}-{safe}.json"))
}

pub fn load(path: &Path) -> Vec<Record> {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str::<RecordFile>(&s).ok())
        .map(|f| f.records)
        .unwrap_or_default()
}

/// Write atomically with owner-only permissions.
pub fn save(path: &Path, records: &[Record]) -> std::io::Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let tmp = path.with_extension("json.tmp");
    let file = RecordFile { version: 1, records: records.to_vec() };
    std::fs::write(&tmp, serde_json::to_vec_pretty(&file)?)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600))?;
    }
    std::fs::rename(tmp, path)
}

/// Merge imported records: unknown ids are added, known ones keep the local copy.
/// Returns how many were added.
pub fn merge(into: &mut Vec<Record>, imported: Vec<Record>, network: &str, wallet: &str) -> usize {
    let mut added = 0;
    for r in imported {
        if r.network != network || into.iter().any(|x| x.id == r.id) {
            continue;
        }
        let mut r = r;
        r.wallet = wallet.to_string();
        // A schedule from another computer is not resumed here.
        if r.status == RecordStatus::Scheduled {
            r.status = RecordStatus::Signed;
        }
        into.push(r);
        added += 1;
    }
    added
}

/// Content of a created inscription, read back from its signed reveal (for the viewer
/// before Ordpool has indexed it).
pub fn local_content(records: &[Record], id: &str) -> Option<(String, Vec<u8>)> {
    let (txid, _) = id.split_once('i')?;
    for r in records {
        for (n, t) in r.signed.reveal_txids.iter().enumerate() {
            if t == txid {
                let tx = bsty_ordinals::inscribe::tx_from_hex(r.signed.reveal_hexes.get(n)?).ok()?;
                let env = bsty_ordinals::envelope::parse_transaction(&tx).into_iter().next()?;
                let ct = env.inscription.content_type_str().unwrap_or("application/octet-stream").to_string();
                return Some((ct, env.inscription.body.unwrap_or_default()));
            }
        }
    }
    None
}

/// New inscriptions found in a transaction that created wallet coins, and where it was mined.
#[derive(Debug, Clone, Default)]
pub struct ScannedTx {
    pub found: Vec<bsty_ordinals::scan::Genesis>,
    /// `None` while unconfirmed; such entries are looked up again on the next scan.
    pub height: Option<u64>,
    pub time: Option<u64>,
}

/// Scanned transactions by txid. Inscriptions in a transaction never change, so a
/// confirmed transaction is read only once.
pub type GenesisCache = HashMap<String, ScannedTx>;

#[cfg(test)]
mod tests {
    use super::*;

    fn record(id: &str, status: RecordStatus) -> Record {
        Record {
            id: id.into(),
            wallet: "w".into(),
            network: "regtest".into(),
            created_at: 1,
            status,
            broadcast_at: None,
            sent_at: None,
            error: None,
            items: vec![],
            signed: Signed {
                commit_hex: String::new(),
                commit_txid: String::new(),
                reveal_hexes: vec![],
                reveal_txids: vec![],
                inscription_ids: vec![],
                recovery: vec![],
                parent_location: None,
                commit_fee: 0,
                reveal_fees: vec![],
                review_psbts: vec!["not stored".into()],
            },
        }
    }

    #[test]
    fn save_load_and_merge() {
        let dir = std::env::temp_dir().join(format!("gbw-ins-{}", std::process::id()));
        let p = records_path(&dir, "regtest", "my wallet/../x");
        assert!(p.file_name().unwrap().to_str().unwrap().starts_with("regtest-my_wallet____x"));
        save(&p, &[record("a", RecordStatus::Broadcast)]).unwrap();
        let mut loaded = load(&p);
        assert_eq!(loaded.len(), 1);
        assert!(loaded[0].signed.review_psbts.is_empty(), "review PSBTs are never written");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(&p).unwrap().permissions().mode() & 0o777, 0o600);
        }
        let added = merge(
            &mut loaded,
            vec![record("a", RecordStatus::Signed), record("b", RecordStatus::Scheduled), {
                let mut r = record("c", RecordStatus::Signed);
                r.network = "mainnet".into();
                r
            }],
            "regtest",
            "w2",
        );
        assert_eq!(added, 1);
        assert_eq!(loaded[1].status, RecordStatus::Signed, "imported schedules are not resumed");
        assert_eq!(loaded[1].wallet, "w2");
        let _ = std::fs::remove_dir_all(dir);
    }
}
