// Market-data providers. None of the free endpoints are official, contractual APIs except Massive/Finnhub;
// all can change or rate-limit without notice, so every call has a fallback.
import { getJson, num, RateLimiter } from './http';
import type { Candle, Chain, ChainRow, History, Quote } from './types';
import { formatOcc, isOptionSymbol, parseOptionSymbol } from '../../shared/instruments';

// ---------------------------------------------------------------- Yahoo Finance (chart endpoint, no key)

const YAHOO = 'https://query1.finance.yahoo.com';

const pos = (v: unknown) => { const n = num(v); return n !== undefined && n > 0 ? n : undefined; };

export function yahooSymbol(s: string): string {
  if (isOptionSymbol(s) || s.startsWith('^')) return s;
  return s.replace(/\./g, '-');
}

interface YahooChart {
  chart: {
    result: {
      meta: Record<string, unknown> & { regularMarketPrice?: number; regularMarketTime?: number; chartPreviousClose?: number; longName?: string; shortName?: string; currency?: string; exchangeName?: string; instrumentType?: string };
      timestamp?: number[];
      indicators: { quote: { open: (number | null)[]; high: (number | null)[]; low: (number | null)[]; close: (number | null)[]; volume: (number | null)[] }[]; adjclose?: { adjclose: (number | null)[] }[] };
    }[] | null;
    error: { description: string } | null;
  };
}

async function yahooChart(symbol: string, range: string, interval: string) {
  const url = `${YAHOO}/v8/finance/chart/${encodeURIComponent(yahooSymbol(symbol))}?range=${range}&interval=${interval}&includePrePost=false&events=div%2Csplits`;
  const j = await getJson<YahooChart>('yahoo', url);
  const r = j.chart.result?.[0];
  if (!r) throw new Error(`yahoo: ${j.chart.error?.description ?? 'no data'}`);
  return r;
}

export async function yahooQuote(symbol: string): Promise<Quote> {
  const r = await yahooChart(symbol, '1d', '1d');
  const m = r.meta;
  const price = m.regularMarketPrice;
  if (price === undefined) throw new Error('yahoo: no price');
  const time = (m.regularMarketTime ?? 0) * 1000;
  const prev = m.chartPreviousClose;
  const ageSec = time ? Math.max(0, (Date.now() - time) / 1000) : undefined;
  return {
    symbol, price, prevClose: prev, change: prev !== undefined ? price - prev : undefined,
    changePct: prev ? (price / prev - 1) * 100 : undefined, time, ageSec,
    name: m.longName ?? m.shortName, currency: m.currency, exchange: m.exchangeName as string, source: 'yahoo',
    // Yahoo reports 0 for fields it doesn't have (e.g. day range of yield indexes)
    dayHigh: pos(m.regularMarketDayHigh), dayLow: pos(m.regularMarketDayLow), high52: pos(m.fiftyTwoWeekHigh), low52: pos(m.fiftyTwoWeekLow), volume: pos(m.regularMarketVolume),
    // Yahoo streams real-time prices for most US-listed stocks/ETFs; indexes and options are typically 15-min delayed.
    freshness: symbol.startsWith('^') || isOptionSymbol(symbol) ? 'delayed' : 'unknown',
  };
}

export async function yahooHistory(symbol: string, range: string, interval: string): Promise<History> {
  const r = await yahooChart(symbol, range, interval);
  const ts = r.timestamp ?? [];
  const q = r.indicators.quote[0];
  const candles: Candle[] = [];
  for (let i = 0; i < ts.length; i++) {
    const c = q.close[i];
    if (c === null || c === undefined) continue;
    candles.push({ time: ts[i], open: q.open[i] ?? c, high: q.high[i] ?? c, low: q.low[i] ?? c, close: c, volume: q.volume[i] ?? 0 });
  }
  return { symbol, interval, candles, source: 'yahoo', name: r.meta.longName ?? r.meta.shortName };
}

