'use strict';

// [GlobalBoost] public/js/gbBridge.js: the room page inside the GlobalBoost Wallet.
//
//   npx mocha tests/test-gbBridge.js
//
// The bridge is exercised here without a browser (jsdom), with a stand-in for the wallet.
// The same code runs against a real room server and real WebRTC in tools/rooms-e2e of the
// wallet repository.

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'gbBridge.js'), 'utf8');
const client = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'client.js'), 'utf8');

/** A page as the wallet's room window sees it: launch context, wallet commands, optional WebRTC. */
function page({ context, webrtc = true } = {}) {
    const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', {
        url: 'http://gbroom.localhost/join?room=gb-room&name=Guest',
        runScripts: 'outside-only',
    });
    const { window } = dom;
    const calls = { fetch: [], invoke: [], io: [], closed: 0 };
    window.fetch = (input, init) => {
        calls.fetch.push({ input, init });
        return Promise.resolve({ ok: true });
    };
    if (webrtc) {
        window.RTCPeerConnection = function RTCPeerConnection() {};
        Object.defineProperty(window.navigator, 'mediaDevices', {
            value: { getUserMedia: () => Promise.resolve() },
            configurable: true,
        });
    }
    if (context) {
        window.__GB_ROOM_CONTEXT__ = Object.freeze(context);
        window.__TAURI_INTERNALS__ = {
            invoke: (command, args) => {
                calls.invoke.push({ command, args });
                return Promise.resolve(null);
            },
        };
    }
    window.close = () => calls.closed++;
    window.eval(source);
    // Libraries the room page loads after the bridge.
    const interceptors = [];
    window.axios = { interceptors: { request: { use: (fn) => interceptors.push(fn) } } };
    window.io = (...args) => {
        calls.io.push(args);
        return { connected: true };
    };
    window.io.protocol = 5;
    const ready = () => window.document.dispatchEvent(new window.Event('DOMContentLoaded'));
    return { window, calls, interceptors, ready, close: () => window.close() };
}

const CONTEXT = {
    v: 1,
    room: 'gb-room',
    server: 'https://rooms.example.org',
    name: 'Guest',
    host: false,
    password: 'pw',
    ice_policy: 'all',
    theme: 'dark',
};
const events = (calls) => calls.invoke.filter((c) => c.command === 'room_bridge_event').map((c) => c.args.kind);

