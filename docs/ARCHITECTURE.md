# GlobalBoost Wallet: architecture

This document explains how the wallet is built and why. It is written for developers
joining the project and for reviewers checking its security.

## 1. Goals

1. A desktop wallet for GlobalBoost (BSTY) on Windows, macOS and Linux that people can
   trust with real money: keys stay under the user's control, every transaction is
   reviewed before signing, and nothing talks to the internet unless it must.
2. Sparrow-class features: coin control, labels, PSBT editing, multisig, hardware wallets,
   built-in Tor.
3. GlobalBoost-specific tools as first-class modules: Ordinals (Ordpool GlobalBoost),
   the BSTY Paper Wallet, GlobalBoost Private AI Studio and the yescrypt miner.
4. Comfortable for older users: dark by default, large type, high contrast, keyboard
   and screen-reader friendly.
5. Modules that can be maintained independently, under the MIT license.

## 2. Technology choices

| Layer | Choice | Why |
|---|---|---|
| Shell | **Tauri 2** | Small installers (10 to 20 MB instead of 150 MB+ for Electron), the operating system's own web view, and a Rust backend. Capability files decide which window may call which command, and the web page itself never gets Node.js or file system access. |
| Backend | **Rust** (workspace of small crates) | Memory safety for code that handles keys, amounts and network input; a native Tor client (Arti); easy cross-compilation; strong test tooling. |
| UI | **React 19 + TypeScript + Vite** | Large talent pool, fast iteration, good accessibility tooling (axe, Testing Library). No UI framework: a small set of accessible components keeps the look consistent and the bundle small. |
| Crypto in the UI | **@noble/curves, @noble/hashes, @noble/ciphers, @scure/base** | Audited, dependency-free, MIT. Used only by the offline paper wallet and for instant address validation. |
| Tor | **Arti** (`arti-client`), the Tor Project's Rust implementation | No separate tor binary to ship or update; started and stopped by the app. |
| Font | **Atkinson Hyperlegible** (SIL OFL) | Designed by the Braille Institute for low-vision readers; clearly different `I l 1` and `O 0`. Bundled, so no font is fetched online. |

