# Video rooms inside the wallet

Private video rooms that open in their own window of GlobalBoost Wallet. Sound and
picture go straight between the people in the room. There is no recording. A room has
a password and a lobby, invitations travel as encrypted private notes, and the two
wallets in a call can check each other without trusting the room server.

This document says how it is built, what is peer to peer and what still needs a
server, how private notes and payments are used, how to run your own room server, and
what was tested.

Contents: [The pieces](#the-pieces) · [Peer to peer, and what needs a server](#peer-to-peer-and-what-needs-a-server) ·
[No recording](#no-recording) · [The room window](#the-room-window-is-kept-apart-from-the-wallet) ·
[Tor](#tor) · [Invitations](#invitations-are-private-notes) · [Identity](#who-is-in-the-room) ·
[Tips, payments, kept messages](#tips-payments-to-join-and-kept-messages) ·
[Your own room server](#run-your-own-room-server) · [Less central](#toward-fewer-central-parts) ·
[Platforms](#platforms) · [Tested](#tested) · [License](#license-of-the-room-software) · [Where the code is](#where-the-code-is)

## The pieces

```
 GlobalBoost Wallet (one app)                                   Room server (yours, or boostr.globalboost.ai)
┌──────────────────────────────────────────────┐               ┌──────────────────────────────┐
│ Main window        wallet UI, Meet on Boostr │               │ vendor/mirotalk, Node.js     │
│   │  rooms_* commands                        │               │  signaling (who is in which  │
│   ▼                                          │   signaling   │  room, offers and answers),  │
│ Rust backend       keys stay in Core         │  (WebSocket,  │  lobby, room password, polls │
│   rooms.rs         one room session, memory  │   over Tor    │                              │
│   bsty-rooms       policy, CSP, invitations, │   when Tor    │  never: audio, video, files, │
│   bsty-ordinals    proofs, private notes     │   is on)      │  chat, invitations, addresses│
│   ▲                                          │◀─────────────▶│                              │
│   │  room_bridge_* commands only             │               └──────────────────────────────┘
│ Room window        the room client, served   │
│   gbroom://        from inside the app       │◀══════════════▶ the other people in the room
└──────────────────────────────────────────────┘   audio, video, chat, files: WebRTC,
                                                    encrypted, computer to computer
```

* **The room client** is a modified copy of [MiroTalk P2P](https://github.com/miroslavpejic85/mirotalk)
  2.4.31, in `vendor/mirotalk/`. Its files are built into the app and served to the room
  window from the app's own `gbroom://` address. Nothing is downloaded when a room opens.
* **The room server** is the same software's server half. It introduces the participants
  to each other and keeps the lobby and the room password. Anyone can run one.
* **The wallet** decides how a room connects (Tor or not), opens the room window, seals
  and opens invitations, and makes and checks the proofs that say who is who.

## Peer to peer, and what needs a server

| What | How it travels | Who can read it |
|---|---|---|
| Audio, video, screen sharing | WebRTC (DTLS-SRTP), directly between the participants. Through a TURN relay only when a direct path is impossible, or when Tor is on (see [Tor](#tor)). | Only the participants. A relay carries it encrypted and cannot open it. |
| Chat (with reactions and edits), live captions, the shared editor, the contents of shared files | WebRTC data channels, directly between the participants, as in upstream MiroTalk. | Only the participants. |
| Whiteboard, drawing on a video, polls, quizzes, emoji and GIF reactions, the name and size of a shared file, room actions (lock, lobby, mute everyone) | Through the room server, as in upstream MiroTalk. | The participants and the room server. Use chat for anything the server should not see. |
| Signaling: who is in which room, connection offers and answers, the lobby, the room password check | WebSocket to the room server. | The room server. It sees the room name, the names people show, when they are there, and the address they connect from (a Tor address when Tor is on). |
| Invitations | A private note sealed for the invited wallet. As text over any channel, or as an inscription on the GlobalBoost chain. | Only the invited wallet and the host's. No server. |
| Identity proofs | Through the room server, as three fixed-shape fields. | Anyone in between can read them and nobody can make or reuse one. |
| Tip and payment addresses, amounts | Inside the sealed invitation. | Only the invited wallet and the host's. |
| Keys, balances, the wallet | Nowhere. | Nobody. The room window cannot reach them. |

So the one central part that remains is **signaling**. Everything a room server can and
cannot do:

* It can see the metadata listed above, refuse service, and add a participant to a room
  or let one past the lobby, because it is the lobby. That participant shows as *not
  verified*.
* It cannot hear or see a call, read an invitation, learn a payment address, make a
  participant look verified, or sit unnoticed between two wallets that verified each
  other (see [Who is in the room](#who-is-in-the-room)).

## No recording

Recording was removed from the room software, not hidden:

* The client has no recording code: no `MediaRecorder` use, no record button or
  settings tab, no keyboard shortcut or voice command for it, no snapshot of a video
  tile or of the screen, no "download annotated screen". The Whisper transcription
  feature, which recorded microphone segments and uploaded them to the server, is gone
  from client and server. `vendor/mirotalk/GLOBALBOOST.md` lists every removal.
* The server has no recording or upload endpoint. Upstream P2P had no other server-side
  recording.
* The wallet's room window removes the browser's `MediaRecorder` interface before any
  page script runs, so nothing else running in that window could record either.
* The wallet opens rooms inside the app only on a room server that answers
  `GET /gb/info` as this no-recording build. A stock MiroTalk server does not, and such
  rooms are offered in the web browser instead. This is the server's own statement. It
  catches mistakes; it does not make a dishonest server honest, and it does not need
  to, because the server never has the audio or video.
* If someone joins with other room software that can record and starts recording, that
  software announces it and the room shows the announcement.

What no video app can do: stop a person from capturing their own screen with other
software, or from pointing a phone at it.

## The room window is kept apart from the wallet

The room client is a large web application, so the wallet treats it as untrusted:

* **Its own window and its own address.** It is loaded from `gbroom://localhost`
  (`http://gbroom.localhost` on Windows), served by the app from files compiled into it.
  It is not the wallet's UI and shares no storage with it. The window is private
  (incognito) with its own data folder, and it cannot navigate anywhere else: leaving
  the room closes it.
* **Seven commands, nothing else.** Tauri capabilities give the room window only the
  `room_bridge_*` commands (`src-tauri/capabilities/room.json`). Each checks that the
  caller is the room window. With them it can: report joined, left and the number of
  participants; ask to be closed; ask for an identity proof or a check of one; and ask
  the main window to show the tip question or a chat message to keep. It gets no wallet
  command, no plugin, no file access and no events.
* **It is given no secrets.** Not a key, not an invitation token, not an address, an
  amount or a balance. It gets the room name, the room server, the name to show, the
  room password, the connection policy, and proofs that are good only for this room and
  this visit.
* **One outside host.** The Content-Security-Policy allows connections to the room
  server and to the app itself, and to nothing else. No frames, no `eval`, no forms.
  Inline event handlers are allowed, because upstream's pages are written with them;
  the pages themselves come only from the app. Links in chat are copied, never opened.
* **Permissions.** The web view may use the camera, the microphone and screen sharing
  in this window. Everything else (location, USB, payments, clipboard reading and so
  on) is refused. The operating system still asks for camera and microphone on its own
  the first time.

## Tor

The rule is the wallet's rule everywhere: **with Tor on, nothing goes around Tor
silently.** If the room cannot be opened through Tor, it is not opened, and the wallet
says why and offers the web browser, which the user then chooses knowingly.

| | Tor off | Tor on, relays only (default) | Tor on, direct calls |
|---|---|---|---|
| Signaling | Direct. The room server sees your IP address. | Through the wallet's Tor proxy. | Through the wallet's Tor proxy. |
| Media | Direct, relay as fallback. The people in the room see your IP address. | Only through a TURN relay over TCP or TLS. The people in the room see the relay's address, never yours. | Direct. The people in the room see your IP address. |
| Needs | Nothing. | The room server must offer a TURN relay over TCP or TLS. If it does not, nobody is connected and the wallet says so. | Nothing. |

Tor cannot carry UDP, which is why "relays only" exists. Whether the TCP connection
to the relay itself goes through Tor depends on the system's web view:

* **Windows (WebView2):** the room window is started with the Tor proxy, with no DNS
  lookups ahead of time, and with the setting that forbids WebRTC traffic outside the
  proxy (`disable_non_proxied_udp`). The wallet builds that whole command line itself
  (`bsty_rooms::launch::webview2_args`), because giving WebView2 any argument drops the
  proxy argument the Tauri runtime would otherwise add. None of this has been confirmed
  with a packet capture yet, so until it is, the wallet still tells the user that the
  relay may see their IP address. See [Tested](#tested).
* **Linux (WebKitGTK):** the room window uses the Tor proxy for signaling. The relay
  connection may go direct, so the relay's operator may see your IP address. The other
  participants still do not. The wallet states this before the room opens.
* **macOS (WKWebView):** a proxy for one window needs macOS 14 and a build with the
  `rooms-macos-proxy` feature. Without it, rooms with Tor on are not opened inside the
  wallet.

A room server on this computer (`localhost`) is reached directly, like the local node.
A `.onion` room server needs Tor on.

## Invitations are private notes

A host invites one person at a time, by their messaging key (`gbmsg1…`, found under
*Ordinals > Created by me > My messaging key*).

The invitation is a small JSON object (`crates/bsty-rooms/src/invite.rs`):

```
v, type          format version and "globalboost-room-invite"
room, server     where to go (the server's origin, nothing more)
password         the room password
token            32 random bytes: the secret behind the identity proofs
host_key         the host's messaging key
host_name, note  what the host calls itself, and one line of text
created, expires
pay              optional: { address, amount } (see tips and payments)
```

It is **sealed with the wallet's existing private notes** (`bsty_ordinals::sealed`:
XChaCha20-Poly1305, the content key wrapped for each recipient with HKDF over
secp256k1 ECDH), for the invited key and the host's own. The room code adds no
encryption and no key derivation of its own. Sizes are padded.

It then travels one of two ways. Either way no server reads it:

1. **As sealed text** (`gbinvite:…`), over any channel. The text is the ciphertext.
   The invited person pastes it under *Meet on Boostr > Invitations*.
2. **As a private note on the chain.** The Meet screen fills in *Ordinals > Inscribe*,
   where the usual review, fee and signing apply. The invited wallet finds it with
   *Look in my private notes*, or by opening the note under Ordinals. The chain shows
   that a sealed note went to that address and which coins paid for it. It never
   shows what the note says.

An opened invitation is treated as untrusted input: every field is bounded and
checked, and the room, the server and the password come from it directly. The main
window is told who it says it is from, the room and the server. It is not given the
token, and inside the wallet not the password either.

What an invitation does **not** prove: who sealed it. Private notes have no sender
signature. The invitation shows the sender's messaging key for the user to compare
with the one they know. An invitation that names a different room server than the one
in Settings says so, and the wallet opens it only if that server is a no-recording
build.

Plain invitations (link and password as text) still exist for people without the
wallet. They join from a web browser, wait in the lobby, and show as not verified.

## Who is in the room

The room server tells everyone who is in a room, and a server can lie. So the wallets
check each other (`crates/bsty-rooms/src/proof.rs`, `vendor/mirotalk/public/js/gbBridge.js`):

1. Each room window makes one WebRTC certificate for the visit. WebRTC encrypts every
   connection with it and refuses a connection whose certificate does not match the
   fingerprint in the session description.
2. A guest who joined with an invitation asks the wallet for a **claim**:
   `HMAC-SHA256(token, "globalboost-room/v1/guest" ‖ 0 ‖ length ‖ room ‖ fingerprint)`,
   with the invitation's public name (derived from the token by SHA-256) and the
   fingerprint. The token stays in the wallet. The wallet makes claims for one
   certificate per visit and refuses a second.
3. The claim goes with the request to join. The host's wallet, which made the token,
   checks it. The lobby then shows **whose invitation it is**, under the name the host
   gave that person, whatever name the guest typed.
4. When the connection is negotiated, the host's room window compares the fingerprint
   in the claim with the certificate the connection really uses. If they match, the
   person holding that invitation is at the other end, with nobody in between, and
   their picture gets a green mark: *Invited: Alice*.
5. The host answers with its own claim (`…/host`) for the same invitation. The guest's
   wallet checks it the same way: *Sent your invitation*.

A claim copied onto another connection cannot match that connection's certificate.
The host's room window closes such a connection and says so. The room server only
passes claims on, in a fixed shape (16, 95 and 64 characters), and cannot make one.

Limits, stated plainly:

* *Verified* means "holds the invitation I sealed for that key". If the invited person
  passes their invitation on, the other person is verified as them.
* *Sent your invitation* means the sender of the invitation, not a name. See above:
  compare the key.
* Guests do not verify each other. Only host and guest share a secret.
* People who joined with a plain link, from a browser, or from other software are
  never verified. The host admits them knowingly.
* The lobby is kept by the room server. A dishonest server can let someone in. It
  cannot give them the mark.

## Tips, payments to join, and kept messages

These reuse the wallet's Send and Inscribe screens. The room window can only **ask**:
the main window shows the question, and after a yes the usual screen still asks for
review and confirmation.

**An address inside the invitation.** When making an invitation, the host can tick
*Let them send me a private tip* or enter an amount under *Ask for a payment to join*.
The wallet then gets a new receive address from GlobalBoost Core for that one
invitation and puts it, with the amount, inside the sealed invitation.

* The room server never sees an address or an amount.
* No two invited people get the same address, so their payments are not tied to each
  other on the chain by a shared address.
* The invited wallet shows what is asked, and *Pay in Send* or *Send a private tip*
  opens Send with the address (and amount) filled in. The user chooses coins and
  confirms there. Broadcasting follows the wallet's Tor setting like any payment.
* **Payments to join are not enforced by anything.** The host presses *Check payments*
  to see what has arrived at each invitation's address, unconfirmed and confirmed, and
  admits people from the lobby as before. The lobby line in the room window says only
  "you asked for a payment". Amounts stay in the main window.
* The tip button in the room sends the wallet a request with nothing in it but "tip".
  The address comes from the invitation the wallet holds.

A payment is a normal GlobalBoost transaction: it is visible on the chain as a payment
to a new address. What this design avoids is everything beyond that. The Send screen
uses PayJoin when a payment link offers it; an invitation carries an address and no
PayJoin endpoint, because a wallet that hosts a room does not run one. The invitation
field holds any address Send accepts, so a silent payment address can go there when
Send can pay one (today it recognizes them and says it cannot), with no change to rooms.

Hosts tipping guests, and guests tipping each other, are not built. A guest can send
an address in the chat.

**Kept chat messages.** Each text message in the room chat has *Keep as a private
note*. The wallet shows the text (cleaned of control and text-reordering characters,
at most 4,000 characters), and on yes fills in *Ordinals > Inscribe* as a private note
that only this wallet can open. Inscribing costs a fee and is permanent, which is why
it is never automatic. Files are not kept this way.

## Run your own room server

The room server is in this repository, in `vendor/mirotalk/`. It was tested here with
Node.js 22 and 24; upstream's Docker image uses Node.js 24.

**On a server that already runs the ordpool explorer**, [`deploy/room-server/`](../deploy/room-server/README.md)
does all of the steps below with one script: the room server in Docker with no port of
its own, a site in the explorer's web server, and a relay (coturn) with logins that
expire. The same folder has what another kind of server needs (a compose file, a Caddy
site, a coturn configuration) and two tests that run without a server.

By hand:

```sh
cd vendor/mirotalk
npm ci
cp .env.template .env
cp app/src/config.template.js app/src/config.js
# in .env: set JWT_KEY (openssl rand -hex 32), HOST, and the TURN settings below
npm start                      # listens on PORT (3000)
curl -s http://localhost:3000/gb/info
# {"fork":"globalboost-private-rooms","recording":false,"analytics":false,"lobby_default":true,…}
```

Then:

1. **Put it behind HTTPS.** Use a reverse proxy (Caddy, nginx) that also forwards
   WebSockets, and set `TRUST_PROXY=true`. The wallet accepts `https://` servers, and
   `http://` only for this computer or a `.onion` address.
2. **Offer a TURN relay over TCP or TLS** if anyone will use rooms with Tor on, or
   from networks that block direct calls. `deploy/room-server/turnserver.conf.template`
   is a coturn configuration made for this. In `.env`: `TURN_SERVER_ENABLED=true` and
   `TURN_SERVER_URL`, which in this copy may list several addresses separated by commas,
   for example `turn:rooms.example.org:3478?transport=udp,turn:rooms.example.org:8443?transport=tcp`
   (rooms opened with Tor on keep only the TCP and TLS ones). Then either a user name and
   password, which every visitor receives and which never change, or better
   `TURN_SERVER_SECRET` set to coturn's `static-auth-secret`: each participant then gets a
   relay login that expires (`vendor/mirotalk/app/src/gbIce.js`). Use your own STUN server
   too, or none: a public one learns the IP address of everyone who uses it.
   `/gb/info` says whether a TCP relay is offered (`relay_tcp`).
3. **Keep the lobby on** (`LOBBY_ENABLED=true`, the default in this copy).
4. **Point the wallet at it:** *Settings > Video rooms > Room server*, then *Save and
   check this server*.
5. **Replace the landing page** before making it public. `/` still shows upstream's
   marketing page. Redirect `/` to `/newcall`, or replace `public/views/landing.html`.
6. **Publish your source.** The room software is under the AGPL: if you run a modified
   copy for other people, offer them its source (see [License](#license-of-the-room-software)).

A room server can also be a Tor onion service: point the service at the server's
port and enter the `http://….onion` address in Settings. Wallets then need Tor on.

The server's configuration has optional features that contact other companies
(ChatGPT, GIF search, Sentry, ngrok, e-mail alerts, OIDC). All are off by default.
Leave them off for private rooms.

## Toward fewer central parts

Signaling is small: a few kilobytes to introduce two computers. The design keeps it
replaceable:

* **Today:** any room server, including one on your own computer or behind an onion
  address. Invitations name their server, so a group can use its own.
* **The invitation already carries a shared secret.** A next step is to encrypt the
  signaling messages between host and guest with a key derived from the invitation
  token. The room server would then relay data it cannot read, and the claims in
  [Who is in the room](#who-is-in-the-room) would bind to that encrypted exchange.
* **No server at all for two people:** the connection offer and answer can themselves
  travel as private notes (sealed text pasted back and forth, or inscriptions). This
  is slow and needs both people to act, so it suits a call planned ahead. The pieces
  exist: sealed notes, the invitation format and the certificate check.
* **Signaling over Tor onion services run by the wallet itself**, each host being its
  own rendezvous point. Arti is already in the wallet. Onion service support in Arti
  is what this waits for.

None of these change the room client's media path, which is already peer to peer.

## Platforms

| | Inside the wallet | Notes |
|---|---|---|
| Windows 10 and 11 (WebView2) | Yes | Tor: the window is started with the proxy and with WebRTC confined to it. Not confirmed on a real system yet. |
| macOS (WKWebView) | Yes. With Tor on: macOS 14 and the `rooms-macos-proxy` build feature. | The app declares camera and microphone use (`Info.plist`, `Entitlements.plist`). |
| Linux (WebKitGTK) | **Only where the system's WebKitGTK has WebRTC.** Debian and Ubuntu builds do not. | The room window finds this out before joining, closes itself, and the wallet offers the web browser. It never joins as a participant nobody can see or hear. |

Where a room cannot open inside the wallet, the browser path is offered, never taken
silently: the browser does not use the wallet's Tor, has no identity checks, and a
room started there has no password. An invitation still opens in the browser on
request and shows the password to type.

## Tested

What was run for this version, and what was not. Commands are in
[TESTING.md](TESTING.md).

| What | Result |
|---|---|
| Room software (`vendor/mirotalk`, `npm test`): upstream's suite plus recording audit, no third parties, the wallet bridge, identity claims on the server and in the page, the relay list with expiring logins | 1,122 passing |
| `bsty-rooms`: policy, CSP, launch script, the Windows web view's command line, invitation rules, proofs against fixed values computed independently | 41 passing |
| Wallet backend: sessions verifying each other, invitations sealed with real private notes, room requests, the room window's capability file, serving the embedded client | 34 passing |
| Wallet UI: start, join, invitations, payments, tips, kept messages, fallbacks | 107 passing (35 for rooms) |
| `tools/rooms-e2e`: real room server, the embedded client with the app's policy and start-up script, **real WebRTC between Chrome pages** | 19 passing |
| `deploy/room-server/test/local.sh`: the room server as deployed (the compose file's environment, Node.js 24), behind Caddy with the explorer's site beside it, with coturn 4.6.1 and the rendered configuration; `check.sh`; the browser tests again through that web server plus **a call in which both sides may only use the TCP relay** | All checks, 20 browser tests passing |
| `deploy/room-server/test/install-flow.sh`: `install.sh` and `uninstall.sh` through 15 situations with stand-ins for Docker, systemd and the network (what is changed in which order, and what is left alone when something is wrong) | 71 passing |
| Accessibility (axe-core, WCAG A and AA, dark and light) including the new room screens | 58 page checks, 0 violations |
| The real app on Linux (Ubuntu 24.04, WebKitGTK 2.52): the room window opens on a local room server and loads the embedded client, the bridge works, the recording interface is absent, missing WebRTC is detected and reported, and the window closes without joining | Run by hand, again after the last change |

The browser tests include: a stranger without the password is kept out, a guest waits
in the lobby, media flows directly, no recording interface or control exists, only the
room server and the app are contacted, the policy blocks other hosts and `eval`, both
wallets verify each other, a copied claim is closed by the host, and the tip and keep
buttons send requests with no address or amount.

**Not tested, and to check before a release:**

* A real call inside the app on **Windows** and on **macOS**. The Rust code for those
  web views compiles in CI terms only: it was not built or run on those systems here.
  Checklist: open a private room, allow camera and microphone, join from a second
  computer with an invitation, see both marks, share the screen, leave.
* **Tor with a TURN relay, inside the app.** A relay-only call over TCP through a real
  coturn works between Chrome pages (above). Not tested: the same call in the app's own
  web view with Tor really on, and through Tor to a relay on the internet. On Windows,
  that no traffic and no DNS lookup (room server name, relay name) leaves outside the Tor
  proxy: watch with a packet capture, then set `confinement_confirmed` in
  `src-tauri/src/rooms.rs`. On Linux, that the room window's signaling really goes
  through the proxy.
* **The deployment on a real server:** building the Docker image, `install.sh` against a
  real Docker and systemd, a real certificate, and firewalls. The parts were tested
  separately on one machine; the script has not run on a server.
* A Linux system whose WebKitGTK has WebRTC.
* A room server at a `.onion` address.
* The on-chain invitation end to end on a real node (the inscribe flow itself is tested
  on regtest; the invitation content was tested with real sealing, not broadcast).
* PayJoin and silent payments with rooms. Tips and payments to join go to a new address
  made for one invitation and are sent from the normal Send screen. That screen uses
  PayJoin when a payment link offers it (`pj=`), which needs the receiver to run a PayJoin
  endpoint; a wallet that hosts a room does not run one, so a tip is an ordinary payment
  to an address nobody has seen before. Silent payment addresses are recognized by the
  wallet but cannot be paid or received yet (they need support in GlobalBoost Core), so
  invitations do not carry one.

## License of the room software

`vendor/mirotalk/` is a modified copy of MiroTalk P2P by Miroslav Pejic, under the
**GNU Affero General Public License v3.0**. The modifications are under the same
license. The rest of the wallet is MIT.

* `vendor/mirotalk/LICENSE` and the copyright notices stay. `vendor/mirotalk/GLOBALBOOST.md`
  lists every change, and changed lines are marked `[GlobalBoost]`. The first commit of
  that folder is the unmodified upstream copy, so `git diff` shows all of it.
* Shipping the client inside the wallet, and running the server for other people, both
  mean offering the corresponding source. This repository is that source.
* Whether shipping an AGPL component inside an MIT application fits your release plans
  is a decision for the project and its counsel. Upstream also sells a commercial
  license. This section is a summary, not legal advice.

## Where the code is

```
vendor/mirotalk/                  the room software (AGPL): server and client
  GLOBALBOOST.md                  every change to upstream, and why
  public/js/gbBridge.js           the room page's side of the wallet bridge
  public/js/gbPrivate.js          switches for features that would contact third parties
  app/src/gbIdentity.js           the fixed shape of an identity claim on the server
crates/bsty-rooms/                no secrets, no I/O except the server probe
  policy.rs                       what a room does when Tor is on
  csp.rs, launch.rs, assets.rs    the room window's policy, start-up script and files
  invite.rs, proof.rs             invitations and identity proofs
  probe.rs                        asks a room server whether it is the no-recording build
src-tauri/src/rooms.rs            the room session, the gbroom scheme, the room window
src-tauri/src/commands/rooms.rs   rooms_* (main window) and room_bridge_* (room window)
src-tauri/capabilities/room.json  what the room window may call
src/modules/boostr/               Meet on Boostr: rooms, invitations, payments, questions
tools/rooms-e2e/                  browser tests with real WebRTC
```
