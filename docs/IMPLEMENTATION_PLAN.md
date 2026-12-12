# Implementation plan

Status key: **Done** = in this repository with tests. **Next** = designed, not built yet.

## Phase 0. Foundations (Done)

| Step | Result |
|---|---|
| Read GlobalBoost-Y 25.x chain parameters, mining RPCs and paper wallet formats | `docs/ARCHITECTURE.md` section 5, `crates/bsty-chain` |
| Workspace layout: one crate per concern, Tauri app on top | `Cargo.toml`, `crates/*`, `src-tauri` |
| Independent reference encoder for test vectors | `tools/gen_vectors.py` (reproduces Bitcoin's published vectors, then re-encodes with GlobalBoost prefixes) |
| Design tokens with measured contrast; Atkinson Hyperlegible bundled | `src/styles/tokens.css`, `docs/UI_COMPONENTS.md` |

## Phase 1. Wallet core on GlobalBoost Core (Done)

1. **Connection**: local node (cookie), remote node (user/password, Tor), bundled node (start/stop, pruning, Tor proxy). Chain check on connect. *Accept*: wrong network refused with a clear message; onion URL without Tor refused.
2. **Wallets**: list, open, create (standard with password, watch-only, hardware via external signer), encrypt, back up, unlock/lock with timeout.
3. **Receive**: four address types, label, amount, QR with `globalboost:` URI, grouped display.
4. **Coins**: UTXO table, labels, freeze/unfreeze (persistent `lockunspent`), filters.
5. **Send**: multiple recipients, send-all, fee presets/custom, coin control, payment-link parsing.
6. **Transaction editor**: decode/analyze, ownership and change marking, warnings, sign, combine, update, save `.psbt`, BBQr QR, broadcast with `testmempoolaccept` first, RBF fee bump.
7. **Labels**: BIP-329 import/export, address labels mirrored into Core.

## Phase 2. Privacy (Done, with Next items)

1. Arti-based built-in Tor with SOCKS bridge; external proxy mode; no fallback to direct.
2. UI cannot open network connections (CSP); every request goes through Rust.
3. Tor status in the top bar and Settings; bootstrap progress events.
4. **Tor-only broadcast for any transaction**: *Settings > Privacy and Tor* for every
   transaction, or per transaction in the send dialog; `broadcast_psbt` refuses unless the
   node reaches its peers only through a proxy (`getnetworkinfo`). Shared with inscriptions.
5. **PayJoin sending (BIP78 v1)**: `pj=`/`pjos=` in payment links; the signed original goes to
   the receiver (through Tor when on; https or .onion only); the proposal passes BIP78's
   whole sender checklist (`src-tauri/src/payjoin.rs`); Core re-signs only the payer's
   inputs; falls back to the original unless the user turned the fallback off. The wallet
   always sends `disableoutputsubstitution=true`. Tested against a BIP78 receiver backed by
   a second Core wallet on regtest, including a greedy receiver.
* Next:
  1. **PayJoin receiving**: needs an endpoint the payer can reach. Plan: an Arti onion service
     run by the wallet while the Receive screen shows a PayJoin link; the wallet adds one
     of its coins of the same type, Core signs it, BIP78 receiver checks on the original
     (`testmempoolaccept`, input ownership, no reused proposals).
  2. **PayJoin v2** (BIP77, asynchronous through a directory) once a GlobalBoost directory exists.
  3. **Silent payments (BIP-352, stealth addresses)**: recognized today (`bsty-chain::silent`,
     Send) with a plain explanation. Paying needs Core to do the input-key ECDH (keys never
     leave it); receiving needs a block scan with the scan key (`getblock` verbosity 3) plus
     Core signing with tweaked keys; GlobalBoost needs its own address prefix so a Bitcoin
     `sp1` address is never paid on the BSTY chain.

## Phase 3. Multisig and hardware (Done, with Next items)

* Done: M-of-N wizard (wsh, sh-wsh, Taproot sortedmulti_a), xpub/Zpub/Ypub normalisation, fingerprint/path validation, first-address check, set-up file export, watch-only wallet import, PSBT round trips (file, QR, combine), hardware wallets through Core's external signer (HWI) and air-gapped signing by file or animated QR.
* Next:
  0. **MuSig2** (BIP-327/390): a group signing as one Taproot key. Needs a GlobalBoost Core release with `musig()` descriptors and MuSig2 signing, so keys stay in Core and on devices (the app will not hold MuSig2 nonces or keys itself). The Taproot option in the wizard says so.
  1. **HWI direct**: optional bundled HWI so the app can enumerate devices and request address display without configuring `-signer` in Core.
  2. **QR scanning**: camera input (jsQR, Apache-2.0) to read BBQr and UR from air-gapped signers.
  3. **BSMS** (BIP-129) coordinator flow for multisig set-up.
  4. **GlobalBoost device apps**: work with device makers so addresses and amounts display as BSTY.

## Phase 4. GlobalBoost modules (Done, with Next items)

| Module | Done | Next |
|---|---|---|
| Ordinals | Wallet inscriptions, auto-freeze, gallery with filters, detail with owner/boost point/boost/history, sealed viewer (`ordcontent://` + sandbox), live mempool with projected blocks and fees, inscription transfer planner with padding and double boost-flow check, **inscribing from the wallet** (Phase 4a) | WebSocket push (`/api/v1/ws`) instead of polling; PSBT sell offers (SIGHASH_SINGLE\|ANYONECANPAY) with buyer-side verification; collections browsing |
| Paper wallet | Single, print (3 per page), BIP38, bulk CSV, brain (with strength gate), vanity combine, Shamir split/rebuild, key details with 0.16/0.17 formats | Read BSTY Paper Wallet split shares (secrets.js format); EC-multiply BIP38 decrypt; print layout matching paperwallet.globalboost.ai artwork |
| Private AI Studio | Local discovery, streaming chat, blind compare, loopback guard, opt-in SearxNG search, full Studio in an isolated window | Document chat over wallet-free local files; GlobalBoost-1 and GlobalBoost Builder model presets once published |
| Mining | Solo via Core 25.1 RPC; pool via bsty-miner built from GlobalBoost/bsty-miner at `MINER_REF`; live stats; **performance tuning**: bench sweep with recommendation and *Use these settings*, placement (physical/SMT/OS), CPU list, huge pages on/off with status, L3 advice and fix command, *Huge page setup*; stops with the window | Idle-only mining; per-thread stats (`s` console command via a pipe); tuning flags for solo mining (needs a newer in-tree miner in GlobalBoost Core) |

## Phase 4a. Inscribing (Done)

Design, commands and limits: [INSCRIBING.md](INSCRIBING.md).

| Step | Result |
|---|---|
| ord envelope encoder and parser matching ord / ord-globalboost (tags, 520-byte chunks, curse flags) | `bsty_ordinals::envelope` |
| Commit/reveal with keys in GlobalBoost Core: wallet key as Taproot internal key (Core sweeps by key path), single-use session key for the envelope leaf, wiped after signing | `bsty_ordinals::inscribe` |
| Reveals reviewed as PSBTs in the same analysis as the editor; new inscriptions traced in every PSBT; broadcast refused if one would go to fees | `PsbtView.new_inscriptions`, `PsbtDetails` |
| Text, images, any file, delegates, metadata (JSON to CBOR), metaprotocol, postage, coin control | Inscribe tab |
| Parent-child without curses (child first, fee carrier after the parent), chained batches | `Batch::reveal_psbt` |
| Batches: one commit, one reveal per inscription | `flow::prepare` |
| Reinscription with an explicit commit layout and warnings | `flow::reinscription_commit` |
| Private notes: ECIES to `gbmsg1` messaging keys (derived from Core's deterministic signature) or Argon2id passphrase, XChaCha20-Poly1305, size padding | `bsty_ordinals::sealed`, unseal in the viewer |
| Tor: Tor-only broadcast setting with a check of the node's peer proxy; delayed broadcast with jitter | `ord_broadcast_privacy`, `ord_inscribe_broadcast` |
| Ownership without a server: scan of the wallet's own transactions, records of what it created, moved parents followed | `bsty_ordinals::scan`, `ord_wallet_inscriptions` |
| Stronger sealed viewer: CSP `sandbox` directive, Permissions-Policy, iframe `allow` deny-list, GET only | `protocol.rs`, `Viewer.tsx` |
| Records (no keys) with export/import; recovery of unrevealed commits through the editor | Created by me tab |
| Tests against GlobalBoost Core 25.1.0 regtest, Ordpool parser cross-check, UI tests, axe audit | [TESTING.md](TESTING.md) |

Next:

1. **Brotli** content encoding (tag 9) for text, HTML, JSON and SVG.
2. **Transfers tracked locally**: follow inscriptions the wallet sends to itself without Ordpool.
3. **Multiple parents** once ord-globalboost reads them (today a second parent counts as a duplicate field).
4. **Hardware signers for reveals**: a device policy for the envelope leaf would remove the session key for HW users.
5. **Sell offers** (PSBT, SIGHASH_SINGLE|ANYONECANPAY) on top of the same review screen.
6. Ask GlobalBoost/ord-globalboost to restore its pinned rust-globalboost commit, so it can be built and run in CI next to Ordpool's parser.

## Phase 5. Hardening and release (Next)

1. **Label and settings encryption** with an optional app password (Argon2id + XChaCha20-Poly1305), so labels at rest are private even without disk encryption.
2. **Reproducible builds** in GitHub Actions for Windows (MSI/NSIS), macOS (universal DMG, notarised) and Linux (AppImage, deb); SHA-256 sums signed with the GlobalBoost release key.
3. **Updater**: Tauri updater with signature verification, opt-in, through Tor when on.
4. **Sidecars** (done): CI builds `globalboostd` from Core at `CORE_REF` and `bsty-miner` from GlobalBoost/bsty-miner at `MINER_REF`, smoke-tests each on its own OS and bundles them.
5. **Translations**: the paper wallet already supports 11 languages; extract UI strings into message catalogs.
6. **External audit** of `bsty-ordinals::transfer`, the PSBT flow and the custom URI schemes before a 1.0 release.
7. `freezePrototype`: re-enable once every UI dependency tolerates a frozen `Object.prototype`.

## Phase 6. Light-client back end (Next, optional)

For users who cannot run a node: a native keystore (BIP-39 seed, descriptor wallet in Rust, encrypted at rest) plus a server back end:

1. Add GlobalBoost to ElectrumX (`coins.py` entry with yescrypt header hash and the parameters in ARCHITECTURE.md) or to Electrs/Fulcrum, and run public servers on clearnet and onion.
2. Implement `Backend::Electrum` (TLS + Tor) with header verification, address subscription and fee estimates.
3. Keep the PSBT editor, labels and coin control unchanged: they already work on PSBTs.

## Milestones

| Milestone | Contents | Exit criteria |
|---|---|---|
| M1 Alpha (this repo) | Phases 0 to 4 Done items | All unit tests pass; UI audited with axe (0 violations, both themes); regtest test and a UI send flow verified against GlobalBoost Core 25.1.0 (done) |
| M2 Beta | HWI direct, QR scanning, WebSocket mempool, signed builds | Community testnet campaign; hardware wallet matrix tested (Coldcard, Trezor, Ledger, Jade, Passport) |
| M3 1.0 | Encryption at rest, updater, translations, audit fixes | External audit closed; release notes; support docs on globalboost.ai |
