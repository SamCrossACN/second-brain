const { app, BrowserWindow, shell, Menu, dialog, ipcMain, session, systemPreferences } = require('electron');
const path = require('path');

// Default brains folder is ~/Documents/Second Brain; users can change it in Settings.
// (BRAINS_DIR in the environment still overrides and locks it.)
process.env.SB_CONFIG_DIR = app.getPath('userData');
if (!process.env.SB_DEFAULT_BRAINS) process.env.SB_DEFAULT_BRAINS = path.join(app.getPath('documents'), 'Second Brain');

let win;
let server;

async function createWindow() {
  const { start } = require('../server.js');
  server = await start(0); // any free port
  const port = server.address().port;
  // Meeting recording needs the microphone, and only for this app's own page.
  // microphone (meeting recording) and writing to the clipboard (Copy for Confluence); everything else stays denied
  const OK = new Set(['media', 'clipboard-sanitized-write']);
  const ours = (u) => String(u || '').startsWith(`http://localhost:${port}`);
  session.defaultSession.setPermissionRequestHandler((wc, perm, cb, details) => cb(OK.has(perm) && ours(details && details.requestingUrl)));
  session.defaultSession.setPermissionCheckHandler((wc, perm, origin) => OK.has(perm) && ours(origin));
  win = new BrowserWindow({
    width: 1440, height: 900, minWidth: 900, minHeight: 600,
    title: 'Second Brain', titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 16, y: 18 },
    backgroundColor: '#f6f7f9',
    webPreferences: { contextIsolation: true, sandbox: true, preload: path.join(__dirname, 'preload.js') },
  });
  // Keep navigation inside the app; open external links in the browser.
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith(`http://localhost:${port}`)) { e.preventDefault(); shell.openExternal(url); } });
  await win.loadURL(`http://localhost:${port}/?app=desktop`);
}

const menu = () => Menu.buildFromTemplate([
  { role: 'appMenu' },
  { role: 'editMenu' },
  { label: 'View', submenu: [{ role: 'reload' }, { role: 'togglefullscreen' }, { type: 'separator' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { role: 'resetZoom' }] },
  { label: 'Brains', submenu: [{ label: 'Show Brains Folder in Finder', click: () => shell.openPath(require('../server.js').B.ROOT) }] },
  { role: 'windowMenu' },
]);

ipcMain.handle('choose-folder', async (_e, startAt) => {
  const r = await dialog.showOpenDialog(win, { title: 'Choose where your brains are stored', defaultPath: startAt, properties: ['openDirectory', 'createDirectory'], buttonLabel: 'Choose Folder' });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle('mic-access', async () => (process.platform === 'darwin' ? systemPreferences.askForMediaAccess('microphone') : true));
ipcMain.handle('reveal', (_e, p) => shell.openPath(p));

app.whenReady().then(async () => {
  Menu.setApplicationMenu(menu());
  try { await createWindow(); } catch (e) { dialog.showErrorBox('Second Brain could not start', String(e && e.message || e)); app.quit(); }
  app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) createWindow(); });
});
app.on('window-all-closed', () => { if (server) server.close(); app.quit(); });
