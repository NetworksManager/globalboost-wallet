# Inscribing from the wallet

GlobalBoost Wallet creates Ordinals inscriptions itself: text, images and any other file,
delegates, parent-child batches, reinscriptions and encrypted private notes. It uses the
standard ord envelope (`OP_FALSE OP_IF "ord" ... OP_ENDIF`) written exactly as
`ordinals/ord` and `GlobalBoost/ord-globalboost` write it, so Ordpool GlobalBoost, ord and
ord-globalboost read the inscriptions like any other. This document explains the design,
lists the commands and states the limits.

**Terms.** GlobalBoost calls the smallest unit of BSTY a **boost** (1 BSTY = 100,000,000
boosts), where Bitcoin and ord say "sat". The wallet uses boost everywhere you read it,
and fee rates are in boost/vB. Names that are part of ord's protocol keep ord's spelling,
because other software asks for them literally: the recursive endpoint `/r/sat/<number>`,
the `satpoint` and `sat` fields in Ordpool's API (the wallet shows them as *boost point*
and *boost*), and the `satflow` module in the code.

Code: `crates/bsty-ordinals` (`envelope`, `inscribe`, `flow`, `sealed`, `scan`) and
`src-tauri/src/commands/inscribe.rs`. UI: `src/modules/ordinals/Inscribe.tsx`.

## 1. Keys stay in GlobalBoost Core