**Why not Qt or JavaFX?** GlobalBoost Core's Qt GUI already exists; a second Qt app would
duplicate its build complexity without making accessibility or design iteration easier.
JavaFX (Sparrow's choice) adds a JVM runtime (~60 MB) and ships Tor as a separate binary.
Electron would work, but every window would carry a full Chromium and Node.js, and the
renderer/main split is easier to get wrong for a wallet.

## 3. The big picture

```
┌──────────────────────────── GlobalBoost Wallet (one process) ────────────────────────────┐
│                                                                                           │
│  Main window (web view, React)                Studio window (web view)                    │
│  ┌──────────────────────────────┐             ┌───────────────────────────┐               │
│  │ Wallet · Coins · Editor      │             │ GlobalBoost Studio        │               │
│  │ Multisig · Ordinals viewer   │             │ (bundled single file)     │               │
│  │ Paper wallet (offline crypto)│             │ CSP: loopback only        │               │
│  │ AI panel · Miner · Settings  │             │ capability: no commands   │               │
│  └──────────────┬───────────────┘             └─────────────┬─────────────┘               │
│      CSP: connect-src ipc: + ordcontent:                    │ fetch → localhost:11434 etc │
│                 │ IPC (Tauri commands, allow-list per window)                             │
│  ┌──────────────▼──────────────────────────────────────────────────────────────────────┐  │
│  │ src-tauri: commands, settings, labels (BIP-329), custom schemes ordcontent:// studio:// │
│  ├────────────┬────────────┬─────────────┬──────────────┬──────────────┬───────────────┤  │
│  │ bsty-chain │ bsty-rpc   │ bsty-tor    │ bsty-ordinals│ bsty-miner   │ bsty-ai       │  │
│  │ params,    │ JSON-RPC   │ Arti +      │ Ordpool API, │ bsty-miner   │ loopback-only │  │
│  │ addresses, │ client     │ SOCKS5      │ boost flow,  │ supervisor,  │ model relay   │  │
│  │ amounts    │            │ bridge      │ transfers    │ log parser   │ (SSE stream)  │  │
│  └────────────┴─────┬──────┴──────┬──────┴──────┬───────┴──────┬───────┴───────────────┘  │
└─────────────────────┼─────────────┼─────────────┼──────────────┼──────────────────────────┘
                      │             │ Tor         │              │ child process
         ┌────────────▼───┐   ┌─────▼──────┐ ┌────▼─────────┐ ┌──▼──────────┐ ┌────────────┐
         │ GlobalBoost    │   │ Tor network│ │ Ordpool      │ │ bsty-miner  │ │ Ollama /   │
         │ Core 25.1+     │   │            │ │ GlobalBoost  │ │ → stratum   │ │ LM Studio /│
         │ (keys, wallet) │   └────────────┘ │ REST + WS    │ │   pool      │ │ llama.cpp  │
         └────────────────┘                  └──────────────┘ └─────────────┘ └────────────┘
```

### Trust boundaries

* **The web page is not trusted with the network.** Its Content-Security-Policy allows
  connections only to Tauri IPC and the `ordcontent:` scheme. Every outside request is
  made by Rust, which applies the Tor policy and input validation.
* **Inscription content is untrusted.** It is served by the `ordcontent://` scheme
  (only `/content/<id>` and ord's recursive `/r/...` paths, fetched from the chosen
  Ordpool server) with its own strict CSP and `nosniff`. HTML inscriptions run only in
  `<iframe sandbox="allow-scripts">` (an opaque origin with no access to the wallet);
  SVG is shown as `<img>`, so its scripts never run; text is rendered as text.
* **The Studio window is untrusted with the wallet.** It loads the bundled GlobalBoost
  Studio from `studio://`, whose CSP allows only `localhost` model servers, and its
  capability file grants no commands, so it cannot call wallet functions.
* **The video room window is untrusted with the wallet.** It loads the room client
  (a modified MiroTalk P2P, `vendor/mirotalk/`) from the app's own `gbroom://` scheme.
  Its Content-Security-Policy allows one outside host, the room server. Its capability
  file grants only the seven `room_bridge_*` commands: it can report what happens in
  the room, ask for an identity proof, and ask the main window to show a question. It
  is given no key, invitation token, address, amount or balance. See
  [VIDEO_ROOMS.md](VIDEO_ROOMS.md).
* **GlobalBoost Core holds the keys.** The app never writes private keys to disk. Standard
  wallets live encrypted in the node (`wallet.dat`, descriptor wallets); multisig and
  hardware wallets are watch-only there and sign on devices.

## 4. Crates

| Crate | Responsibility | Notes |
|---|---|---|
| `bsty-chain` | Chain parameters, Base58Check and bech32/bech32m addresses (`Y…`/`X…`, `y…`, `gb1q…`, `gb1p…`), WIF incl. GlobalBoost-Y 0.16/0.17 formats, exact decimal amounts, `globalboost:` URIs, xpub/SLIP-132 normalisation | No I/O. Vectors generated by `tools/gen_vectors.py`. |
| `bsty-rpc` | Async JSON-RPC client: cookie or user/password auth, `/wallet/<name>` routing, SOCKS proxy, typed replies (amounts → boosts), friendly error messages | Amounts are sent as 8-decimal strings so they are exact. |
| `bsty-tor` | SOCKS5 server (CONNECT, loopback only) in front of a pluggable connector; Arti connector behind the `embedded` feature; probe for external proxies | `socks5h` so DNS and `.onion` resolve inside Tor. |
| `bsty-ordinals` | Ordpool GlobalBoost client, content proxy allow-list, ord FIFO boost flow, inscription transfer planner, ord envelope codec, commit/reveal planner and Core-driven inscribe flow, private notes (`sealed`), scan of the wallet's own transactions | Transfers use explicit input/output order and are re-checked before signing. Inscribing keeps keys in Core (see `docs/INSCRIBING.md`). Uses rust-bitcoin only for transactions, PSBTs and Taproot; addresses stay in `bsty-chain`. |
| `bsty-miner` | Starts/stops `bsty-miner`, parses its status lines into stats | Solo mining uses the node's own `setgenerate` RPC. |
| `bsty-ai` | Loopback/LAN guard, model discovery on the usual ports, streaming chat (SSE), opt-in SearxNG search | Never uses a proxy for local traffic. |
| `bsty-rooms` | Video rooms: what a room does when Tor is on (`policy`), the room window's Content-Security-Policy, start-up script and file list, room server address rules and the no-recording probe, invitations (`invite`) and identity proofs (`proof`) | No keys and no encryption of its own: invitations are sealed by `bsty-ordinals::sealed`. The only I/O is the probe. HMAC-SHA256 and SHA-256 only. |
| `src-tauri` | Commands, settings, BIP-329 labels, custom schemes, window capabilities | Every command validates its input. |

## 5. GlobalBoost chain parameters

Taken from GlobalBoost-Y 25.x (`src/kernel/chainparams.cpp`, `src/chainparamsbase.cpp`).

| | Mainnet | Testnet | Signet | Regtest |
|---|---|---|---|---|
| P2PKH version | 77 (`Y`/`X`) | 65 | 111 | 111 |
| P2SH version | 139 (`y`) | 196 | 196 | 196 |
| WIF version | 128 (0xD0, 0xCD read for 0.16/0.17 keys) | 193 | 239 | 239 |
| bech32 HRP | `gb` | `tb` | `tb` | `gbrt` |
| P2P / RPC port | 8226 / 8225 | 18226 / 18225 | 38226 / 38225 | 18444 / 18443 |
| Data directory | `~/.globalboost`, `%APPDATA%\GlobalBoost`, `~/Library/Application Support/GlobalBoost` | `testnet3/` | `signet/` | `regtest/` |

Other facts used by the wallet: yescrypt proof of work, 10-minute blocks, 347 BSTY per
block below height 17,291 then 50 BSTY halving every 240,000 blocks, coinbase maturity 100,
SegWit from height 239,904, Taproot active on mainnet (deployment minimum activation height 443,000), URI scheme
`globalboost:`, unit `BSTY`. GlobalBoost Core 25.1 adds the built-in miner
(`setgenerate`, `getmininginfo.internalminer`).

## 6. Key flows

### Sending (single-sig)

1. **Send** screen validates addresses in the UI (`src/lib/bsty/address.ts`) as the user types.
2. `create_psbt` → `walletcreatefundedpsbt` with the user's outputs in order, optional
   coin control (`add_inputs=false` + chosen inputs), explicit fee rate, RBF on.
   Coins holding inscriptions are refused unless the user deliberately overrides.
3. `analyze` decodes the PSBT (`decodepsbt` + `analyzepsbt`), marks own/change outputs
   (`getaddressinfo`), traces every known inscription with the FIFO rule and produces
   warnings (inscription to fee, very high fee, dust, OP_RETURN, self-transfer).
4. **Transaction editor** shows inputs, outputs, fee and warnings. `sign_psbt` →
   `walletprocesspsbt` (asks for the wallet password on error -13).
5. `broadcast_psbt` re-analyzes (refuses if an inscription would be lost), finalizes,
   runs `testmempoolaccept`, then `sendrawtransaction`, and stores the label.

### Multisig

`multisig_preview` builds `wsh(sortedmulti(M, [fp/48h/0h/0h/2h]xpub/0/*, …))` (also
`sh(wsh(…))` and Taproot `tr(NUMS, sortedmulti_a(…))`), gets checksums from the node,
derives the first five addresses and produces a set-up file in the common format used by
Coldcard, Passport, Keystone and Sparrow. `create_multisig_wallet` creates a blank
watch-only descriptor wallet and imports receive and change descriptors. Spending goes
through the same editor: save/QR/combine PSBTs until the threshold is met.

### Hardware wallets

* **USB**: GlobalBoost Core's external signer (`-signer=<hwi>`), wallet created with
  `external_signer=true`; `walletprocesspsbt` asks the device to sign.
* **SD card**: binary `.psbt` files (save/open).
* **QR**: animated BBQr (`B$2P…`) parts with pause and step controls.

Signatures are the same as Bitcoin's (no fork id), so devices sign in Bitcoin mode. The
device shows `bc1…` where the wallet shows `gb1…`: the witness program characters match
and only the prefix and 6-character checksum differ. The Help guide teaches users to
compare the middle part. A native GlobalBoost app for devices is the long-term fix.

### Tor

Modes: Off, Built-in (Arti + SOCKS bridge on a random loopback port), External (existing
SOCKS port, probed first). While Tor is on but not ready, `AppState::proxy()` returns an
error, so no request falls back to a direct connection. Loopback destinations (a local
node, local AI servers) are never proxied. The bundled node is started with `-proxy` and
`-listen=0` when Tor is on (`crates/bsty-node/tests/managed.rs` checks that a peer by name
reaches the proxy unresolved and that `getnetworkinfo` shows every network proxied).

Broadcast privacy (`commands/privacy.rs`): the node relays privately when every clearnet
network it can reach goes through a proxy. *Only broadcast over Tor* (global, per
transaction, or for inscriptions) refuses a broadcast otherwise.

### PayJoin (BIP78 sender)

```
Send (pj= in link) -> create_psbt registers {endpoint, payee} by txid (memory only)
Editor -> sign (Core) -> payjoin_send:
  finalizepsbt(extract=false) -> original PSBT
  POST original to endpoint (?v=1&disableoutputsubstitution=true&minfeerate&
       additionalfeeoutputindex&maxadditionalfeecontribution), via Tor when on
  check_proposal: BIP78 sender checklist (inputs, sequences, types, outputs, fees)
  walletprocesspsbt (Core signs only the payer's inputs; receiver inputs arrive final)
  finalizepsbt -> same skeleton as the checked proposal, fee rate >= minfeerate
  testmempoolaccept -> sendrawtransaction
  any failure -> broadcast the original (unless the fallback is off)
```

### Ordinals

`ord_wallet_inscriptions` asks Ordpool which inscriptions sit on the wallet's addresses,
keeps those whose boost point is a current wallet UTXO, and (when protection is on) freezes
those outputs with persistent `lockunspent`. Sending an inscription uses
`bsty_ordinals::transfer::plan` (inscription first; padding output if the inscribed boost
is not at offset 0; funding from uninscribed confirmed coins; change last), `createpsbt`
with that exact order, `walletprocesspsbt(sign=false)` to add UTXO data, and a second
boost-flow check on the decoded PSBT before the editor opens.

Inscribing (`bsty_ordinals::flow`, `commands/inscribe.rs`, details in
[INSCRIBING.md](INSCRIBING.md)):

```
UI (Inscribe tab)
  │ ord_inscribe_prepare ── seal private notes ── refresh inscribed coins ── Batch::prepare
  │                         (session key + leaf per item, wallet key as internal key)
  │                         Core: walletcreatefundedpsbt (commit) ── reveal previews
  │ review: PsbtDetails(commit) + PsbtDetails(reveal…), what becomes public, Tor status
  │ ord_inscribe_sign ───── Core: walletprocesspsbt(commit) ── rebuild reveals on final txid
  │                         session keys sign input 0 (then wiped) ── Core signs parent/carrier
  │                         record written (no keys)
  │ ord_inscribe_broadcast ─ Tor-only check ── testmempoolaccept(package) ── sendrawtransaction…
  ▼                         freeze new inscriptions; or schedule (tokio task, jitter)
```

`ord_wallet_inscriptions` also scans the transactions that created the wallet's coins
(`gettransaction`, no `-txindex`) and the local records, so inscriptions the wallet made or
received at creation are found and frozen without the Ordinals server.

### Paper wallet (offline)

Pure TypeScript, no backend calls: keys from `crypto.getRandomValues`, legacy P2PKH
addresses, current WIF plus reading of 0.16/0.17 WIF, BIP38 (non-EC-multiply, scrypt
16384/8/8), bulk CSV, brain wallet (with strength meter and warnings), split-key vanity
combination, Shamir split over GF(256) (`bstyss1-…` shares with checksums), and print
layout. Private keys are hidden on screen until the user chooses to show them.

The user's own art on printed wallets goes through `src/lib/image.ts`, a port of the BSTY Paper
Wallet's resizer: a canvas in the web view, longest side 1800 pixels, JPEG or (with transparency,
or when tiny) PNG. Inscribe uses the same helper with a byte limit. Pictures come from a file or
the clipboard, never from a web address, so the content security policy needs no exception. Files
dropped on the window do not reach the page: Tauri handles them (`dragDropEnabled`).

