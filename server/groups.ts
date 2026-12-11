// Custom groups as chart symbols (@ID): history and quotes built from the members.
import { load } from './store';
import * as M from './market/index';
import type { Keys } from './market/index';
import type { History, Quote } from './market/types';
import { groupBars, groupQuote, groupIdOf, type SymbolGroup } from '../shared/groups';
import { withUserHistory } from './userHistory';

export function getGroup(symbol: string): SymbolGroup {
  const g = (load().groups ?? {})[groupIdOf(symbol).toUpperCase()] as SymbolGroup | undefined;
  if (!g) throw new Error(`No group ${symbol}`);
  return g;
}

const baseTime = (g: SymbolGroup) => Date.parse(`${g.baseDate ?? g.createdAt.slice(0, 10)}T00:00:00Z`) / 1000;

async function memberHistory(symbol: string, range: string, interval: string, keys: Keys) {
  let h: History | null = null;
  let err: Error | null = null;
  try { h = await M.getHistory(symbol, range, interval, keys); } catch (e) { err = e as Error; }
  try { return withUserHistory(symbol, range, interval, h, err).candles; } catch { return []; }
}

export async function groupHistory(symbol: string, range: string, interval: string, keys: Keys): Promise<History> {
  const g = getGroup(symbol);
  const syms = [...new Set(g.members.map((m) => m.symbol))];
  const data = Object.fromEntries(await Promise.all(syms.map(async (s) => [s, await memberHistory(s, range, interval, keys)] as const)));
  const candles = groupBars(g, data, baseTime(g));
  if (!candles.length) throw new Error(`No history for any member of ${g.name}`);
  const missing = syms.filter((s) => !data[s].length);
  return { symbol, interval, candles, name: g.name, source: `group of ${syms.length}${missing.length ? ` (no data: ${missing.join(', ')})` : ''}` } as History;
}

/** Smallest Yahoo range that reaches back to the group's base date. */
function rangeSince(t: number) {
  const days = (Date.now() / 1000 - t) / 86400;
  return ([[25, '1mo'], [85, '3mo'], [175, '6mo'], [360, '1y'], [725, '2y'], [1820, '5y'], [3650, '10y']] as const).find(([d]) => days < d)?.[1] ?? 'max';
}

const etDate = (ms: number) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(ms));

export async function groupQuoteFor(symbol: string, keys: Keys): Promise<Quote> {
  const g = getGroup(symbol);
  const syms = [...new Set(g.members.map((m) => m.symbol))];
  const qs = await M.getQuotes(syms, keys);
  const ok = Object.fromEntries(Object.entries(qs).filter(([, q]) => 'price' in q)) as Record<string, Quote>;
  let prevLevel: number | undefined;
  let high52: number | undefined;
  let low52: number | undefined;
  try {
    const r = rangeSince(baseTime(g));
    const h = await groupHistory(symbol, g.method === 'weights' && !['1mo', '3mo', '6mo'].includes(r) ? r : '1y', '1d', keys);
    const latest = Math.max(...Object.values(ok).map((q) => q.time ?? 0));
    const session = latest ? etDate(latest) : etDate(Date.now());
    const before = h.candles.filter((c) => etDate(c.time * 1000) < session);
    prevLevel = before[before.length - 1]?.close;
    const year = h.candles.filter((c) => c.time >= Date.now() / 1000 - 365 * 86400);
    if (year.length) { high52 = Math.max(...year.map((c) => c.high)); low52 = Math.min(...year.map((c) => c.low)); }
  } catch { /* history is optional for the quote */ }
  const r = groupQuote(g, ok, prevLevel);
  if (!isFinite(r.price) || (g.method === 'shares' && !r.price)) throw new Error(`No quotes for members of ${g.name}`);
  const times = Object.values(ok).map((q) => q.time ?? 0).filter(Boolean);
  const time = times.length ? Math.min(...times) : undefined;
  return {
    symbol, price: r.price, prevClose: r.prevClose, change: r.price - r.prevClose, changePct: r.changePct, name: g.name, time,
    ageSec: time ? (Date.now() - time) / 1000 : undefined, high52: high52 !== undefined ? Math.max(high52, r.price) : undefined, low52: low52 !== undefined ? Math.min(low52, r.price) : undefined,
    source: r.missing ? `group (${r.missing} member${r.missing > 1 ? 's' : ''} without a quote)` : 'group', freshness: 'unknown',
  };
}
