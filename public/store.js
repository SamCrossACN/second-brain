// Remembers UI choices in the app's config file (via the local server) so they survive restarts and updates.
// Same API as localStorage; loaded before everything else. The initial read is synchronous so the first paint already uses the saved values.
// Where a file in the brain is shown from (the browser edition replaces this with its own).
if (!window.sbView) window.sbView = (brain, rel, bust) => `/view/${encodeURIComponent(brain)}/${String(rel).split('/').map(encodeURIComponent).join('/')}${bust ? '?r=' + bust : ''}`;
window.store = (() => {
  let data = {};
  try { const x = new XMLHttpRequest(); x.open('GET', '/api/ui-state', false); x.send(); if (x.status === 200) data = JSON.parse(x.responseText) || {}; } catch {}
  let queue = {}, timer = null;
  const flush = () => { timer = null; const body = JSON.stringify(queue); queue = {}; try { fetch('/api/ui-state', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, keepalive: true }); } catch {} };
  addEventListener('pagehide', () => { if (timer) { clearTimeout(timer); flush(); } });
  return {
    getItem: (k) => (Object.prototype.hasOwnProperty.call(data, k) ? data[k] : null),
    setItem(k, v) { v = String(v); if (data[k] === v) return; data[k] = v; queue[k] = v; if (!timer) timer = setTimeout(flush, 250); },
    removeItem(k) { if (!(k in data)) return; delete data[k]; queue[k] = null; if (!timer) timer = setTimeout(flush, 250); },
  };
})();
