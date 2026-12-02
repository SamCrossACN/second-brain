// Serves the browser edition (web/) on http://localhost:4400 for trying it out. Any static host works too (use https).
const http = require('http'), fs = require('fs'), path = require('path');
const dir = path.join(__dirname, '..', 'web'), port = Number(process.env.PORT || 4400);
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.gif': 'image/gif', '.xml': 'text/xml' };
http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname); if (p.endsWith('/')) p += 'index.html';
  const f = path.join(dir, p);
  if (!f.startsWith(dir) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end('Not found'); }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'no-store' }); fs.createReadStream(f).pipe(res);
}).listen(port, '127.0.0.1', () => console.log(`Second Brain (browser edition): http://localhost:${port}`));
