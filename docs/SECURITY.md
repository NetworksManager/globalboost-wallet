# Security model

## What protects your coins

| Risk | Protection |
|---|---|
| Keys stolen from disk | Keys live only in GlobalBoost Core's encrypted descriptor wallet (or on hardware devices). The app never writes a private key. The paper wallet generates keys in memory and never stores them. |
| Signing the wrong thing | Every transaction is shown in the editor first: inputs, outputs, own/change marking, exact fee, inscription movement and warnings. Broadcasting asks for confirmation and runs `testmempoolaccept` first. |
| Losing an inscription | Inscribed coins are frozen, refused for normal sends, transfers use an explicit input/output layout, and every PSBT is traced with ord's FIFO rule; a transfer that would pay an inscription to fees is blocked. |
| Network observers | Built-in Tor with no fallback; the UI cannot open network connections (CSP); only Rust does, after applying the Tor policy. |
| Malicious inscription content | Served from a separate scheme with a strict CSP and `nosniff`; the CSP's `sandbox allow-scripts` directive keeps every document in an opaque origin even outside the viewer's iframe; a Permissions-Policy (and the iframe's `allow` list) turns off camera, microphone, location, USB, payments and clipboard; HTML only in `sandbox="allow-scripts"` iframes; SVG only as images; GET only; size cap 8 MB. |
| Inscribing: keys | The commit is funded and signed by GlobalBoost Core. Each commit output's Taproot internal key is a fresh key of the Core wallet. The envelope leaf is signed by a session key that exists only in memory, can only reveal that exact inscription, signs once with SIGHASH_DEFAULT and is wiped immediately; unsigned drafts and their keys are dropped after 30 minutes. Records on disk hold no key. See [INSCRIBING.md](INSCRIBING.md). |
| Inscribing: funds stuck between commit and reveal | Core alone can sweep a commit output back through the key path (PSBT with internal key, BIP-32 origin and merkle root). *Created by me > Recover funds* builds it for the normal review screen. Tested against GlobalBoost Core 25.1.0. |
| Inscribing: wrong transaction signed | The commit and every reveal are shown with the editor's analysis; every new inscription is traced to its output; the signed reveal is parsed again and must hold exactly the planned inscription; commit and reveals pass `testmempoolaccept` together before anything is sent; a PSBT that would pay a new inscription to fees is refused. Coins holding inscriptions never fund a commit, and new inscriptions are frozen at once. |
| Inscribing: linking you to an inscription | All traffic follows the Tor setting. The review shows whether the node relays only through a proxy, and *Only broadcast inscriptions over Tor* blocks broadcasting otherwise. Broadcast later (with jitter) hides the moment you made it. The review lists what becomes public, including the coins that paid for it. |
| Private notes | Encrypted on this computer (XChaCha20-Poly1305; content key wrapped per recipient with HKDF over secp256k1 ECDH, or Argon2id for a passphrase) before the transaction is built; the header is authenticated; sizes are padded. The wallet's messaging key comes from Core's deterministic signature, so its secret never leaves Core. Opened notes stay in memory and are cleared when the viewer closes or the wallet changes. |
| AI prompts leaking | Model servers must be on this computer (or the user's LAN when allowed); the Studio window's CSP allows only localhost; web search is opt-in. |
| A compromised web page inside the app | Window capabilities: the Studio window can call no commands; the main window only the listed ones. |
| Leaving the wallet for video calls | Boostr rooms open in the system browser, never inside the wallet window, so camera and microphone permissions stay with the browser. The only command involved builds `https://boostr.live/join/<name>` itself and accepts only names made of letters, digits, `-` and `_`, so the UI cannot use it to open any other site. A dialog explains what Boostr can see before each room opens; rooms can be turned off in Settings. |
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
* A Boostr room at an address shows Boostr that address together with your IP address, and
  anyone who knows the address can join. The browser does not use the wallet's Tor setting.
  The app says so before the room opens; private rooms avoid both.

## Reporting a vulnerability

Email Bruce@GlobalBoost.ai with "SECURITY" in the subject. Please do not open a public
issue for security problems. We aim to reply within 72 hours.
