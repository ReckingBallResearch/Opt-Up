// Opt-Up desktop app (Electron): runs the local server inside the app and shows the UI in a window.
// Data lives in ~/Library/Application Support/Opt-Up/data on a Mac (Electron's userData folder).
import { app, BrowserWindow, dialog, shell } from 'electron';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { startUpdater } from './updater.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
let win = null;
let base = '';

// Port 5180 keeps the app clear of the dev servers (5173/5174); another free port is used if it's taken.
function pickPort(preferred) {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', () => {
      const t = net.createServer();
      t.listen(0, '127.0.0.1', () => { const p = t.address().port; t.close(() => resolve(p)); });
    });
    s.listen(preferred, '127.0.0.1', () => s.close(() => resolve(preferred)));
  });
}

async function startServer() {
  const port = await pickPort(5180);
  process.env.NODE_ENV = 'production';
  process.env.OPTUP_PORT = String(port);
  process.env.OPTUP_DATA_DIR = path.join(app.getPath('userData'), 'data');
  process.env.OPTUP_DIST = path.join(here, '..', 'dist');
  const { server } = await import(pathToFileURL(path.join(here, 'server.mjs')).href);
  if (!server.listening) await new Promise((resolve, reject) => { server.once('listening', resolve); server.once('error', reject); });
  base = `http://127.0.0.1:${port}`;
}

function openWindow() {
  win = new BrowserWindow({
    width: 1440, height: 920, minWidth: 1000, minHeight: 640,
    title: 'Opt-Up', backgroundColor: '#191919', show: false,
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  const local = (u) => u === base || u.startsWith(`${base}/`);
  const external = (u) => { if (/^https?:\/\//i.test(u)) shell.openExternal(u); };
  // Source links (IRS, FTB, TradingView) open in your normal browser, never inside the app.
  win.webContents.setWindowOpenHandler(({ url }) => { if (!local(url)) external(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!local(url)) { e.preventDefault(); external(url); } });
  win.once('ready-to-show', () => win.show());
  win.on('closed', () => { win = null; });
  win.loadURL(base);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.on('window-all-closed', () => app.quit());
  app.whenReady()
    .then(startServer)
    .then(openWindow)
    .then(startUpdater)
    .catch((e) => {
      dialog.showErrorBox('Opt-Up could not start', String(e?.stack ?? e));
      app.quit();
    });
}
