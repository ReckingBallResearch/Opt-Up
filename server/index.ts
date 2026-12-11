// Opt-Up local server: JSON storage API + market-data proxy. Binds to localhost only by default.
import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { load, save, publicState, newId, listBackups, restoreBackup, replaceAll, backup, type DB } from './store';
import * as M from './market/index';
import { P } from './market/index';
import type { Account, Instrument, Txn } from '../shared/types';
import { normalizeSymbol } from '../shared/instruments';
import { isValidDate } from '../shared/dates';
import { groupHistory, groupQuoteFor } from './groups';
import { isGroupSymbol } from '../shared/groups';
import { withUserHistory, listUserHistory, getUserHistory, putUserHistory, deleteUserHistory, exportUserHistory, importUserHistory } from './userHistory';

const app = express();
// Only answer requests addressed to this machine by name, so a web page can't reach the API through DNS rebinding.
app.use((req, res, next) => (/^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(req.headers.host ?? '') ? next() : res.status(403).end()));
app.use(express.json({ limit: '50mb' }));

const keys = () => {
  const k = load().settings.providerKeys;
  return { massive: k.massive, finnhub: k.finnhub };
};
const wrap = (fn: (req: express.Request, res: express.Response) => unknown) => async (req: express.Request, res: express.Response) => {
  try {
    const out = await fn(req, res);
    if (out !== undefined && !res.headersSent) res.json(out);
  } catch (e) {
    if (!res.headersSent) res.status(400).json({ error: (e as Error).message });
  }
};

function cleanTxn(t: Partial<Txn>): Txn {
  if (!t.date || !isValidDate(t.date)) throw new Error(`Invalid date: ${t.date}`);
  if (!t.action) throw new Error('Missing action');
  if (!t.symbol && !['DEPOSIT', 'WITHDRAW', 'FEE', 'INTEREST'].includes(t.action)) throw new Error('Missing symbol');
  const n = (x: unknown) => (x === undefined || x === null || x === '' ? undefined : Number(x));
  const out: Txn = {
    ...t,
    id: t.id ?? newId(),
    accountId: t.accountId ?? load().accounts[0]?.id ?? 'main',
    date: t.date,
    action: t.action,
    symbol: t.symbol ? normalizeSymbol(t.symbol) : 'CASH',
    quantity: Math.abs(n(t.quantity) ?? 0),
    price: n(t.price) ?? 0,
    fees: Math.abs(n(t.fees) ?? 0),
  } as Txn;
  for (const k of ['amount', 'accruedInterest', 'splitRatio', 'costBasis', 'settlementPrice', 'seq'] as const) {
    const v = n(t[k]);
    if (v === undefined) delete out[k];
    else (out as unknown as Record<string, number>)[k] = v;
  }
  for (const [k, v] of Object.entries(out)) if (!Number.isNaN(v) && typeof v === 'number' && !isFinite(v)) throw new Error(`Invalid ${k}`);
  return out;
}

// ------------------------------------------------------------------ state

app.get('/api/state', wrap(() => publicState()));

app.post('/api/txns', wrap((req) => {
  const db = load();
  const list = (Array.isArray(req.body) ? req.body : [req.body]).map(cleanTxn);
  const ids = new Set(db.txns.map((t) => t.id));
  for (const t of list) if (ids.has(t.id)) t.id = newId();
  db.txns.push(...list);
  save(list.length > 20);
  return { added: list.length, txns: list };
}));

app.put('/api/txns/:id', wrap((req) => {
  const db = load();
  const i = db.txns.findIndex((t) => t.id === req.params.id);
  if (i < 0) throw new Error('not found');
  db.txns[i] = cleanTxn({ ...req.body, id: req.params.id });
  save();
  return db.txns[i];
}));

app.post('/api/txns/delete', wrap((req) => {
  const db = load();
  const ids = new Set<string>(req.body.ids ?? []);
  const before = db.txns.length;
  db.txns = db.txns.filter((t) => !ids.has(t.id));
  save(ids.size > 5);
  return { deleted: before - db.txns.length };
}));

