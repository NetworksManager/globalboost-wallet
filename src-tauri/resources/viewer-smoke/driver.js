// Runs in the wallet window for the developer check in src/viewer_smoke.rs: opens each kind
// of inscription in the Gallery like a user would, resizes a picture and a video, and
// leaves what it saw in window.__smoke.
(async () => {
  const out = { steps: {}, done: false };
  window.__smoke = out;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (what, find, ms = 30000) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(200)) { const v = find(); if (v) return v; }
    throw new Error(`waited for ${what}`);
  };
  const all = (sel) => [...document.querySelectorAll(sel)];
  const button = (text, sel = 'button') => all(sel).find((b) => b.textContent.trim().startsWith(text) && !b.disabled);
  const messages = [];
  window.addEventListener('message', (e) => messages.push({ from: e.source, data: e.data }));
  const step = async (name, fn) => {
    try { out.steps[name] = await fn(); } catch (e) { out.steps[name] = { error: String(e && e.message || e) }; }
  };
  const open = async (type) => {
    const card = await until(`the ${type} card`, () => all('.ins-card').find((c) => c.innerText.includes(type)));
    card.click();
    return until('the viewer', () => document.querySelector('[role=dialog]'));
  };
  const close = async () => {
    all('[role=dialog] button').find((b) => /close/i.test(b.getAttribute('aria-label') || '')).click();
    await until('the viewer to close', () => !document.querySelector('[role=dialog]'));
  };
  const said = (dialog, type) => until(`"${type}" from the page`, () => messages.find((m) => m.data && m.data.type === type && m.from === dialog.querySelector('iframe')?.contentWindow));
  const choose = (input, file) => {
    const list = new DataTransfer();
    list.items.add(file);
    input.files = list.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const canvas = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };
  const grain = (c) => { const x = c.getContext('2d'); const d = x.createImageData(c.width, c.height); for (let i = 0; i < d.data.length; i++) d.data[i] = i % 4 === 3 ? 255 : (Math.imul(i ^ (i >> 9), 2654435761) >>> 24) / 4 + (i % 700) / 5; x.putImageData(d, 0, 0); };
  const noise = (c, t) => { const x = c.getContext('2d'); for (let i = 0; i < 400; i++) { x.fillStyle = `hsl(${(i * 47 + t) % 360} 80% ${30 + (i * 13) % 50}%)`; x.fillRect((i * 97 + t) % c.width, (i * 61 + t * 2) % c.height, 90, 60); } };

  await step('start', async () => {
    (await until('the menu', () => button('Ordinals', 'nav.nav button'))).click();
    (await until('the tabs', () => button('Gallery', '[role=tab]'))).click();
    await until('the gallery', () => document.querySelector('.ins-card'));
    return { ok: true, webView: navigator.userAgent };
  });
  await step('html', async () => {
    const d = await open('text/html');
    const { data } = await said(d, 'page');
    const frame = d.querySelector('iframe');
    const paper = getComputedStyle(frame).backgroundColor;
    await close();
    const seen = ['absolute', 'relative', 'added'].every((k) => data[k] === 240) && data.video >= 2 && data.audio >= 2 && data.played > 0.3;
    const works = data.height === '856' && data.module === 'module loaded' && data.mode === 'CSS1Compat';
    const sealed = data.network === 'blocked' && data.wallet === 'blocked' && frame.getAttribute('sandbox') === 'allow-scripts';
    return { ok: seen && works && sealed && paper === 'rgb(255, 255, 255)', ...data };
  });
  await step('pdf', async () => { const d = await open('application/pdf'); await said(d, 'pdf-loaded'); await close(); return { ok: true }; });
  await step('image', async () => {
    const d = await open('image/png');
    const img = await until('the picture', () => { const i = d.querySelector('img'); return i && i.naturalWidth && i; });
    const width = img.naturalWidth; await close(); return { ok: width === 240, width };
  });
  for (const [name, type] of [['video', 'video/mp4'], ['audio', 'audio/wav']]) {
    await step(name, async () => {
      const d = await open(type);
      const m = await until(`the ${name}`, () => { const e = d.querySelector(name); return e && e.readyState >= 1 && e; });
      const seconds = m.duration; await close(); return { ok: seconds > 1 && seconds < 3, seconds };
    });
  }
  await step('resize a picture', async () => {
    button('Inscribe', '[role=tab]').click();
    (await until('the form', () => button('Image or file', '[role=radio]'))).click();
    const c = canvas(3000, 2000); grain(c);
    const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
    choose(await until('the file button', () => document.querySelector('[role=tabpanel] input[type=file]')), new File([blob], 'photo.png', { type: 'image/png' }));
    const text = await until('the result', () => { const g = document.querySelector('[aria-label="Picture size"]'); return g && /to fit|too large/.test(g.innerText) && g.innerText; });
    return { ok: text.includes('Resized to fit') && text.includes('3000×2000'), text: text.split('\n').filter(Boolean).slice(0, 2).join(' ') };
  });
  await step('resize a video', async () => {
    const type = ['video/mp4;codecs=avc1.42E01F', 'video/webm;codecs=vp9'].find((m) => window.MediaRecorder && MediaRecorder.isTypeSupported(m));
    if (!type) return { ok: false, error: 'no recorder' };
    // A large clip to start from, made here.
    const c = canvas(1280, 720); noise(c, 0);
    const rec = new MediaRecorder(c.captureStream(24), { mimeType: type, videoBitsPerSecond: 8_000_000 });
    const parts = []; rec.ondataavailable = (e) => parts.push(e.data);
    const stopped = new Promise((r) => { rec.onstop = r; });
    rec.start();
    for (const end = Date.now() + 4000; Date.now() < end; await sleep(40)) noise(c, (Date.now() % 40000) / 8);
    rec.stop(); await stopped;
    const plain = type.split(';')[0];
    const file = new File(parts, plain === 'video/mp4' ? 'clip.mp4' : 'clip.webm', { type: plain });
    choose(document.querySelector('[role=tabpanel] input[type=file]'), file);
    const text = await until('the result', () => { const g = document.querySelector('[aria-label="Video size"]'); return g && /to fit|too large|not resized/.test(g.innerText) && !/Resizing/.test(g.innerText) && g.innerText; }, 90000);
    return { ok: text.includes('Resized to fit'), from: file.size, recorder: type, text: text.split('\n').filter(Boolean).slice(0, 2).join(' ') };
  });
  out.done = true;
})();
