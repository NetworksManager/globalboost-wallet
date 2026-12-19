'use strict';

// [GlobalBoost] Private rooms: proof that this build cannot record.
//
//   npx mocha tests/test-gbNoRecording.js
//
// Three layers are checked:
//   1. Source audit: nothing shipped to the browser, and nothing in the server, names the
//      recording APIs, the removed controls or the removed upload endpoints.
//   2. Behaviour of the client guard: button settings sent by any server (including a stock
//      MiroTalk server that says "show the record button") cannot bring a control back.
//   3. A running server: no analytics endpoint, no transcription upload event, button
//      settings that keep recording off whatever the environment says, lobby on by default.

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { spawn, spawnSync } = require('child_process');
const { io } = require('socket.io-client');

const ROOT = path.join(__dirname, '..');
const PUBLIC = path.join(ROOT, 'public');
const SERVER = path.join(ROOT, 'app', 'src', 'server.js');

function walk(dir, out = []) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full, out);
        else out.push(full);
    }
    return out;
}

const rel = (file) => path.relative(ROOT, file).split(path.sep).join('/');
const isText = (file) => /\.(js|mjs|html|css|json|svg)$/.test(file);

// Vendored third-party libraries are checked separately (see the allow list below).
const ownBrowserFiles = walk(PUBLIC).filter((file) => isText(file) && !rel(file).startsWith('public/vendor/'));
const serverFiles = walk(path.join(ROOT, 'app')).filter(
    (file) => file.endsWith('.js') && path.basename(file) !== 'config.js' // config.js is a local, untracked copy
);