app.put('/api/accounts', wrap((req) => {
  const db = load();
  const accounts = req.body as Account[];
  if (!Array.isArray(accounts) || !accounts.length) throw new Error('At least one account is required');
  db.accounts = accounts.map((a) => ({ ...a, id: a.id || newId('a') }));
  save();
  return db.accounts;
}));

app.put('/api/instruments/:symbol', wrap((req) => {
  const db = load();
  const sym = normalizeSymbol(req.params.symbol);
  db.instruments[sym] = { ...(req.body as Instrument), symbol: sym };
  save();
  return db.instruments[sym];
}));

app.delete('/api/instruments/:symbol', wrap((req) => {
  const db = load();
  delete db.instruments[req.params.symbol];
  save();
  return { ok: true };
}));

app.put('/api/settings', wrap((req) => {
  const db = load();
  const body = { ...(req.body as Partial<DB['settings']> & { hasKey?: unknown }) };
  delete body.hasKey;
  const keysIn = body.providerKeys ?? {};
  delete body.providerKeys;
  db.settings = { ...db.settings, ...body };
  for (const [k, v] of Object.entries(keysIn)) {
    const kk = k as keyof DB['settings']['providerKeys'];
    if (v === null || v === '') delete db.settings.providerKeys[kk];
    else if (typeof v === 'string') db.settings.providerKeys[kk] = v.trim();
  }
  if (db.settings.massiveRatePerMin) P.massiveLimiter.perMinute = db.settings.massiveRatePerMin;
  save();
  return publicState().settings;
}));

for (const coll of ['taxProfiles', 'layouts', 'watchlists', 'importPresets', 'presets', 'groups'] as const) {
  app.put(`/api/${coll}/:key`, wrap((req) => {
    const db = load();
    (db[coll] as Record<string, unknown>)[req.params.key] = req.body;
    save();
    return { ok: true };
  }));
  app.delete(`/api/${coll}/:key`, wrap((req) => {
    const db = load();
    delete (db[coll] as Record<string, unknown>)[req.params.key];
    save();
    return { ok: true };
  }));
}

// ------------------------------------------------------------------ backup / export

app.get('/api/export', (_req, res) => {
  const d = { ...publicState(), userHistory: exportUserHistory() };
  res.setHeader('Content-Disposition', `attachment; filename="opt-up-export-${new Date().toISOString().slice(0, 10)}.json"`);
  res.json(d);
});
app.post('/api/import', wrap((req) => {
  const body = req.body as Partial<DB>;
  if (!body || !Array.isArray(body.txns)) throw new Error('Not an Opt-Up export file');
  const { userHistory, ...rest } = body as Partial<DB> & { userHistory?: unknown };
  replaceAll(rest);
  importUserHistory(userHistory);
  return { ok: true, txns: body.txns.length };
}));
app.get('/api/backups', wrap(() => listBackups()));
app.post('/api/backups', wrap(() => ({ name: backup() })));
app.post('/api/backups/restore/:name', wrap((req) => { restoreBackup(req.params.name); return { ok: true }; }));

// ------------------------------------------------------------------ market data

