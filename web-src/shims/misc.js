// os / crypto / child_process / http stand-ins for the browser build.
exports.os = { homedir: () => '/home', tmpdir: () => '/tmp' };
exports.crypto = { randomUUID: () => (self.crypto && self.crypto.randomUUID ? self.crypto.randomUUID() : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => { const r = (Math.random() * 16) | 0; return (c === 'x' ? r : (r & 3) | 8).toString(16); })) };
const noProc = () => { throw Object.assign(new Error('Not available in the browser version'), { code: 'ENOENT' }); };
exports.child_process = { spawn: noProc, execFileSync: noProc, execFile: (bin, args, opts, cb) => { const f = typeof opts === 'function' ? opts : cb; setTimeout(() => f && f(Object.assign(new Error('Programs cannot run in the browser version'), { code: 'ENOENT' }), '', ''), 0); } };
exports.http = {};
