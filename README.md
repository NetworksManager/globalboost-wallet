<p align="center">
  <img src="public/brand/globalboost-icon.png" width="96" height="96" alt="GlobalBoost">
</p>

<h1 align="center">GlobalBoost Wallet</h1>

<p align="center">
  A private, easy-to-read desktop wallet for <strong>GlobalBoost (BSTY)</strong>.<br>
  Coin control, PSBTs, multisig and hardware wallets, built-in Tor, Ordinals,
  offline paper wallets, CPU mining, private video rooms and a private AI studio, in one app.<br>
  The GlobalBoost node and the optimized miner are included: nothing else to install.
</p>

<p align="center">
  <a href="https://github.com/NetworksManager/globalboost-wallet/actions/workflows/ci.yml"><img src="https://github.com/NetworksManager/globalboost-wallet/actions/workflows/ci.yml/badge.svg" alt="CI status"></a>
  <a href="https://bitbucket.org/globalboost/globalboost-wallet/downloads/"><img src="https://img.shields.io/badge/download-installers-blue" alt="Download"></a>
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
| **Ordinals** | Create inscriptions (text, images, any file, delegates, parent-child batches, reinscriptions) with keys kept in GlobalBoost Core, encrypted private notes, Tor-only and delayed broadcast, plus your inscriptions, the gallery, ownership and history, a sealed viewer (images, text, PDF, HTML, audio, video), automatic resizing of large pictures and videos, buying and selling on the Ordpool marketplace without a console, live mempool and fees from Ordpool GlobalBoost, and safe inscription transfers. See [docs/INSCRIBING.md](docs/INSCRIBING.md). |
| **Paper wallets** | The BSTY Paper Wallet tools, fully offline: single, print (with your own picture), BIP38, bulk, brain, vanity, split keys and key checking (old GlobalBoost-Y keys too). |
| **Private AI Studio** | Chat with and compare AI models running on your own computer (Ollama, LM Studio, llama.cpp); the full GlobalBoost Studio opens in an isolated window. |
| **Miner included** | The optimized yescrypt miner ([bsty-miner](https://github.com/GlobalBoost/bsty-miner)) comes with the app. Start and stop solo or pool mining, pick threads and pay rewards to a new wallet address, one you already have, or any BSTY address. See your hashrate, blocks or shares, estimated earnings and the miner log. *Performance tuning* runs bsty-miner's bench sweep and applies its recommendation, sets thread placement and huge pages, and shows how to set huge pages up. Your wallet can stay locked while mining. |
| **Private video rooms** | *Meet on Boostr* opens video rooms in their own wallet window: no recording, a password and a lobby, sound and picture straight between the people in the room, and through Tor when Tor is on. Invite people with an encrypted private note; in the room, your wallet and theirs check each other, so nobody can sit in between. Optional private tips and payments to join use the normal Send screen. Join any room by name, or meet at a BSTY address from Receive, Send or History. Rooms still open in your web browser where the wallet cannot run them. See [docs/VIDEO_ROOMS.md](docs/VIDEO_ROOMS.md). |
| **Easy on the eyes** | Dark by default with a one-click light mode, large Atkinson Hyperlegible text (90% to 200%), maximum contrast, reduced motion, full keyboard use and screen-reader labels. Audited with axe-core: 0 WCAG A/AA violations in both themes. |

| | | |
|---|---|---|
| ![Send with coin control](docs/screenshots/send.png) | ![Transaction editor](docs/screenshots/editor.png) | ![Coins](docs/screenshots/coins.png) |
| ![Ordinals inscription](docs/screenshots/ordinals.png) | ![Paper wallet](docs/screenshots/paper-wallet.png) | ![Private AI Studio](docs/screenshots/ai-studio.png) |
| ![Light mode](docs/screenshots/overview-light.png) | ![Maximum contrast](docs/screenshots/high-contrast.png) | ![150% text](docs/screenshots/large-text.png) |
| ![Meet on Boostr](docs/screenshots/boostr-meet.png) | ![Boostr room explanation](docs/screenshots/boostr-dialog.png) | ![Meet buttons in History](docs/screenshots/boostr-history.png) |
| ![Built-in node](docs/screenshots/node.png) | ![Solo mining with the included miner](docs/screenshots/miner.png) | ![First launch](docs/screenshots/welcome.png) |

## Quick start (users)

1. Download GlobalBoost Wallet from [globalboost.ai](https://globalboost.ai/#wallet) or the
   [Downloads](https://bitbucket.org/globalboost/globalboost-wallet/downloads/) page, check it against
   the SHA-256 checksums published there, install and open it.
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
git clone https://github.com/NetworksManager/globalboost-wallet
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
cargo test --workspace   # Rust unit tests (+ tests against a real node that skip without one)
npm test                 # TypeScript tests (incl. published BIP38 vectors)
npx tsc --noEmit         # type check
# the room software (its server needs a config.js, copied from the template)
( cd vendor/mirotalk && npm ci && cp -n app/src/config.template.js app/src/config.js && npm test )
# video rooms with real WebRTC between Chrome pages
cargo build -p bsty-rooms --example rooms_cli
( cd tools/rooms-e2e && npm ci && CHROME=/usr/bin/google-chrome npm test )
```

Integration test against a real node, accessibility audit and screenshot tour:
[`docs/TESTING.md`](docs/TESTING.md).

### Continuous integration and releases

Every pull request runs [CI](.github/workflows/ci.yml): formatting, Clippy and tests on
Linux, Windows and macOS, a build with the minimum Rust version, the TypeScript tests,
the axe-core accessibility audit, the room software's tests and the video room browser
tests, and the full wallet flow against a real GlobalBoost Core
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
  bsty-rooms/      video rooms: Tor policy, room window policy, invitations, identity proofs
vendor/
  mirotalk/        the room software (modified MiroTalk P2P, AGPL-3.0): room server and client
src-tauri/         Tauri app: commands, settings, labels, custom schemes, capabilities
  binaries/        globalboostd and bsty-miner for the installers (built by CI; CORE_REF, MINER_REF)
  resources/studio GlobalBoost Studio single-file build (MIT)
src/
  lib/             API bridge, types, formatting, mock backend
  lib/bsty/        offline crypto: addresses, keys, BIP38, Shamir, BBQr
  ui/              accessible components
  modules/         wallet, node, miner, ordinals, paperwallet, studio, boostr (video rooms), settings, help
  styles/          design tokens, layout, print
docs/              architecture, implementation plan, UI, testing, security, releasing
tools/             test vector generator, e2e scripts, video room browser tests, node and miner build scripts
.github/           CI and release workflows
```

## Documentation

* [Architecture and tech stack](docs/ARCHITECTURE.md)
* [Implementation plan and roadmap](docs/IMPLEMENTATION_PLAN.md)
* [UI design and component breakdown](docs/UI_COMPONENTS.md)
* [Testing](docs/TESTING.md)
* [Security model](docs/SECURITY.md)
* [Video rooms: architecture, privacy and running your own room server](docs/VIDEO_ROOMS.md)
* [Releasing](docs/RELEASING.md)
* [Mirrors on GitLab and Bitbucket](docs/MIRRORS.md)
* In the app, *Help and guides*: *Using the built-in node*, *Mining with the included miner*
  and *Video rooms*

## Video rooms in short

*Meet on Boostr* opens a private video room in a second window of the wallet. The full
description is in [docs/VIDEO_ROOMS.md](docs/VIDEO_ROOMS.md).

* **The room software** is a modified copy of [MiroTalk P2P](https://github.com/miroslavpejic85/mirotalk)
  in `vendor/mirotalk/`, with all recording removed and no third-party requests. The
  client is built into the app; the server is what you run as a room server.
* **Peer to peer:** audio, video, screen sharing, chat and file contents go straight
  between the participants over WebRTC, encrypted. With Tor on, calls use relays only by
  default, so the others never see your IP address.
* **Still a server:** signaling. A room server introduces the participants and keeps
  the lobby and the room password. It sees room names, shown names and connection
  addresses, never the call. Anyone can run one from `vendor/mirotalk/` (five commands,
  in [docs/VIDEO_ROOMS.md](docs/VIDEO_ROOMS.md#run-your-own-room-server)), then enter its
  address under *Settings > Video rooms*.
* **Private notes:** an invitation (room, password, a secret for identity, optionally a
  payment address) is sealed for the invited wallet's `gbmsg1` messaging key with the
  wallet's existing private-note encryption. It travels as text, or as an inscription
  through the normal Inscribe screen. No server reads it. Chat messages can be kept as
  private notes the same way.
* **Identity:** each wallet proves it holds the invitation for the encryption
  certificate of that call, and the other side checks the proof against the connection
  it really has. The room server cannot fake this.
* **Payments:** a tip or a payment to join goes to a fresh address carried inside the
  invitation, through the normal Send screen. The room window can only ask the wallet to
  show a question; it cannot send, sign or see a balance.

## Related GlobalBoost projects

* [GlobalBoost-Y](https://github.com/GlobalBoost/GlobalBoost-Y): GlobalBoost Core node and wallet
* [bsty-miner](https://github.com/GlobalBoost/bsty-miner): optimized yescrypt CPU miner
* [ordpool-globalboost](https://github.com/GlobalBoost/ordpool-globalboost): BSTY Ordinals explorer
* [BSTYPaperWallet](https://github.com/GlobalBoost/BSTYPaperWallet): paper wallet generator
* [globalboost-studio](https://github.com/GlobalBoost/globalboost-studio): private AI studio

## License

MIT, except `vendor/mirotalk/`, the room software for video rooms, which is a modified
copy of MiroTalk P2P under the **GNU AGPL v3.0** ([vendor/mirotalk/LICENSE](vendor/mirotalk/LICENSE),
changes listed in [vendor/mirotalk/GLOBALBOOST.md](vendor/mirotalk/GLOBALBOOST.md)). Installers
that include video rooms ship that client, so its source, this repository, has to stay
available to the people who receive them. See [LICENSE](LICENSE) and
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
