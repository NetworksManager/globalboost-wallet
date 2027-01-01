# Third-party notices

GlobalBoost Wallet is MIT licensed, except the room software in `vendor/mirotalk/`
(GNU AGPL v3.0, see below). It includes or depends on the following.

| Component | License | Use |
|---|---|---|
| GlobalBoost Studio (`src-tauri/resources/studio/`, commit in `VERSION`) | MIT, (c) 2026 GlobalBoost and contributors | Full AI studio window |
| GlobalBoost logo and icon (from GlobalBoost-Y `doc/images`, `share/pixmaps`) | GlobalBoost brand assets | App icon and branding |
| Tauri | MIT or Apache-2.0 | Desktop shell |
| Arti (`arti-client`, `tor-rtcompat`) | MIT or Apache-2.0 | Built-in Tor |
| reqwest, tokio, serde, bech32, bs58, sha2, base64, url, tracing | MIT or Apache-2.0 | Backend |
| rust-bitcoin (`bitcoin`), rust-secp256k1 (`secp256k1`, libsecp256k1) | CC0-1.0 / MIT | Transactions, PSBTs, Taproot and Schnorr signing for inscriptions |
| chacha20poly1305, hkdf, argon2 (RustCrypto), zeroize | MIT or Apache-2.0 | Private notes |
| ciborium | Apache-2.0 | Inscription metadata (CBOR) |
| React, React DOM | MIT | UI |
| @noble/curves, @noble/hashes, @noble/ciphers, @scure/base | MIT | Offline crypto |
| qrcode | MIT | QR codes |
| pdf.js (`pdfjs-dist`) | Apache-2.0 | PDF inscriptions, drawn in a sandboxed frame |
| lucide-react | ISC | Icons |
| Atkinson Hyperlegible (via @fontsource) | SIL Open Font License 1.1 | UI font |
| axe-core (development only) | MPL-2.0 | Accessibility audit |
| hmac (RustCrypto), getrandom | MIT or Apache-2.0 | Video rooms: identity proofs and invitation tokens |
| webkit2gtk (Linux only) | MIT | Video rooms: camera, microphone and WebRTC settings of the room window |
| puppeteer-core (development only) | Apache-2.0 | Video room browser tests (`tools/rooms-e2e`) |

## Video rooms: MiroTalk P2P (GNU AGPL v3.0)

`vendor/mirotalk/` is a modified copy of [MiroTalk P2P](https://github.com/miroslavpejic85/mirotalk)
2.4.31 (upstream commit `03c8c4683ad91e11ad74c34afc9ced29dca2200c`), (c) Miroslav Pejic,
licensed under the **GNU Affero General Public License v3.0**
(`vendor/mirotalk/LICENSE`). The modifications, made by the GlobalBoost developers in
December 2026, are under the same license and are listed in `vendor/mirotalk/GLOBALBOOST.md`.

* The **room client** (`vendor/mirotalk/public/`, 272 files, about 25 MB) is compiled
  into the desktop app and shown in the video room window.
* The **room server** (`vendor/mirotalk/app/`) is not part of the app. It is what a room
  server runs.

The AGPL asks that people who receive the program, or use it over a network, can get the
corresponding source. This repository is that source, including the modifications.
Upstream also offers a commercial license: <https://docs.mirotalk.com/sites/p2p/>.

The room client contains these browser libraries, copied from npm by
`vendor/mirotalk/scripts/gb-vendor-libs.js`. Exact versions, licenses and SHA-256 of every
file are in `vendor/mirotalk/public/vendor/MANIFEST.json`.

| Library | License |
|---|---|
| socket.io-client, xss, marked, sweetalert2, fabric, emoji-mart and @emoji-mart/data, crypto-js, @popperjs/core, tippy.js, flatpickr, @simonwep/pickr, ua-parser-js, axios, animate.css | MIT |
| webrtc-adapter, quill, highlight.js | BSD-3-Clause |
| pdfjs-dist | Apache-2.0 |
| qrious | GPL-3.0 |
| Font Awesome Free | CC-BY-4.0 (icons), SIL OFL 1.1 (fonts), MIT (code) |
| Montserrat, Fira Sans, Lato, IBM Plex Sans, Atkinson Hyperlegible (via @fontsource) | SIL Open Font License 1.1 |
| RNNoise noise suppression, as the WebAssembly file upstream ships (`public/js/rnnoise.wasm`) | RNNoise is BSD-3-Clause. Upstream does not say how its file was built. |

The server's own npm dependencies are listed in `vendor/mirotalk/package.json`.

Concepts (not code) were taken from Sparrow Wallet (Apache-2.0), ord and ord-globalboost
(CC0) and the BSTY Paper Wallet (MIT): coin control, PSBT review, ord's first-in-first-out rules,
the inscription envelope format and its parsing rules, and paper wallet formats.
`tools/ordinals/crosscheck_ordpool.mjs` uses ordpool-parser (MIT) only as a development
cross-check; it is not shipped.