export async function yahooSearch(q: string) {
  const j = await getJson<{ quotes: { symbol: string; shortname?: string; longname?: string; quoteType?: string; exchDisp?: string; sector?: string; industry?: string }[] }>(
    'yahoo', `${YAHOO}/v1/finance/search?q=${encodeURIComponent(q)}&quotesCount=10&newsCount=0`);
  return j.quotes.map((x) => ({ symbol: x.symbol, name: x.longname ?? x.shortname ?? '', type: x.quoteType ?? '', exchange: x.exchDisp ?? '', sector: x.sector, industry: x.industry }));
}

// ---------------------------------------------------------------- Nasdaq.com public API (no key)

const NASDAQ = 'https://api.nasdaq.com/api';

/** Parse "Dec 3, 2026 2:15 PM ET" as US/Eastern. */
export function parseEtTimestamp(s: string): number | undefined {
  const m = s.match(/([A-Za-z]{3}) (\d{1,2}), (\d{4})(?: (\d{1,2}):(\d{2}) (AM|PM))?/);
  if (!m) return undefined;
  const mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'].indexOf(m[1]);
  let h = m[4] ? Number(m[4]) % 12 : 16;
  if (m[6] === 'PM') h += 12;
  const y = Number(m[3]);
  const d = Number(m[2]);
  const offset = isEasternDst(y, mon, d) ? 4 : 5;
  return Date.UTC(y, mon, d, h + offset, m[5] ? Number(m[5]) : 0);
}

function isEasternDst(y: number, mon: number, d: number): boolean {
  const nthSunday = (month: number, n: number) => {
    const first = new Date(Date.UTC(y, month, 1)).getUTCDay();
    return 1 + ((7 - first) % 7) + 7 * (n - 1);
  };
  const start = nthSunday(2, 2); // second Sunday in March
  const end = nthSunday(10, 1); // first Sunday in November
  if (mon < 2 || mon > 10) return false;
  if (mon > 2 && mon < 10) return true;
  return mon === 2 ? d >= start : d < end;
}

async function nasdaqTry<T>(path: (cls: string) => string, classes = ['stocks', 'etf', 'index']): Promise<T> {
  let last: Error | null = null;
  for (const cls of classes) {
    try {
      const j = await getJson<{ data: T | null; status?: { rCode: number; bCodeMessage?: { errorMessage: string }[] } }>('nasdaq', `${NASDAQ}${path(cls)}`);
      if (j.data) return j.data;
      last = new Error(j.status?.bCodeMessage?.[0]?.errorMessage ?? 'no data');
    } catch (e) {
      last = e as Error;
    }
  }
  throw last ?? new Error('nasdaq: no data');
}

export async function nasdaqQuote(symbol: string): Promise<Quote> {
  const d = await nasdaqTry<{ companyName?: string; primaryData: { lastSalePrice: string; netChange: string; percentageChange: string; lastTradeTimestamp: string; isRealTime: boolean; bidPrice?: string; askPrice?: string; volume?: string } }>(
    (cls) => `/quote/${encodeURIComponent(symbol)}/info?assetclass=${cls}`);
  const p = d.primaryData;
  const price = num(p.lastSalePrice);
  if (price === undefined) throw new Error('nasdaq: no price');
  const change = num(p.netChange);
  const time = parseEtTimestamp(p.lastTradeTimestamp);
  return {
    symbol, price, change, changePct: num(p.percentageChange), prevClose: change !== undefined ? price - change : undefined,
    bid: num(p.bidPrice), ask: num(p.askPrice), volume: num(p.volume), time,
    ageSec: time ? Math.max(0, (Date.now() - time) / 1000) : undefined, name: d.companyName, source: 'nasdaq',
    freshness: p.isRealTime ? 'realtime' : 'delayed',
  };
}

interface NasdaqChainRow { expirygroup: string; expiryDate: string | null; strike: string | null; drillDownURL: string | null; [k: string]: string | boolean | null }

