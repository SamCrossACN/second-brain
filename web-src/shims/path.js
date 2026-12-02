// Minimal POSIX path module for the browser build.
const norm = (parts, abs) => {
  const out = [];
  for (const p of parts) { if (!p || p === '.') continue; if (p === '..') { if (out.length && out[out.length - 1] !== '..') out.pop(); else if (!abs) out.push('..'); } else out.push(p); }
  return out;
};
const path = {
  sep: '/',
  isAbsolute: (p) => String(p).startsWith('/'),
  normalize(p) { p = String(p); const abs = p.startsWith('/'); const s = norm(p.split('/'), abs).join('/'); return (abs ? '/' : '') + s || (abs ? '/' : '.'); },
  resolve(...args) {
    let r = '';
    for (let i = args.length - 1; i >= 0 && !r.startsWith('/'); i--) { const a = String(args[i] || ''); if (a) r = a + (r ? '/' + r : ''); }
    if (!r.startsWith('/')) r = '/' + r;
    return '/' + norm(r.split('/'), true).join('/');
  },
  join(...args) { const j = args.filter((a) => a !== '' && a != null).join('/'); return j ? path.normalize(j) : '.'; },
  dirname(p) { p = String(p).replace(/\/+$/, ''); const i = p.lastIndexOf('/'); return i < 0 ? '.' : i === 0 ? '/' : p.slice(0, i); },
  basename(p, ext) { p = String(p).replace(/\/+$/, ''); let b = p.slice(p.lastIndexOf('/') + 1); if (ext && b.endsWith(ext) && b !== ext) b = b.slice(0, -ext.length); return b; },
  extname(p) { const b = path.basename(p); const i = b.lastIndexOf('.'); return i <= 0 ? '' : b.slice(i); },
  relative(from, to) {
    const a = path.resolve(from).split('/').filter(Boolean), b = path.resolve(to).split('/').filter(Boolean);
    let i = 0; while (i < a.length && i < b.length && a[i] === b[i]) i++;
    return [...a.slice(i).map(() => '..'), ...b.slice(i)].join('/');
  },
  parse(p) { const root = String(p).startsWith('/') ? '/' : ''; const base = path.basename(p), ext = path.extname(p); return { root, dir: path.dirname(p), base, ext, name: ext ? base.slice(0, -ext.length) : base }; },
};
path.posix = path;
module.exports = path;
