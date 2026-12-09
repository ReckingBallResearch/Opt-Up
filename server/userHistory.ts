// Price history the user uploads, one file per symbol in <data>/history. Merged into /api/history responses.
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './store';
import type { Bar } from '../shared/analytics/indicators';
import { INTERVAL_SEC, barsForInterval, mergeBars, rangeStart } from '../shared/history';
import type { History } from './market/types';

export interface UserHistory {
  symbol: string;
  /** On a period that both the provider and the upload cover, whose bar is shown. */
  prefer: 'mine' | 'provider';
  series: Record<string, Bar[]>;
  updatedAt: string;
  note?: string;
}

const DIR = path.join(DATA_DIR, 'history');
const file = (sym: string) => path.join(DIR, `${encodeURIComponent(sym.toUpperCase())}.json`);

export function getUserHistory(sym: string): UserHistory | null {
  try { return JSON.parse(fs.readFileSync(file(sym), 'utf8')) as UserHistory; } catch { return null; }
}

function write(h: UserHistory) {
  fs.mkdirSync(DIR, { recursive: true });
  const f = file(h.symbol);
  const tmp = `${f}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(h));
  fs.renameSync(tmp, f);
}

export function listUserHistory() {
  if (!fs.existsSync(DIR)) return [];
  return fs.readdirSync(DIR).filter((f) => f.endsWith('.json')).map((f) => {
    const h = getUserHistory(decodeURIComponent(f.slice(0, -5)));
    if (!h) return null;
    return {
      symbol: h.symbol, prefer: h.prefer, updatedAt: h.updatedAt, note: h.note,
      intervals: Object.entries(h.series).map(([interval, c]) => ({ interval, count: c.length, from: c[0]?.time, to: c[c.length - 1]?.time })),
    };
  }).filter((x) => !!x).sort((a, b) => a!.symbol.localeCompare(b!.symbol));
}

function validBars(raw: unknown): Bar[] {
  if (!Array.isArray(raw)) throw new Error('candles must be an array');
  const m = new Map<number, Bar>();
  for (const r of raw as Record<string, unknown>[]) {
    const b = { time: Number(r.time), open: Number(r.open), high: Number(r.high), low: Number(r.low), close: Number(r.close), volume: Number(r.volume ?? 0) || 0 };
    if (![b.time, b.open, b.high, b.low, b.close].every(isFinite) || b.close <= 0 || b.high < b.low) continue;
    m.set(Math.floor(b.time), { ...b, time: Math.floor(b.time) });
  }
  return [...m.values()].sort((a, b) => a.time - b.time);
}

export function putUserHistory(sym: string, body: { interval?: string; candles?: unknown; mode?: 'merge' | 'replace'; prefer?: 'mine' | 'provider'; note?: string }) {
  const symbol = sym.toUpperCase();
  const cur = getUserHistory(symbol) ?? { symbol, prefer: 'mine', series: {}, updatedAt: '' };
  if (body.prefer === 'mine' || body.prefer === 'provider') cur.prefer = body.prefer;
  if (body.note !== undefined) cur.note = String(body.note).slice(0, 200);
  if (body.candles !== undefined) {
    const interval = String(body.interval ?? '1d');
    if (!(interval in INTERVAL_SEC)) throw new Error(`Unknown interval ${interval}`);
    const bars = validBars(body.candles);
    if (!bars.length) throw new Error('No valid bars to save');
    if (body.mode === 'replace' || !cur.series[interval]) cur.series[interval] = bars;
    else {
      const m = new Map(cur.series[interval].map((b) => [b.time, b]));
      for (const b of bars) m.set(b.time, b);
      cur.series[interval] = [...m.values()].sort((a, b) => a.time - b.time);
    }
  }
  cur.updatedAt = new Date().toISOString();
  write(cur);
  return cur;
}

export function deleteUserHistory(sym: string, interval?: string) {
  const h = getUserHistory(sym);
  if (!h) return;
  if (interval) {
    delete h.series[interval];
    if (Object.keys(h.series).length) { write(h); return; }
  }
  fs.rmSync(file(sym), { force: true });
}

/** All uploaded files, for the full export. */
export function exportUserHistory(): Record<string, UserHistory> {
  return Object.fromEntries(listUserHistory().map((x) => [x!.symbol, getUserHistory(x!.symbol)!]));
}
export function importUserHistory(all: unknown) {
  if (!all || typeof all !== 'object') return;
  for (const [sym, h] of Object.entries(all as Record<string, UserHistory>)) {
    if (!h?.series) continue;
    const series: Record<string, Bar[]> = {};
    for (const [iv, bars] of Object.entries(h.series)) if (iv in INTERVAL_SEC) series[iv] = validBars(bars);
    write({ symbol: sym.toUpperCase(), prefer: h.prefer === 'provider' ? 'provider' : 'mine', series, updatedAt: h.updatedAt ?? new Date().toISOString(), note: h.note });
  }
}

/** Provider history (or its failure) plus the user's bars for that symbol, cut to the requested range. */
export function withUserHistory(symbol: string, range: string, interval: string, provider: History | null, err: Error | null): History {
  const u = getUserHistory(symbol);
  const mine = u ? barsForInterval(u.series, interval) : [];
  if (!mine.length) {
    if (provider) return provider;
    throw err ?? new Error(`No history for ${symbol}`);
  }
  const merged = mergeBars(provider?.candles ?? [], mine, interval, u!.prefer);
  const from = rangeStart(range, merged[merged.length - 1].time);
  const candles = merged.filter((c) => c.time >= from);
  return {
    symbol, interval, candles,
    name: provider?.name,
    source: provider ? `${provider.source} + uploaded` : 'uploaded',
  } as History;
}