export async function nasdaqChain(underlying: string, expiration?: string): Promise<Chain> {
  const today = new Date().toISOString().slice(0, 10);
  const far = new Date(Date.now() + 3 * 365 * 86400_000).toISOString().slice(0, 10);
  const q = expiration
    ? `fromdate=${expiration}&todate=${expiration}&money=all&limit=1000`
    : `fromdate=${today}&todate=${far}&money=at&limit=2000`;
  const d = await nasdaqTry<{ lastTrade?: string; table: { rows: NasdaqChainRow[] } }>(
    (cls) => `/quote/${encodeURIComponent(underlying)}/option-chain?assetclass=${cls}&${q}`);
  const rows: ChainRow[] = [];
  const exps = new Set<string>();
  for (const r of d.table.rows) {
    if (!r.drillDownURL || !r.strike) continue;
    const m = r.drillDownURL.match(/\/([a-z.]+)-*(\d{6})([cp])(\d{8})$/i);
    if (!m) continue;
    const parsed = parseOptionSymbol(`${m[1].toUpperCase()}${m[2]}C${m[4]}`);
    if (!parsed) continue;
    exps.add(parsed.expiration);
    for (const right of ['C', 'P'] as const) {
      const p = right === 'C' ? 'c_' : 'p_';
      rows.push({
        symbol: formatOcc({ ...parsed, right }), expiration: parsed.expiration, strike: parsed.strike, right,
        bid: num(r[`${p}Bid`]), ask: num(r[`${p}Ask`]), last: num(r[`${p}Last`]), volume: num(r[`${p}Volume`]), openInterest: num(r[`${p}Openinterest`]),
      });
    }
  }
  const lt = d.lastTrade?.match(/\$([\d,.]+)/);
  return {
    underlying, underlyingPrice: lt ? num(lt[1]) : undefined, expirations: [...exps].sort(), rows, source: 'nasdaq', asOf: Date.now(),
    note: 'Nasdaq.com option quotes (no Greeks; IV/Greeks computed locally from the bid/ask midpoint).',
  };
}

// ---------------------------------------------------------------- Cboe delayed quotes (no key, 15-min delayed)

export async function cboeChain(underlying: string): Promise<Chain> {
  const idx = ['SPX', 'SPXW', 'NDX', 'RUT', 'VIX', 'XSP', 'DJX', 'OEX', 'XEO'].includes(underlying.toUpperCase());
  const sym = idx ? `_${underlying.toUpperCase()}` : underlying.toUpperCase();
  const j = await getJson<{ timestamp?: string; data: { current_price?: number; options: Record<string, number | string>[] } }>(
    'cboe', `https://cdn.cboe.com/api/global/delayed_quotes/options/${sym}.json`);
  const rows: ChainRow[] = [];
  const exps = new Set<string>();
  for (const o of j.data.options) {
    const p = parseOptionSymbol(String(o.option));
    if (!p) continue;
    exps.add(p.expiration);
    rows.push({
      symbol: formatOcc(p), expiration: p.expiration, strike: p.strike, right: p.right,
      bid: num(o.bid), ask: num(o.ask), last: num(o.last_trade_price), volume: num(o.volume), openInterest: num(o.open_interest),
      iv: num(o.iv), delta: num(o.delta), gamma: num(o.gamma), theta: num(o.theta), vega: num(o.vega),
    });
  }
  return { underlying, underlyingPrice: j.data.current_price, expirations: [...exps].sort(), rows, source: 'cboe', asOf: Date.now(), note: 'Cboe delayed quotes (15 minutes), Greeks from Cboe.' };
}

// ---------------------------------------------------------------- Massive (formerly Polygon.io), API key

const MASSIVE = 'https://api.massive.com';
export const massiveLimiter = new RateLimiter(5);

export function massiveTicker(symbol: string): string {
  if (isOptionSymbol(symbol)) return `O:${symbol}`;
  if (symbol.startsWith('^')) return `I:${symbol.slice(1)}`;
  return symbol;
}

function massiveGet<T>(key: string, path: string): Promise<T> {
  return massiveLimiter.schedule(() => getJson<T>('massive', `${MASSIVE}${path}`, { Authorization: `Bearer ${key}` }));
}

interface MassiveAgg { t: number; o: number; h: number; l: number; c: number; v: number }

