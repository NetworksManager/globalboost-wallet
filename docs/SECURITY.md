# Security model

## What protects your coins

| Risk | Protection |
|---|---|
| Keys stolen from disk | Keys live only in GlobalBoost Core's encrypted descriptor wallet (or on hardware devices). The app never writes a private key. The paper wallet generates keys in memory and never stores them. |
| Signing the wrong thing | Every transaction is shown in the editor first: inputs, outputs, own/change marking, exact fee, inscription movement and warnings. Broadcasting asks for confirmation and runs `testmempoolaccept` first. |
| Losing an inscription | Inscribed coins are frozen, refused for normal sends, transfers use an explicit input/output layout, and every PSBT is traced with ord's FIFO rule; a transfer that would pay an inscription to fees is blocked. |
| Network observers | Built-in Tor with no fallback; the UI cannot open network connections (CSP); only Rust does, after applying the Tor policy. |
| Malicious inscription content | Served from a separate scheme with a strict CSP and `nosniff`; the CSP's `sandbox allow-scripts` directive keeps every document in an opaque origin even outside the viewer's iframe; a Permissions-Policy (and the iframe's `allow` list) turns off camera, microphone, location, USB, payments and clipboard; HTML only in `sandbox="allow-scripts"` iframes; SVG only as images; GET only; size cap 8 MB. Text, images, audio, video and PDF bytes reach the wallet window over IPC and are shown as text or `data:`/`blob:` media. PDFs are parsed by the bundled pdf.js inside a sandboxed frame that may not load or connect to anything. HTML documents are shown with `https://<explorer>/content/<id>` shortened to `/content/<id>`, so they load other inscriptions from the configured Ordinals server and no other host is contacted, and with one small script of the wallet's own that runs inside the same sandbox (`src-tauri/src/htmlview.rs`). On-chain content is sent with `Access-Control-Allow-Origin: *`, because a sandboxed page has the origin `null`; drafts and opened private notes are not, so no page can read them. Lists show HTML with scripts off. *Save a copy* writes the original bytes, HTML and SVG as `.txt` and unknown types as `.bin`. |
| A crafted marketplace offer | `SINGLE|ANYONECANPAY` on the wrong PSBT can give coins away, so *List for sale* signs only an unsigned PSBT with exactly one input and one output. The coin is looked up on the node (not taken from the PSBT), must be this wallet's Taproot coin, hold an inscription the wallet knows, and be paid at least its own value. A payout outside the wallet needs a separate tick. The offer is reviewed again just before signing. |
| A crafted purchase | *Buy* signs only a transaction with exactly one input signed as a sell offer, every other input a plain, unfrozen coin of this wallet, and no payment besides the seller's price. Every coin is looked up on the node; the inscription on the seller's coin comes from the Ordinals server and is traced to the output it lands in. A receiving address outside the wallet needs a separate tick. The signature covers the whole transaction (`SIGHASH_DEFAULT`), and the finished transaction must pass `testmempoolaccept` before the signed PSBT is shown. A command pasted from a website is never run: only its PSBT is read. |
| Inscribing: keys | The commit is funded and signed by GlobalBoost Core. Each commit output's Taproot internal key is a fresh key of the Core wallet. The envelope leaf is signed by a session key that exists only in memory, can only reveal that exact inscription, signs once with SIGHASH_DEFAULT and is wiped immediately; unsigned drafts and their keys are dropped after 30 minutes. Records on disk hold no key. See [INSCRIBING.md](INSCRIBING.md). |
| Inscribing: funds stuck between commit and reveal | Core alone can sweep a commit output back through the key path (PSBT with internal key, BIP-32 origin and merkle root). *Created by me > Recover funds* builds it for the normal review screen. Tested against GlobalBoost Core 25.1.0. |
| Inscribing: wrong transaction signed | The commit and every reveal are shown with the editor's analysis; every new inscription is traced to its output; the signed reveal is parsed again and must hold exactly the planned inscription; commit and reveals pass `testmempoolaccept` together before anything is sent; a PSBT that would pay a new inscription to fees is refused. Coins holding inscriptions never fund a commit, and new inscriptions are frozen at once. |
| Inscribing: linking you to an inscription | All traffic follows the Tor setting. The review shows whether the node relays only through a proxy, and *Only broadcast inscriptions over Tor* blocks broadcasting otherwise. Broadcast later (with jitter) hides the moment you made it. The review lists what becomes public, including the coins that paid for it. |
| Private notes | Encrypted on this computer (XChaCha20-Poly1305; content key wrapped per recipient with HKDF over secp256k1 ECDH, or Argon2id for a passphrase) before the transaction is built; the header is authenticated; sizes are padded. The wallet's messaging key comes from Core's deterministic signature, so its secret never leaves Core. Opened notes stay in memory and are cleared when the viewer closes or the wallet changes. |
| AI prompts leaking | Model servers must be on this computer (or the user's LAN when allowed); the Studio window's CSP allows only localhost; web search is opt-in. |
| A compromised web page inside the app | Window capabilities: the Studio window can call no commands; the main window only the listed ones. |
| Video rooms: a large web app next to a wallet | The room client runs in its own window, from its own `gbroom://` address, private and without history. It can call seven `room_bridge_*` commands and nothing else: no wallet command, plugin, file or event. It is given no key, invitation token, address, amount or balance. Its Content-Security-Policy allows one outside host, the room server; it cannot navigate, open links, or frame anything. Camera, microphone and screen sharing are the only permissions the web view grants it. |
| Video rooms: being recorded | The room software has no recording code, on the client or the server, and the room window removes the browser's `MediaRecorder` before any script runs. Rooms open inside the wallet only on a room server that says it is the no-recording build. Other people can still capture their own screen. |
| Video rooms: the room server | It introduces the participants and keeps the lobby and the password. It never gets audio, video, chat or files (WebRTC, encrypted between the participants), invitations (private notes), or payment addresses (inside the invitations). It can see who is in which room and when, and it can let someone into a room; it cannot make them look verified. |
| Video rooms: someone pretending to be your guest or your host | Invitations are sealed for one messaging key and carry a random token. Each wallet proves it holds the invitation for the WebRTC certificate of that visit; the other wallet checks the proof and the room page checks the certificate the connection really uses. A proof copied to another connection does not fit and the host's window closes that connection. The room window gets proofs only, for one certificate per visit. |
| Video rooms: the room asking the wallet to pay | The room window cannot send or inscribe. "Send a private tip" and "Keep as a private note" raise a question in the main window, one at a time; the tip request carries no address and no amount (the address is in the sealed invitation the wallet holds). After a yes, the normal Send or Inscribe screen still asks for review and confirmation. |
| Video rooms and Tor | With Tor on, signaling goes through the wallet's Tor proxy or the room does not open. Calls use relays only (TURN over TCP or TLS) unless the user chooses direct calls, so the other people never see the IP address. Nothing falls back to a direct connection or to the browser by itself. |
| Leaving the wallet for video calls | Where a room cannot open inside the wallet, or when the user chooses it, the room opens in the system browser. The command involved builds `<room server>/join/<name>` itself from the validated room server in Settings and accepts only names made of letters, digits, `-` and `_`, so the UI cannot use it to open any other site. A dialog explains what the room server can see before each room opens; rooms can be turned off in Settings. |
| The built-in node | It runs as your user with its own data folder. RPC listens on 127.0.0.1 only, on a port of its own, with a fresh cookie password each start that only your user can read. It accepts no incoming peer connections (`-listen=0`). With Tor on, the wallet waits for Tor and starts the node with `-proxy`, so every peer connection and seed lookup goes through Tor; it never starts the node without Tor while Tor is on. |
| Tampered node or miner binaries | Installers carry `globalboostd` and `bsty-miner` built by GitHub Actions, the node from the GlobalBoost Core tag pinned in `src-tauri/binaries/CORE_REF` and the miner from the bsty-miner commit pinned in `src-tauri/binaries/MINER_REF` (a full commit hash, so it cannot move), never downloaded at run time. Each build is smoke-tested (the miner's `make check` and known-answer self-test, a short bench sweep, and real regtest mining) before it goes into an installer, and the installers are covered by `SHA256SUMS.txt`. |
| Mining without exposing keys | Starting the node or the miner never needs the wallet password. Solo mining pays an address the node already knows, or one you enter, which is checked before mining starts. |
| Miner tuning changing the system | The bench sweep only measures. *Huge page setup* runs `bsty-miner --setup-hugepages` only when you select it; without root or administrator rights it only explains the steps. If the wallet does have those rights, bsty-miner applies them (Linux: reserves `vm.nr_hugepages` until reboot; Windows: grants "Lock pages in memory" to the current account) and the result says so. CI's smoke test never runs it. |
| Linking payments to your IP address | *Only broadcast over Tor* (Settings, or per transaction) refuses to broadcast unless the node reaches its peers only through Tor. Checked with `getnetworkinfo` before every such broadcast. |
| PayJoin: a dishonest receiver | Keys never leave Core: the receiver's inputs must arrive finalized, so Core only signs the payer's own inputs, which must be exactly the original's. The proposal passes BIP78's sender checklist before Core sees it: same version, lock time and sequences; no key paths or partial signatures; payer inputs all present and unsigned; receiver inputs signed and of the payer's type; every payer output kept; the payment output may only grow (output substitution is always disabled); at most `maxadditionalfeecontribution` (the fee of one payer-type input at the original rate) taken from the change, and only for fees; total fee and fee rate not lower. The signed result is compared with the checked proposal again and passes `testmempoolaccept`. Endpoints must be https or .onion; with Tor on the request goes through Tor. Any failure sends the original transaction (or nothing, if the fallback is off). |
| Typos in addresses | Checksums verified as you type; Bitcoin and other-network addresses rejected with clear messages; addresses shown in groups of four. |

## Recommendations for users

* Use the built-in node, or GlobalBoost Core on the same computer with cookie authentication.
* For a remote node, create a dedicated user with `rpcauth` and restrict it with
  `rpcwhitelist` to the wallet and read calls the app uses; reach it over its .onion
  address. Never expose RPC to the internet without Tor or a VPN.
* Encrypt the wallet with a strong password and keep two offline backups.
* Use full-disk encryption: labels and settings are stored unencrypted for now.

## Known limitations

* Labels and settings (including an RPC password, if used) are not encrypted at rest yet
  (see the implementation plan, phase 5).
* Hardware wallets display Bitcoin-style addresses and units for BSTY.
* `freezePrototype` is off because a UI dependency writes to `Object.prototype`;
  re-enable it once dependencies allow.
* Strings holding passwords are not zeroized in the UI's JavaScript memory (this includes
  private-note passphrases and the note text before it is sealed).
* Inscribing: the session key lives in the app's memory from Prepare until Sign (at most
  30 minutes). Anyone who could read that memory could only reveal the planned inscription
  to its planned destination, but could take the commit output's postage and fee.
* Inscribing: a reveal cannot be fee-bumped (its key is gone); bumping the commit makes
  the reveal invalid and needs *Recover funds*. Some hardware wallets refuse the key-path
  signature with a script-tree tweak that recovery uses.
* The inscription records file (app data folder) is not encrypted: it holds the signed
  transactions, the content of public inscriptions, and the real content type of private
  notes (never their content or any key).
* The messaging key can be recreated by anything that can ask Core to sign the fixed
  message with the wallet's first legacy key; only sign that message in this wallet.
* Private notes reveal that a note exists, its padded size, the number of keys that can
  open it and its receiver; a passphrase is only as strong as its length.
* PayJoin: the receiver learns the payer's inputs (as with any payment) and, without Tor,
  the payer's IP address. A receiver that refuses or misbehaves gets the ordinary
  transaction, which it could broadcast anyway. PayJoin receiving is not available yet.
* Silent payment (stealth) addresses and MuSig2 are not supported yet: both need
  GlobalBoost Core support so keys stay in Core (see the implementation plan).
* Pool mining connects straight to the pool, not through Tor, and `stratum+tcp` is not
  encrypted: the pool and the network see your IP address and your payout address. The
  Miner screen says so when Tor is on.
* Windows Security or another antivirus may flag `bsty-miner` or `globalboostd`, as it does
  most CPU miners. The help explains how to allow them again in Windows Security.
* A Boostr room at an address shows the room server that address together with your IP
  address (a Tor address when Tor is on and the room is inside the wallet), and anyone who
  knows the address can ask to join. The browser does not use the wallet's Tor setting.
  The app says so before the room opens; private rooms avoid both.
* Video rooms: a private note does not prove who sealed it, so an invitation shows the
  sender's messaging key to compare, and "Sent your invitation" in a room means the
  sender of that invitation, whoever that is. Guests do not verify each other. An
  invited person can pass their invitation on.
* Video rooms: the lobby and the room password are kept by the room server. A dishonest
  server can let someone in, or read the whiteboard, polls and file names (not chat or
  file contents). Look for the verified mark when it matters.
* Video rooms: on Linux with Tor on, the relay connection may not go through Tor, so the
  relay's operator may see your IP address (the other participants do not). On Windows
  the room window is started with the proxy and with WebRTC confined to it, but neither
  that nor the absence of DNS lookups outside Tor has been confirmed with a packet
  capture, so the wallet gives the same warning there. In-app rooms have not been run on
  Windows or macOS yet (see VIDEO_ROOMS.md, "Tested").
* Video rooms: a payment to join or a tip is an ordinary transaction to a fresh address.
  The chain shows it like any payment. PayJoin and silent payments are not part of Send
  in this version.
* Video rooms: invitations, their tokens and room passwords are in the app's memory
  while the room is open. When a host sends an invitation as a private note on the
  chain, its content passes through the main window on its way to Inscribe.
* The room software (`vendor/mirotalk/`) is a large third-party code base under the
  AGPL. Upstream fixes have to be merged by hand: see its `GLOBALBOOST.md`.

## Reporting a vulnerability

Email Bruce@GlobalBoost.ai with "SECURITY" in the subject. Please do not open a public
issue for security problems. We aim to reply within 72 hours.