### Private AI Studio

The panel streams chat through `bsty-ai` (Tauri events `ai-delta`) and can compare two
models blind. "Open full Studio" opens the bundled GlobalBoost Studio build in its own
window (see trust boundaries). Web search is a separate opt-in that goes through Tor
when Tor is on.

### Mining

Solo: `setgenerate true <threads> <address>` on GlobalBoost Core 25.1+, status from
`getmininginfo.internalminer`, expected time to a block = 600 s × network hashrate ÷ own
hashrate. Pool: the bundled `bsty-miner` with `-a yescrypt -o … -u … -p … -t …
--no-console` plus the tuning flags (`--prefer-smt`, `--no-affinity`, `--cpu-list`,
`--no-hugepages`; none by default), supervised, its output parsed for hashrate, shares,
efficiency, block candidates, the CPU line, scratchpad memory against L3 and the huge page
summary with its fix, and stopped when the main window closes.

Tuning (`crates/bsty-miner/src/sweep.rs`): `BenchSweep` runs `bsty-miner --bench-sweep
--bench-time N`, streams its steps as `miner-sweep` events and parses the final report
(threads, CPU list, pinning and huge page gains, launch command). It refuses to run while
either miner runs, and mining refuses to start while it runs. `hugepage_setup` runs
`--setup-hugepages -t N` on request. bsty-miner itself comes from GlobalBoost/bsty-miner
at the commit in `src-tauri/binaries/MINER_REF`; GlobalBoost Core's in-tree copy is not
used.

