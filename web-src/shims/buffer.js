// A small Buffer for the browser build: a Uint8Array with toString('utf8'|'base64') and Buffer.from(...).
const enc = new TextEncoder(), dec = new TextDecoder();
class Buffer extends Uint8Array {
  toString(e = 'utf8') {
    if (e === 'base64') { let s = ''; for (let i = 0; i < this.length; i += 0x8000) s += String.fromCharCode.apply(null, this.subarray(i, i + 0x8000)); return btoa(s); }
    return dec.decode(this);
  }
  static from(x, e = 'utf8') {
    if (typeof x === 'string') {
      if (e === 'base64') { const s = atob(x); const b = new Buffer(s.length); for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i); return b; }
      const u = enc.encode(x); const b = new Buffer(u.length); b.set(u); return b;
    }
    const u = x instanceof ArrayBuffer ? new Uint8Array(x) : x; const b = new Buffer(u.length); b.set(u); return b;
  }
  static isBuffer(x) { return x instanceof Uint8Array; }
  static alloc(n) { return new Buffer(n); }
  static concat(list) { const n = list.reduce((a, b) => a + b.length, 0); const o = new Buffer(n); let i = 0; for (const b of list) { o.set(b, i); i += b.length; } return o; }
}
module.exports = { Buffer };
