// Local JSON data store with atomic writes and rolling backups. All data stays on this machine.
import fs from 'node:fs';
import path from 'node:path';
import type { Account, Instrument, Settings, Txn } from '../shared/types';
import { DEFAULT_SETTINGS } from '../shared/types';
import type { TaxProfile } from '../shared/tax/compute';

export interface DB {
  version: 1;
  accounts: Account[];
  txns: Txn[];
  instruments: Record<string, Instrument>;
  settings: Settings & { providerKeys: { finnhub?: string; tiingo?: string; massive?: string }; massiveRatePerMin?: number };
  taxProfiles: Record<string, TaxProfile>;
  layouts: Record<string, unknown>;
  watchlists: Record<string, string[]>;
  importPresets: Record<string, unknown>;
  /** Chart presets: indicator groups, layout templates and per-indicator defaults. */
  presets: Record<string, unknown>;
  /** Custom symbol groups, keyed by id (charted as @ID). */
  groups: Record<string, unknown>;
}

export const DATA_DIR = process.env.OPTUP_DATA_DIR ?? path.resolve(process.cwd(), 'data');
const FILE = path.join(DATA_DIR, 'opt-up.json');
const BACKUPS = path.join(DATA_DIR, 'backups');
const KEEP = 40;

function empty(): DB {
  return {
    version: 1,
    accounts: [{ id: 'main', name: 'Brokerage', type: 'taxable', basisReported: true }],
    txns: [],
    instruments: {},
    settings: { ...DEFAULT_SETTINGS, providerKeys: {} },
    taxProfiles: {},
    layouts: {},
    watchlists: { Default: ['SPY', 'QQQ', 'AAPL', 'MSFT', 'NVDA', 'TLT'] },
    importPresets: {},
    presets: {},
    groups: {},
  };
}

let db: DB | null = null;
let lastBackup = 0;

export function load(): DB {
  if (db) return db;
  fs.mkdirSync(BACKUPS, { recursive: true });
  if (fs.existsSync(FILE)) {
    const raw = JSON.parse(fs.readFileSync(FILE, 'utf8')) as Partial<DB>;
    const e = empty();
    db = { ...e, ...raw, settings: { ...e.settings, ...(raw.settings ?? {}), providerKeys: { ...(raw.settings?.providerKeys ?? {}) } } } as DB;
  } else {
    db = empty();
    save();
  }
  if (process.env.MASSIVE_API_KEY && !db.settings.providerKeys.massive) db.settings.providerKeys.massive = process.env.MASSIVE_API_KEY;
  if (process.env.FINNHUB_API_KEY && !db.settings.providerKeys.finnhub) db.settings.providerKeys.finnhub = process.env.FINNHUB_API_KEY;
  return db;
}

/** Atomic write: temp file + rename. A timestamped backup is kept at most every 10 minutes (and before imports). */
export function save(forceBackup = false) {
  if (!db) return;
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const now = Date.now();
  if (fs.existsSync(FILE) && (forceBackup || now - lastBackup > 10 * 60_000)) {
    backup();
    lastBackup = now;
  }
  const tmp = `${FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(db, null, 1));
  fs.renameSync(tmp, FILE);
}

export function backup(): string | null {
  if (!fs.existsSync(FILE)) return null;
  fs.mkdirSync(BACKUPS, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const dest = path.join(BACKUPS, `opt-up-${stamp}.json`);
  fs.copyFileSync(FILE, dest);
  const files = fs.readdirSync(BACKUPS).filter((f) => f.endsWith('.json')).sort();
  for (const f of files.slice(0, Math.max(0, files.length - KEEP))) fs.unlinkSync(path.join(BACKUPS, f));
  return path.basename(dest);
}

export function listBackups() {
  if (!fs.existsSync(BACKUPS)) return [];
  return fs.readdirSync(BACKUPS).filter((f) => f.endsWith('.json')).sort().reverse()
    .map((f) => ({ name: f, size: fs.statSync(path.join(BACKUPS, f)).size }));
}

export function restoreBackup(name: string) {
  if (!/^opt-up-[\w-]+\.json$/.test(name)) throw new Error('bad backup name');
  const src = path.join(BACKUPS, name);
  const parsed = JSON.parse(fs.readFileSync(src, 'utf8'));
  replaceAll(parsed);
}

export function replaceAll(next: Partial<DB>) {
  const cur = load();
  backup();
  const e = empty();
  db = {
    ...e,
    ...next,
    settings: { ...e.settings, ...(next.settings ?? {}), providerKeys: { ...cur.settings.providerKeys, ...(next.settings?.providerKeys ?? {}) } },
  } as DB;
  save();
}

/** State sent to the browser: API keys are replaced by booleans. */
export function publicState() {
  const d = load();
  const keys = d.settings.providerKeys;
  return {
    ...d,
    settings: {
      ...d.settings,
      providerKeys: {},
      hasKey: { massive: !!keys.massive, finnhub: !!keys.finnhub, tiingo: !!keys.tiingo },
    },
  };
}

export function newId(prefix = 't'): string {
  return `${prefix}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}
