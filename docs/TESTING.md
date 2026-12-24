# Testing

## What runs today

| Suite | Command | Count | Covers |
|---|---|---|---|
| Rust unit tests | `cargo test --workspace` | 186 | Chain parameters and block rewards matching Core (347 BSTY, then 50 halving), addresses (all types, typos, wrong network, Bitcoin rejected), WIF incl. 0.16/0.17, amounts, URIs, xpub/SLIP-132, RPC client against a local HTTP server (cookie auth, wallet routing, error mapping, coin-control request body), miner log parser and supervisor (fake miner process), SOCKS5 bridge, Ordpool types and content allow-list (including ord's `/r/sat/` endpoint and Ordpool's `sat` field shown as boost), boost flow, inscription transfer planner, AI endpoint guard and SSE streaming, settings, BIP-329 labels, multisig descriptors and set-up file, PSBT text forms, Boostr room links (shared vectors; nothing but a clean name can change the link), built-in node arguments (prune, Tor proxy, rebuild, own RPC port per network) and friendly messages for a node that exits, miner earnings estimate and solo miner states; inscribing: ord envelope bytes and round trips (all tags, 520-byte chunks, ord-globalboost's duplicate/pushnum/even-tag flags), inscription id wire form, reveal signature and control block, parent layout and boost-flow checks, recovery PSBT fields, private notes (recipients, passphrase, tampering, padding, `gbmsg1` keys), genesis scan, inscription records (owner-only file, merge), proxy-only peer check, a saved "sats" unit kept as boosts; video rooms (the next rows say what); miner tuning: bsty-miner's CPU, scratchpad/L3 and huge page lines with their fix, pool placement/CPU list/huge page flags (older settings load unchanged), bench sweep steps and report (pinned, unpinned, quoted pool options, Windows quoting), huge page setup output; privacy: Tor-only verdicts, PayJoin endpoint rules (https or .onion, .onion needs Tor), sender parameters, BIP78's sender checklist on an honest proposal and 13 dishonest ones (taking too much from change, lowering or moving the payment, dropping an output or input, unsigned receiver input, kept signatures, lock time, input type, sequence, lower fee, a coin twice, contribution without inputs), `pj=`/`pjos=` in payment links, silent payment addresses recognized |
| Regtest integration | `GBW_REGTEST_DATADIR=… cargo test -p bsty-rpc --test regtest -- --nocapture` | 1 (long) | Real GlobalBoost Core: descriptor wallet with password, every address type parsed and matched to the node's scriptPubKey, yescrypt mining to maturity, coin-controlled PSBT, decode/analyze, locked-wallet error -13, sign, finalize, testmempoolaccept, broadcast, freeze with lockunspent, built-in miner RPC, watch-only 2-of-3 multisig import |
| Inscribing on regtest | `GBW_REGTEST_DATADIR=… cargo test -p bsty-ordinals --test regtest -- --nocapture` | 1 (long) | `bsty_ordinals::flow` against real GlobalBoost Core: text inscription (locked wallet asks for the password), image with CBOR metadata and metaprotocol to another wallet, inscribed coins never fund a commit, a frozen parent with two chained children (one a delegate) and the parent returned at the same offset, an unrevealed commit swept back by key path signed by Core alone, a private note only its key opens, the wallet's messaging key derived twice the same way, a reinscription; every reveal read back from the mined block |
| Inscribe commands on regtest | `GBW_REGTEST_DATADIR=… cargo test -p globalboost-wallet --no-default-features inscribe_regtest -- --nocapture` | 1 (long) | The app's commands through Tauri's mock runtime with a real `AppState` and the Ordinals server unreachable: prepare and review, sign after unlocking, Tor-only refusal, schedule and cancel, broadcast, inscriptions found and frozen by the wallet's own scan, content served locally, a private note opened with the wallet key, children of a frozen parent, recovery through `sign_psbt`/`broadcast_psbt`, discard rules, export and import |
| Marketplace sale on regtest | `GBW_REGTEST_DATADIR=… cargo test -p globalboost-wallet --no-default-features market_regtest -- --nocapture` | 1 (long) | Inscribe, review and sign a sell offer through the app's commands (locked wallet asks for the password, a two-input offer and an unconfirmed outside payout are refused), complete it like the marketplace, review and sign the purchase as a second wallet, broadcast; the inscription reaches the buyer and the seller is paid. Altered purchases are refused: an extra payment, somebody else's change address, the inscription landing elsewhere, a lower price, a wrong amount, a frozen coin, the buyer's coins offered for sale, no inscription on the coin |
| Inscription viewer in the real app | `npm run build && cargo run -p globalboost-wallet --no-default-features --features custom-protocol,viewer-smoke` | 8 checks | Runs in this system's own web view (CI: Linux, Windows, macOS): an HTML page built from other inscriptions (pictures, video, sound, a script module, `/r/blockheight`) works while the wallet and the internet stay out of reach, PDF, image, video and audio open, a picture and a video are resized to fit. A stand-in answers for the node and the Ordinals server; settings go to a temporary folder |
| Ordpool compatibility | `node tools/ordinals/crosscheck_ordpool.mjs <ordpool-parser> <decoded tx JSON…>` | manual | Ordpool's own parser (`ordpool-parser` 2.0.3) reads the regtest reveals exactly as intended: text, PNG with CBOR metadata and metaprotocol, parent and delegate ids, private note content type, reinscription |
| PayJoin on regtest | `GBW_REGTEST_DATADIR=… cargo test -p globalboost-wallet --no-default-features payjoin_on_regtest -- --nocapture` | 1 (long) | The app's create/sign/PayJoin commands against a BIP78 receiver that keeps its coins in a second Core wallet: the receiver's coin joins, the payer pays exactly the amount plus fee (at most one input's fee more), the receiver nets the payment; a greedy receiver is rejected and the original is broadcast; with the fallback off nothing is sent; an http endpoint prepares the payment without PayJoin |
| Built-in node | `GBW_GLOBALBOOSTD=/path/to/globalboostd cargo test -p bsty-node --test managed -- --nocapture` | 2 (long) | The real node the app bundles, on regtest: start, wait until ready, a second manager adopts the running node, a password-locked wallet mines with the built-in miner (`setgenerate`), clean stop, a node stopped behind the wallet's back is reported with a friendly message, restart; with Tor on (`-proxy` to a recording SOCKS5 server), every network reports the proxy, the privacy check sees a Tor-only node and a peer by name reaches the proxy unresolved |
| Miner with the real bsty-miner | `GBW_BSTY_MINER=/path/to/bsty-miner cargo test -p bsty-miner live_ -- --nocapture` | 3 | The miner the installers bundle (bsty-miner at `MINER_REF`): a full bench sweep with progress events, startup lines and a recommendation within this machine's CPUs; cancelling a sweep; huge page advice without changing the system (skipped as root) |
| Node and miner binaries | `tools/sidecars/smoke-test.sh <folder> <target>` | per platform | The exact `globalboostd` and `bsty-miner` that go into the installers: both start, the miner's known-answer self-test passes for the processor's code path, it has the tuning options, a short bench sweep prints a recommendation and a launch command (topology, pinning and huge page code on each OS, Windows included), and the node mines regtest blocks with its built-in miner. Native miner builds also run bsty-miner's own `make check` |
| TypeScript unit and component tests | `npm test` | 139 | Address codec vs. the Rust vectors and BIP-86, key derivation (key 1 → `YAhiNWqo…`), WIF formats, brain wallet, vanity combination, **published BIP38 vectors**, Shamir split/rebuild and typo detection, BBQr, amount parsing, tooltips with `aria-describedby`, tab keyboard handling, grouped addresses, theme toggle, text scaling, dialog initial focus, Boostr room names (shared vectors with Rust, random private rooms) and the Boostr flows in the full app: the Receive, Send and History buttons open `boostr.globalboost.ai/join/<address>`, free-form names, the explanation shown before anything opens, locked wallet, "open straight away", turned off in Settings, and the built-in node and miner: Node and Miner in the menu and on Overview, node details, stopping and starting with a "Starting node" pill and automatic reconnect, disk space choice, the first-launch welcome, solo mining to a wallet address with earnings and log while the wallet stays locked, "Another address" validation, pool mining with an address from the wallet; the Inscribe flow in the full app: prepare, what becomes public, the commit and reveal reviews, sign after unlocking, broadcast, Created by me, field validation before anything is sent, private notes asking to unlock for the messaging key, Tor-only refusal, opening a private note with a passphrase, the messaging key, and new inscriptions (or one going to fees) in the transaction review; the Overview's frozen-coins note with the real frozen value; video rooms in the full app (35 tests): a private room opens in the wallet as host with what that means, the open room panel, joining never makes a guest a host, the browser is never chosen silently, a system without WebRTC, Settings and the server check; invitations: sealing for one messaging key after unlocking, the hand-off to Inscribe as a private note that sends nothing, opening pasted invitations and ones found in private notes, another wallet's invitation, another room server, an ended invitation, the browser fallback with the password to type; payments: asking for one and seeing what arrived, Send filled in from an invitation, tips, the tip question raised by the room window, and a chat message kept as a private note; Miner > Performance tuning: a bench sweep with its steps and recommendation, *Use these settings* (threads and CPU list saved), pool mining starting with them, a sweep refused while mining, the L3 advice, huge page setup steps, placement saved; sending privately: a payment link with PayJoin shows the offer and goes out with PayJoin, a link without it goes out normally, "Only broadcast over Tor" disables the broadcast while the node connects directly |
| Accessibility audit | `python3 tools/e2e/a11y_audit.py` | 64 page checks | axe-core WCAG 2.0/2.1/2.2 A+AA on all 16 screens, Miner in pool mode, the Boostr dialog, video rooms (an opened invitation that asks for a payment, the open room with its invitation form, the tip question and the keep-a-message question), the first-launch welcome, and Ordinals > Inscribe (composer with private-note options, review, signed review, broadcast-later dialog, Created by me, a private note) in dark and light mode (mock backend); also fails on uncaught script errors, Miner > Performance tuning after a bench sweep with the huge page steps, Settings > Privacy and Tor, the send dialog for a PayJoin payment |
| Screenshot tour | `python3 tools/e2e/screenshots.py '<targets>'` | n/a | Visual review in dark, light, maximum contrast and 150% text |
| Video rooms: Rust | `cargo test -p bsty-rooms` and `cargo test -p globalboost-wallet --no-default-features rooms` | 41 and 17 | What a room does with Tor on for each kind of web view (never a direct connection, relays only by default, a `.onion` server needs Tor), room server address rules, the room window's Content-Security-Policy and permissions, the start-up script (removes `MediaRecorder`, escapes the launch context), the Windows web view's command line (the proxy is always in it), which files are embedded, the room window's capability file (the seven bridge commands and nothing else), the no-recording probe, invitation rules (every field bounded, a payment address only in the shape of one), identity proofs against values computed independently, sessions of a host and a guest verifying each other (one certificate per visit, another room, another invitation, a copied claim), invitations sealed and opened with real private notes (only the invited wallet and the host, other notes are not invitations), payments counted per invitation address, and room requests (no address or amount from the room, cleaned text) |
| Video rooms: the room software | `cd vendor/mirotalk && npm ci && cp -n app/src/config.template.js app/src/config.js && npm test` | 1,122 | Upstream MiroTalk P2P's suite, plus: no recording or capture code, control, shortcut, voice command or endpoint (`test-gbNoRecording.js`); no remote script, style, font or image and no analytics (`test-gbNoThirdParty.js`); the wallet bridge in the page: only the room server is contacted, Tor relay filtering, leaving closes the window, the seven commands it may name (`test-gbBridge.js`); identity claims: fixed shape on the server, relayed only inside a room with the real sender, and in the page verified only for the connection's own certificate, a copied claim closed, the lobby line as text (`test-gbIdentity.js`); the relay list: several TURN addresses, logins that expire in the form coturn checks, the secret never sent or logged (`test-gbIce.js`) |
| Video rooms: browser, real WebRTC | `cargo build -p bsty-rooms --example rooms_cli`, then `cd tools/rooms-e2e && npm ci && CHROME=/path/to/chrome npm test` | 19 steps | A real room server and the embedded room client with the app's own policy and start-up script, in Chrome pages with a test camera: host becomes presenter, the room is locked with the wallet's password and has its lobby, a stranger without the password is kept out, a guest waits in the lobby and is admitted, media flows directly both ways, no recording interface or control, only the room server and the app are contacted, the policy blocks other hosts and `eval`, chat, relay-only filtering with Tor on, leaving closes the window; identity: the lobby says whose invitation it is, both wallets verify each other, the claim names the certificate the connection uses, the tip and keep buttons ask with no address or amount, a copied claim is closed by the host. The wallet's commands are stood in for by the script; proofs are made by the wallet's own Rust code. Tauri's window and the WebKit web views are not exercised. With `ROOM_SERVER=<address>` the same tests run against a server that is already running, and when it offers a TCP relay one more test makes a relay-only call. |
| Room server deployment: the parts | `deploy/room-server/test/local.sh` (needs caddy, coturn, docker for parsing, Chrome; `GB_TEST_NODE` picks the node binary) | all checks, 20 browser tests | Every configuration file as `install.sh` writes it; the room server put together as its Dockerfile does and started with the compose file's environment; the override changes only what it should in the explorer's `web` service; coturn accepts the real configuration and refuses loopback peers; Caddy loads the explorer's own site and the room server's site side by side, and the explorer's site still serves its pages; no access log and no secret in any log; `check.sh` (relayed packets over TCP and UDP with a login made the room server's way, a made-up login refused, WebSocket through the web server); the browser tests through that web server, including a call that may only use the TCP relay. Not covered: the Docker image build, systemd, a real certificate, firewalls. |
| Room server deployment: the script's decisions | `deploy/room-server/test/install-flow.sh` | 71 | The real `install.sh` and `uninstall.sh` with stand-ins for Docker, systemd, apt and the network: order of the steps, secrets made once and never printed, files for root only; and that nothing is changed when DNS is wrong, when the explorer has its own override file, when its web server is down, when the room server does not come up or is not the no-recording build; that an invalid web server configuration never reaches the explorer; that the change is undone when the explorer stops answering; that settings are read as data, never run. |

The suites that need no node run automatically on each pull request in GitHub Actions
(`.github/workflows/ci.yml`; the video room job was added with the rooms and has not run
on GitHub yet), together with `cargo fmt --check`, Clippy with warnings as errors on
Linux, Windows and macOS, and a build with the minimum Rust version.

**Nothing compiles or runs the node or the miner on GitHub's servers.** The regtest job
(it builds GlobalBoost Core 25.1.0 and its miner, mines test-chain blocks and runs the
miner's self-test), the node and miner binaries workflow (`.github/workflows/sidecars.yml`),
the installers in `release.yml`, and the `bsty-miner` crate's tests are all skipped unless
the repository variable `RUN_NODE_AND_MINER_ON_GITHUB_SERVERS` is `true`. Leave it unset,
as on Bitbucket's cloud runners, and run those on your own computer or runner with the
commands in this document. See [RELEASING.md](RELEASING.md).

The copies on GitLab and Bitbucket follow the same rule on their own runners. Their
pipelines (`.gitlab-ci.yml`, `bitbucket-pipelines.yml`) build installers with the ready-made
node and miner and can run the TypeScript, accessibility and Rust checks, but they never
compile or start the node or the miner, and they leave out the `bsty-miner` crate's tests.
See [MIRRORS.md](MIRRORS.md).

Start the regtest node for the integration test:

```sh
globalboostd -regtest -datadir=/tmp/gb-regtest -fallbackfee=0.0001 -txindex=1 -daemon
GBW_REGTEST_DATADIR=/tmp/gb-regtest cargo test -p bsty-rpc --test regtest -- --nocapture
GBW_REGTEST_DATADIR=/tmp/gb-regtest cargo test -p bsty-ordinals --test regtest -- --nocapture
GBW_REGTEST_DATADIR=/tmp/gb-regtest cargo test -p globalboost-wallet --no-default-features inscribe_regtest -- --nocapture
GBW_REGTEST_DATADIR=/tmp/gb-regtest cargo test -p globalboost-wallet --no-default-features market_regtest -- --nocapture
globalboost-cli -regtest -datadir=/tmp/gb-regtest stop
```

For the UI audits:

```sh
npm run build:mock
npx vite preview --port 4173 &
pip install playwright && python -m playwright install chromium
python3 tools/e2e/a11y_audit.py
```

## Verified against GlobalBoost Core 25.1.0

Miner tuning, Tor-only broadcast and PayJoin were verified the same way (December 2026):
GlobalBoost Core 25.1.0 built from GlobalBoost-Y `v25.1.0` (the latest stable release; the
`25.x` branch points at the same commit) and bsty-miner `2b00363`. Every regtest suite above,
the PayJoin test, both built-in node tests (including the Tor proxy) and the live miner tests
pass, and `tools/sidecars/smoke-test.sh` passes with both programs on Linux x64.

Inscribing was verified the same way (December 2026): GlobalBoost Core 25.1.0 built from
GlobalBoost-Y `v25.1.0`, regtest with `-txindex=1`. Both inscribing tests above pass. The
reveal transactions they produced were also decoded with `ordpool-parser`, the parser
Ordpool uses, which read every inscription as intended.

The regtest integration test above passes against GlobalBoost Core 25.1.0 built from
GlobalBoost-Y (`/GlobalBoostCore:25.1.0/`): 347 BSTY block rewards, every address type
matching the node's scriptPubKey, coin control, locked-wallet handling, broadcast,
freezing, the built-in miner RPC and a 2-of-3 watch-only multisig.

The desktop app itself (debug build, Linux, WebKitGTK) was also driven end to end
against that node: Overview showed the real balance and maturing rewards, Coins and
History listed the wallet's coins and transactions, and a payment was prepared on Send,
reviewed in the editor, signed after the unlock dialog asked for the password, confirmed
and broadcast; the node's mempool and the receiving wallet saw it. This run found and
fixed three bugs: the self-transfer amount in History, the `final_scriptSig` field name
when detecting signed inputs, and the dialog focusing its close button instead of the
password field.

The built-in node and miner were tested the same way in the desktop app on a fresh
install (no settings, no node data, no GlobalBoost Core installed): the first-launch
welcome preselected the built-in node, the app started `globalboostd` by itself with
pruning on, the Node screen showed it running with height, peers, disk use and version,
and solo mining from Miner to an address typed in by hand found blocks, with the
hashrate, blocks found, estimate and miner log updating. Closing the window stopped the
miner and the node cleanly (`Shutdown: done` in the node's log), and the next launch
started the node again with its data and connected without asking.

## Where test vectors come from

* **Addresses**: `tools/gen_vectors.py` is an independent pure-Python Base58Check and
  BIP-173/350 encoder. It first reproduces Bitcoin's published vectors
  (`1BgGZ9tc…`, `bc1qw508…`, `bc1p5cyx…`), then re-encodes the same scripts with
  GlobalBoost prefixes. Rust (`bs58` + `bech32` crates) and TypeScript (`@scure/base`)
  must both match it.
* **BIP38**: the two published BIP38 non-EC-multiply vectors (Bitcoin addresses) prove the
  implementation; GlobalBoost-address round trips prove the address-hash salt is built from
  the `Y…` address.
* **Miner output**: lines copied verbatim from the bsty-miner README.
* **Multisig xpubs**: BIP-32 test vector 1.

## Test outlines still to automate

### Backend integration (regtest)
1. **Tor**: start the built-in client against a local chutney network; assert no direct
   connection is attempted when Tor is on but not ready (`tor_not_ready`).
2. **Inscription transfer end to end with ord-globalboost**: run `ord-globalboost` in
   regtest next to the wallet's own inscribing test, assert it numbers the wallet's
   inscriptions as blessed, links children to the parent, then plan and broadcast a
   transfer and assert the new owner. Blocked today: ord-globalboost's lockfile pins a
   rust-globalboost commit that no longer exists on GitHub, so it cannot be built.
3. **Protection**: with protection on, `ord_wallet_inscriptions` locks the outputs; a normal
   `create_psbt` with automatic selection never includes them; coin control including them
   is refused.
4. **Multisig spend**: three regtest wallets hold the private descriptors; PSBT signed by two
   via `walletprocesspsbt`, combined, finalized and broadcast through the editor commands.
5. **Pool mining**: run a mock stratum server (as in bsty-miner's own end-to-end test) and
   assert `PoolSnapshot` shows accepted shares.
6. **Bundled node**: start/stop with pruning; cookie appears; clean shutdown via `stop`.
7. **Fee bump**: unconfirmed RBF send, `bump_fee`, sign, broadcast, original evicted.

### UI end to end (Tauri WebDriver)
1. First run: no node → Settings → connect → create wallet → backup prompt.
2. Send with coin control: select two coins, review shows exactly those inputs, broadcast.
3. Locked wallet: Sign opens the password dialog; wrong password shows the error inline.
4. Inscription safety: attempting to spend an inscribed coin from Coins shows the refusal.
5. Paper wallet print: printed page contains the address and key QR codes; the on-screen
   preview never shows the key.
6. Keyboard-only run of the Send flow; screen reader smoke test with NVDA (Windows) and
   VoiceOver (macOS).
7. Visual regression of the 14 screens in dark, light, maximum contrast and 200% text.

### Video rooms on real systems

Not automated, and not yet done by hand on Windows or macOS (see
[VIDEO_ROOMS.md](VIDEO_ROOMS.md), "Tested"):

1. **Windows and macOS:** start a private room in the wallet, allow camera and
   microphone, invite a second computer with a sealed invitation, see *Invited: …* and
   *Sent your invitation*, share the screen, send a tip request, leave.
2. **Tor with a relay:** a room server with a TURN relay over TCP (`deploy/room-server/`
   sets one up); with Tor on in the wallet, the call connects with relays only; a packet
   capture shows no traffic to the other participant and, on Windows, none outside the
   Tor proxy.
3. **Linux with a WebKitGTK that has WebRTC**, and Linux without: the wallet says why and
   offers the browser.
4. **Invitation on the chain:** send one through Inscribe on regtest, find it with *Look
   in my private notes* from the invited wallet, join.
5. **The room window's capability file:** from the room window, `invoke()` of every
   wallet command other than `room_bridge_*` is rejected.

### Security tests
1. Fuzz `decode`/`parse` paths: addresses, WIF, PSBT text normaliser, BIP-329 import,
   SOCKS5 handshake, SSE decoder, miner log parser (cargo-fuzz targets).
2. `ordcontent://` allow-list: path traversal, encoded slashes, non-GET, oversized bodies.
3. CSP regression: a test page in the main window attempting `fetch('https://…')` must fail.
4. Studio window: assert `invoke()` is rejected for every wallet command.
