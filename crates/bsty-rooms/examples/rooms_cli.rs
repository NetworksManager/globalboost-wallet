//! Developer tool: prints what the room window is given, so the browser tests in
//! `tools/rooms-e2e` exercise the same policy, start-up script and file list as the app.
//!
//!   rooms_cli csp <server>
//!   rooms_cli init <server> <room> <name> <host:0|1> <password|-> <all|relay> <dark|light> [tips]
//!   rooms_cli page-url <room> <name>
//!   rooms_cli bundle <path to vendor/mirotalk/public>
//!   rooms_cli page <path to vendor/mirotalk/public/views/client.html>
//!   rooms_cli invite <server> <room> <password|-> <host key> <host name>   (prints the invitation and its public name)
//!   rooms_cli prove <guest|host> <token> <room> <fingerprint>
//!   rooms_cli verify <guest|host> <token> <room> <fingerprint> <proof>     (prints ok or no)

use bsty_rooms::proof::{self, Role};
use bsty_rooms::{assets, csp, invite, launch, IcePolicy, Invite, RoomServer};
use std::path::Path;

fn walk(dir: &Path, base: &Path, out: &mut Vec<String>) {
    let mut entries: Vec<_> = std::fs::read_dir(dir).expect("readable folder").flatten().collect();
    entries.sort_by_key(|e| e.file_name());
    for entry in entries {
        let path = entry.path();
        if path.is_dir() {
            walk(&path, base, out);
        } else {
            let rel = path.strip_prefix(base).unwrap().to_string_lossy().replace('\\', "/");
            if assets::is_bundled(&rel) {
                out.push(rel);
            }
        }
    }
}

fn role(name: &str) -> Role {
    match name {
        "guest" => Role::Guest,
        "host" => Role::Host,
        other => panic!("unknown role {other}"),
    }
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let arg = |i: usize| args.get(i).map(String::as_str).unwrap_or_else(|| panic!("missing argument {i}"));
    match arg(0) {
        "csp" => println!("{}", csp::room_csp(&RoomServer::parse(arg(1)).expect("server"))),
        "permissions" => println!("{}", csp::PERMISSIONS_POLICY),
        "init" => {
            let server = RoomServer::parse(arg(1)).expect("server");
            let password = Some(arg(5).to_string()).filter(|p| p != "-");
            let policy = if arg(6) == "relay" { IcePolicy::Relay } else { IcePolicy::All };
            let mut context = launch::context(&server, arg(2), arg(3), arg(4) == "1", password, policy, arg(7));
            context.tips = args.get(8).map(String::as_str) == Some("tips");
            println!("{}", launch::init_script(&context));
        }
        "page-url" => println!("{}", launch::page_url(false, arg(1), arg(2), true, true).expect("clean room name")),
        "page" => print!("{}", assets::room_page_html(&std::fs::read_to_string(arg(1)).expect("room page"))),
        "bundle" => {
            let base = Path::new(arg(1));
            let mut out = Vec::new();
            walk(base, base, &mut out);
            for rel in out {
                println!("{rel}");
            }
        }
        "invite" => {
            let server = RoomServer::parse(arg(1)).expect("server");
            let password = Some(arg(3)).filter(|p| *p != "-");
            let details = invite::Details {
                server: &server,
                room: arg(2),
                password,
                host_key: arg(4),
                host_name: arg(5),
                note: "",
                pay: None,
            };
            let invite = Invite::new(details, 1_766_000_000, 0).expect("a valid invitation");
            println!("{}", serde_json::json!({ "id": invite.id(), "token": invite.token, "room": invite.room }));
        }
        "prove" => println!("{}", proof::prove(role(arg(1)), arg(2), arg(3), arg(4)).expect("a proof")),
        "verify" => {
            println!("{}", if proof::verify(role(arg(1)), arg(2), arg(3), arg(4), arg(5)) { "ok" } else { "no" })
        }
        other => panic!("unknown command {other}"),
    }
}
