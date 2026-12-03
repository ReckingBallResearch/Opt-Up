// Technical indicators. Inputs are arrays aligned to bars; outputs use NaN where undefined.
export interface Bar { time: number; open: number; high: number; low: number; close: number; volume: number }

export function sma(v: number[], n: number): number[] {
  const out = new Array(v.length).fill(NaN);
  let s = 0;
  for (let i = 0; i < v.length; i++) {
    s += v[i];
    if (i >= n) s -= v[i - n];
    if (i >= n - 1) out[i] = s / n;
  }
  return out;
}

export function ema(v: number[], n: number): number[] {
  const out = new Array(v.length).fill(NaN);
  const k = 2 / (n + 1);
  let prev = NaN;
  for (let i = 0; i < v.length; i++) {
    if (i === n - 1) prev = v.slice(0, n).reduce((a, b) => a + b, 0) / n;
    else if (i >= n) prev = v[i] * k + prev * (1 - k);
    if (i >= n - 1) out[i] = prev;
  }
  return out;
}

export function wma(v: number[], n: number): number[] {
  const out = new Array(v.length).fill(NaN);
  const denom = (n * (n + 1)) / 2;
  for (let i = n - 1; i < v.length; i++) {
    let s = 0;
    for (let j = 0; j < n; j++) s += v[i - j] * (n - j);
    out[i] = s / denom;
  }
  return out;
}

export function stdev(v: number[], n: number): number[] {
  const m = sma(v, n);
  return v.map((_, i) => {
    if (i < n - 1) return NaN;
    let s = 0;
    for (let j = i - n + 1; j <= i; j++) s += (v[j] - m[i]) ** 2;
    return Math.sqrt(s / n);
  });
}

export function bollinger(v: number[], n = 20, k = 2) {
  const mid = sma(v, n);
  const sd = stdev(v, n);
  return { mid, upper: mid.map((m, i) => m + k * sd[i]), lower: mid.map((m, i) => m - k * sd[i]) };
}

/** Wilder's RSI. */
export function rsi(v: number[], n = 14): number[] {
  const out = new Array(v.length).fill(NaN);
  let gain = 0;
  let loss = 0;
  for (let i = 1; i < v.length; i++) {
    const d = v[i] - v[i - 1];
    const g = Math.max(d, 0);
    const l = Math.max(-d, 0);
    if (i <= n) {
      gain += g;
      loss += l;
      if (i === n) {
        gain /= n;
        loss /= n;
        out[i] = loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
      }
    } else {
      gain = (gain * (n - 1) + g) / n;
      loss = (loss * (n - 1) + l) / n;
      out[i] = loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
    }
  }
  return out;
}

export function macd(v: number[], fast = 12, slow = 26, signal = 9) {
  const f = ema(v, fast);
  const s = ema(v, slow);
  const line = f.map((x, i) => x - s[i]);
  const firstValid = line.findIndex((x) => !isNaN(x));
  const sig = new Array(v.length).fill(NaN);
  if (firstValid >= 0) {
    const e = ema(line.slice(firstValid), signal);
    e.forEach((x, i) => (sig[i + firstValid] = x));
  }
  return { line, signal: sig, hist: line.map((x, i) => x - sig[i]) };
}

export function trueRange(b: Bar[]): number[] {
  return b.map((x, i) => (i === 0 ? x.high - x.low : Math.max(x.high - x.low, Math.abs(x.high - b[i - 1].close), Math.abs(x.low - b[i - 1].close))));
}

export function atr(b: Bar[], n = 14): number[] {
  const tr = trueRange(b);
  const out = new Array(b.length).fill(NaN);
  let prev = NaN;
  for (let i = 0; i < b.length; i++) {
    if (i === n - 1) prev = tr.slice(0, n).reduce((a, c) => a + c, 0) / n;
    else if (i >= n) prev = (prev * (n - 1) + tr[i]) / n;
    if (i >= n - 1) out[i] = prev;
  }
  return out;
}

export function stochastic(b: Bar[], k = 14, d = 3) {
  const kLine = b.map((_, i) => {
    if (i < k - 1) return NaN;
    let hi = -Infinity;
    let lo = Infinity;
    for (let j = i - k + 1; j <= i; j++) {
      hi = Math.max(hi, b[j].high);
      lo = Math.min(lo, b[j].low);
    }
    return hi === lo ? 50 : ((b[i].close - lo) / (hi - lo)) * 100;
  });
  const first = kLine.findIndex((x) => !isNaN(x));
  const dLine = new Array(b.length).fill(NaN);
  if (first >= 0) sma(kLine.slice(first), d).forEach((x, i) => (dLine[i + first] = x));
  return { k: kLine, d: dLine };
}

/** Session-anchored VWAP for intraday bars (resets each calendar day, UTC). Daily bars: cumulative. */
export function vwap(b: Bar[], intraday: boolean): number[] {
  let pv = 0;
  let vol = 0;
  let day = -1;
  return b.map((x) => {
    const d = Math.floor(x.time / 86400);
    if (intraday && d !== day) {
      pv = 0;
      vol = 0;
      day = d;
    }
    const tp = (x.high + x.low + x.close) / 3;
    pv += tp * x.volume;
    vol += x.volume;
    return vol ? pv / vol : NaN;
  });
}

export function obv(b: Bar[]): number[] {
  let s = 0;
  return b.map((x, i) => {
    if (i > 0) s += x.close > b[i - 1].close ? x.volume : x.close < b[i - 1].close ? -x.volume : 0;
    return s;
  });
}

export function donchian(b: Bar[], n = 20) {
  const upper = b.map((_, i) => (i < n - 1 ? NaN : Math.max(...b.slice(i - n + 1, i + 1).map((x) => x.high))));
  const lower = b.map((_, i) => (i < n - 1 ? NaN : Math.min(...b.slice(i - n + 1, i + 1).map((x) => x.low))));
  return { upper, lower, mid: upper.map((u, i) => (u + lower[i]) / 2) };
}

export function heikinAshi(b: Bar[]): Bar[] {
  const out: Bar[] = [];
  b.forEach((x, i) => {
    const close = (x.open + x.high + x.low + x.close) / 4;
    const open = i === 0 ? (x.open + x.close) / 2 : (out[i - 1].open + out[i - 1].close) / 2;
    out.push({ time: x.time, open, close, high: Math.max(x.high, open, close), low: Math.min(x.low, open, close), volume: x.volume });
  });
  return out;
}

/** Historical volatility (annualized) of log returns over n bars. */
export function histVol(closes: number[], n = 20, periodsPerYear = 252): number[] {
  const r = closes.map((c, i) => (i === 0 ? NaN : Math.log(c / closes[i - 1])));
  return r.map((_, i) => {
    if (i < n) return NaN;
    const w = r.slice(i - n + 1, i + 1);
    const m = w.reduce((a, b) => a + b, 0) / n;
    const v = w.reduce((a, b) => a + (b - m) ** 2, 0) / (n - 1);
    return Math.sqrt(v * periodsPerYear);
  });
}
