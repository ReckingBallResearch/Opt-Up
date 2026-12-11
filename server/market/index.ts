// Provider routing with fallbacks, caching and a disk cache for daily history.
import fs from 'node:fs';
import path from 'node:path';
import { cached, stats } from './http';
import * as P from './providers';
import type { Chain, History, Quote } from './types';
import { isOptionSymbol } from '../../shared/instruments';

export interface Keys { massive?: string; finnhub?: string }

export type ProviderName = 'yahoo' | 'nasdaq' | 'finnhub' | 'massive';

export async function getQuote(symbol: string, keys: Keys, order: ProviderName[] = ['yahoo', 'nasdaq', 'finnhub', 'massive']): Promise<Quote> {
  return cached(`q:${symbol}`, 15_000, async () => {
    const errors: string[] = [];
    for (const p of order) {
      try {
        if (p === 'yahoo') return await P.yahooQuote(symbol);
        if (p === 'nasdaq' && !isOptionSymbol(symbol) && !symbol.startsWith('^')) return await P.nasdaqQuote(symbol);
        if (p === 'finnhub' && keys.finnhub && !isOptionSymbol(symbol)) return await P.finnhubQuote(keys.finnhub, symbol);
        if (p === 'massive' && keys.massive) return await cached(`mprev:${symbol}`, 6 * 3600_000, () => P.massivePrevClose(keys.massive!, symbol));
      } catch (e) {
        errors.push(`${p}: ${(e as Error).message}`);
      }
    }
    throw new Error(`No quote for ${symbol} (${errors.join('; ') || 'no provider available'})`);
  });
}

export async function getQuotes(symbols: string[], keys: Keys) {
  const out: Record<string, Quote | { error: string }> = {};
  await Promise.all(symbols.map(async (s) => {
    try { out[s] = await withRangeStats(await getQuote(s, keys), keys); } catch (e) { out[s] = { error: (e as Error).message }; }
  }));
  return out;
}

/** Fills 52-week and latest-session high/low from daily history (disk-cached 12h) when the quote source lacks them. */
async function withRangeStats(q: Quote, keys: Keys): Promise<Quote> {
  if (isOptionSymbol(q.symbol) || (q.high52 !== undefined && q.dayHigh !== undefined)) return q;
  try {
    const h = await getHistory(q.symbol, '1y', '1d', keys);
    const c = h.candles;
    if (!c.length) return q;
    const last = c[c.length - 1];
    return {
      ...q,
      high52: q.high52 ?? Math.max(q.price, ...c.map((x) => x.high)),
      low52: q.low52 ?? Math.min(q.price, ...c.map((x) => x.low)),
      dayHigh: q.dayHigh ?? last.high,
      dayLow: q.dayLow ?? last.low,
    };
  } catch { return q; }
}

const CACHE_DIR = path.resolve(process.env.OPTUP_DATA_DIR ?? path.resolve(process.cwd(), 'data'), 'cache');

function diskGet(key: string, maxAgeMs: number): History | null {
  try {
    const f = path.join(CACHE_DIR, `${key.replace(/[^\w.^-]/g, '_')}.json`);
    const st = fs.statSync(f);
    if (Date.now() - st.mtimeMs > maxAgeMs) return null;
    return JSON.parse(fs.readFileSync(f, 'utf8')) as History;
  } catch { return null; }
}
function diskPut(key: string, h: History) {
  try {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
    fs.writeFileSync(path.join(CACHE_DIR, `${key.replace(/[^\w.^-]/g, '_')}.json`), JSON.stringify(h));
  } catch { /* cache is best-effort */ }
}

const RANGE_DAYS: Record<string, number> = { '1d': 1, '5d': 5, '1mo': 31, '3mo': 92, '6mo': 183, '1y': 366, '2y': 731, '5y': 1827, '10y': 3653, max: 3653 * 3 };

