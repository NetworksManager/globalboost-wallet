'use strict';

/**
 * [GlobalBoost] Serve every third-party browser library from this server, not from a CDN.
 *
 * Upstream loads its libraries from cdn.jsdelivr.net, cdnjs.cloudflare.com, unpkg.com,
 * webrtc.github.io and Google Fonts. Each of those requests tells a third party the
 * visitor's IP address and that a room is being opened, and the GlobalBoost Wallet's
 * room window has a policy that blocks them anyway. This script copies pinned versions
 * from the npm registry into public/vendor/ and points the pages at the local copies.
 *
 *   node scripts/gb-vendor-libs.js            # install pinned packages, copy, rewrite pages
 *   node scripts/gb-vendor-libs.js --check    # verify public/vendor against MANIFEST.json
 *
 * The copied files are committed, so a build needs no network. Re-run after changing a
 * version below, and review the diff.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const VENDOR = path.join(ROOT, 'public', 'vendor');
const VIEWS = path.join(ROOT, 'public', 'views');
const CSS = path.join(ROOT, 'public', 'css');
const MANIFEST = path.join(VENDOR, 'MANIFEST.json');

// package@version -> files to copy: [path inside the package, path under public/vendor/]
const PACKAGES = {
    'webrtc-adapter@9.0.6': [['out/adapter.js', 'webrtc-adapter/adapter.js']],
    // Same release as the server's socket.io (package.json). Upstream served it from /socket.io/.
    'socket.io-client@4.8.4': [['dist/socket.io.min.js', 'socket.io/socket.io.min.js']],
    'xss@1.0.17': [['dist/xss.min.js', 'xss/xss.min.js']],
    'marked@15.0.12': [['marked.min.js', 'marked/marked.min.js']],
    'sweetalert2@11.4.8': [['dist/sweetalert2.all.min.js', 'sweetalert2/sweetalert2.all.min.js']],
    'fabric@5.5.2-browser': [['dist/fabric.min.js', 'fabric/fabric.min.js']],
    'quill@2.0.3': [
        ['dist/quill.js', 'quill/quill.js'],
        ['dist/quill.snow.css', 'quill/quill.snow.css'],
    ],
    'qrious@4.0.2': [['dist/qrious.min.js', 'qrious/qrious.min.js']],
    'qrcodejs@1.0.0': [['qrcode.min.js', 'qrcodejs/qrcode.min.js']],
    'emoji-mart@5.6.0': [['dist/browser.js', 'emoji-mart/browser.js']],
    // The picker fetches its emoji table from a CDN unless it is given one.
    '@emoji-mart/data@1.2.1': [['sets/15/native.json', 'emoji-mart/data/native.json']],
    'pdfjs-dist@3.11.174': [
        ['build/pdf.min.js', 'pdfjs/pdf.min.js'],
        ['build/pdf.worker.min.js', 'pdfjs/pdf.worker.min.js'],
    ],
    'crypto-js@4.2.0': [['crypto-js.js', 'crypto-js/crypto-js.js']],
    '@popperjs/core@2.11.8': [['dist/umd/popper.min.js', 'popper/popper.min.js']],
    'tippy.js@6.3.7': [['dist/tippy-bundle.umd.min.js', 'tippy/tippy-bundle.umd.min.js']],
    'flatpickr@4.6.13': [
        ['dist/flatpickr.min.js', 'flatpickr/flatpickr.min.js'],
        ['dist/flatpickr.min.css', 'flatpickr/flatpickr.min.css'],
        ['dist/themes/airbnb.css', 'flatpickr/themes/airbnb.css'],
    ],
    '@simonwep/pickr@1.10.3': [
        ['dist/pickr.min.js', 'pickr/pickr.min.js'],
        ['dist/themes/classic.min.css', 'pickr/themes/classic.min.css'],
        ['dist/themes/monolith.min.css', 'pickr/themes/monolith.min.css'],
        ['dist/themes/nano.min.css', 'pickr/themes/nano.min.css'],
    ],
    'ua-parser-js@1.0.42': [['dist/ua-parser.min.js', 'ua-parser-js/ua-parser.min.js']],
    'axios@1.22.0': [['dist/axios.min.js', 'axios/axios.min.js']],
    '@highlightjs/cdn-assets@11.12.0': [
        ['highlight.min.js', 'highlight.js/highlight.min.js'],
        ['styles/atom-one-dark.min.css', 'highlight.js/styles/atom-one-dark.min.css'],
    ],
    '@fortawesome/fontawesome-free@6.7.2': [
        ['css/all.min.css', 'fontawesome/css/all.min.css'],
        ['webfonts/fa-brands-400.woff2', 'fontawesome/webfonts/fa-brands-400.woff2'],
        ['webfonts/fa-regular-400.woff2', 'fontawesome/webfonts/fa-regular-400.woff2'],
        ['webfonts/fa-solid-900.woff2', 'fontawesome/webfonts/fa-solid-900.woff2'],
        ['webfonts/fa-v4compatibility.woff2', 'fontawesome/webfonts/fa-v4compatibility.woff2'],
    ],
    'animate.css@4.1.1': [['animate.min.css', 'animate.css/animate.min.css']],
    'scrollreveal@4.0.9': [['dist/scrollreveal.min.js', 'scrollreveal/scrollreveal.min.js']],
    'animejs@3.2.2': [['lib/anime.min.js', 'animejs/anime.min.js']],
    '@fontsource/montserrat@5.3.1': [400, 500, 600, 700].map((w) => [
        `files/montserrat-latin-${w}-normal.woff2`,
        `fonts/montserrat-latin-${w}-normal.woff2`,
    ]),
    '@fontsource/fira-sans@5.3.1': [
        ['files/fira-sans-latin-600-normal.woff2', 'fonts/fira-sans-latin-600-normal.woff2'],
    ],
    '@fontsource/lato@5.3.1': [400, 700].map((w) => [
        `files/lato-latin-${w}-normal.woff2`,
        `fonts/lato-latin-${w}-normal.woff2`,
    ]),
    '@fontsource/ibm-plex-sans@5.3.1': [400, 600].map((w) => [
        `files/ibm-plex-sans-latin-${w}-normal.woff2`,
        `fonts/ibm-plex-sans-latin-${w}-normal.woff2`,
    ]),
    // The GlobalBoost Wallet's own font, for the page that starts a room (newcall.html).
    '@fontsource/atkinson-hyperlegible@5.3.1': [400, 700].map((w) => [
        `files/atkinson-hyperlegible-latin-${w}-normal.woff2`,
        `fonts/atkinson-hyperlegible-latin-${w}-normal.woff2`,
    ]),
};

// Written by this script: @font-face rules for the fonts above (Latin subset).
const FONT_CSS = {
    'fonts/montserrat.css': [400, 500, 600, 700].map((w) =>
        face('Montserrat', w, `montserrat-latin-${w}-normal.woff2`)
    ),
    'fonts/fira-sans.css': [face('Fira Sans', 600, 'fira-sans-latin-600-normal.woff2')],
    'fonts/lato.css': [400, 700].map((w) => face('Lato', w, `lato-latin-${w}-normal.woff2`)),
    'fonts/ibm-plex-sans.css': [400, 600].map((w) => face('IBM Plex Sans', w, `ibm-plex-sans-latin-${w}-normal.woff2`)),
    'fonts/atkinson-hyperlegible.css': [400, 700].map((w) =>
        face('Atkinson Hyperlegible', w, `atkinson-hyperlegible-latin-${w}-normal.woff2`)
    ),
};

function face(family, weight, file) {
    return `@font-face {\n    font-family: '${family}';\n    font-style: normal;\n    font-weight: ${weight};\n    font-display: swap;\n    src: url('./${file}') format('woff2');\n}\n`;
}

// Exact remote reference -> local reference (relative, as the pages reference ../js and ../css).
const HTML_REWRITES = [
    ['https://cdn.jsdelivr.net/npm/quill@2.0.3/dist/quill.snow.css', '../vendor/quill/quill.snow.css'],
    [
        'https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.7.2/css/all.min.css',
        '../vendor/fontawesome/css/all.min.css',
    ],
    [
        'https://cdnjs.cloudflare.com/ajax/libs/animate.css/4.1.1/animate.min.css',
        '../vendor/animate.css/animate.min.css',
    ],
    ['https://cdn.jsdelivr.net/npm/flatpickr@4/dist/flatpickr.min.css', '../vendor/flatpickr/flatpickr.min.css'],
    ['https://npmcdn.com/flatpickr/dist/themes/airbnb.css', '../vendor/flatpickr/themes/airbnb.css'],
    [
        'https://cdn.jsdelivr.net/npm/@simonwep/pickr@1/dist/themes/classic.min.css',
        '../vendor/pickr/themes/classic.min.css',
    ],
    [
        'https://cdn.jsdelivr.net/npm/@simonwep/pickr@1/dist/themes/monolith.min.css',
        '../vendor/pickr/themes/monolith.min.css',
    ],
    ['https://cdn.jsdelivr.net/npm/@simonwep/pickr@1/dist/themes/nano.min.css', '../vendor/pickr/themes/nano.min.css'],
    [
        'https://cdnjs.cloudflare.com/ajax/libs/highlight.js/11.12.0/styles/atom-one-dark.min.css',
        '../vendor/highlight.js/styles/atom-one-dark.min.css',
    ],
    ['https://webrtc.github.io/adapter/adapter-latest.js', '../vendor/webrtc-adapter/adapter.js'],
    ['https://cdn.jsdelivr.net/npm/xss@1/dist/xss.min.js', '../vendor/xss/xss.min.js'],
    ['https://cdn.jsdelivr.net/npm/marked@15/marked.min.js', '../vendor/marked/marked.min.js'],
    ['https://cdn.jsdelivr.net/npm/sweetalert2@11.4.8', '../vendor/sweetalert2/sweetalert2.all.min.js'],
    ['https://cdn.jsdelivr.net/npm/fabric@5.5.2-browser/dist/fabric.min.js', '../vendor/fabric/fabric.min.js'],
    ['https://cdn.jsdelivr.net/npm/quill@2.0.3/dist/quill.js', '../vendor/quill/quill.js'],
    ['https://cdn.jsdelivr.net/npm/qrious@4.0.2/dist/qrious.min.js', '../vendor/qrious/qrious.min.js'],
    ['https://cdn.jsdelivr.net/npm/qrcodejs@1.0.0/qrcode.min.js', '../vendor/qrcodejs/qrcode.min.js'],
    ['https://cdn.jsdelivr.net/npm/emoji-mart@5/dist/browser.js', '../vendor/emoji-mart/browser.js'],
    ['https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.min.js', '../vendor/pdfjs/pdf.min.js'],
    ['https://cdnjs.cloudflare.com/ajax/libs/crypto-js/4.2.0/crypto-js.min.js', '../vendor/crypto-js/crypto-js.js'],
    ['https://cdnjs.cloudflare.com/ajax/libs/popper.js/2.11.8/umd/popper.min.js', '../vendor/popper/popper.min.js'],
    [
        'https://cdnjs.cloudflare.com/ajax/libs/tippy.js/6.3.7/tippy-bundle.umd.min.js',
        '../vendor/tippy/tippy-bundle.umd.min.js',
    ],
    ['https://cdn.jsdelivr.net/npm/flatpickr@4', '../vendor/flatpickr/flatpickr.min.js'],
    ['https://cdn.jsdelivr.net/npm/@simonwep/pickr@1/dist/pickr.min.js', '../vendor/pickr/pickr.min.js'],
    [
        'https://cdn.jsdelivr.net/npm/ua-parser-js@1.0.42/dist/ua-parser.min.js',
        '../vendor/ua-parser-js/ua-parser.min.js',
    ],
    ['https://cdn.jsdelivr.net/npm/axios@1/dist/axios.min.js', '../vendor/axios/axios.min.js'],
    [
        'https://cdnjs.cloudflare.com/ajax/libs/highlight.js/11.12.0/highlight.min.js',
        '../vendor/highlight.js/highlight.min.js',
    ],
    ['https://unpkg.com/scrollreveal@4.0.9/dist/scrollreveal.min.js', '../vendor/scrollreveal/scrollreveal.min.js'],
    ['https://unpkg.com/animejs@3.2.2/lib/anime.min.js', '../vendor/animejs/anime.min.js'],
    ['https://fonts.googleapis.com/css?family=IBM+Plex+Sans:400,600', '../vendor/fonts/ibm-plex-sans.css'],
];

// Whole lines dropped from the pages: third-party widgets with no local equivalent.
const HTML_REMOVALS = [
    /^[ \t]*<script async defer src="https:\/\/buttons\.github\.io\/buttons\.js"><\/script>\r?\n/m,
    // The ES5 build duplicates pickr.min.js for browsers no WebRTC app supports any more.
    /^[ \t]*<script defer src="https:\/\/cdn\.jsdelivr\.net\/npm\/@simonwep\/pickr@1\/dist\/pickr\.es5\.min\.js"><\/script>\r?\n/m,
];

const CSS_REWRITES = [
    [
        "@import url('https://fonts.googleapis.com/css2?family=Montserrat:wght@400;500;600;700&display=swap');",
        "@import url('../vendor/fonts/montserrat.css');",
    ],
    [
        "@import url('https://fonts.googleapis.com/css2?family=Montserrat:wght@500;600;700&display=swap');",
        "@import url('../vendor/fonts/montserrat.css');",
    ],
    [
        "@import url('https://fonts.googleapis.com/css2?family=Fira+Sans:wght@600&family=Lato:wght@400;700&display=swap');",
        "@import url('../vendor/fonts/fira-sans.css');\n@import url('../vendor/fonts/lato.css');",
    ],
    [
        "@import url('https://fonts.googleapis.com/css?family=Fira+Sans:600|Lato:400&display=swap');",
        "@import url('../vendor/fonts/fira-sans.css');\n@import url('../vendor/fonts/lato.css');",
    ],
];

const sha256 = (buffer) => crypto.createHash('sha256').update(buffer).digest('hex');

function splitSpec(spec) {
    const at = spec.lastIndexOf('@');
    return { name: spec.slice(0, at), version: spec.slice(at + 1) };
}

function install() {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-vendor-'));
    fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({ name: 'gb-vendor-tmp', private: true }));
    console.log(`Installing ${Object.keys(PACKAGES).length} pinned packages into ${tmp}`);
    execFileSync(
        'npm',
        [
            'install',
            '--ignore-scripts',
            '--no-audit',
            '--no-fund',
            '--legacy-peer-deps',
            '--save-exact',
            ...Object.keys(PACKAGES),
        ],
        { cwd: tmp, stdio: ['ignore', 'ignore', 'inherit'] }
    );
    return tmp;
}

function copyAll(tmp) {
    fs.rmSync(VENDOR, { recursive: true, force: true });
    const manifest = { generated_by: 'scripts/gb-vendor-libs.js', packages: [] };
    for (const [spec, files] of Object.entries(PACKAGES)) {
        const { name, version } = splitSpec(spec);
        const pkgDir = path.join(tmp, 'node_modules', name);
        const pkg = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8'));
        if (pkg.version !== version) throw new Error(`${name}: wanted ${version}, installed ${pkg.version}`);
        const entry = { name, version, license: pkg.license || 'see package', files: [] };
        for (const [from, to] of files) {
            const source = path.join(pkgDir, from);
            const target = path.join(VENDOR, to);
            fs.mkdirSync(path.dirname(target), { recursive: true });
            let data = fs.readFileSync(source);
            // Source maps are not shipped: drop the pointer so browsers do not ask for them.
            if (/\.(js|css)$/.test(to)) {
                data = Buffer.from(
                    data.toString('utf8').replace(/\n?\/[/*]# sourceMappingURL=[^\n]*\n?$/, '\n'),
                    'utf8'
                );
            }
            fs.writeFileSync(target, data);
            entry.files.push({ path: to, sha256: sha256(data), bytes: data.length });
        }
        manifest.packages.push(entry);
    }
    const written = { name: '(generated)', version: '-', license: 'MIT', files: [] };
    for (const [to, faces] of Object.entries(FONT_CSS)) {
        const data = Buffer.from(
            `/* [GlobalBoost] Local copy of the font (Latin subset). See MANIFEST.json. */\n${faces.join('\n')}`
        );
        fs.writeFileSync(path.join(VENDOR, to), data);
        written.files.push({ path: to, sha256: sha256(data), bytes: data.length });
    }
    manifest.packages.push(written);
    fs.writeFileSync(MANIFEST, JSON.stringify(manifest, null, 4) + '\n');
    const total = manifest.packages.reduce((sum, p) => sum + p.files.reduce((s, f) => s + f.bytes, 0), 0);
    console.log(
        `Copied ${manifest.packages.reduce((n, p) => n + p.files.length, 0)} files, ${(total / 1e6).toFixed(1)} MB`
    );
}

function rewritePages() {
    let changed = 0;
    for (const file of fs.readdirSync(VIEWS).filter((f) => f.endsWith('.html'))) {
        const full = path.join(VIEWS, file);
        let html = fs.readFileSync(full, 'utf8');
        const before = html;
        for (const [remote, local] of HTML_REWRITES) html = html.split(`"${remote}"`).join(`"${local}"`);
        for (const pattern of HTML_REMOVALS) while (pattern.test(html)) html = html.replace(pattern, '');
        if (html !== before) {
            fs.writeFileSync(full, html);
            changed++;
        }
    }
    for (const file of fs.readdirSync(CSS).filter((f) => f.endsWith('.css'))) {
        const full = path.join(CSS, file);
        let css = fs.readFileSync(full, 'utf8');
        const before = css;
        for (const [remote, local] of CSS_REWRITES) css = css.split(remote).join(local);
        if (css !== before) {
            fs.writeFileSync(full, css);
            changed++;
        }
    }
    console.log(`Rewrote ${changed} page and style files`);
}

/** Every file in MANIFEST.json exists with the recorded hash, and nothing else is in public/vendor. */
function check() {
    const manifest = JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));
    const expected = new Map();
    for (const pkg of manifest.packages) for (const f of pkg.files) expected.set(f.path, f.sha256);
    const problems = [];
    for (const [rel, hash] of expected) {
        const full = path.join(VENDOR, rel);
        if (!fs.existsSync(full)) problems.push(`missing ${rel}`);
        else if (sha256(fs.readFileSync(full)) !== hash) problems.push(`changed ${rel}`);
    }
    const walk = (dir, out = []) => {
        for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, e.name);
            if (e.isDirectory()) walk(full, out);
            else out.push(path.relative(VENDOR, full).split(path.sep).join('/'));
        }
        return out;
    };
    for (const rel of walk(VENDOR)) {
        if (rel !== 'MANIFEST.json' && !expected.has(rel)) problems.push(`not in manifest: ${rel}`);
    }
    return problems;
}

if (require.main === module) {
    if (process.argv.includes('--check')) {
        const problems = check();
        if (problems.length) {
            console.error(problems.join('\n'));
            process.exit(1);
        }
        console.log('public/vendor matches MANIFEST.json');
    } else {
        const tmp = install();
        try {
            copyAll(tmp);
        } finally {
            fs.rmSync(tmp, { recursive: true, force: true });
        }
        rewritePages();
    }
}

module.exports = { check, PACKAGES, HTML_REWRITES };
