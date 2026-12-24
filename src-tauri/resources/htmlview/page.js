// Runs first in every HTML inscription the wallet shows, inside the same sealed frame and
// with no more rights than the inscription itself (see src/htmlview.rs).
//
// * Video and audio taken from another inscription are loaded as a whole and played from
//   memory: web views cannot stream media from the wallet's own content address.
// * Links to websites do nothing instead of replacing the page with an error: the frame
//   may not leave the wallet.
(() => {
  'use strict';
  const me = document.currentScript;
  if (me) me.remove();
  const CONTENT = /^\/content\/[0-9a-f]{64}i\d+$/;
  const done = new WeakMap();
  const inscription = (value) => {
    try {
      const url = new URL(value, document.baseURI);
      return url.host === location.host && CONTENT.test(url.pathname) ? url.href : null;
    } catch {
      return null;
    }
  };
  const fill = async (media) => {
    const values = [media.getAttribute('src'), ...[...media.querySelectorAll('source[src]')].map((s) => s.getAttribute('src'))];
    const from = values.filter(Boolean).map(inscription).find(Boolean);
    if (!from || done.get(media) === from) return;
    done.set(media, from);
    try {
      const answer = await fetch(from);
      if (!answer.ok) return;
      const type = answer.headers.get('content-type') || '';
      const kind = media.localName === 'video' ? 'video/mp4' : 'audio/mpeg';
      const bytes = await answer.arrayBuffer();
      if (done.get(media) !== from) return;
      media.src = URL.createObjectURL(new Blob([bytes], { type: /^(audio|video)\//.test(type) ? type : kind }));
    } catch {
      /* left as the page made it */
    }
  };
  const scan = (node) => {
    if (node.nodeType !== 1) return;
    if (node.matches('video,audio')) fill(node);
    if (node.localName === 'source' && node.parentElement && node.parentElement.matches('video,audio')) fill(node.parentElement);
    node.querySelectorAll('video,audio').forEach(fill);
  };
  new MutationObserver((list) => {
    for (const change of list) {
      if (change.type === 'attributes') scan(change.target);
      else change.addedNodes.forEach(scan);
    }
  }).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['src'] });
  document.addEventListener('click', (event) => {
    const link = event.target instanceof Element ? event.target.closest('a[href],area[href]') : null;
    if (link && /^https?:$/.test(new URL(link.href, document.baseURI).protocol) && new URL(link.href, document.baseURI).host !== location.host) event.preventDefault();
  });
})();
