//! Developer check of this system's web view (cargo feature `viewer-smoke`, never in
//! releases): starts the real app, opens one inscription of each kind in the Gallery like a
//! user would, resizes a picture and a video, prints what was seen and exits with 0 or 1.
//!
//! macOS, Windows and Linux each bring their own web view, and they differ in exactly the
//! things the sealed viewer depends on: custom addresses, sandboxed frames, content policies
//! and media. CI runs this on all three.
//!
//! No node, no miner and no internet: a stand-in in this process answers for the Ordinals
//! server and for GlobalBoost Core, and settings and data go to a temporary folder.
//!
//! ```sh
//! npm run build
//! cargo run -p globalboost-wallet --no-default-features --features custom-protocol,viewer-smoke
//! ```

use crate::settings::Backend;
use crate::state::{AppState, Paths};
use bsty_chain::Network;
use serde_json::{json, Value};
use std::io::{Read, Write};
use std::time::Duration;
use tauri::Manager;

const DRIVER: &str = include_str!("../resources/viewer-smoke/driver.js");
const LIMIT: Duration = Duration::from_secs(300);

fn id(n: usize) -> String {
    format!("{n:064x}i0")
}

/// Two seconds of a tone.
fn sound() -> Vec<u8> {
    const RATE: u32 = 8000;
    let samples: Vec<u8> = (0..RATE * 2).map(|i| if i / 10 % 2 == 0 { 118 } else { 138 }).collect();
    let mut wav = b"RIFF".to_vec();
    wav.extend((36 + samples.len() as u32).to_le_bytes());
    wav.extend(b"WAVEfmt \x10\0\0\0\x01\0\x01\0");
    wav.extend(RATE.to_le_bytes());
    wav.extend(RATE.to_le_bytes());
    wav.extend(b"\x01\0\x08\0data");
    wav.extend((samples.len() as u32).to_le_bytes());
    wav.extend(samples);
    wav
}

/// Content type, Ordpool's kind, and the bytes.
fn fixtures() -> Vec<(&'static str, &'static str, Vec<u8>)> {
    let page = include_str!("../resources/viewer-smoke/page.html")
        .replace("PICTURE", &id(1))
        .replace("CLIP", &id(2))
        .replace("SOUND", &id(3))
        .replace("MODULE", &id(4));
    vec![
        ("image/png", "image", include_bytes!("../resources/viewer-smoke/picture.png").to_vec()),
        ("video/mp4", "video", include_bytes!("../resources/viewer-smoke/clip.mp4").to_vec()),
        ("audio/wav", "audio", sound()),
        ("text/javascript", "text", b"export const hello = 'module loaded';".to_vec()),
        ("text/html", "html", page.into_bytes()),
        ("application/pdf", "pdf", include_bytes!("../resources/viewer-smoke/doc.pdf").to_vec()),
    ]
}

fn ordinals(path: &str) -> Option<(String, Vec<u8>)> {
    let list = fixtures();
    let card = |n: usize| {
        let (ct, kind, body) = &list[n - 1];
        json!({
            "id": id(n), "number": n, "contentType": ct, "kind": kind, "contentLength": body.len(), "genesisHeight": 100,
            "genesisTime": 1_798_000_000, "location": format!("{n:064x}:0:0"), "outputValue": 10_000, "address": null, "brc20": null
        })
    };
    let json = |v: Value| Some(("application/json".to_string(), v.to_string().into_bytes()));
    let path = path.split('?').next().unwrap_or(path);
    if path == "/api/v1/inscriptions" {
        let cards: Vec<Value> = (1..=list.len()).map(card).collect();
        return json(json!({"total": list.len(), "page": 0, "limit": 48, "inscriptions": cards}));
    }
    if path == "/r/blockheight" {
        return json(json!(856));
    }
    let n = (1..=list.len()).find(|n| path.contains(&id(*n)))?;
    if path == format!("/content/{}", id(n)) {
        return Some((list[n - 1].0.into(), list[n - 1].2.clone()));
    }
    None
}

/// Just enough of GlobalBoost Core for the app to show an open, empty wallet.
fn core(method: &str) -> Value {
    match method {
        "getblockchaininfo" => json!({"chain": "main", "blocks": 856, "headers": 856, "verificationprogress": 1.0}),
        "getnetworkinfo" => json!({"version": 250100, "subversion": "/smoke/", "connections": 1}),
        "getmininginfo" => {
            json!({"blocks": 856, "difficulty": 1.0, "networkhashps": 1.0, "pooledtx": 0, "chain": "main"})
        }
        "listwallets" => json!(["smoke"]),
        "getwalletinfo" => json!({"walletname": "smoke", "descriptors": true, "private_keys_enabled": true}),
        "getbalances" => json!({"mine": {"trusted": 1.0, "untrusted_pending": 0.0, "immature": 0.0}}),
        "estimatesmartfee" => json!({"feerate": 0.00002, "blocks": 6}),
        "listunspent" | "listlockunspent" | "listtransactions" => json!([]),
        _ => Value::Null,
    }
}

