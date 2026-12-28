# GlobalBoost private rooms: what this copy of MiroTalk P2P changes

This directory is a modified copy of [MiroTalk P2P](https://github.com/miroslavpejic85/mirotalk)
2.4.31 (upstream commit `03c8c4683ad91e11ad74c34afc9ced29dca2200c`, 18 December 2026),
by Miroslav Pejic, licensed under the **GNU Affero General Public License v3.0** (see
[LICENSE](LICENSE)). The modifications were made by the GlobalBoost developers in
December 2026 and are under the same license.

It is two things:

- the **room server** (signaling, lobby, passwords, polls, breakout rooms) that you run
  yourself, for example at boostr.live, and
- the **room client** that the GlobalBoost Wallet ships inside the app and that the same
  server gives to people who join from a web browser.

Lines changed inside upstream files are marked `[GlobalBoost]`. The first commit of this
directory is the unmodified upstream import, so `git diff` against it shows every change.

## AGPL obligations in short

- Keep `LICENSE` and the copyright notices.
- If you run this server for other people, or ship this client to them (the wallet does),
  offer them the corresponding source code of the version you run. Publishing this
  repository, with your changes, and linking to it from the app and the server meets that.
- Upstream also sells a commercial license for people who cannot use the AGPL:
  <https://docs.mirotalk.com/sites/p2p/>.

This is a summary, not legal advice.

## 1. No recording, no capture

Removed from the client (`public/`):

| What                                                                                                                                                        | Where it was                                                                |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Recording of camera, screen and all participants' audio (`MediaRecorder`), pause, resume, save, the WebM repair helper and the audio mixer used only for it | `client.js`, `helpers.js`, `fixWebmDuration.js`                             |
| Record button, the Recording settings tab, the `R` shortcut, the "start/pause/resume/stop the recording" voice commands in every language                   | `client.html`, `client.js`, `voiceCommands.js`, `client.css`                |
| Snapshot of a participant's video tile, snapshot of the screen (`T` shortcut), "download annotated screen" as PNG or PDF                                    | `client.js`, `videoDrawing.js`, and the `html2canvas` and `jsPDF` libraries |
| Whisper transcription: the browser recorded microphone segments and uploaded them to the server                                                             | `whisperTranscription.js`, `client.js`, `client.html`                       |
| The translated strings of all of the above                                                                                                                  | `public/lang/*.json`                                                        |

Removed from the server (`app/`): the `getWhisperTranscription` socket event,
`app/src/lib/whisper.js`, the `whisper` section of the configuration and its environment
variables, `docker-compose-whisper.yml`. Upstream P2P has no other server-side recording.

Kept on purpose:

- `enforceNoCapture()` in `client.js` forces the record and snapshot button settings off
  after the server's button settings arrive, so no server can ask this client to show them.
- A participant who joins with a different MiroTalk client can still record there, and that
  client announces it to the room. This client still shows that announcement, as a warning.
- `captureStream()` is still used to _send_ a shared media file or a placeholder image to
  the room. Nothing writes a stream to disk.
- Browser speech recognition (Web Speech API) for live captions is kept. Where the
  browser or web view provides it, the browser vendor may process the audio in its cloud;
  it is off until the participant starts it.

What no video app can do: stop a participant from capturing their own screen with other
software, or from pointing a camera at it.

## 2. Private by default

- The lobby is on for every new room (`LOBBY_ENABLED`, default now `true`). The first
  participant is the presenter and admits the others; presenters can turn it off per room.
- `GET /gb/info` says what this server is (`fork`, `recording: false`, `analytics: false`,
  `lobby_default`). The GlobalBoost Wallet checks it before opening a room inside the app.
- `LOBBY_ENABLED=false` is set for the upstream test suite in `.mocharc.js`, because those
  tests assume rooms without a lobby.

## 3. No third parties

Opening a room contacts the room server and nobody else:

- Every browser library, icon font and web font is served from `public/vendor/`
  (`scripts/gb-vendor-libs.js` pins the versions and copies them from npm;
  `public/vendor/MANIFEST.json` lists name, version, license and SHA-256 of each file).
  Upstream loaded them from jsDelivr, cdnjs, unpkg, webrtc.github.io and Google Fonts.
- Removed: the analytics loader (`stats.js`, `/stats`, enabled by default upstream), the
  Google Translate widget (`translate.js`), GitHub button scripts, Gravatar lookups and
  the DiceBear avatar picker. The interface is translated only by the files in
  `public/lang/`.
- The emoji pickers get their emoji table from `public/vendor/emoji-mart/data/`.
- Virtual backgrounds, auto framing and hand-gesture reactions are **off**: they download
  MediaPipe from jsDelivr and model files from Google the first time they are used. To
  bring them back, serve those files yourself and flip the switch in
  `public/js/gbPrivate.js`, which explains the steps.
- The 17 stock animated camera backgrounds (40 MB of video) are not shipped. Your own
  image or video file still works as a camera background.

Still third-party if you turn them on in the server configuration: ChatGPT, chat
translation, GIF search (KLIPY), Sentry, ngrok, IP lookup, e-mail alerts, Mattermost,
OIDC. All are off by default. A YouTube link shared in a room is loaded from YouTube by
the participants who watch it; the GlobalBoost Wallet's room window blocks that.

## 4. Inside the GlobalBoost Wallet

`public/js/gbBridge.js` connects the room page to the wallet when the page runs inside
the app. In a normal browser it does nothing (there is no launch context). Inside the
wallet it:

- sends signaling and the few settings calls to the room server the wallet chose; the
  page itself is served by the app, so the two have different origins;
- applies the wallet's connection policy: direct, or relays only over TCP when Tor is on;
- joins with the room password from the wallet, and locks a new private room with it when
  this participant is the host (`gbOnJoined()` in `client.js`);
- reports joining, leaving and the number of participants, and closes the window instead
  of navigating when the participant leaves;
- opens no other site: an outside link in the chat is copied instead of opened;
- tells the wallet when the web view has no WebRTC, and then never joins the room.

Hooks in `client.js` are marked `[GlobalBoost]`: `gbRtcConfiguration()` at the one place
peer connections are created, `gbOnJoined()`, `gbPublicOrigin` for links people share,
and the wallet branches in `exitRoom()` and `openURL()`. The signaling library is now
`public/vendor/socket.io/` (upstream fetched it from the server at `/socket.io/`).

## 5. Wallet identity

People who join from the GlobalBoost Wallet with an invitation can prove it, and the
host can prove itself to them, without trusting this server. The wallet's documentation
(`docs/VIDEO_ROOMS.md`, "Who is in the room") has the whole design. In this copy:

- **A claim** is `{ id, fp, proof }`: the public name of an invitation, the SHA-256
  fingerprint of the WebRTC certificate of one visit, and an HMAC only a holder of the
  invitation can compute for that certificate. The wallet makes and checks claims; this
  software only carries them.
- **Server** (`app/src/gbIdentity.js`, `server.js`, `roomLobby.js`): a claim sent with
  `join` is reduced to exactly those three fields in their fixed shapes, or dropped. It
  is shown to presenters with the lobby list and to the room with the participant. The
  new `gbIdentity` socket event relays a claim to one participant of the same room with
  the real sender attached. The server cannot check or make a claim.
- **Client** (`public/js/gbBridge.js`, section 5): one certificate per visit, used for
  every peer connection; the claim is sent when joining; the host's lobby says whose
  invitation a waiting guest shows (`lobby.js` has a small `describePeer` hook); once a
  connection is negotiated, the claim counts only if the remote description names that
  certificate and no other; the host then answers with its own claim. A claim that the
  wallet accepts but that does not fit the connection is somebody replaying it, and the
  host closes that connection. Verified participants get a mark on their name
  (`.gbVerified` in `videoGrid.css`).
- In a normal browser none of this runs, and a participant without a claim is simply not
  verified.

## 6. Requests to the wallet

Inside the wallet the room page can ask the wallet's main window to show two things. It
cannot do either itself, and it is given no address, amount or balance:

- **Send a private tip:** the `gbTipBtn` button in `client.html` is hidden unless the
  wallet says the invitation allows tips. Pressing it sends `{ kind: 'tip' }`.
- **Keep as a private note:** an extra action on text chat messages (`gbKeepMessage()`),
  present only inside the wallet. It sends the message text and the sender's name.

Both go through `room_bridge_request`, the seventh and last wallet command this page
names. `tests/test-gbBridge.js` checks that list.

## Tests

```
npm install
npm test          # upstream suite plus the files below
```

- `tests/test-gbNoRecording.js`: source audit for recording and capture, the client
  guard, the configuration, and a running server (no analytics or upload endpoint, lobby
  on by default).
- `tests/test-gbNoThirdParty.js`: no remote script, style sheet, font or image in any
  page; `public/vendor` matches its manifest; avatars, emoji and translations stay local.
- `tests/test-gbBridge.js`: the wallet bridge without a browser, including the requests
  to the wallet and the list of wallet commands the page may name. The wallet repository
  also runs it against a real server and real WebRTC (`tools/rooms-e2e`).
- `tests/test-gbIdentity.js`: identity claims on the server (fixed shape, lobby list,
  relay only inside a room) and in the page (verified only for the connection's own
  certificate, a replayed claim closed, the lobby line).
- `tests/test-gbIce.js`: the relay list (several TURN addresses, a login that expires in
  the form coturn checks, the secret never sent, published or logged, `/gb/info` saying
  whether a TCP relay is offered).
- `tests/test-gbBrand.js`: no upstream name, logo or link in the pages and the defaults, the
  source code link on every page, and the license notice in the About box.
- `tests/test-chatMessageActions.js` (upstream) has one added case for the keep action.
- Removed with the features they tested: `test-recordingAudioMix.js`,
  `test-recordingExit.js`, `test-whisper.js`.

## 7. The relay list

`app/src/gbIce.js` builds the STUN and TURN list each participant receives; upstream
built one fixed list in `server.js`. Two additions, both off unless configured:

- `TURN_SERVER_URL` may list several addresses separated by commas. A room opened from
  the wallet with Tor on keeps only the TCP and TLS ones, so a server can offer UDP to
  everyone else and TCP to them.
- `TURN_SERVER_SECRET` (coturn's `static-auth-secret`) replaces the one user name and
  password every visitor received with a login per participant that expires after
  `TURN_SERVER_SECRET_TTL` seconds. The start-up log no longer prints TURN passwords.

`/gb/info` gained `relay_tcp` and `relay_udp` (true or false, no addresses). The wallet
repository's `deploy/room-server/` sets all of this up with coturn.

## 8. GlobalBoost's look and name

What people see is GlobalBoost's (Boostr video rooms), in the GlobalBoost Wallet's dark theme:

- **Pages around a room** (`newcall.html`, `waitingRoom.html`, `login.html`, `404.html`) are
  rewritten with one style sheet, `public/css/gbPages.css`. `customizeRoom.html` keeps its form
  and has its own colors in `customizeRoom.css`. No upstream name, logo, footer, social or
  sponsor links. Element ids and the scripts behind them are upstream's.
- **The room** (`client.html`, `client.js`, `client.css`): title, logo, invitation, e-mail and
  calendar texts. The default theme (`dark` in the settings, shown as "GlobalBoost") is the
  wallet's palette. The other themes are unchanged.
- **Defaults** in `config.template.js`, `.env.template` and `brand.js`, so a server without
  brand settings is GlobalBoost's too. Link previews use this server's own address (`HOST`).
- **App icons and the link preview image** (`public/images/pwa/`, `preview.png`,
  `globalboost-icon.png`). The font is Atkinson Hyperlegible, served from `public/vendor/`.
- **Links that led to upstream or others** are gone: the survey after leaving a room (off, no
  address), `/about` (upstream's documentation), the camera help link, a sponsor in `common.js`.

**Source code and license notice.** Each page links to the source code, and the room does in
_About_, which also keeps the author's copyright and the license notice. The AGPL asks for
both. If you run your own changes, point these links at your own source:
`grep -rl github.com/NetworksManager/globalboost-wallet public app`.

`newcall.html` does not load `brand.js`, which would replace its title, headings and button
labels with the server's settings. So `NEW_CALL_TITLE`, `NEW_ROOM_TITLE`, `NEW_ROOM_DESC` and
the `JOIN_*` labels have no effect on it: edit the HTML.

## Known gaps

- The landing page (`/`) still carries upstream's marketing text and sponsor logos. Point
  `/` at `/newcall` (the Caddy site in the wallet repository's `deploy/room-server/` does),
  or replace `public/views/landing.html`, before going public. `/privacy` still has
  upstream's text and footer; no page links to it. Write your own before you point to it.
- Signaling messages (offers, answers, the whiteboard, polls, file names) are readable by
  the server, as upstream. Identity claims make tampering with a verified connection
  detectable; they do not hide signaling. Encrypting signaling between host and guest
  with a key from the invitation is the next step (`docs/VIDEO_ROOMS.md`, "Toward fewer
  central parts").
- Merging upstream releases is manual: every changed line is marked `[GlobalBoost]`, and
  the recording audit in `tests/test-gbNoRecording.js` fails if recording code returns.
- Upstream `README.md` and `docs/` describe features this copy removed.
