# Third-party notices

GlobalBoost Wallet is MIT licensed. It includes or depends on the following.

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
| lucide-react | ISC | Icons |
| Atkinson Hyperlegible (via @fontsource) | SIL Open Font License 1.1 | UI font |
| axe-core (development only) | MPL-2.0 | Accessibility audit |

Concepts (not code) were taken from Sparrow Wallet (Apache-2.0), ord and ord-globalboost
(CC0) and the BSTY Paper Wallet (MIT): coin control, PSBT review, ord's first-in-first-out rules,
the inscription envelope format and its parsing rules, and paper wallet formats.
`tools/ordinals/crosscheck_ordpool.mjs` uses ordpool-parser (MIT) only as a development
cross-check; it is not shipped.