### Video rooms

*Meet on Boostr* opens a room in a second window of the app. `rooms_open` asks the room
server whether it is the no-recording build (`GET /gb/info`), decides how the room
connects from the Tor setting (`bsty_rooms::policy`), and creates the room window with a
start-up script that removes `MediaRecorder` and hands over the launch context. The room
client is compiled into the app and served by the `gbroom://` scheme. Audio, video, chat
and files then travel by WebRTC between the participants; the room server only
introduces them and keeps the lobby and the room password.

Invitations are JSON objects sealed as private notes for the invited wallet's `gbmsg1`
key, delivered as text or through the normal inscribe flow. Each carries a random token.
In the room, a wallet proves it holds the invitation with an HMAC over the room name and
the fingerprint of the WebRTC certificate of that visit; the other wallet checks the
proof and the room page checks that the connection uses that certificate. Tips and
payments to join use a fresh receive address carried inside the invitation and the
normal Send screen. Everything, including what remains central and how to self-host it,
is in [VIDEO_ROOMS.md](VIDEO_ROOMS.md).

Where a room cannot open inside the wallet (a web view without WebRTC, Tor on without a
proxy for the window, a room server that is not the no-recording build), the room is
offered in the system browser as before (`open_boostr_room`), never opened there
silently.

## 7. Data stored by the app

