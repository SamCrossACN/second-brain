// Bundles the editor (ProseMirror + our code) into public/editor.bundle.js and its stylesheet into public/editor.css
const esbuild = require('esbuild'), fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..');
esbuild.buildSync({ entryPoints: [path.join(root, 'editor-src/index.js')], bundle: true, minify: !process.env.EDITOR_DEV, format: 'iife', globalName: 'SBEditor', target: ['chrome120'], outfile: path.join(root, 'public/editor.bundle.js'), logLevel: 'warning' });
const css = ['prosemirror-view/style/prosemirror.css', 'prosemirror-gapcursor/style/gapcursor.css', 'prosemirror-tables/style/tables.css'].map((f) => fs.readFileSync(path.join(root, 'node_modules', f), 'utf8')).join('\n') + '\n' + fs.readFileSync(path.join(root, 'editor-src/editor.css'), 'utf8');
fs.writeFileSync(path.join(root, 'public/editor.css'), css);
console.log('editor built:', (fs.statSync(path.join(root, 'public/editor.bundle.js')).size / 1024).toFixed(0) + ' KB js,', (css.length / 1024).toFixed(0) + ' KB css');