app.get('/api/quotes', wrap(async (req) => {
  const symbols = String(req.query.symbols ?? '').split(',').map((s) => s.trim()).filter(Boolean).slice(0, 400);
  const out = await M.getQuotes(symbols.filter((s) => !isGroupSymbol(s)), keys());
  await Promise.all(symbols.filter(isGroupSymbol).map(async (s) => {
    try { out[s] = await groupQuoteFor(s, keys()); } catch (e) { out[s] = { error: (e as Error).message }; }
  }));
  return out;
}));
app.get('/api/history', wrap(async (req) => {
  const symbol = String(req.query.symbol);
  const range = String(req.query.range ?? '1y');
  const interval = String(req.query.interval ?? '1d');
  if (isGroupSymbol(symbol)) return groupHistory(symbol, range, interval, keys());
  let h = null;
  let err: Error | null = null;
  try { h = await M.getHistory(symbol, range, interval, keys()); } catch (e) { err = e as Error; }
  return withUserHistory(symbol, range, interval, h, err);
}));
// Uploaded price history (data/history/<SYMBOL>.json)
app.get('/api/userhistory', wrap(() => listUserHistory()));
app.get('/api/userhistory/:symbol', wrap((req) => getUserHistory(normalizeSymbol(req.params.symbol)) ?? { error: 'none' }));
app.put('/api/userhistory/:symbol', wrap((req) => {
  const h = putUserHistory(normalizeSymbol(req.params.symbol), req.body ?? {});
  return { ok: true, symbol: h.symbol, intervals: Object.fromEntries(Object.entries(h.series).map(([k, v]) => [k, v.length])) };
}));
app.delete('/api/userhistory/:symbol', wrap((req) => {
  deleteUserHistory(normalizeSymbol(req.params.symbol), req.query.interval ? String(req.query.interval) : undefined);
  return { ok: true };
}));
app.get('/api/chain', wrap(async (req) => M.getChain(String(req.query.symbol).toUpperCase(), req.query.expiration ? String(req.query.expiration) : undefined, keys())));
app.get('/api/search', wrap(async (req) => M.search(String(req.query.q ?? ''))));
app.get('/api/yields', wrap(async () => M.treasuryYields(keys())));
app.get('/api/close-on', wrap(async (req) => M.closeOn(String(req.query.symbol), String(req.query.date), keys())));
app.get('/api/corporate-actions', wrap(async (req) => {
  const k = keys().massive;
  if (!k) throw new Error('Add a Massive API key in Settings to look up dividends and splits.');
  const s = String(req.query.symbol).toUpperCase();
  const [dividends, splits] = await Promise.all([P.massiveDividends(k, s), P.massiveSplits(k, s)]);
  return { dividends, splits };
}));
app.get('/api/market/status', wrap(async () => {
  const k = keys();
  let market: unknown = null;
  if (k.massive) { try { market = await P.massiveStatus(k.massive); } catch (e) { market = { error: (e as Error).message }; } }
  return { ...M.providerStatus(), market, keys: { massive: !!k.massive, finnhub: !!k.finnhub } };
}));
/** Live latency/freshness probe of every provider for one symbol. */
app.get('/api/market/probe', wrap(async (req) => {
  const s = String(req.query.symbol ?? 'SPY').toUpperCase();
  const k = keys();
  const run = async (name: string, fn: () => Promise<{ price: number; time?: number; freshness?: string }>) => {
    const t0 = performance.now();
    try {
      const q = await fn();
      return { provider: name, ok: true, ms: Math.round(performance.now() - t0), price: q.price, ageSec: q.time ? Math.round((Date.now() - q.time) / 1000) : null, freshness: q.freshness };
    } catch (e) {
      return { provider: name, ok: false, ms: Math.round(performance.now() - t0), error: (e as Error).message.slice(0, 160) };
    }
  };
  const jobs = [run('yahoo', () => P.yahooQuote(s)), run('nasdaq', () => P.nasdaqQuote(s))];
  if (k.finnhub) jobs.push(run('finnhub', () => P.finnhubQuote(k.finnhub!, s)));
  if (k.massive) jobs.push(run('massive (prev close)', () => P.massivePrevClose(k.massive!, s)));
  return Promise.all(jobs);
}));

// ------------------------------------------------------------------ static (production)

const dist = process.env.OPTUP_DIST ?? path.resolve(process.cwd(), 'dist');
if ((process.env.NODE_ENV === 'production' || process.argv.includes('--production')) && fs.existsSync(dist)) {
  app.use(express.static(dist));
  app.get(/^\/(?!api\/).*/, (_req, res) => res.sendFile(path.join(dist, 'index.html')));
}

const PORT = Number(process.env.OPTUP_PORT ?? 5174);
const HOST = process.env.OPTUP_HOST ?? '127.0.0.1';
load();
if (load().settings.massiveRatePerMin) P.massiveLimiter.perMinute = load().settings.massiveRatePerMin!;
export const server = app.listen(PORT, HOST, () => {
  console.log(`Opt-Up API on http://${HOST}:${PORT}  (data: ${path.resolve(process.env.OPTUP_DATA_DIR ?? 'data')})`);
});
