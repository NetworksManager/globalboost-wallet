'use strict';

// [GlobalBoost] The pages people see are GlobalBoost's: no upstream name, logo or links, and an
// offer of the source code on each (the AGPL asks for it).
//
//   npx mocha tests/test-gbBrand.js
//
// Merging an upstream release can bring its name back through the pages, the browser defaults
// (brand.js) or the server defaults (config.template.js, .env.template), so all are checked.

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const dotenv = require('dotenv');

const HtmlInjector = require('../app/src/htmlInjector');

const ROOT = path.join(__dirname, '..');
const read = (...parts) => fs.readFileSync(path.join(ROOT, ...parts), 'utf8');
const UPSTREAM = /mirotalk|miroslav|codecanyon|discord|questionpro/i;
const SOURCE = 'https://github.com/NetworksManager/globalboost-wallet';
const PAGES = ['newcall.html', 'customizeRoom.html', 'waitingRoom.html', 'login.html', '404.html'];

// The brand settings a server has with nothing but the shipped .env.template, as in the Docker image.
function serverBrand() {
    const env = { ...dotenv.parse(read('.env.template')), HOST: 'https://rooms.example.org' };
    const context = { process: { ...process, env }, module: { exports: {} }, console };
    context.require = (id) => {
        if (id === 'dotenv') return { config() {} };
        return require(id.startsWith('.') ? path.join(ROOT, 'app/src', id) : id);
    };
    vm.runInNewContext(read('app/src/config.template.js'), context);
    return context.module.exports;
}

// Upstream's landing page is not shown (see GLOBALBOOST.md, "Known gaps"), so what only it uses is
// left out here, and so is the About box, which has to name the author (checked below).
function visibleSettings({ app, og, site, pwa }) {
    return JSON.stringify({ app, og, site, pwa });
}

describe('[GlobalBoost] brand', () => {
    const config = serverBrand();

    for (const file of PAGES) {
        it(`${file} names no upstream brand and links only to our source code`, () => {
            const html = read('public/views', file);
            assert.doesNotMatch(html, UPSTREAM);
            const outside = [...html.matchAll(/<a\b[^>]*?href="((?:https?:|mailto:)[^"]*)"/g)].map((m) => m[1]);
            assert.deepEqual(outside, [SOURCE]);
        });
    }

    it('the room page shows no upstream name or logo', () => {
        const text = read('public/views/client.html')
            .replace(/<!--[\s\S]*?-->/g, '')
            .replace(/\b(id|class|for)="[^"]*"/g, '');
        assert.doesNotMatch(text, UPSTREAM);
        assert.doesNotMatch(text, /images\/logo\.svg/);
    });

    it('server and browser defaults name no upstream brand', () => {
        assert.doesNotMatch(visibleSettings(config.brand), UPSTREAM);
        const script = read('public/js/brand.js').split('/**\n * Get started')[0];
        const context = {
            window: { sessionStorage: { getItem: () => null } },
            document: { getElementById: () => null },
        };
        const browser = vm.runInNewContext(`${script}; brand`, context);
        assert.doesNotMatch(visibleSettings(browser), UPSTREAM);
        assert.equal(browser.about.html.replace(/\s+/g, ' '), config.brand.about.html.replace(/\s+/g, ' '));
    });

    it('link previews point at this server', () => {
        assert.equal(config.brand.og.url, 'https://rooms.example.org');
        assert.equal(config.brand.og.image, 'https://rooms.example.org/images/preview.png');
        const file = path.join(ROOT, 'public/views/client.html');
        const injector = new HtmlInjector([file], config.brand);
        let html = '';
        injector.injectHtml(file, { headersSent: false, send: (body) => (html = body) });
        injector.cleanup();
        assert.match(html, /property="og:title" content="Boostr – Private Video Rooms"/);
        assert.doesNotMatch(html.match(/<head>[\s\S]*?<\/head>/)[0].replace(/<!--[\s\S]*?-->/g, ''), UPSTREAM);
    });

    it('leaving a room leads to no survey and no other site', () => {
        assert.deepEqual({ ...config.survey }, { enabled: false, url: '' });
        assert.deepEqual({ ...config.redirect }, { enabled: false, url: '/newcall' });
    });

    it('the About box keeps the copyright and license notice and offers the source code', () => {
        const { html } = config.brand.about;
        assert.match(html, /MiroTalk P2P, &copy; 2026 Miroslav Pejic/);
        assert.match(html, /GNU AGPL v3\.0/);
        assert.match(html, /no warranty/);
        assert.ok(html.includes(`href="${SOURCE}"`));
    });
});