| What | Where | Sensitive? |
|---|---|---|
| Settings (including an RPC password if one is used) | app config dir `settings.json`, mode 600 on Unix | Medium. Prefer cookie auth. |
| Labels (BIP-329 JSONL) per network and wallet | app data dir `labels/` | Private metadata. Encrypt the disk; label encryption is on the roadmap. |
| Tor state and cache | app data dir `tor/` | Low |
| Log | app data dir `logs/wallet.log` | No secrets are logged. |
| Inscription records | app data dir `inscriptions/<network>-<wallet>.json` | Signed commit/reveal transactions and recovery data; no keys. Owner-only on Unix. |
| Bundled node data | app data dir `node/` | Contains `wallet.dat` (encrypted by Core) |
| Video rooms | Nothing on disk except the settings (room server, name to show, camera and microphone defaults). The room window is private and keeps no history. | Rooms, passwords, invitations and their tokens live in memory and end with the room or the app. |

## 8. Electrum servers and public back ends

No Electrum server is known to run for BSTY today, and ElectrumX would need GlobalBoost
coin parameters plus a yescrypt header hash to serve it. The connection layer is designed
so an Electrum back end can be added as another `Backend` variant (with a client-side
keystore, see the implementation plan). Until then, the light-weight options are the
built-in pruned node or a remote node over Tor. Ordpool GlobalBoost's REST API is used
only for Ordinals, and the Settings screen explains what the server learns.
