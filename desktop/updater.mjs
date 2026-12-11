// Self-update for the Mac app. Every merge to main publishes a build on GitHub Releases (.github/workflows/mac-app.yml).
// The app checks there at start and every few hours, downloads a newer build in the background, and swaps it into
// place when you quit (or at once if you click the notification). Your data is in userData and is never touched.
// Builds are signed ad hoc, so Apple's own updater (Squirrel) can't be used; this swaps the .app bundle itself.
import { app, Notification } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
const REPO = 'ReckingBallResearch/Opt-Up';
const EVERY_MS = 4 * 3600_000;
const log = (...a) => console.log('[updater]', ...a);

let staged = null; // { version, app } ready to install
let relaunch = false;
let applied = false;
let busy = false;

const newer = (a, b) => {
  const x = a.split('.').map(Number);
  const y = b.split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
};

/** /Applications/Opt-Up.app, or null when not running from a bundle we can replace. */
function bundlePath() {
  const p = path.resolve(process.execPath, '..', '..', '..');
  if (!p.endsWith('.app')) return null;
  try { fs.accessSync(path.dirname(p), fs.constants.W_OK); fs.accessSync(p, fs.constants.W_OK); } catch { return null; }
  return p;
}

async function check() {
  if (busy || staged) return;
  busy = true;
  try {
    const res = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'Opt-Up-updater' }, signal: AbortSignal.timeout(20_000) });
    if (!res.ok) { log('release check', res.status); return; }
    const rel = await res.json();
    const version = String(rel.tag_name ?? '').replace(/^v/, '');
    if (!/^\d+(\.\d+)*$/.test(version) || !newer(version, app.getVersion())) return;
    const asset = (rel.assets ?? []).find((a) => a.name.endsWith(`-${process.arch}.zip`));
    if (!asset) { log('no asset for', process.arch); return; }
    const dir = path.join(app.getPath('userData'), 'updates');
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    const zip = path.join(dir, asset.name);
    log('downloading', version);
    const dl = await fetch(asset.browser_download_url, { headers: { 'user-agent': 'Opt-Up-updater' }, signal: AbortSignal.timeout(15 * 60_000) });
    if (!dl.ok) throw new Error(`download ${dl.status}`);
    fs.writeFileSync(zip, Buffer.from(await dl.arrayBuffer()));
    if (asset.size && fs.statSync(zip).size !== asset.size) throw new Error('download incomplete');
    await run('/usr/bin/ditto', ['-x', '-k', zip, dir]);
    const next = path.join(dir, 'Opt-Up.app');
    await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', next]);
    const { stdout } = await run('/usr/bin/defaults', ['read', path.join(next, 'Contents', 'Info.plist'), 'CFBundleShortVersionString']);
    if (stdout.trim() !== version) throw new Error(`downloaded ${stdout.trim()}, expected ${version}`);
    fs.rmSync(zip, { force: true });
    staged = { version, app: next };
    log('ready', version);
    if (Notification.isSupported()) {
      const n = new Notification({ title: `Opt-Up ${version} is ready`, body: 'It installs when you quit Opt-Up. Click to restart and update now.' });
      n.on('click', () => { relaunch = true; app.quit(); });
      n.show();
    }
  } catch (e) {
    log('failed', e?.message ?? e);
  } finally {
    busy = false;
  }
}

/** After this process exits, a small script swaps the new bundle in (keeping the old one if anything fails). */
function apply() {
  const target = bundlePath();
  if (!staged || applied || !target) return;
  applied = true;
  const script = `
    while kill -0 ${process.pid} 2>/dev/null; do sleep 0.3; done
    T="$1"; N="$2"
    rm -rf "$T.old"
    if mv "$T" "$T.old" && /usr/bin/ditto "$N" "$T"; then rm -rf "$T.old" "$N"; else rm -rf "$T"; mv "$T.old" "$T"; fi
    /usr/bin/xattr -cr "$T" 2>/dev/null
    if [ "$3" = 1 ]; then /usr/bin/open "$T"; fi`;
  spawn('/bin/sh', ['-c', script, 'opt-up-update', target, staged.app, relaunch ? '1' : '0'], { detached: true, stdio: 'ignore' }).unref();
}

export function startUpdater() {
  if (!app.isPackaged || process.platform !== 'darwin' || process.env.OPTUP_NO_UPDATE || !bundlePath()) return;
  app.on('will-quit', apply);
  setTimeout(check, 15_000);
  setInterval(check, EVERY_MS).unref?.();
}