describe('[GlobalBoost] no recording', () => {
    describe('source audit', () => {
        // The browser recording API, and every name the removed feature used.
        const forbidden = [
            /\bMediaRecorder\b/,
            /\bmediaRecorder\b/,
            /\brecordedBlobs\b/,
            /\brecordStreamBtn\b/,
            /\brecordingActionBtn\b/,
            /\btabRecording\b/,
            /\bstartStreamRecording\b/,
            /\bstopStreamRecording\b/,
            /\bMixedAudioRecorder\b/,
            /\bFixWebmDuration\b/,
            /\bsnapshotRoom\b/,
            /\bsnapshotRoomBtn\b/,
            /\btakeSnapshot\b/,
            /\bhandleVideoToImg\b/,
            /\bgetWhisperTranscription\b/,
            /\bwhisperTranscription\b/,
            /\brecSync\b/,
            /\bhtml2canvas\b/,
            /\bcaptureSnapshot\b/,
            /\bdownloadSnapshot\b/,
            /stats\.mirotalk\.com/,
        ];

        it('ships no file that names a recording API, a removed control or a removed endpoint', () => {
            const hits = [];
            for (const file of [...ownBrowserFiles, ...serverFiles]) {
                const text = fs.readFileSync(file, 'utf8');
                for (const pattern of forbidden) {
                    if (pattern.test(text)) hits.push(`${rel(file)}: ${pattern}`);
                }
            }
            assert.deepEqual(hits, []);
        });

        it('does not ship the recording-only files', () => {
            for (const gone of [
                'public/js/helpers.js',
                'public/js/fixWebmDuration.js',
                'public/js/whisperTranscription.js',
                'public/js/stats.js',
                'app/src/lib/whisper.js',
                'docker-compose-whisper.yml',
            ]) {
                assert.equal(fs.existsSync(path.join(ROOT, gone)), false, gone);
            }
        });

        it('loads no removed script from any page', () => {
            for (const file of walk(path.join(PUBLIC, 'views'))) {
                const html = fs.readFileSync(file, 'utf8');
                for (const script of ['helpers.js', 'fixWebmDuration.js', 'whisperTranscription.js', 'stats.js']) {
                    assert.equal(html.includes(`js/${script}`), false, `${rel(file)} loads ${script}`);
                }
            }
        });

        it('has no record, snapshot or Whisper control in the room page', () => {
            const html = fs.readFileSync(path.join(PUBLIC, 'views', 'client.html'), 'utf8');
            for (const id of [
                'recordStreamBtn',
                'snapshotRoomBtn',
                'tabRecordingBtn',
                'tabRecording',
                'recordingActionBtn',
                'pauseRecBtn',
                'resumeRecBtn',
                'recordingTypeSelect',
                'transcriptWhisperMode',
            ]) {
                assert.equal(html.includes(`id="${id}"`), false, id);
            }
            assert.equal(/fa-record-vinyl/.test(html), false, 'record icon');
            assert.equal(/Start Recording/i.test(html), false, 'record label');
        });

        it('keeps no recording keyboard shortcut or voice command', () => {
            const client = fs.readFileSync(path.join(PUBLIC, 'js', 'client.js'), 'utf8');
            assert.equal(/case 'r':/.test(client), false, 'R shortcut');
            assert.equal(/case 't':/.test(client), false, 'T (snapshot) shortcut');
            const voice = fs.readFileSync(path.join(PUBLIC, 'js', 'voiceCommands.js'), 'utf8');
            assert.equal(
                /recordingOn|recordingOff|recordingPause|recordingResume|settingsRecording/.test(voice),
                false
            );
        });

        it('offers no translated string for a removed control', () => {
            for (const file of walk(path.join(PUBLIC, 'lang')).filter((f) => f.endsWith('.json'))) {
                const data = JSON.parse(fs.readFileSync(file, 'utf8'));
                for (const table of Object.values(data)) {
                    if (!table || typeof table !== 'object') continue;
                    for (const key of Object.keys(table)) {
                        assert.equal(/record|snapshot|whisper/i.test(key), false, `${rel(file)}: ${key}`);
                    }
                }
            }
        });

        it('never tells the room this client is recording', () => {
            const client = fs.readFileSync(path.join(PUBLIC, 'js', 'client.js'), 'utf8');
            assert.match(client, /peer_rec_status: false,/);
            assert.equal(/peer_rec_status: (?!false)/.test(client), false);
            // Announcements from participants on other clients are still shown, as a warning.
            assert.match(client, /function notifyRecording\(/);
        });

        // captureStream() is how a local media file or a canvas is turned into a track that
        // is SENT to the room (media sharing, video placeholders). Nothing may write one to disk.
        it('uses captureStream only to send media, never together with a download', () => {
            const client = fs.readFileSync(path.join(PUBLIC, 'js', 'client.js'), 'utf8');
            const uses = client.split('\n').filter((line) => /captureStream\(/.test(line));
            assert.ok(uses.length > 0 && uses.length <= 4, `unexpected captureStream uses: ${uses.length}`);
            for (const line of uses) assert.equal(/download|Blob|saveBlob|saveDataToFile/.test(line), false, line);
        });
    });

    describe('client guard', () => {
        const client = fs.readFileSync(path.join(PUBLIC, 'js', 'client.js'), 'utf8');
        const match = client.match(/function enforceNoCapture\(\) \{[\s\S]*?\n\}/);

        it('is called after the server button settings are merged', () => {
            assert.ok(match, 'enforceNoCapture exists');
            const getButtons = client.match(/async function getButtons\(\) \{[\s\S]*?\n\}/)[0];
            assert.ok(getButtons.indexOf('mergeConfig(') < getButtons.indexOf('enforceNoCapture();'));
            // It runs even when the request fails (outside the try/catch).
            assert.ok(getButtons.indexOf('} catch (error) {') < getButtons.indexOf('enforceNoCapture();'));
        });

        it('turns capture off whatever a server sent', () => {
            const context = {
                buttons: {
                    main: { showRecordStreamBtn: true, showSnapshotRoomBtn: true, showChatRoomBtn: true },
                    local: { showSnapShotBtn: true },
                    remote: { showSnapShotBtn: true },
                },
            };
            vm.createContext(context);
            vm.runInContext(`${match[0]}\nenforceNoCapture();`, context);
            assert.equal(context.buttons.main.showRecordStreamBtn, false);
            assert.equal(context.buttons.main.showSnapshotRoomBtn, false);
            assert.equal(context.buttons.local.showSnapShotBtn, false);
            assert.equal(context.buttons.remote.showSnapShotBtn, false);
            assert.equal(context.buttons.main.showChatRoomBtn, true, 'other buttons are left alone');
        });
    });

    describe('configuration', () => {
        // Evaluate the config template in a child process with a chosen environment.
        function configWith(env) {
            const script = `
                const config = require(${JSON.stringify(path.join(ROOT, 'app/src/config.template.js'))});
                process.stdout.write(JSON.stringify({
                    lobby: config.lobby,
                    stats: config.stats,
                    whisper: config.whisper === undefined ? null : config.whisper,
                    main: config.buttons.main,
                    local: config.buttons.local,
                    remote: config.buttons.remote,
                }));`;
            const clean = { PATH: process.env.PATH, HOME: process.env.HOME, DOTENV_CONFIG_PATH: '/nonexistent' };
            const run = spawnSync(process.execPath, ['-e', script], { env: { ...clean, ...env }, cwd: '/tmp' });
            assert.equal(run.status, 0, run.stderr.toString());
            const out = run.stdout.toString();
            return JSON.parse(out.slice(out.indexOf('{')));
        }

        it('keeps recording and capture off even when the environment asks for them', () => {
            const cfg = configWith({ SHOW_RECORD_BUTTON: 'true', SHOW_SNAPSHOT: 'true', SHOW_SNAPSHOT_BUTTON: 'true' });
            assert.equal(cfg.main.showRecordStreamBtn, false);
            assert.equal(cfg.main.showSnapshotRoomBtn, false);
            assert.equal(cfg.local.showSnapShotBtn, false);
            assert.equal(cfg.remote.showSnapShotBtn, false);
        });

        it('has no Whisper section and no analytics, whatever the environment says', () => {
            const cfg = configWith({ WHISPER_ENABLED: 'true', STATS_ENABLED: 'true' });
            assert.equal(cfg.whisper, null);
            assert.deepEqual(cfg.stats, { enabled: false, src: '', id: '' });
        });

        it('turns the lobby on by default and lets the operator turn it off', () => {
            assert.equal(configWith({}).lobby.enabled, true);
            assert.equal(configWith({ LOBBY_ENABLED: 'true' }).lobby.enabled, true);
            assert.equal(configWith({ LOBBY_ENABLED: 'false' }).lobby.enabled, false);
        });
    });

    describe('running server', function () {
        this.timeout(40000);
        const PORT = 3187;
        const BASE = `http://localhost:${PORT}`;
        let serverProcess;
        const sockets = [];
        const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

        before(async () => {
            const env = { ...process.env };
            delete env.LOBBY_ENABLED; // this suite checks the shipped default
            serverProcess = spawn(process.execPath, [SERVER], {
                env: {
                    ...env,
                    PORT: String(PORT),
                    JWT_KEY: 'test-jwt-key-0123456789-abcdefghijklmnop',
                    HOST_PROTECTED: 'false',
                    HOST_USER_AUTH: 'false',
                    NGROK_ENABLED: 'false',
                    SENTRY_ENABLED: 'false',
                    IP_LOOKUP_ENABLED: 'false',
                    OIDC_ENABLED: 'false',
                    // A stock deployment would switch these on; this build must ignore them.
                    SHOW_RECORD_BUTTON: 'true',
                    SHOW_SNAPSHOT: 'true',
                    SHOW_SNAPSHOT_BUTTON: 'true',
                    WHISPER_ENABLED: 'true',
                    STATS_ENABLED: 'true',
                },
                stdio: ['ignore', 'ignore', 'ignore'],
            });
            const deadline = Date.now() + 20000;
            for (;;) {
                try {
                    await fetch(`${BASE}/gb/info`);
                    break;
                } catch (err) {
                    if (Date.now() > deadline) throw new Error('Server did not become ready in time');
                    await sleep(200);
                }
            }
        });

        after(() => {
            sockets.forEach((socket) => socket.close());
            if (serverProcess) serverProcess.kill('SIGKILL');
        });

        function connect() {
            return new Promise((resolve, reject) => {
                const socket = io(BASE, { transports: ['websocket'], reconnection: false, forceNew: true });
                const timer = setTimeout(() => reject(new Error('socket connect timeout')), 8000);
                socket.on('connect', () => {
                    clearTimeout(timer);
                    sockets.push(socket);
                    resolve(socket);
                });
                socket.on('connect_error', reject);
            });
        }

        it('describes itself as the no-recording build', async () => {
            const info = await (await fetch(`${BASE}/gb/info`)).json();
            assert.equal(info.fork, 'globalboost-private-rooms');
            assert.equal(info.recording, false);
            assert.equal(info.capture, false);
            assert.equal(info.analytics, false);
            assert.equal(info.lobby_default, true);
            assert.match(info.upstream_version, /^\d+\.\d+\.\d+$/);
        });

        it('sends button settings with recording and capture off', async () => {
            const { message } = await (await fetch(`${BASE}/buttons`)).json();
            assert.equal(message.main.showRecordStreamBtn, false);
            assert.equal(message.main.showSnapshotRoomBtn, false);
            assert.equal(message.local.showSnapShotBtn, false);
            assert.equal(message.remote.showSnapShotBtn, false);
        });

        it('has no analytics endpoint and no upload endpoint', async () => {
            // Unknown GET paths are treated as room names (/<name> redirects to /join/<name>) and
            // unknown POSTs get the "not found" page. The removed routes must behave exactly
            // like any made-up route: nothing special is left behind them.
            const probe = async (route, init) => {
                const res = await fetch(`${BASE}${route}`, { redirect: 'manual', ...init });
                return {
                    status: res.status,
                    type: res.headers.get('content-type') || '',
                    location: res.headers.get('location'),
                    body: await res.text(),
                };
            };
            const anyGet = await probe('/gbnosuchroute');
            const stats = await probe('/stats');
            assert.equal(stats.status, anyGet.status);
            assert.equal(stats.type.includes('application/json'), false, 'no analytics settings are served');
            assert.equal(stats.location, '/join/stats', 'just a room name now');

            const anyPost = await probe('/gbnosuchroute', { method: 'POST', body: 'x' });
            assert.match(anyPost.body, /404/);
            for (const route of ['/recSync', '/recording', '/whisper', '/stats']) {
                const res = await probe(route, { method: 'POST', body: 'x' });
                assert.equal(res.status, anyPost.status, route);
                assert.equal(res.body, anyPost.body, route);
            }
        });

        it('does not answer the removed transcription upload event', async () => {
            const socket = await connect();
            let answered = false;
            socket.emit('getWhisperTranscription', { room_id: 'x', audio: 'AAAA', mimeType: 'audio/webm' }, () => {
                answered = true;
            });
            await sleep(800);
            assert.equal(answered, false);
        });

        it('serves the room page without any recording control', async () => {
            const html = await (await fetch(`${BASE}/join/gb-test-room`)).text();
            assert.equal(
                /recordStreamBtn|snapshotRoomBtn|tabRecording|fixWebmDuration|whisperTranscription/.test(html),
                false
            );
        });

        it('holds a second participant in the lobby by default', async () => {
            const room = 'gb-lobby-default';
            const join = (socket, name) =>
                socket.emit('join', {
                    channel: room,
                    channel_password: '',
                    peer_uuid: `uuid-${name}`,
                    peer_name: name,
                    peer_video: false,
                    peer_audio: false,
                    peer_video_status: false,
                    peer_audio_status: false,
                    peer_screen_status: false,
                    peer_hand_status: false,
                    peer_rec_status: false,
                    peer_privacy_status: false,
                    peer_info: {},
                });
            const host = await connect();
            const hostEvents = [];
            host.on('serverInfo', () => hostEvents.push('serverInfo'));
            host.on('lobby', (data) => hostEvents.push(`lobby:${data.action}:${(data.peers || []).length}`));
            join(host, 'host');
            await sleep(600);
            assert.ok(hostEvents.includes('serverInfo'), 'the first participant enters as presenter');

            const guest = await connect();
            const guestEvents = [];
            guest.on('serverInfo', () => guestEvents.push('serverInfo'));
            guest.on('lobby', (data) => guestEvents.push(`lobby:${data.action}`));
            join(guest, 'guest');
            await sleep(600);
            assert.deepEqual(guestEvents, ['lobby:waiting']);
            assert.ok(hostEvents.includes('lobby:list:1'), 'the presenter sees who is waiting');

            host.emit('lobby', {
                room_id: room,
                peer_id: guest.id,
                peer_name: 'host',
                peer_uuid: 'uuid-host',
                action: 'accept',
            });
            await sleep(600);
            assert.ok(guestEvents.includes('lobby:admitted'));
            assert.ok(guestEvents.includes('serverInfo'), 'the guest joins after approval');
        });
    });
});