fn serve(mut stream: std::net::TcpStream) -> std::io::Result<()> {
    stream.set_read_timeout(Some(Duration::from_secs(5)))?;
    let (mut got, mut buf) = (Vec::new(), [0; 4096]);
    let head = loop {
        let n = stream.read(&mut buf)?;
        got.extend_from_slice(&buf[..n]);
        if let Some(at) = got.windows(4).position(|w| w == b"\r\n\r\n") {
            break at + 4;
        }
        if n == 0 {
            return Ok(());
        }
    };
    let text = String::from_utf8_lossy(&got[..head]).to_ascii_lowercase();
    let length: usize =
        text.lines().find_map(|l| l.strip_prefix("content-length:")).and_then(|v| v.trim().parse().ok()).unwrap_or(0);
    while got.len() < head + length {
        let n = stream.read(&mut buf)?;
        if n == 0 {
            break;
        }
        got.extend_from_slice(&buf[..n]);
    }
    let answer = if text.starts_with("post") {
        let call: Value = serde_json::from_slice(&got[head..]).unwrap_or_default();
        let result = core(call["method"].as_str().unwrap_or_default());
        Some((
            "application/json".to_string(),
            json!({"result": result, "error": null, "id": call["id"]}).to_string().into(),
        ))
    } else {
        ordinals(text.split_whitespace().nth(1).unwrap_or("/"))
    };
    let (status, (kind, body)) = match answer {
        Some(a) => ("200 OK", a),
        None => ("404 Not Found", ("application/json".into(), b"{}".to_vec())),
    };
    write!(
        stream,
        "HTTP/1.1 {status}\r\ncontent-type: {kind}\r\ncontent-length: {}\r\nconnection: close\r\n\r\n",
        body.len()
    )?;
    stream.write_all(&body)
}

/// A folder of its own, so a developer's real settings and wallets are never touched.
pub fn paths(real: Paths) -> Paths {
    let dir = std::env::temp_dir().join(format!("gbw-viewer-smoke-{}", std::process::id()));
    Paths {
        settings_file: dir.join("settings.json"),
        labels_dir: dir.join("labels"),
        tor_dir: dir.join("tor"),
        node_datadir: dir.join("node"),
        log_dir: dir.join("logs"),
        inscriptions_dir: dir.join("inscriptions"),
        ..real
    }
}

pub fn start(app: tauri::AppHandle) {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("a free port");
    let url = format!("http://{}", listener.local_addr().expect("address"));
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            std::thread::spawn(move || serve(stream));
        }
    });
    {
        let state = app.state::<AppState>();
        let mut s = state.settings.write().unwrap();
        s.first_run_done = true;
        s.ordinals.server_url = url.clone();
        s.node.backend = Backend::RemoteNode;
        s.node.network = Network::Mainnet;
        s.node.url = url;
        s.node.rpc_user = "smoke".into();
        s.node.rpc_password = "smoke".into();
        s.node.wallet = "smoke".into();
    }
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(3));
        let window = app.get_webview_window("main").expect("the wallet window");
        window.eval(DRIVER).expect("start the check");
        let began = std::time::Instant::now();
        let mut last = Value::Null;
        while began.elapsed() < LIMIT {
            std::thread::sleep(Duration::from_secs(1));
            let (tx, rx) = std::sync::mpsc::channel();
            let asked = window.eval_with_callback("JSON.stringify(window.__smoke || null)", move |v| {
                let _ = tx.send(v);
            });
            if asked.is_err() {
                continue;
            }
            // The answer is JSON holding a string of JSON.
            let Ok(text) = rx.recv_timeout(Duration::from_secs(10)) else { continue };
            let text = serde_json::from_str::<String>(&text).unwrap_or(text);
            last = serde_json::from_str(&text).unwrap_or(Value::Null);
            if last["done"] == true {
                break;
            }
        }
        let steps = last["steps"].as_object().cloned().unwrap_or_default();
        for (name, seen) in &steps {
            println!("{} {name}: {seen}", if seen["ok"] == true { "ok  " } else { "FAIL" });
        }
        let good = last["done"] == true && steps.values().all(|s| s["ok"] == true);
        println!("{}", if good { "The viewer works in this system's web view." } else { "The viewer check failed." });
        std::process::exit(if good { 0 } else { 1 });
    });
}
