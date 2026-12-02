// Text we can read in a browser. Word / PDF files are stored but not converted here.
const fs = require('fs');
const TEXT = new Set(['txt', 'md', 'markdown', 'csv', 'tsv', 'json', 'vtt', 'srt', 'html', 'htm', 'xml', 'log', 'yaml', 'yml']);
exports.extractText = (full, ext) => {
  if (!TEXT.has(String(ext).toLowerCase())) return null;
  try { return fs.readFileSync(full, 'utf8'); } catch { return null; }
};
