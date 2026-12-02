// A tiny relay that lets the browser edition talk to Jira. Browsers refuse to call Jira directly (CORS); this script
// runs on your own computer, passes the requests on to ONE Jira site and adds the headers the browser needs.
// It needs only Node.js (no npm install):
//     node scripts/jira-relay.js https://yourcompany.atlassian.net [port]
// then enter  http://localhost:4318  as "Relay address" in the Jira dialog. Leave it running while you pull.
// Safety: it listens on this computer only, forwards only read requests (GET) under /rest/ to the one site you name,
// stores nothing and logs no passwords or tokens (your token travels in the request header, as it would to Jira itself).
const http = require('http');
const target = (() => { try { return new URL(process.argv[2]); } catch { return null; } })();
const PORT = Number(process.argv[3] || process.env.PORT || 4318);
if (!target || !/^https?:$/.test(target.protocol)) { console.error('Usage: node scripts/jira-relay.js https://yourcompany.atlassian.net [port]'); process.exit(1); }
const base = target.origin + target.pathname.replace(/\/+$/, '');

http.createServer(async (req, res) => {
  const origin = req.headers.origin || '*';
  const cors = { 'Access-Control-Allow-Origin': origin, 'Vary': 'Origin', 'Access-Control-Allow-Headers': 'Authorization, Accept, Content-Type', 'Access-Control-Allow-Methods': 'GET, OPTIONS', 'Access-Control-Allow-Private-Network': 'true', 'Access-Control-Max-Age': '600' };
  if (req.method === 'OPTIONS') { res.writeHead(204, cors); return res.end(); }
  const fail = (code, msg) => { res.writeHead(code, { ...cors, 'Content-Type': 'application/json' }); res.end(JSON.stringify({ errorMessages: [msg] })); };
  if (req.method !== 'GET' || !/^\/rest\//.test(req.url) || req.url.includes('..')) return fail(403, 'The relay only passes on read requests to /rest/.');
  try {
    const r = await fetch(base + req.url, { headers: { Authorization: req.headers.authorization || '', Accept: 'application/json' }, signal: AbortSignal.timeout(60000) });
    const body = Buffer.from(await r.arrayBuffer());
    res.writeHead(r.status, { ...cors, 'Content-Type': r.headers.get('content-type') || 'application/json', ...(r.headers.get('retry-after') ? { 'Retry-After': r.headers.get('retry-after') } : {}) });
    res.end(body);
  } catch (e) { fail(502, 'The relay could not reach ' + target.origin + ': ' + (e.cause && e.cause.code || e.message)); }
}).listen(PORT, '127.0.0.1', () => console.log(`Jira relay for ${base}\nListening on http://localhost:${PORT} (this computer only). Enter that address as "Relay address" in the Jira dialog.`));
