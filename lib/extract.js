// Text extraction for Office files Claude's Read tool can't open directly.
// Images, PDFs and plain text are read natively by Claude, so they need nothing here.
const { execFileSync } = require('child_process');
const fs = require('fs');

const unzip = (file, entry) => {
  try { return execFileSync('unzip', ['-p', file, entry], { encoding: 'utf8', maxBuffer: 80 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] }); }
  catch { return ''; }
};
const list = (file) => {
  try { return execFileSync('unzip', ['-Z1', file], { encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 }).split('\n').filter(Boolean); }
  catch { return []; }
};
const unxml = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const natural = (a, b) => a.localeCompare(b, undefined, { numeric: true });

function docx(file) {
  const xml = unzip(file, 'word/document.xml');
  return unxml(xml
    .replace(/<w:tab\/>/g, '\t').replace(/<w:br[^>]*\/>/g, '\n')
    .replace(/<\/w:tc>/g, ' | ').replace(/<\/w:tr>/g, '\n')
    .replace(/<\/w:p>/g, '\n')
    .replace(/<[^>]+>/g, '')).replace(/\n{3,}/g, '\n\n').trim();
}

function pptx(file) {
  const slides = list(file).filter((f) => /^ppt\/slides\/slide\d+\.xml$/.test(f)).sort(natural);
  return slides.map((s, i) => {
    const xml = unzip(file, s).replace(/<\/a:p>/g, '\n').replace(/<[^>]+>/g, '');
    return `## Slide ${i + 1}\n\n${unxml(xml).replace(/\n{3,}/g, '\n\n').trim()}`;
  }).join('\n\n');
}

function xlsx(file) {
  const shared = [...unzip(file, 'xl/sharedStrings.xml').matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => unxml(m[1].replace(/<[^>]+>/g, '')));
  const wb = unzip(file, 'xl/workbook.xml');
  const names = [...wb.matchAll(/<sheet [^>]*name="([^"]*)"/g)].map((m) => unxml(m[1]));
  const sheets = list(file).filter((f) => /^xl\/worksheets\/sheet\d+\.xml$/.test(f)).sort(natural);
  return sheets.map((s, i) => {
    const xml = unzip(file, s);
    const rows = [...xml.matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)].map((r) =>
      [...r[1].matchAll(/<c ([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)].map((c) => {
        const t = (c[1].match(/t="([^"]*)"/) || [])[1];
        const body = c[2] || '';
        const v = (body.match(/<v>([\s\S]*?)<\/v>/) || [])[1];
        if (t === 's' && v != null) return shared[Number(v)] || '';
        if (t === 'inlineStr') return unxml(body.replace(/<[^>]+>/g, ''));
        return v != null ? unxml(v) : '';
      }).join('\t'));
    return `## Sheet: ${names[i] || i + 1}\n\n${rows.join('\n')}`;
  }).join('\n\n');
}

function textutil(file) {
  return execFileSync('textutil', ['-convert', 'txt', '-stdout', file], { encoding: 'utf8', maxBuffer: 80 * 1024 * 1024 });
}

// Returns extracted text, or null if the type needs no extraction / is unsupported.
function extractText(file, ext) {
  try {
    switch (ext.toLowerCase()) {
      case 'docx': return docx(file);
      case 'pptx': return pptx(file);
      case 'xlsx': return xlsx(file);
      case 'doc': case 'rtf': case 'odt': return textutil(file);
      default: return null;
    }
  } catch { return null; }
}

module.exports = { extractText };