/** Previous trading day's official daily bar (end-of-day). */
export async function massivePrevClose(key: string, symbol: string): Promise<Quote> {
  const j = await massiveGet<{ results?: MassiveAgg[] }>(key, `/v2/aggs/ticker/${encodeURIComponent(massiveTicker(symbol))}/prev?adjusted=true`);
  const r = j.results?.[0];
  if (!r) throw new Error('massive: no data');
  return { symbol, price: r.c, volume: r.v, time: r.t, ageSec: (Date.now() - r.t) / 1000, source: 'massive', freshness: 'eod' };
}

export async function massiveDaily(key: string, symbol: string, from: string, to: string): Promise<History> {
  const j = await massiveGet<{ results?: MassiveAgg[] }>(key, `/v2/aggs/ticker/${encodeURIComponent(massiveTicker(symbol))}/range/1/day/${from}/${to}?adjusted=true&sort=asc&limit=50000`);
  const candles = (j.results ?? []).map((r) => ({ time: Math.floor(r.t / 1000), open: r.o, high: r.h, low: r.l, close: r.c, volume: r.v }));
  return { symbol, interval: '1d', candles, source: 'massive' };
}

/** Close on a specific date (e.g. Dec 31 for Section 1256 year-end marks); walks back to the last trading day. */
export async function massiveCloseOn(key: string, symbol: string, date: string): Promise<{ date: string; close: number } | null> {
  const from = new Date(Date.parse(date) - 10 * 86400_000).toISOString().slice(0, 10);
  const h = await massiveDaily(key, symbol, from, date);
  const last = h.candles[h.candles.length - 1];
  return last ? { date: new Date(last.time * 1000).toISOString().slice(0, 10), close: last.close } : null;
}

export async function massiveContracts(key: string, underlying: string, expiration?: string) {
  const q = new URLSearchParams({ underlying_ticker: underlying, limit: '1000', expired: 'false' });
  if (expiration) q.set('expiration_date', expiration);
  const j = await massiveGet<{ results?: { ticker: string; contract_type: string; expiration_date: string; strike_price: number; shares_per_contract: number }[] }>(key, `/v3/reference/options/contracts?${q}`);
  return (j.results ?? []).map((r) => ({ symbol: r.ticker.replace(/^O:/, ''), expiration: r.expiration_date, strike: r.strike_price, right: r.contract_type === 'call' ? 'C' as const : 'P' as const, multiplier: r.shares_per_contract }));
}

export async function massiveDividends(key: string, symbol: string) {
  const j = await massiveGet<{ results?: { ex_dividend_date: string; pay_date: string; cash_amount: number; dividend_type: string; frequency: number }[] }>(key, `/v3/reference/dividends?ticker=${encodeURIComponent(symbol)}&limit=100&order=desc`);
  return j.results ?? [];
}

export async function massiveSplits(key: string, symbol: string) {
  const j = await massiveGet<{ results?: { execution_date: string; split_from: number; split_to: number }[] }>(key, `/v3/reference/splits?ticker=${encodeURIComponent(symbol)}&limit=100&order=desc`);
  return j.results ?? [];
}

export async function massiveStatus(key: string) {
  return massiveGet<Record<string, unknown>>(key, '/v1/marketstatus/now');
}

// ---------------------------------------------------------------- Finnhub (API key, free tier real-time US quotes)

export async function finnhubQuote(key: string, symbol: string): Promise<Quote> {
  const j = await getJson<{ c: number; d: number; dp: number; pc: number; t: number; h?: number; l?: number; o?: number }>('finnhub', `https://finnhub.io/api/v1/quote?symbol=${encodeURIComponent(symbol)}`, { 'X-Finnhub-Token': key });
  if (!j.c) throw new Error('finnhub: no price');
  const time = j.t * 1000;
  return { symbol, price: j.c, change: j.d, changePct: j.dp, prevClose: j.pc, open: j.o || undefined, dayHigh: j.h || undefined, dayLow: j.l || undefined, time, ageSec: (Date.now() - time) / 1000, source: 'finnhub', freshness: 'realtime' };
}