| Key | Where it lives | What it can do |
|---|---|---|
| Wallet keys | GlobalBoost Core (or a hardware wallet through Core's external signer) | Sign the commit, the parent and fee-carrier inputs, and recovery sweeps. |
| Internal key of each commit output | A fresh `bech32m` key of the Core wallet, labelled "Inscription recovery key (do not use)" | Spend the commit output through the Taproot **key path**. Core does this alone from a PSBT that names the key's origin and the script tree's merkle root. |
| Session key (one per inscription) | App memory only, never written to disk | Spend its commit output through the script path, which **reveals exactly that inscription**. Signs once with `SIGHASH_DEFAULT` (the reveal cannot be altered) and is wiped immediately. Drafts older than 30 minutes are dropped with their keys. |

Why a session key at all: GlobalBoost Core 25 signs only `<key> OP_CHECKSIG` and
`multi_a` tapscript leaves (`SignTaprootScript` in `src/script/sign.cpp`), not a leaf
that carries an envelope. A session key whose only power is to reveal the planned
inscription is the smallest possible exception to "keys never leave Core", and because
the internal key belongs to the wallet, nothing needs to be backed up: if anything goes
wrong the funds come back with the wallet's own key.

## 2. Transactions

```
Commit (funded and signed by GlobalBoost Core, nLockTime = current height like any Core send)
  inputs:  uninscribed, unfrozen, confirmed coins (native SegWit first), or your coin control
  outputs: one Taproot output per inscription  [+ one fee carrier per inscription with a parent]  + change (bech32m)

Reveal, plain                         Reveal, with a parent
  in  [commit: postage + fee]           in  [commit: postage] [parent: V] [fee carrier: max(fee, 546)]
  out [destination: postage]            out [destination: postage] [parent back to the wallet: V]
```

* Every new inscription is in **input 0 at offset 0 without a pointer**, so ord-globalboost
  numbers it as a normal (blessed) inscription. GlobalBoost mainnet is far below the jubilee
  height ord-globalboost uses (824,544), so this matters today.
* **Parents**: ord puts the parent first, which makes children cursed before the jubilee.
  The wallet keeps the child first and pays the reveal fee from a small fee carrier placed
  after the parent. Boosts leave first in, first out, so the fee comes from the carrier and
  the parent's boost keeps exactly the same offset. ord validates a parent in any input.
* **Batches** share one commit; each inscription has its own reveal (so none is cursed for
  being second in a transaction). With a parent the reveals are chained: each passes the
  parent to the next.
* **Reinscription** lays the commit out explicitly (Core shuffles the inputs it funds), so
  the inscribed boost starts the commit output. The boost must be at offset 0 or at least 546
  boosts into its coin (the extra is returned as padding). ord-globalboost numbers
  reinscriptions as cursed before the jubilee; the UI says so.
* Content is pushed in 520-byte chunks, tags with `OP_PUSHBYTES_1` (never `OP_1`..`OP_16`).
  Metadata is CBOR (JSON entered in the UI is converted). Metadata over 520 bytes, or more
  than one parent, repeats a tag, which ord-globalboost counts as a duplicate field
  (cursed before the jubilee); the review lists these risks.
* Each reveal must stay under 400,000 weight units; the wallet allows up to 390,000 bytes
  of content per inscription and warns above 100 KB.

## 3. Review, sign, broadcast

1. **Prepare** (`ord_inscribe_prepare`): checks every field, seals private notes, refreshes
   which coins hold inscriptions, has Core fund the commit, and builds reveal previews.
   Nothing is signed. The review shows the commit and every reveal through the same
   analysis as the transaction editor (inputs, outputs, fee, warnings, where existing
   inscriptions go) plus a new section, *Inscriptions this creates*, that traces every new
   inscription with ord's first-in-first-out rule. The editor shows that section for any
   PSBT that carries an envelope, signed or not, and refuses to broadcast one that would
   pay a new inscription to the miner.
2. **Sign** (`ord_inscribe_sign`): Core signs the commit (a locked wallet asks for the
   password and can retry). The reveals are rebuilt against the final commit, signed by
   their session keys (then wiped), and Core signs parent and fee-carrier inputs. Each
   signed reveal is parsed again and must hold exactly the planned inscription.
3. **Broadcast** (`ord_inscribe_broadcast`): `testmempoolaccept` on the whole package, then
   the commit and each reveal. New inscriptions (and a moved parent) are frozen right
   away when protection is on. **Broadcast later** schedules it with up to 10% random extra
   delay; it runs while the app is open and resumes when the wallet's Ordinals screen is
   opened after a restart.

### Privacy

* All node and Ordpool traffic follows the Tor setting (no fallback to a direct
  connection).
* The review states whether the node reaches its peers only through a proxy
  (`getnetworkinfo`: every reachable IPv4/IPv6 network has a proxy). With
  *Settings > Ordinals > Only broadcast inscriptions over Tor*, broadcasting is refused
  otherwise.
* The commit looks like an ordinary Core payment to a Taproot address: Core's coin
  selection, bech32m change, current-height nLockTime.
* The review lists what becomes public for each inscription and what stays hidden. The
  coins that pay for an inscription link the wallet to it; the review says so.

## 4. Private notes

`bsty_ordinals::sealed`. The content, its real content type and its metadata are encrypted
on this computer before anything is built. The envelope carries only content type
`application/x-bsty-sealed` and the ciphertext:

```
"BSTYSEAL" | version 1 | mode
mode 1 (keys):       one-time public key (33) | n | n x [nonce (24) | wrapped content key (48)]
mode 2 (passphrase): salt (16) | Argon2id memory KiB | passes | lanes
nonce (24) | XChaCha20-Poly1305 ciphertext (the header is associated data)
```

* Keys mode: each recipient's copy of a random content key is wrapped with
  HKDF-SHA256 over secp256k1 ECDH between a one-time key and the recipient's
  **messaging key** (`gbmsg1...`, bech32m with a checksum). Up to 16 recipients.
* Passphrase mode: Argon2id (19 MiB, 2 passes), at least 12 characters.
* Padding (on by default) rounds the size up (256 bytes, then powers of two to 64 KiB,
  then 16 KiB steps), so the chain shows a size range, not the exact length.
* A wallet's messaging key comes from GlobalBoost Core: the deterministic (RFC 6979)
  `signmessage` signature of the wallet's first legacy key over a fixed message, through
  HKDF. The secret it comes from never leaves Core and restoring the wallet restores the
  key. It can open notes, never spend coins. Needs a wallet with a legacy (`pkh`)
  descriptor and private keys; hardware wallets use passphrases instead.
* Opened notes are kept in memory, served to the sealed viewer from
  `ordcontent://localhost/unsealed/<token>`, and dropped when the viewer closes or the
  wallet changes.

## 5. Ownership without a server

`bsty_ordinals::scan` reads the transactions that created the wallet's coins (Core keeps
them with their witnesses, so no `-txindex` is needed) and applies ord's rules for new
inscriptions. The wallet therefore finds, lists and freezes inscriptions made into it,
including its own, before any indexer has seen them, and also when the Ordinals server
is off or unreachable. A parent moved by the wallet's own reveals is followed through the
local records. Inscriptions that arrive by a later transfer still come from Ordpool,
which learns the wallet's addresses (use Tor or your own Ordpool).

## 6. Commands

All are Tauri commands of the main window (see `src-tauri/capabilities/main.json`).

| Command | Does |
|---|---|
| `ord_inscribe_prepare(req)` | Validate, seal private notes, fund the commit with Core, return the review (`DraftView`). |
| `ord_inscribe_draft(id)` | The review of a draft again. |
| `ord_inscribe_sign(id)` | Core signs the commit, session keys sign the reveals (then wiped), Core signs parent and fee-carrier inputs. Writes a record. |
| `ord_inscribe_broadcast(id, delayMinutes?)` | Test the package and broadcast, or schedule it. Honours the Tor-only setting. |
| `ord_inscribe_cancel(id)` | Cancel a scheduled broadcast (the record stays signed). |
| `ord_inscribe_discard(id)` | Forget a draft or an unsent record. Refused once the commit is on the network. |
| `ord_inscribe_records()` | Created inscriptions with live status (confirmations, recoverable). |
| `ord_inscribe_recover(id, feeRate)` | A key-path sweep PSBT of unrevealed commit outputs, for the normal editor. |
| `ord_inscribe_export()` / `ord_inscribe_import(text)` | Records as JSON (no keys inside). |
| `ord_broadcast_privacy()` | Whether the node relays through a proxy, and whether broadcasting is allowed. |
| `ord_messaging_key()` | This wallet's `gbmsg1...` key. |
| `ord_unseal(id, passphrase?)` / `ord_unseal_close()` | Open a private note with the wallet's key or a passphrase; close it. |

