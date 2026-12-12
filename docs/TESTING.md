# Testing

## What runs today

| Suite | Command | Count | Covers |
|---|---|---|---|
| Rust unit tests | `cargo test --workspace` | 128 | Chain parameters and block rewards matching Core (347 BSTY, then 50 halving), addresses (all types, typos, wrong network, Bitcoin rejected), WIF incl. 0.16/0.17, amounts, URIs, xpub/SLIP-132, RPC client against a local HTTP server (cookie auth, wallet routing, error mapping, coin-control request body), miner log parser and supervisor (fake miner process), SOCKS5 bridge, Ordpool types and content allow-list (including ord's `/r/sat/` endpoint and Ordpool's `sat` field shown as boost), boost flow, inscription transfer planner, AI endpoint guard and SSE streaming, settings, BIP-329 labels, multisig descriptors and set-up file, PSBT text forms, Boostr room links (shared vectors; nothing but a clean name can change the link), built-in node arguments (prune, Tor proxy, rebuild, own RPC port per network) and friendly messages for a node that exits, miner earnings estimate and solo miner states; inscribing: ord envelope bytes and round trips (all tags, 520-byte chunks, ord-globalboost's duplicate/pushnum/even-tag flags), inscription id wire form, reveal signature and control block, parent layout and boost-flow checks, recovery PSBT fields, private notes (recipients, passphrase, tampering, padding, `gbmsg1` keys), genesis scan, inscription records (owner-only file, merge), proxy-only peer check, a saved "sats" unit kept as boosts; miner tuning: bsty-miner's CPU, scratchpad/L3 and huge page lines with their fix, pool placement/CPU list/huge page flags (older settings load unchanged), bench sweep steps and report (pinned, unpinned, quoted pool options, Windows quoting), huge page setup output; privacy: Tor-only verdicts, PayJoin endpoint rules (https or .onion, .onion needs Tor), sender parameters, BIP78's sender checklist on an honest proposal and 13 dishonest ones (taking too much from change, lowering or moving the payment, dropping an output or input, unsigned receiver input, kept signatures, lock time, input type, sequence, lower fee, a coin twice, contribution without inputs), `pj=`/`pjos=` in payment links, silent payment addresses recognized |
| Regtest integration | `GBW_REGTEST_DATADIR=… cargo test -p bsty-rpc --test regtest -- --nocapture` | 1 (long) | Real GlobalBoost Core: descriptor wallet with password, every address type parsed and matched to the node's scriptPubKey, yescrypt mining to maturity, coin-controlled PSBT, decode/analyze, locked-wallet error -13, sign, finalize, testmempoolaccept, broadcast, freeze with lockunspent, built-in miner RPC, watch-only 2-of-3 multisig import |
| Inscribing on regtest | `GBW_REGTEST_DATADIR=… cargo test -p bsty-ordinals --test regtest -- --nocapture` | 1 (long) | `bsty_ordinals::flow` against real GlobalBoost Core: text inscription (locked wallet asks for the password), image with CBOR metadata and metaprotocol to another wallet, inscribed coins never fund a commit, a frozen parent with two chained children (one a delegate) and the parent returned at the same offset, an unrevealed commit swept back by key path signed by Core alone, a private note only its key opens, the wallet's messaging key derived twice the same way, a reinscription; every reveal read back from the mined block |
| Inscribe commands on regtest | `GBW_REGTEST_DATADIR=… cargo test -p globalboost-wallet --no-default-features inscribe_regtest -- --nocapture` | 1 (long) | The app's commands through Tauri's mock runtime with a real `AppState` and the Ordinals server unreachable: prepare and review, sign after unlocking, Tor-only refusal, schedule and cancel, broadcast, inscriptions found and frozen by the wallet's own scan, content served locally, a private note opened with the wallet key, children of a frozen parent, recovery through `sign_psbt`/`broadcast_psbt`, discard rules, export and import |
| Ordpool compatibility | `node tools/ordinals/crosscheck_ordpool.mjs <ordpool-parser> <decoded tx JSON…>` | manual | Ordpool's own parser (`ordpool-parser` 2.0.3) reads the regtest reveals exactly as intended: text, PNG with CBOR metadata and metaprotocol, parent and delegate ids, private note content type, reinscription |
| PayJoin on regtest | `GBW_REGTEST_DATADIR=… cargo test -p globalboost-wallet --no-default-features payjoin_on_regtest -- --nocapture` | 1 (long) | The app's create/sign/PayJoin commands against a BIP78 receiver that keeps its coins in a second Core wallet: the receiver's coin joins, the payer pays exactly the amount plus fee (at most one input's fee more), the receiver nets the payment; a greedy receiver is rejected and the original is broadcast; with the fallback off nothing is sent; an http endpoint prepares the payment without PayJoin |
| Built-in node | `GBW_GLOBALBOOSTD=/path/to/globalboostd cargo test -p bsty-node --test managed -- --nocapture` | 2 (long) | The real node the app bundles, on regtest: start, wait until ready, a second manager adopts the running node, a password-locked wallet mines with the built-in miner (`setgenerate`), clean stop, a node stopped behind the wallet's back is reported with a friendly message, restart; with Tor on (`-proxy` to a recording SOCKS5 server), every network reports the proxy, the privacy check sees a Tor-only node and a peer by name reaches the proxy unresolved |
| Miner with the real bsty-miner | `GBW_BSTY_MINER=/path/to/bsty-miner cargo test -p bsty-miner live_ -- --nocapture` | 3 | The miner the installers bundle (bsty-miner at `MINER_REF`): a full bench sweep with progress events, startup lines and a recommendation within this machine's CPUs; cancelling a sweep; huge page advice without changing the system (skipped as root) |
| Node and miner binaries | `tools/sidecars/smoke-test.sh <folder> <target>` | per platform | The exact `globalboostd` and `bsty-miner` that go into the installers: both start, the miner's known-answer self-test passes for the processor's code path, it has the tuning options, a short bench sweep prints a recommendation and a launch command (topology, pinning and huge page code on each OS, Windows included), and the node mines regtest blocks with its built-in miner. Native miner builds also run bsty-miner's own `make check` |
| TypeScript unit and component tests | `npm test` | 86 | Address codec vs. the Rust vectors and BIP-86, key derivation (key 1 → `YAhiNWqo…`), WIF formats, brain wallet, vanity combination, **published BIP38 vectors**, Shamir split/rebuild and typo detection, BBQr, amount parsing, tooltips with `aria-describedby`, tab keyboard handling, grouped addresses, theme toggle, text scaling, dialog initial focus, Boostr room names (shared vectors with Rust, random private rooms) and the Boostr flows in the full app: the Receive, Send and History buttons open `boostr.live/join/<address>`, free-form names, the explanation shown before anything opens, locked wallet, "open straight away", turned off in Settings, and the built-in node and miner: Node and Miner in the menu and on Overview, node details, stopping and starting with a "Starting node" pill and automatic reconnect, disk space choice, the first-launch welcome, solo mining to a wallet address with earnings and log while the wallet stays locked, "Another address" validation, pool mining with an address from the wallet; the Inscribe flow in the full app: prepare, what becomes public, the commit and reveal reviews, sign after unlocking, broadcast, Created by me, field validation before anything is sent, private notes asking to unlock for the messaging key, Tor-only refusal, opening a private note with a passphrase, the messaging key, and new inscriptions (or one going to fees) in the transaction review; the Overview's frozen-coins note with the real frozen value; Miner > Performance tuning: a bench sweep with its steps and recommendation, *Use these settings* (threads and CPU list saved), pool mining starting with them, a sweep refused while mining, the L3 advice, huge page setup steps, placement saved; sending privately: a payment link with PayJoin shows the offer and goes out with PayJoin, a link without it goes out normally, "Only broadcast over Tor" disables the broadcast while the node connects directly |
| Accessibility audit | `python3 tools/e2e/a11y_audit.py` | 56 page checks | axe-core WCAG 2.0/2.1/2.2 A+AA on all 16 screens, Miner in pool mode, Miner > Performance tuning after a bench sweep with the huge page steps, Settings > Privacy and Tor, the send dialog for a PayJoin payment, the Boostr dialog, the first-launch welcome, and Ordinals > Inscribe (composer with private-note options, review, signed review, broadcast-later dialog, Created by me, a private note) in dark and light mode (mock backend); also fails on uncaught script errors |
| Screenshot tour | `python3 tools/e2e/screenshots.py '<targets>'` | n/a | Visual review in dark, light, maximum contrast and 150% text |

Every suite above except the screenshot tour runs automatically on each pull request in
GitHub Actions (`.github/workflows/ci.yml`), together with `cargo fmt --check`, Clippy with
warnings as errors on Linux, Windows and macOS, and a build with the minimum Rust version.
The regtest job builds GlobalBoost Core 25.1.0 from source once and caches it, then also
runs the built-in node test and the miner self-test. The node and miner binaries workflow
(`.github/workflows/sidecars.yml`) builds `globalboostd` and `bsty-miner` for Linux, Windows
and both kinds of Mac and runs the smoke test on each. See [RELEASING.md](RELEASING.md).

The same jobs can run on GitLab.com (`.gitlab-ci.yml`). The TypeScript, accessibility,
Rust (Linux), regtest and Windows miner cross build run on every push; the node builds,
Linux installers, minimum Rust version and the Windows runner jobs are manual, to save
compute minutes. GitLab has no Free-tier macOS runners. Core and bsty-miner come from
projects named `GlobalBoost-Y` and `bsty-miner` next to the wallet's project, through
`tools/ci/fetch-repo.sh`; if those are private, add the wallet project to their job token
allowlist (Settings > CI/CD > Job token permissions). With `MINER_ONLY=1` the smoke test
checks only the miner.

Start the regtest node for the integration test:

```sh
globalboostd -regtest -datadir=/tmp/gb-regtest -fallbackfee=0.0001 -txindex=1 -daemon
GBW_REGTEST_DATADIR=/tmp/gb-regtest cargo test -p bsty-rpc --test regtest -- --nocapture
GBW_REGTEST_DATADIR=/tmp/gb-regtest cargo test -p bsty-ordinals --test regtest -- --nocapture
GBW_REGTEST_DATADIR=/tmp/gb-regtest cargo test -p globalboost-wallet --no-default-features inscribe_regtest -- --nocapture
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

### Security tests
1. Fuzz `decode`/`parse` paths: addresses, WIF, PSBT text normaliser, BIP-329 import,
   SOCKS5 handshake, SSE decoder, miner log parser (cargo-fuzz targets).
2. `ordcontent://` allow-list: path traversal, encoded slashes, non-GET, oversized bodies.
3. CSP regression: a test page in the main window attempting `fetch('https://…')` must fail.
4. Studio window: assert `invoke()` is rejected for every wallet command.
