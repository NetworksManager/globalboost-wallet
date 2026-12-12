<p align="center">
  <img src="public/brand/globalboost-icon.png" width="96" height="96" alt="GlobalBoost">
</p>

<h1 align="center">GlobalBoost Wallet</h1>

<p align="center">
  A private, easy-to-read desktop wallet for <strong>GlobalBoost (BSTY)</strong>.<br>
  Coin control, PSBTs, multisig and hardware wallets, built-in Tor, Ordinals,
  offline paper wallets, CPU mining and a private AI studio, in one app.<br>
  The GlobalBoost node and the optimized miner are included: nothing else to install.
</p>

<p align="center">
  <a href="https://github.com/GlobalBoost/globalboost-wallet/actions/workflows/ci.yml"><img src="https://github.com/GlobalBoost/globalboost-wallet/actions/workflows/ci.yml/badge.svg" alt="CI status"></a>
  <a href="https://github.com/GlobalBoost/globalboost-wallet/releases"><img src="https://img.shields.io/github/v/release/GlobalBoost/globalboost-wallet?include_prereleases&label=download" alt="Latest release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT license"></a>
</p>

![Overview in dark mode](docs/screenshots/overview-dark.png)

## What it does

| | |
|---|---|
| **Built-in node** | A pruned GlobalBoost Core 25.1 node ships inside the app and starts with it. It checks every block itself, uses about 2 GB of disk by default, shows sync progress, peers and disk use, and can connect over Tor. GlobalBoost Core on this computer or your own node elsewhere still work. |
| **Your keys, your node** | Keys stay in the node's encrypted wallet or on your hardware wallet. The node only listens on this computer and nobody else can reach it. |
| **Coin control and labels** | See every coin, label it, freeze it, and choose exactly which coins pay. Labels import and export in the BIP-329 format used by Sparrow and others. |
| **Review before you sign** | A transaction editor shows every input and output, your change, the exact fee and where any inscription goes, with plain-language warnings. |
| **Multisig and hardware wallets** | M-of-N wallets (SegWit, wrapped SegWit, Taproot), set-up files for Coldcard, Passport, Keystone and Sparrow, PSBT by USB (HWI), SD card or animated QR (BBQr). |
| **Built-in Tor** | One switch. The Tor client (Arti) runs inside the app; the wallet never falls back to a direct connection. |
| **Sending privately** | *Only broadcast over Tor* for every transaction or one sensitive payment, and PayJoin (BIP78) when a payment link offers it: the receiver adds a coin, the wallet checks the proposal against BIP78's sender rules before GlobalBoost Core signs, and sends normally if anything is off. |
| **Ordinals** | Create inscriptions (text, images, any file, delegates, parent-child batches, reinscriptions) with keys kept in GlobalBoost Core, encrypted private notes, Tor-only and delayed broadcast, plus your inscriptions, the gallery, ownership and history, a sealed viewer, live mempool and fees from Ordpool GlobalBoost, and safe inscription transfers. See [docs/INSCRIBING.md](docs/INSCRIBING.md). |
| **Paper wallets** | The BSTY Paper Wallet tools, fully offline: single, print, BIP38, bulk, brain, vanity, split keys and key checking (old GlobalBoost-Y keys too). |
| **Private AI Studio** | Chat with and compare AI models running on your own computer (Ollama, LM Studio, llama.cpp); the full GlobalBoost Studio opens in an isolated window. |
| **Miner included** | The optimized yescrypt miner ([bsty-miner](https://github.com/GlobalBoost/bsty-miner)) comes with the app. Start and stop solo or pool mining, pick threads and pay rewards to a new wallet address, one you already have, or any BSTY address. See your hashrate, blocks or shares, estimated earnings and the miner log. *Performance tuning* runs bsty-miner's bench sweep and applies its recommendation, sets thread placement and huge pages, and shows how to set huge pages up. Your wallet can stay locked while mining. |
| **Meet on Boostr** | Video call other users in a Boostr.live room: start a private room, join any room by name, or meet at a BSTY address from Receive, Send or History. Rooms open in your browser, where Boostr asks you to turn on your microphone and audio before you join. |
| **Easy on the eyes** | Dark by default with a one-click light mode, large Atkinson Hyperlegible text (90% to 200%), maximum contrast, reduced motion, full keyboard use and screen-reader labels. Audited with axe-core: 0 WCAG A/AA violations in both themes. |

| | | |
|---|---|---|
| ![Send with coin control](docs/screenshots/send.png) | ![Transaction editor](docs/screenshots/editor.png) | ![Coins](docs/screenshots/coins.png) |
| ![Ordinals inscription](docs/screenshots/ordinals.png) | ![Paper wallet](docs/screenshots/paper-wallet.png) | ![Private AI Studio](docs/screenshots/ai-studio.png) |
| ![Light mode](docs/screenshots/overview-light.png) | ![Maximum contrast](docs/screenshots/high-contrast.png) | ![150% text](docs/screenshots/large-text.png) |
| ![Meet on Boostr](docs/screenshots/boostr-meet.png) | ![Boostr room explanation](docs/screenshots/boostr-dialog.png) | ![Meet buttons in History](docs/screenshots/boostr-history.png) |
| ![Built-in node](docs/screenshots/node.png) | ![Solo mining with the included miner](docs/screenshots/miner.png) | ![First launch](docs/screenshots/welcome.png) |

## Quick start (users)

1. Download GlobalBoost Wallet for Windows, macOS (11 or newer) or Linux from
   [Releases](https://github.com/GlobalBoost/globalboost-wallet/releases), check it against
   `SHA256SUMS.txt`, install and open it.
2. On first launch, keep **Built-in node** and press **Continue**. The node starts by itself
   and downloads the blockchain in the background; **Node** shows its progress.
   You do not need to install GlobalBoost Core or GlobalBoost-Y.
3. Turn on **Settings > Privacy and Tor > Built-in Tor** if you want the node to connect over Tor.
4. Create a wallet in **Wallets**, then **Back up wallet**.
5. Optional: mine BSTY from **Miner**. The miner is included too.

Already run GlobalBoost Core? Choose **GlobalBoost Core on this computer** on first launch, or
later in **Settings > Connection**. For the Qt app, add `server=1` to `globalboost.conf`.

The built-in **Help and guides** explain every screen in plain language.

## Build from source

Requirements:

* Node.js 20+ and npm
* Rust 1.94+ (`rustup`)
* Tauri system dependencies:
  * **Linux (Debian/Ubuntu)**: `sudo apt install libwebkit2gtk-4.1-dev build-essential libssl-dev libayatana-appindicator3-dev librsvg2-dev libxdo-dev`
  * **macOS**: Xcode Command Line Tools
  * **Windows**: Microsoft C++ Build Tools and WebView2 (preinstalled on Windows 10/11)

```sh
git clone https://github.com/GlobalBoost/globalboost-wallet
cd globalboost-wallet
npm install

npm run tauri dev        # run the app with hot reload
npm run tauri build      # installers in target/release/bundle/
```

Release installers include `globalboostd`, built by CI from the GlobalBoost Core tag in
`src-tauri/binaries/CORE_REF`, and `bsty-miner`, built from the bsty-miner commit in
`src-tauri/binaries/MINER_REF`. To build them yourself and run the app
with the built-in node and miner, see [`src-tauri/binaries/README.md`](src-tauri/binaries/README.md).

To build without the built-in Tor client (smaller; an external Tor proxy still works),
change `default = ["tor-embedded"]` to `default = []` in `src-tauri/Cargo.toml`.

### UI-only development

The interface also runs in an ordinary browser against a pretend backend, which is handy
for design work and screenshots. Nothing in it is real.

```sh
npm run dev:mock         # http://127.0.0.1:5173
```

### Tests

```sh
cargo test --workspace   # 79 Rust unit tests (+ 2 tests against a real node that skip without one)
npm test                 # 72 TypeScript tests (incl. published BIP38 vectors)
npx tsc --noEmit         # type check
```

Integration test against a real node, accessibility audit and screenshot tour:
[`docs/TESTING.md`](docs/TESTING.md).

### Continuous integration and releases

Every pull request runs [CI](.github/workflows/ci.yml): formatting, Clippy and tests on
Linux, Windows and macOS, a build with the minimum Rust version, the TypeScript tests,
the axe-core accessibility audit and the full wallet flow against a real GlobalBoost Core
node in regtest, including the built-in node manager and the miner self-test. The bundled
node and miner are built for every platform and checked by mining real regtest blocks on
each one. Pushing a version tag builds installers for all three systems, with the node and
miner inside and SHA-256 checksums, into a draft release. See [docs/RELEASING.md](docs/RELEASING.md).

## Project layout

```
crates/
  bsty-chain/      chain parameters, addresses, WIF, amounts, URIs, xpubs
  bsty-rpc/        GlobalBoost Core JSON-RPC client (+ regtest integration test)
  bsty-tor/        built-in Tor (Arti) behind a loopback SOCKS5 bridge
  bsty-ordinals/   Ordpool GlobalBoost client, boost flow, transfers, inscribing, private notes
  bsty-miner/      bsty-miner supervisor and status parser
  bsty-node/       built-in node manager: start, adopt, watch and stop globalboostd
  bsty-ai/         local-only relay for AI model servers
src-tauri/         Tauri app: commands, settings, labels, custom schemes, capabilities
  binaries/        globalboostd and bsty-miner for the installers (built by CI; CORE_REF, MINER_REF)
  resources/studio GlobalBoost Studio single-file build (MIT)
src/
  lib/             API bridge, types, formatting, mock backend
  lib/bsty/        offline crypto: addresses, keys, BIP38, Shamir, BBQr
  ui/              accessible components
  modules/         wallet, node, miner, ordinals, paperwallet, studio, settings, help
  styles/          design tokens, layout, print
docs/              architecture, implementation plan, UI, testing, security, releasing
tools/             test vector generator, e2e scripts, node and miner build scripts
.github/           CI and release workflows
```

## Documentation

* [Architecture and tech stack](docs/ARCHITECTURE.md)
* [Implementation plan and roadmap](docs/IMPLEMENTATION_PLAN.md)
* [UI design and component breakdown](docs/UI_COMPONENTS.md)
* [Testing](docs/TESTING.md)
* [Security model](docs/SECURITY.md)
* [Releasing](docs/RELEASING.md)
* In the app, *Help and guides*: *Using the built-in node*, *Mining with the included miner*
  and *Video rooms on Boostr*

## Related GlobalBoost projects

* [GlobalBoost-Y](https://github.com/GlobalBoost/GlobalBoost-Y): GlobalBoost Core node and wallet
* [bsty-miner](https://github.com/GlobalBoost/bsty-miner): optimized yescrypt CPU miner
* [ordpool-globalboost](https://github.com/GlobalBoost/ordpool-globalboost): BSTY Ordinals explorer
* [BSTYPaperWallet](https://github.com/GlobalBoost/BSTYPaperWallet): paper wallet generator
* [globalboost-studio](https://github.com/GlobalBoost/globalboost-studio): private AI studio

## License

MIT. See [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
