// UI choices (open brain, panel sizes, display settings). Kept in this browser and mirrored to the in-page config for settings the server code reads.
window.store = (() => {
  let data = {};
  try { const f = JSON.parse(localStorage.getItem('sb-config-files') || '{}'); data = (JSON.parse(f['/.config/config.json'] || '{}').ui) || {}; } catch {}
  let queue = {}, timer = null;
  const flush = () => { timer = null; const body = JSON.stringify(queue); queue = {}; try { fetch('/api/ui-state', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body }); } catch {} };
  return {
    getItem: (k) => (Object.prototype.hasOwnProperty.call(data, k) ? data[k] : null),
    setItem(k, v) { v = String(v); if (data[k] === v) return; data[k] = v; queue[k] = v; if (!timer) timer = setTimeout(flush, 250); },
    removeItem(k) { if (!(k in data)) return; delete data[k]; queue[k] = null; if (!timer) timer = setTimeout(flush, 250); },
  };
})();