Also changed: `ord_wallet_inscriptions` adds the wallet's own scan and keeps working when
the Ordinals server cannot be reached (`server_error`, `found_locally`);
`ord_plan_transfer` lists other inscriptions on the same coin (`also_moves`); every
`PsbtView` has `new_inscriptions`; `ordcontent://` also serves draft previews, opened
notes and the wallet's own not-yet-indexed inscriptions, and now sends `sandbox
allow-scripts` and a Permissions-Policy with every content response.

Settings (`ordinals`): `broadcast_tor_only` (off by default) and `default_postage`
(10,000 boosts).

Records are stored in the app data folder, `inscriptions/<network>-<wallet>.json`, with
owner-only permissions on Unix. They hold the signed transactions, what each inscription
is (for private notes, also the real content type), and the public data Core needs for
recovery. Never keys.

## 7. Limits

* A reveal is final once signed: its fee cannot be raised by RBF (the session key is gone).
  If the commit's fee is bumped, its txid changes and the reveal becomes invalid; use
  *Recover funds* and inscribe again.
* Inscribing needs a wallet that signs by itself (keys in Core, or a hardware wallet set up
  as Core's external signer). Watch-only and multisig wallets are refused.
* Hardware wallets: the commit is signed like any spend. Recovery signs a Taproot key path
  with a script-tree tweak, which some devices refuse; a software-key wallet always can.
* ord-globalboost reads only one parent and does not know the delegate tag (an odd tag, so
  it is ignored, not cursed). Ordpool GlobalBoost reports delegates.
* No content compression (brotli) yet.
* Scheduled broadcasts need the app to be open.
* Ownership of inscriptions received by transfer still needs the Ordinals server.

## 8. Tests

* `cargo test -p bsty-ordinals`: envelope bytes and round trips (all tags, chunking, ord's
  duplicate/pushnum/even-tag flags), inscription id encoding, reveal signing and control
  block, parent layout and flow checks, recovery PSBT fields, sealed notes (recipients,
  passphrase, tampering, padding, key encoding), genesis scanning.
* `GBW_REGTEST_DATADIR=... cargo test -p bsty-ordinals --test regtest`: against
  GlobalBoost Core 25.1.0: text, image with CBOR metadata and metaprotocol to another
  wallet, inscribed coins never funding a commit, a frozen parent with two chained
  children (one a delegate), recovery by key path signed by Core alone, a private note,
  the messaging key, and a reinscription.
* `GBW_REGTEST_DATADIR=... cargo test -p globalboost-wallet --no-default-features inscribe_regtest`:
  the app's commands through Tauri's mock runtime, with the Ordinals server unreachable.
* `node tools/ordinals/crosscheck_ordpool.mjs <ordpool-parser package> <decoded tx JSON...>`:
  parses regtest reveals with `ordpool-parser`, the parser Ordpool uses. It read every
  test inscription as intended (content, content types, CBOR metadata, metaprotocol,
  parent and delegate ids, private note, reinscription).
* `src/modules/ordinals/inscribe.test.tsx` and the accessibility audit cover the screens.

## Viewing and selling

* `ord_content(path)` and `ord_save_content(path, destination)` give the wallet window the
  bytes of `/content/<id>`, `/draft/...` and `/unsealed/...` (8 MB to view, 64 MB to save).
* `market_review_offer(text)` and `market_sign_offer(expected, allow_external_payout)` back
  *Ordinals > List for sale*. Signing is `walletprocesspsbt` with
  `SINGLE|ANYONECANPAY`, `finalize=false` and no derivation paths. See the checks in
  [SECURITY.md](SECURITY.md).
* `market_review_purchase(text)` and `market_sign_purchase(expected, allow_external_receive)`
  back *Ordinals > Buy*. Signing is `walletprocesspsbt` with `DEFAULT`, finalised, without
  derivation paths.

## Resizing

`src/lib/imageResize.ts` comes from the BSTY Paper Wallet's art loader and Ordpool
GlobalBoost's resizer: longest side 1800 px, high-quality canvas smoothing, then quality and
size are lowered until the file fits 380,000 bytes. WebP is written where the web view can
(Windows), else JPEG, or PNG for transparency. Pictures that already fit, SVG and
animations are not touched.

`src/lib/videoResize.ts` plans like Ordpool GlobalBoost's `tools/video-resizer` (bitrate from
the size limit, then the largest picture it can carry), but records with the web view's own
`MediaRecorder` instead of HandBrake, so nothing has to be installed. It runs in real time.
Every recording has to open again before it can be used. Linux recordings are repaired
(`repairMp4`), and Linux cannot record sound with the picture. HandBrake makes sharper
files; the Inscribe screen shows the command for it.
