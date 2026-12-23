// The PDF page inside the sandboxed frame (opaque origin, no network). The wallet
// sends the file's bytes with postMessage; pages are drawn to canvases only, so links,
// forms and scripts inside the PDF do nothing.
const status = document.getElementById('status');
const pages = document.getElementById('pages');
const tell = (type, extra) => window.parent.postMessage({ type, ...extra }, '*');

async function show(data) {
  const doc = await globalThis.pdfjsLib.getDocument({ data, useSystemFonts: true, enableXfa: false, useWasm: false }).promise;
  const draw = async (holder) => {
    const page = await doc.getPage(Number(holder.dataset.page));
    const base = page.getViewport({ scale: 1 });
    const width = Math.max(200, pages.clientWidth);
    const scale = Math.min(4, (width / base.width) * Math.min(2, window.devicePixelRatio || 1));
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);
    holder.style.aspectRatio = `${base.width} / ${base.height}`;
    holder.replaceChildren(canvas);
    await page.render({ canvas, viewport }).promise;
  };
  const seen = new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      seen.unobserve(e.target);
      draw(e.target).catch(() => { e.target.textContent = 'This page could not be drawn.'; });
    }
  }, { rootMargin: '600px' });
  const count = Math.min(doc.numPages, 500);
  for (let n = 1; n <= count; n++) {
    const holder = document.createElement('div');
    holder.className = 'page';
    holder.dataset.page = String(n);
    holder.setAttribute('aria-label', `Page ${n} of ${doc.numPages}`);
    pages.append(holder);
    seen.observe(holder);
  }
  status.textContent = `${doc.numPages} page${doc.numPages === 1 ? '' : 's'}${count < doc.numPages ? `, first ${count} shown` : ''}`;
  tell('pdf-loaded', { pages: doc.numPages });
}

let received = false;
window.addEventListener('message', (e) => {
  if (e.source !== window.parent || received || e.data?.type !== 'pdf-data') return;
  received = true;
  show(new Uint8Array(e.data.data)).catch((err) => {
    status.textContent = err?.name === 'PasswordException' ? 'This PDF is protected with a password.' : 'This file could not be read as a PDF.';
    tell('pdf-error', { message: status.textContent });
  });
});
tell('pdf-ready');
