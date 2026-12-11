// User-supplied price history: parse CSV/JSON exports, resample to coarser intervals and merge with provider bars.
import type { Bar } from './analytics/indicators';

export const INTERVAL_SEC: Record<string, number> = { '1m': 60, '5m': 300, '15m': 900, '30m': 1800, '1h': 3600, '1d': 86400, '1wk': 7 * 86400, '1mo': 30 * 86400 };
export const INTERVALS = Object.keys(INTERVAL_SEC);

export interface ParsedHistory { candles: Bar[]; interval: string; skipped: number; columns: string[]; errors: string[] }

/** Seconds offset of a time zone from UTC at a given instant (e.g. -18000 for New York in winter). */
function tzOffsetSec(utcMs: number, tz: string): number {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const p = Object.fromEntries(f.formatToParts(new Date(utcMs)).map((x) => [x.type, x.value]));
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second);
  return Math.round((asUtc - utcMs) / 1000);
}

/** Wall-clock time in a time zone -> unix seconds. */
export function zonedToUnix(y: number, mo: number, d: number, h: number, mi: number, s: number, tz: string): number {
  const guess = Date.UTC(y, mo - 1, d, h, mi, s);
  if (tz === 'UTC') return guess / 1000;
  let off = tzOffsetSec(guess, tz);
  off = tzOffsetSec(guess - off * 1000, tz);
  return guess / 1000 - off;
}

/**
 * Parses a date/time cell to unix seconds. Dates without a time are midnight UTC (how daily bars are keyed);
 * times without an offset are read in `tz` (default New York, the US exchange clock).
 */
export function parseTime(raw: string, tz = 'America/New_York'): number | null {
  const s = raw.trim().replace(/^"|"$/g, '');
  if (!s) return null;
  if (/^\d+(\.\d+)?$/.test(s)) {
    if (/^\d{8}$/.test(s)) return Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8)) / 1000;
    const n = Number(s);
    return n > 1e11 ? Math.floor(n / 1000) : n > 1e8 ? Math.floor(n) : null;
  }
  let y: number, mo: number, d: number, rest: string;
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(.*)$/.exec(s);
  if (m) { y = +m[1]; mo = +m[2]; d = +m[3]; rest = m[4]; }
  else if ((m = /^(\d{1,2})\/(\d{1,2})\/(\d{2,4})(.*)$/.exec(s))) { mo = +m[1]; d = +m[2]; y = +m[3] < 100 ? 2000 + +m[3] : +m[3]; rest = m[4]; }
  else {
    const t = Date.parse(s);
    return isNaN(t) ? null : Math.floor(t / 1000);
  }
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  rest = rest.trim().replace(/^T/i, '');
  if (!rest) return Date.UTC(y, mo - 1, d) / 1000;
  const t = /^(\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?\s*(AM|PM)?\s*(Z|UTC|GMT|[+-]\d{2}:?\d{2})?$/i.exec(rest);
  if (!t) return null;
  let h = +t[1];
  if (t[4]) h = (h % 12) + (t[4].toUpperCase() === 'PM' ? 12 : 0);
  const mi = +t[2];
  const sec = +(t[3] ?? 0);
  const z = t[5]?.toUpperCase();
  if (z) {
    let off = 0;
    if (z !== 'Z' && z !== 'UTC' && z !== 'GMT') {
      const zm = /([+-])(\d{2}):?(\d{2})/.exec(z)!;
      off = (zm[1] === '-' ? -1 : 1) * (+zm[2] * 3600 + +zm[3] * 60);
    }
    return Date.UTC(y, mo - 1, d, h, mi, sec) / 1000 - off;
  }
  return zonedToUnix(y, mo, d, h, mi, sec, tz);
}

function splitCsvLine(line: string, delim: string): string[] {
  const out: string[] = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') { if (q && line[i + 1] === '"') { cur += '"'; i++; } else q = !q; }
    else if (c === delim && !q) { out.push(cur); cur = ''; }
    else cur += c;
  }
  out.push(cur);
  return out.map((x) => x.trim());
}