describe('[GlobalBoost] wallet bridge', () => {
    describe('in a normal browser', () => {
        it('does nothing at all', () => {
            const p = page();
            const before = p.window.fetch;
            p.ready();
            assert.equal(p.window.GB_ROOM, undefined);
            assert.equal(p.window.fetch, before, 'fetch is untouched');
            p.window.io({ transports: ['websocket'] });
            assert.deepEqual(
                p.calls.io,
                [[{ transports: ['websocket'] }]],
                'signaling goes to the page origin as upstream'
            );
            assert.equal(p.interceptors.length, 0);
        });
    });

    describe('inside the wallet', () => {
        it('exposes the room server, the password and the role, and cannot be replaced', () => {
            const p = page({ context: { ...CONTEXT, host: true } });
            assert.equal(p.window.GB_ROOM.server, 'https://rooms.example.org');
            assert.equal(p.window.GB_ROOM.password, 'pw');
            assert.equal(p.window.GB_ROOM.host, true);
            assert.equal(p.window.GB_ROOM.embedded, true);
            assert.throws(() => p.window.eval("'use strict'; window.GB_ROOM = {}"));
            assert.throws(() => p.window.eval("Object.defineProperty(window, 'GB_ROOM', { value: 1 })"));
        });

        it('sends signaling to the room server, websocket only, without cookies', () => {
            const p = page({ context: CONTEXT });
            p.ready();
            p.window.io({ transports: ['polling', 'websocket'] });
            assert.equal(p.calls.io.length, 1);
            const [url, options] = p.calls.io[0];
            assert.equal(url, 'https://rooms.example.org');
            assert.deepEqual(Array.from(options.transports), ['websocket']);
            assert.equal(options.withCredentials, false);
            assert.equal(p.window.io.protocol, 5, 'the library keeps its other properties');
        });

        it('sends only the room API calls to the room server and leaves bundled files alone', () => {
            const p = page({ context: CONTEXT });
            for (const api of [
                '/brand',
                '/buttons',
                '/themes',
                '/profile',
                '/hostIdentity',
                '/createRoomToken?room=a',
                '/api/v1/activeRooms',
            ]) {
                p.window.fetch(api, { credentials: 'same-origin' });
                const last = p.calls.fetch.at(-1);
                assert.equal(last.input, `https://rooms.example.org${api}`, api);
                assert.equal(last.init.credentials, 'omit', 'never with cookies');
            }
            for (const local of [
                '../lang/de.json',
                '../js/rnnoise.wasm',
                '../vendor/emoji-mart/data/native.json',
                '/brandy',
                '/apiary',
                'https://elsewhere.example/brand',
            ]) {
                p.window.fetch(local);
                assert.equal(p.calls.fetch.at(-1).input, local, local);
            }
            p.ready();
            assert.equal(p.interceptors.length, 1);
            const api = p.interceptors[0]({ url: '/buttons', timeout: 5000 });
            assert.equal(api.baseURL, 'https://rooms.example.org');
            assert.equal(api.withCredentials, false);
            assert.equal(p.interceptors[0]({ url: '../lang/en.json' }).baseURL, undefined);
        });

        it('direct calls: the room server ICE list is used as it is', () => {
            const p = page({ context: CONTEXT });
            const servers = [
                { urls: 'stun:stun.example.org:3478' },
                { urls: 'turn:turn.example.org:3478', username: 'u', credential: 'c' },
            ];
            const config = p.window.GB_ROOM.rtcConfiguration({ iceServers: servers });
            assert.equal(config.iceTransportPolicy, undefined);
            assert.equal(config.iceServers.length, 2);
            assert.deepEqual(events(p.calls), []);
        });

        it('Tor on: relays only, over TCP or TLS, and STUN and UDP relays are dropped', () => {
            const p = page({ context: { ...CONTEXT, ice_policy: 'relay' } });
            const config = p.window.GB_ROOM.rtcConfiguration({
                iceServers: [
                    { urls: 'stun:stun.example.org:3478' },
                    {
                        urls: ['turn:turn.example.org:3478', 'turn:turn.example.org:443?transport=tcp'],
                        username: 'u',
                        credential: 'c',
                    },
                    { urls: 'turn:turn.example.org:3478?transport=udp', username: 'u', credential: 'c' },
                    { urls: 'turns:turn.example.org:5349', username: 'u', credential: 'c' },
                    { urls: 'TURN:upper.example.org:443?transport=TCP' },
                ],
            });
            assert.equal(config.iceTransportPolicy, 'relay');
            assert.deepEqual(
                config.iceServers.map((s) => Array.from(s.urls)),
                [
                    ['turn:turn.example.org:443?transport=tcp'],
                    ['turns:turn.example.org:5349'],
                    ['TURN:upper.example.org:443?transport=TCP'],
                ]
            );
            assert.equal(config.iceServers[0].username, 'u', 'credentials are kept');
            assert.deepEqual(events(p.calls), []);
        });

        it('Tor on and no TCP relay offered: nothing direct is tried, and the wallet is told', () => {
            const p = page({ context: { ...CONTEXT, ice_policy: 'relay' } });
            const config = p.window.GB_ROOM.rtcConfiguration({
                iceServers: [{ urls: 'stun:stun.example.org:3478' }, { urls: 'turn:turn.example.org:3478' }],
            });
            assert.equal(config.iceTransportPolicy, 'relay');
            assert.deepEqual(Array.from(config.iceServers), []);
            assert.deepEqual(events(p.calls), ['no_relay']);
        });

        it('reports joining and the number of participants, as plain facts', () => {
            const p = page({ context: CONTEXT });
            p.window.GB_ROOM.joined({ presenter: 1, locked: 'yes', lobby: true, extra: '<script>' });
            p.window.GB_ROOM.participants('3');
            const sent = p.calls.invoke.map((c) => c.args);
            assert.deepEqual(JSON.parse(JSON.stringify(sent)), [
                { kind: 'joined', detail: { presenter: true, locked: true, lobby: true } },
                { kind: 'participants', detail: { count: 3 } },
            ]);
        });

        it('leaving closes the room window once and never navigates', () => {
            const p = page({ context: CONTEXT });
            const before = p.window.location.href;
            p.window.GB_ROOM.leave();
            p.window.GB_ROOM.openUrl('/newcall');
            p.window.GB_ROOM.leave();
            assert.deepEqual(
                p.calls.invoke.map((c) => c.command),
                ['room_bridge_event', 'room_bridge_close']
            );
            assert.deepEqual(events(p.calls), ['left']);
            assert.equal(p.window.location.href, before);
        });

        it('opens no other site: outside links are copied, bundled pages and downloads still work', async () => {
            const p = page({ context: CONTEXT });
            const copied = [];
            const shown = [];
            Object.defineProperty(p.window.navigator, 'clipboard', {
                value: { writeText: (text) => (copied.push(text), Promise.resolve()) },
                configurable: true,
            });
            p.window.userLog = (type, message) => shown.push(message);
            assert.equal(p.window.open('https://elsewhere.example/'), null);

            const click = (html) => {
                p.window.document.body.innerHTML = html;
                const event = new p.window.MouseEvent('click', { bubbles: true, cancelable: true });
                p.window.document.querySelector('span, a').dispatchEvent(event);
                return event.defaultPrevented;
            };
            assert.equal(
                click('<a href="https://elsewhere.example/page" target="_blank"><span>link in chat</span></a>'),
                true
            );
            assert.equal(click('<a href="//elsewhere.example/x">protocol-relative</a>'), true);
            assert.equal(click('<a href="mailto:someone@example.org">mail</a>'), true);
            assert.equal(
                click('<a href="blob:http://gbroom.localhost/1234" download="file.txt">received file</a>'),
                false
            );
            assert.equal(click('<a href="#section">same page</a>'), false);
            await new Promise((resolve) => setTimeout(resolve, 10));
            assert.deepEqual(copied, [
                'https://elsewhere.example/page',
                'http://elsewhere.example/x',
                'mailto:someone@example.org',
            ]);
            assert.equal(shown.length, 3);
            assert.match(shown[0], /Link copied/);
        });

        it('a web view without WebRTC: tells the wallet and never joins the room', () => {
            const p = page({ context: CONTEXT, webrtc: false });
            assert.equal(p.window.GB_ROOM.embedded, true);
            p.ready();
            assert.deepEqual(events(p.calls), ['unsupported']);
            assert.throws(() => p.window.io({ transports: ['websocket'] }), /WebRTC is not available/);
            assert.deepEqual(p.calls.io, [], 'no signaling connection was made');
        });
    });

    describe('requests to the wallet', () => {
        const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'views', 'client.html'), 'utf8');
        const requests = (calls) =>
            calls.invoke.filter((c) => c.command === 'room_bridge_request').map((c) => c.args.request);

        /** A page with the tip button of the room page in it. */
        function withTipButton(context) {
            const p = page({ context });
            const button = p.window.document.createElement('button');
            button.id = 'gbTipBtn';
            button.className = 'fas fa-coins hidden';
            p.window.document.body.appendChild(button);
            p.ready();
            return { p, button };
        }

        it('the tip button is hidden in the page and shown only when the invitation allows tips', () => {
            assert.match(
                html,
                /id="gbTipBtn"\s+class="fas fa-coins hidden"/,
                'hidden unless the wallet says otherwise'
            );
            const without = withTipButton(CONTEXT);
            assert.equal(without.p.window.GB_ROOM.tips, false);
            assert.equal(without.button.classList.contains('hidden'), true);
            without.button.click();
            assert.deepEqual(requests(without.p.calls), []);

            const allowed = withTipButton({ ...CONTEXT, tips: true });
            assert.equal(allowed.button.classList.contains('hidden'), false);
            allowed.button.click();
            // What is asked has no address and no amount: those are in the wallet's invitation.
            assert.deepEqual(JSON.parse(JSON.stringify(requests(allowed.p.calls))), [{ kind: 'tip' }]);
        });

        it('keeping a chat message hands the wallet the text and the sender, and nothing else', () => {
            const p = page({ context: CONTEXT });
            p.window.GB_ROOM.keepMessage('the invoice is 5 BSTY', 'Bruce');
            p.window.GB_ROOM.keepMessage('x'.repeat(9000), 'n'.repeat(200));
            const sent = JSON.parse(JSON.stringify(requests(p.calls)));
            assert.deepEqual(sent[0], { kind: 'pin', text: 'the invoice is 5 BSTY', from: 'Bruce' });
            assert.equal(sent[1].text.length, 4000);
            assert.equal(sent[1].from.length, 64);
        });

        it('the room page can ask the wallet for nothing but these', () => {
            // Every wallet command the room client names, anywhere in its scripts.
            const scripts = [source, client];
            const named = new Set();
            for (const text of scripts) {
                for (const match of text.matchAll(/invoke\(\s*'([a-z_]+)'/g)) named.add(match[1]);
            }
            assert.deepEqual([...named].sort(), [
                'room_bridge_close',
                'room_bridge_event',
                'room_bridge_host_proof',
                'room_bridge_identity',
                'room_bridge_request',
                'room_bridge_verify',
                'room_bridge_verify_host',
            ]);
            assert.match(
                client,
                /if \(globalThis\.GB_ROOM\?\.keepMessage && !isImageOnly\)/,
                'the keep action exists only inside the wallet'
            );
            assert.match(client, /function gbKeepMessage\(elementId, from\)/);
        });
    });

    describe('hooks in the room client', () => {
        it('uses the wallet connection settings for every peer connection', () => {
            assert.equal(
                (client.match(/new RTCPeerConnection\(/g) || []).length,
                1,
                'one place creates peer connections'
            );
            assert.match(client, /new RTCPeerConnection\(gbRtcConfiguration\(iceServers\)\)/);
        });

        it('takes the room password from the wallet and locks a hosted room with it', () => {
            assert.match(client, /let thisRoomPassword = window\.GB_ROOM\?\.password \|\| null;/);
            const fn = client.match(/function gbOnJoined\(\) \{[\s\S]*?\n\}/)[0];
            assert.match(fn, /if \(!window\.GB_ROOM\) return;/);
            assert.match(fn, /isPresenter && window\.GB_ROOM\.host && password && !isRoomLocked/);
            assert.match(fn, /action: 'lock'/);
        });

        it('leaves by closing the window, and shared links point at the room server', () => {
            assert.match(client, /if \(window\.GB_ROOM\) return window\.GB_ROOM\.leave\(\);/);
            assert.match(client, /if \(window\.GB_ROOM\) return window\.GB_ROOM\.openUrl\(url, blank\);/);
            assert.match(client, /const gbPublicOrigin = window\.GB_ROOM\?\.server \|\| window\.location\.origin;/);
            assert.match(client, /const myRoomUrl = gbPublicOrigin \+ getJoinRoomPath\(roomId\);/);
        });

        it('loads the bridge before every script that could talk to a server', () => {
            const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'views', 'client.html'), 'utf8');
            const bridge = html.indexOf('js/gbBridge.js');
            assert.ok(bridge > 0);
            for (const later of [
                'vendor/socket.io/socket.io.min.js',
                'vendor/axios/axios.min.js',
                'js/brand.js',
                'js/i18n.js',
                'js/client.js',
            ]) {
                assert.ok(html.indexOf(later) > bridge, `${later} after the bridge`);
            }
            assert.equal(
                html.includes('/socket.io/socket.io.js'),
                false,
                'the signaling library is bundled, not fetched from the server'
            );
        });
    });
});