export async function getHistory(symbol: string, range: string, interval: string, keys: Keys): Promise<History> {
  const daily = ['1d', '1wk', '1mo'].includes(interval);
  const key = `h:${symbol}:${range}:${interval}`;
  return cached(key, daily ? 3600_000 : 60_000, async () => {
    if (daily) {
      const d = diskGet(key, 12 * 3600_000);
      if (d) return d;
    }
    const errors: string[] = [];
    try {
      const h = await P.yahooHistory(symbol, range, interval);
      if (h.candles.length) {
        if (daily) diskPut(key, h);
        return h;
      }
      errors.push('yahoo: empty');
    } catch (e) { errors.push(`yahoo: ${(e as Error).message}`); }
    if (keys.massive && interval === '1d') {
      try {
        const to = new Date().toISOString().slice(0, 10);
        const from = new Date(Date.now() - (RANGE_DAYS[range] ?? 366) * 86400_000).toISOString().slice(0, 10);
        const h = await P.massiveDaily(keys.massive, symbol, from, to);
        if (h.candles.length) { diskPut(key, h); return h; }
        errors.push('massive: empty');
      } catch (e) { errors.push(`massive: ${(e as Error).message}`); }
    }
    // stale disk cache is better than nothing
    const stale = diskGet(key, Infinity);
    if (stale) return { ...stale, source: `${stale.source} (cached)` };
    throw new Error(`No history for ${symbol} (${errors.join('; ')})`);
  });
}

export async function getChain(underlying: string, expiration: string | undefined, keys: Keys): Promise<Chain> {
  return cached(`c:${underlying}:${expiration ?? ''}`, 60_000, async () => {
    const errors: string[] = [];
    try {
      const c = await P.nasdaqChain(underlying, expiration);
      if (c.rows.length) return c;
      errors.push('nasdaq: empty');
    } catch (e) { errors.push(`nasdaq: ${(e as Error).message}`); }
    try {
      const c = await cached(`cboe:${underlying}`, 60_000, () => P.cboeChain(underlying));
      const rows = expiration ? c.rows.filter((r) => r.expiration === expiration) : c.rows;
      if (rows.length) return { ...c, rows };
      errors.push('cboe: empty');
    } catch (e) { errors.push(`cboe: ${(e as Error).message}`); }
    if (keys.massive) {
      try {
        const list = await P.massiveContracts(keys.massive, underlying, expiration);
        if (list.length) {
          return {
            underlying, expirations: [...new Set(list.map((x) => x.expiration))].sort(), rows: list.map((x) => ({ ...x })), source: 'massive',
            asOf: Date.now(), note: 'Massive free plan: contract list only (no live option quotes on the free tier).',
          };
        }
      } catch (e) { errors.push(`massive: ${(e as Error).message}`); }
    }
    throw new Error(`No option chain for ${underlying} (${errors.join('; ')})`);
  });
}

export async function search(q: string) {
  return cached(`s:${q.toLowerCase()}`, 3600_000, () => P.yahooSearch(q));
}

export async function treasuryYields(keys: Keys) {
  const tickers: [string, string, number][] = [['^IRX', '13W', 0.25], ['^FVX', '5Y', 5], ['^TNX', '10Y', 10], ['^TYX', '30Y', 30]];
  const out = await Promise.all(tickers.map(async ([s, label, years]) => {
    try { const q = await getQuote(s, keys, ['yahoo']); return { label, years, yield: q.price, change: q.change }; } catch { return { label, years, yield: NaN }; }
  }));
  return out;
}

export async function closeOn(symbol: string, date: string, keys: Keys) {
  if (keys.massive) {
    try {
      const r = await P.massiveCloseOn(keys.massive, symbol, date);
      if (r) return { ...r, source: 'massive' };
    } catch { /* fall through */ }
  }
  const h = await getHistory(symbol, '2y', '1d', keys);
  const cutoff = Date.parse(date) / 1000 + 86400;
  const c = h.candles.filter((x) => x.time < cutoff).pop();
  return c ? { date: new Date(c.time * 1000).toISOString().slice(0, 10), close: c.close, source: h.source } : null;
}

export function providerStatus() {
  return { stats, massiveQueue: P.massiveLimiter.queued, massiveRatePerMin: P.massiveLimiter.perMinute };
}

export { P };
