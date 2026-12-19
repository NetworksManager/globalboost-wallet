'use strict';

// [GlobalBoost] Private rooms: opening a room contacts the room server and nobody else.
//
//   npx mocha tests/test-gbNoThirdParty.js
//
// Upstream loads libraries, fonts, an analytics script and the Google Translate widget from
// other companies' servers on every page load, and looks avatars up at Gravatar and DiceBear.
// This build serves everything from public/vendor and drops the rest.

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const PUBLIC = path.join(ROOT, 'public');
const VIEWS = path.join(PUBLIC, 'views');
const read = (...parts) => fs.readFileSync(path.join(ROOT, ...parts), 'utf8');
const views = fs.readdirSync(VIEWS).filter((file) => file.endsWith('.html'));

describe('[GlobalBoost] no third-party requests', () => {
    it('loads every script and style sheet of every page from this server', () => {
        const remote = [];
        for (const file of views) {
            const html = read('public/views', file);
            // Anything the browser fetches by itself: scripts, style sheets, images, media, frames.
            const tags = html.match(/<(script|link|img|iframe|video|audio|source|embed|object)\b[^>]*>/gi) || [];
            for (const tag of tags) {
                if (
                    /^<link\b/i.test(tag) &&
                    !/rel="(stylesheet|preload|modulepreload|prefetch|preconnect|dns-prefetch|icon|manifest|shortcut icon|apple-touch-icon)"/i.test(
                        tag
                    )
                ) {
                    continue; // canonical and similar links are not fetched
                }
                const url = tag.match(/\b(?:src|href|data|poster)="(https?:)?\/\/[^"]+"/i);
                if (url) remote.push(`${file}: ${tag.replace(/\s+/g, ' ').slice(0, 140)}`);
            }
        }
        assert.deepEqual(remote, []);
    });

    it('imports no remote style sheet or font from CSS', () => {
        const remote = [];
        for (const file of fs.readdirSync(path.join(PUBLIC, 'css')).filter((f) => f.endsWith('.css'))) {
            const css = read('public/css', file);
            for (const match of css.match(/(@import[^;]*|url\()\s*['"]?https?:\/\/[^)'";]+/gi) || []) {
                remote.push(`${file}: ${match.slice(0, 120)}`);
            }
        }
        assert.deepEqual(remote, []);
    });

    it('keeps public/vendor exactly as recorded in its manifest', () => {
        const { check } = require('../scripts/gb-vendor-libs.js');
        assert.deepEqual(check(), []);
    });

    it('every local library a page asks for exists', () => {
        const missing = [];
        for (const file of views) {
            for (const [, ref] of read('public/views', file).matchAll(/(?:src|href)="\.\.\/(vendor\/[^"?#]+)"/g)) {
                if (!fs.existsSync(path.join(PUBLIC, ref))) missing.push(`${file}: ${ref}`);
            }
        }
        assert.deepEqual(missing, []);
    });

    it('has no analytics loader and no Google Translate loader', () => {
        assert.equal(fs.existsSync(path.join(PUBLIC, 'js', 'stats.js')), false);
        assert.equal(fs.existsSync(path.join(PUBLIC, 'js', 'translate.js')), false);
        for (const file of views) {
            const html = read('public/views', file);
            assert.equal(/js\/(stats|translate)\.js/.test(html), false, file);
            assert.equal(/translate\.google\.com|buttons\.github\.io|fonts\.googleapis\.com/.test(html), false, file);
        }
    });

    it('never looks an avatar up at a third party', () => {
        const client = read('public/js/client.js');
        assert.equal(/api\.dicebear\.com/.test(client), false, 'DiceBear picker removed');
        // The Gravatar URL stays in the file for upstream parity, behind a guard that returns first.
        const fn = client.match(/function genGravatar\(email, size = false\) \{[\s\S]*?\n\}/)[0];
        assert.ok(
            fn.indexOf('if (window.GB_PRIVATE) return genAvatarSvg(') > 0 &&
                fn.indexOf('if (window.GB_PRIVATE) return genAvatarSvg(') < fn.indexOf('gravatar.com'),
            'the guard returns before the Gravatar URL is built'
        );
    });

    it('gives the emoji pickers a local emoji table', () => {
        const client = read('public/js/client.js');
        const pickers = client.match(/new EmojiMart\.Picker\(/g) || [];
        const local = client.match(/data: window\.GB_PRIVATE\?\.emojiData,/g) || [];
        assert.equal(pickers.length, 3);
        assert.equal(local.length, pickers.length);
        assert.ok(fs.existsSync(path.join(PUBLIC, 'vendor/emoji-mart/data/native.json')));
    });

    it('keeps features that need third-party model downloads switched off', () => {
        const switches = read('public/js/gbPrivate.js');
        assert.match(switches, /thirdPartyModels: false,/);
        assert.match(
            read('public/js/background-effects.js'),
            /if \(globalThis\.GB_PRIVATE\?\.thirdPartyModels === false\) return false;/
        );
        assert.match(read('public/js/client.js'), /if \(window\.GB_PRIVATE\?\.thirdPartyModels === false\) return;/);
    });

    it('loads the private-room switches before the scripts that read them', () => {
        for (const file of ['client.html', 'waitingRoom.html', 'login.html', 'customizeRoom.html']) {
            const html = read('public/views', file);
            const at = html.indexOf('js/gbPrivate.js');
            assert.ok(at > 0, `${file} loads gbPrivate.js`);
            for (const later of ['js/i18n.js', 'js/client.js', 'js/background-effects.js']) {
                const pos = html.indexOf(later);
                if (pos > 0) assert.ok(at < pos, `${file}: gbPrivate.js before ${later}`);
            }
        }
    });

    it('translates with the bundled files only', () => {
        const i18n = read('public/js/i18n.js');
        assert.match(i18n, /if \(window\.GB_PRIVATE\) return \{ mode: 'native', source: 'server' \};/);
        assert.match(read('app/src/config.template.js'), /translationMode: 'native',/);
    });
});
