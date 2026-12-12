//! The node manager against a real globalboostd on regtest.
//!
//! GBW_GLOBALBOOSTD=/path/to/globalboostd cargo test -p bsty-node --test managed -- --nocapture
//!
//! Skips (passes) when GBW_GLOBALBOOSTD is not set. CI sets it in the regtest job.

use bsty_chain::Network;
use bsty_node::{ManagedNode, NodeConfig, NodeState};
use bsty_tor::socks::{BoxFuture, Connector, SocksBridge};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

fn binary() -> Option<PathBuf> {
    std::env::var_os("GBW_GLOBALBOOSTD").map(PathBuf::from)
}

/// The built-in node uses a fixed RPC port per network: one regtest node at a time.
fn regtest_lock() -> &'static tokio::sync::Mutex<()> {
    static LOCK: OnceLock<tokio::sync::Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| tokio::sync::Mutex::new(()))
}

#[tokio::test(flavor = "multi_thread")]
async fn start_mine_take_over_stop_and_notice_exits() {
    let Some(bin) = binary() else {
        eprintln!("GBW_GLOBALBOOSTD not set; skipping");
        return;
    };
    let _one_at_a_time = regtest_lock().lock().await;
    let datadir = std::env::temp_dir().join(format!("bsty-node-it-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&datadir);
    let cfg = NodeConfig {
        binary: bin,
        datadir: datadir.clone(),
        network: Network::Regtest,
        prune_mib: 0,
        proxy: None,
        reindex: false,
    };

    // Start and wait until it answers.
    let node = ManagedNode::new();
    node.start(cfg.clone()).await.expect("start");
    assert!(matches!(node.state(), NodeState::Starting { .. } | NodeState::Running));
    node.wait_ready(Duration::from_secs(90)).await.expect("ready");
    assert_eq!(node.state(), NodeState::Running);
    assert!(!node.adopted());
    let rpc = cfg.rpc_client().unwrap();
    let info: Value = rpc.call("getblockchaininfo", json!([])).await.unwrap();
    assert_eq!(info["chain"], "regtest");

    // Starting again with the same settings does nothing.
    node.start(cfg.clone()).await.unwrap();
    assert_eq!(node.state(), NodeState::Running);

    // A second manager (as after a wallet crash) takes over instead of starting a copy.
    let other = ManagedNode::new();
    other.start(cfg.clone()).await.unwrap();
    assert!(other.adopted());
    assert_eq!(other.refresh().await, NodeState::Running);

    // The built-in miner pays a wallet address while the wallet stays locked.
    let _: Value = rpc.call("createwallet", json!(["it", false, false, "pass-1234"])).await.unwrap();
    let w = rpc.for_wallet("it");
    let addr: String = w.wallet_call("getnewaddress", json!(["Mining", "bech32"])).await.unwrap();
    let _: Value = rpc.call("setgenerate", json!([true, 1, addr])).await.unwrap();
    let mut height = 0u64;
    for _ in 0..120 {
        height = rpc.call("getblockcount", json!([])).await.unwrap();
        if height >= 3 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
    let mining: Value = rpc.call("getmininginfo", json!([])).await.unwrap();
    let _: Value = rpc.call("setgenerate", json!([false])).await.unwrap();
    assert!(height >= 3, "mined {height} blocks");
    assert!(!mining["internalminer"]["codepath"].as_str().unwrap_or("").is_empty());
    eprintln!("mined {height} blocks with the {} code path", mining["internalminer"]["codepath"]);

    // Clean stop.
    node.stop(Duration::from_secs(60)).await;
    assert_eq!(node.state(), NodeState::Stopped);
    assert!(rpc.call::<Value>("getblockcount", json!([])).await.is_err());

    // Start again, then stop it behind the manager's back: reported as a failure.
    node.start(cfg.clone()).await.unwrap();
    node.wait_ready(Duration::from_secs(90)).await.unwrap();
    let _: Value = rpc.call("stop", json!([])).await.unwrap();
    for _ in 0..120 {
        if matches!(node.state(), NodeState::Failed { .. }) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
    match node.state() {
        NodeState::Failed { message } => eprintln!("reported: {message}"),
        other => panic!("expected a failure report, got {other:?}"),
    }

    // And it starts again after that.
    node.start(cfg.clone()).await.unwrap();
    node.wait_ready(Duration::from_secs(90)).await.unwrap();
    let h2: u64 = rpc.call("getblockcount", json!([])).await.unwrap();
    assert!(h2 >= height);
    node.stop(Duration::from_secs(60)).await;
    let _ = std::fs::remove_dir_all(&datadir);
}

/// Records where the node asks the proxy to connect, and refuses (no real Tor here).
struct RecordingProxy(Arc<Mutex<Vec<(String, u16)>>>);

impl Connector for RecordingProxy {
    type Stream = tokio::net::TcpStream;
    fn connect(&self, host: String, port: u16) -> BoxFuture<'_, std::io::Result<Self::Stream>> {
        let seen = self.0.clone();
        Box::pin(async move {
            seen.lock().unwrap().push((host, port));
            Err(std::io::Error::new(std::io::ErrorKind::ConnectionRefused, "test proxy"))
        })
    }
}

/// With Tor on, the wallet starts the node with -proxy=<the wallet's SOCKS port>. Every
/// network must then go through it, peer names must be resolved by the proxy (so .onion
/// and DNS stay inside Tor), and the wallet's privacy check must say so.
#[tokio::test(flavor = "multi_thread")]
async fn tor_proxy_carries_every_peer_connection() {
    let Some(bin) = binary() else {
        eprintln!("GBW_GLOBALBOOSTD not set; skipping");
        return;
    };
    let _one_at_a_time = regtest_lock().lock().await;
    let seen = Arc::new(Mutex::new(Vec::new()));
    let bridge = SocksBridge::start(RecordingProxy(seen.clone())).await.unwrap();
    let datadir = std::env::temp_dir().join(format!("bsty-node-tor-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&datadir);
    let cfg = NodeConfig {
        binary: bin,
        datadir: datadir.clone(),
        network: Network::Regtest,
        prune_mib: 0,
        proxy: Some(bridge.addr.to_string()),
        reindex: false,
    };
    let node = ManagedNode::new();
    node.start(cfg.clone()).await.expect("start");
    node.wait_ready(Duration::from_secs(90)).await.expect("ready");
    let rpc = cfg.rpc_client().unwrap();

    let info: bsty_rpc::types::NetworkInfo = rpc.call("getnetworkinfo", json!([])).await.unwrap();
    for n in info.networks.iter().filter(|n| n.name == "ipv4" || n.name == "ipv6" || n.name == "onion") {
        assert_eq!(n.proxy, bridge.addr.to_string(), "{} is not proxied", n.name);
    }
    assert!(info.peers_only_via_proxy(), "the privacy check must see a Tor-only node");

    // A peer by name goes to the proxy unresolved.
    let _: Value = rpc.call("addnode", json!(["peer.example:18444", "onetry"])).await.unwrap();
    let mut asked = false;
    for _ in 0..80 {
        if seen.lock().unwrap().iter().any(|(h, p)| h == "peer.example" && *p == 18444) {
            asked = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
    assert!(asked, "the node did not connect through the proxy: {:?}", seen.lock().unwrap());
    node.stop(Duration::from_secs(60)).await;
    assert_eq!(node.state(), NodeState::Stopped);
    let _ = std::fs::remove_dir_all(&datadir);
}