const num = (s: string | undefined) => {
  if (s === undefined) return NaN;
  const t = s.replace(/[$,\s"]/g, '');
  if (t === '' || t === '-' || /^null$/i.test(t)) return NaN;
  const k = /^([\d.]+)([KMB])$/i.exec(t);
  if (k) return Number(k[1]) * ({ K: 1e3, M: 1e6, B: 1e9 } as Record<string, number>)[k[2].toUpperCase()];
  return Number(t);
};

/** Guesses the bar interval from the median gap between bars. */
export function detectInterval(times: number[]): string {
  if (times.length < 2) return '1d';
  const gaps = times.slice(1).map((t, i) => t - times[i]).filter((g) => g > 0).sort((a, b) => a - b);
  const g = gaps[Math.floor(gaps.length / 2)] ?? 86400;
  if (g <= 90) return '1m';
  if (g <= 450) return '5m';
  if (g <= 1200) return '15m';
  if (g <= 2700) return '30m';
  if (g <= 5400) return '1h';
  if (g <= 4 * 86400) return '1d';
  if (g <= 12 * 86400) return '1wk';
  return '1mo';
}

function finish(rows: Bar[], skipped: number, columns: string[], errors: string[]): ParsedHistory {
  const byT = new Map<number, Bar>();
  for (const r of rows) byT.set(r.time, r);
  const candles = [...byT.values()].sort((a, b) => a.time - b.time);
  return { candles, interval: detectInterval(candles.map((c) => c.time)), skipped, columns, errors };
}

function cleanBar(time: number | null, o: number, h: number, l: number, c: number, v: number): Bar | null {
  if (time === null || !isFinite(c) || c <= 0) return null;
  if (!isFinite(o)) o = c;
  if (!isFinite(h)) h = Math.max(o, c);
  if (!isFinite(l)) l = Math.min(o, c);
  if (h < l || o <= 0 || l <= 0) return null;
  return { time, open: o, high: Math.max(h, o, c), low: Math.min(l, o, c), close: c, volume: isFinite(v) && v > 0 ? v : 0 };
}

/**
 * Parses price history from CSV (Yahoo, TradingView, Nasdaq, Stooq, broker exports: any file with a date/time
 * column and close, ideally open/high/low/volume) or JSON (an array of bars, or {candles: [...]}).
 */
export function parseHistory(text: string, tz = 'America/New_York'): ParsedHistory {
  const t = text.replace(/^﻿/, '').trim();
  if (!t) return { candles: [], interval: '1d', skipped: 0, columns: [], errors: ['The file is empty.'] };
  if (t.startsWith('[') || t.startsWith('{')) {
    let j: unknown;
    try { j = JSON.parse(t); } catch { return { candles: [], interval: '1d', skipped: 0, columns: [], errors: ['Not valid JSON.'] }; }
    const arr = (Array.isArray(j) ? j : (j as { candles?: unknown[] }).candles ?? []) as Record<string, unknown>[];
    let skipped = 0;
    const rows: Bar[] = [];
    for (const r of arr) {
      const tv = r.time ?? r.t ?? r.date ?? r.timestamp ?? r.datetime;
      const b = cleanBar(tv === undefined ? null : parseTime(String(tv), tz), num(String(r.open ?? r.o ?? '')), num(String(r.high ?? r.h ?? '')), num(String(r.low ?? r.l ?? '')), num(String(r.close ?? r.c ?? r.value ?? '')), num(String(r.volume ?? r.v ?? '')));
      if (b) rows.push(b); else skipped++;
    }
    return finish(rows, skipped, ['time', 'open', 'high', 'low', 'close', 'volume'], rows.length ? [] : ['No bars found in the JSON.']);
  }
  const lines = t.split(/\r?\n/).filter((l) => l.trim());
  const sample = lines.slice(0, 40);
  // delimiter: the one that splits the most sample lines into 2+ cells
  const delim = [',', ';', '\t', '|'].map((d) => [d, sample.filter((l) => splitCsvLine(l, d).length > 1).length * 1000 + sample.reduce((n, l) => n + l.split(d).length, 0)] as const).sort((x, y) => y[1] - x[1])[0][0];
  const norm = (h: string) => h.toLowerCase().replace(/[^a-z/ ]/g, '').replace(/\s+/g, ' ').trim();
  // header: the first line (titles and notes above it are skipped, as in PDF statements) naming a date and a close
  const isDateName = (h: string) => /^(date|datetime|date\/time|timestamp|time|day)$/.test(h) || /date/.test(h);
  const isCloseName = (h: string) => /^(close|close\/last|last|c|price|adj close|closing price|last price)$/.test(h) || /^close/.test(h);
  const hi = sample.findIndex((l) => { const c = splitCsvLine(l, delim).map(norm); return c.some(isDateName) && c.some(isCloseName); });
  const errors: string[] = [];
  const rows: Bar[] = [];
  let skipped = 0;
  if (hi >= 0) {
    const head = splitCsvLine(lines[hi], delim).map(norm);
    const find = (...names: (string | RegExp)[]) => {
      for (const n of names) {
        const i = head.findIndex((h) => (typeof n === 'string' ? h === n : n.test(h)));
        if (i >= 0) return i;
      }
      return -1;
    };
    const iDate = find('date', 'datetime', 'date/time', 'timestamp', 'time', 'day', /date/, /time/);
    const iTime = head[iDate] === 'date' ? find('time') : -1;
    const iO = find('open', 'o', /^open/);
    const iH = find('high', 'h', /^high/);
    const iL = find('low', 'l', /^low/);
    const iC = find('close', 'close/last', 'last', 'c', 'price', 'closing price', 'last price', /^close/, 'adj close');
    const iV = find('volume', 'vol', 'v', /volume/);
    for (const line of lines.slice(hi + 1)) {
      const c = splitCsvLine(line, delim);
      const ts = parseTime(iTime >= 0 ? `${c[iDate]} ${c[iTime]}` : c[iDate] ?? '', tz);
      const b = cleanBar(ts, num(c[iO]), num(c[iH]), num(c[iL]), num(c[iC]), num(c[iV]));
      if (b) rows.push(b); else skipped++;
    }
    const cols = [iDate, iTime, iO, iH, iL, iC, iV].filter((i) => i >= 0).map((i) => head[i]);
    return finish(rows, skipped, cols, rows.length ? [] : ['No valid rows found under the header.']);
  }
  // No header: each row is a date (and maybe a time) followed by numbers. 4+ numbers are read as
  // open, high, low, close (, volume); 1–2 numbers as close (, volume).
  for (const line of lines) {
    const c = splitCsvLine(line, delim).filter((x) => x !== '');
    let ts = parseTime(c[0] ?? '', tz);
    let k = 1;
    if (ts !== null && /^\d{1,2}:\d{2}/.test(c[1] ?? '')) { ts = parseTime(`${c[0]} ${c[1]}`, tz); k = 2; }
    const n = c.slice(k).map(num).filter((x) => isFinite(x));
    let b: Bar | null = null;
    if (n.length >= 4) b = cleanBar(ts, n[0], n[1], n[2], n[3], n[4] ?? NaN);
    else if (n.length >= 1) b = cleanBar(ts, NaN, NaN, NaN, n[0], n[1] ?? NaN);
    if (b) rows.push(b); else skipped++;
  }
  if (!rows.length) errors.push('No header with a date and close column, and no rows that start with a date.');
  return finish(rows, skipped, ['date', 'open', 'high', 'low', 'close', 'volume'], errors);
}

/** Start of the bar period that contains t (UTC; weeks start Monday). */
export function bucketStart(t: number, interval: string): number {
  if (interval === '1wk') {
    const day = Math.floor(t / 86400);
    const dow = (day + 3) % 7; // 1970-01-01 was a Thursday; 0 = Monday
    return (day - dow) * 86400;
  }
  if (interval === '1mo') {
    const d = new Date(t * 1000);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) / 1000;
  }
  const s = INTERVAL_SEC[interval] ?? 86400;
  return Math.floor(t / s) * s;
}

/** Aggregates bars into a coarser interval (open of the first, high/low extremes, close of the last, summed volume). */
export function resample(bars: Bar[], interval: string): Bar[] {
  const out: Bar[] = [];
  let cur: Bar | null = null;
  let key = NaN;
  for (const b of [...bars].sort((a, c) => a.time - c.time)) {
    const k = bucketStart(b.time, interval);
    if (cur && k === key) {
      cur.high = Math.max(cur.high, b.high);
      cur.low = Math.min(cur.low, b.low);
      cur.close = b.close;
      cur.volume += b.volume;
    } else {
      cur = { time: k, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume };
      key = k;
      out.push(cur);
    }
  }
  return out;
}

/** Picks uploaded bars for an interval: an exact match, else the finest finer series resampled. */
export function barsForInterval(series: Record<string, Bar[]>, interval: string): Bar[] {
  if (series[interval]?.length) return series[interval];
  const want = INTERVAL_SEC[interval] ?? 86400;
  const finer = Object.keys(series).filter((k) => series[k]?.length && (INTERVAL_SEC[k] ?? Infinity) < want).sort((a, b) => INTERVAL_SEC[b] - INTERVAL_SEC[a]);
  return finer.length ? resample(series[finer[0]], interval) : [];
}

/** Merges two bar series by period; on a period both have, `prefer` decides which bar is kept. */
export function mergeBars(provider: Bar[], mine: Bar[], interval: string, prefer: 'mine' | 'provider'): Bar[] {
  const m = new Map<number, Bar>();
  const [lo, hi] = prefer === 'mine' ? [provider, mine] : [mine, provider];
  for (const b of lo) m.set(bucketStart(b.time, interval), b);
  for (const b of hi) m.set(bucketStart(b.time, interval), b);
  return [...m.entries()].sort((a, b) => a[0] - b[0]).map(([, b]) => b);
}

/** Earliest bar time shown for a chart range ('max' shows everything). */
export function rangeStart(range: string, nowSec = Date.now() / 1000): number {
  if (range === 'max') return -Infinity;
  if (range === 'ytd') return Date.UTC(new Date(nowSec * 1000).getUTCFullYear(), 0, 1) / 1000;
  const days: Record<string, number> = { '1d': 1, '5d': 5, '1mo': 31, '3mo': 92, '6mo': 183, '1y': 366, '2y': 731, '5y': 1827, '10y': 3653 };
  return nowSec - (days[range] ?? 366) * 86400;
}
