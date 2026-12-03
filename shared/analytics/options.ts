// Black-Scholes-Merton pricing, Greeks, implied volatility and multi-leg payoff analysis.
import type { ISODate } from '../types';
import { daysBetween } from '../dates';

export function normCdf(x: number): number {
  // Abramowitz-Stegun 7.1.26 via erf, |error| < 1.5e-7
  const t = 1 / (1 + 0.3275911 * Math.abs(x) / Math.SQRT2);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-(x * x) / 2);
  return x >= 0 ? 0.5 * (1 + y) : 0.5 * (1 - y);
}

export function normPdf(x: number): number {
  return Math.exp(-0.5 * x * x) / Math.sqrt(2 * Math.PI);
}

export interface BsInput {
  S: number; // underlying
  K: number;
  T: number; // years
  r: number; // risk-free (cont.)
  q?: number; // dividend yield
  sigma: number;
  right: 'C' | 'P';
}

export interface Greeks { price: number; delta: number; gamma: number; theta: number; vega: number; rho: number }

export function blackScholes({ S, K, T, r, q = 0, sigma, right }: BsInput): Greeks {
  if (T <= 0 || sigma <= 0) {
    const intrinsic = Math.max(0, right === 'C' ? S - K : K - S);
    const itm = right === 'C' ? S > K : S < K;
    return { price: intrinsic, delta: itm ? (right === 'C' ? 1 : -1) : 0, gamma: 0, theta: 0, vega: 0, rho: 0 };
  }
  const sq = Math.sqrt(T);
  const d1 = (Math.log(S / K) + (r - q + 0.5 * sigma * sigma) * T) / (sigma * sq);
  const d2 = d1 - sigma * sq;
  const dfq = Math.exp(-q * T);
  const dfr = Math.exp(-r * T);
  if (right === 'C') {
    const price = S * dfq * normCdf(d1) - K * dfr * normCdf(d2);
    return {
      price,
      delta: dfq * normCdf(d1),
      gamma: (dfq * normPdf(d1)) / (S * sigma * sq),
      theta: (-(S * dfq * normPdf(d1) * sigma) / (2 * sq) - r * K * dfr * normCdf(d2) + q * S * dfq * normCdf(d1)) / 365,
      vega: (S * dfq * normPdf(d1) * sq) / 100,
      rho: (K * T * dfr * normCdf(d2)) / 100,
    };
  }
  const price = K * dfr * normCdf(-d2) - S * dfq * normCdf(-d1);
  return {
    price,
    delta: -dfq * normCdf(-d1),
    gamma: (dfq * normPdf(d1)) / (S * sigma * sq),
    theta: (-(S * dfq * normPdf(d1) * sigma) / (2 * sq) + r * K * dfr * normCdf(-d2) - q * S * dfq * normCdf(-d1)) / 365,
    vega: (S * dfq * normPdf(d1) * sq) / 100,
    rho: (-K * T * dfr * normCdf(-d2)) / 100,
  };
}

/** Implied volatility by bisection (robust for deep ITM/OTM). Returns NaN if price is outside no-arbitrage bounds. */
export function impliedVol(price: number, inp: Omit<BsInput, 'sigma'>): number {
  const intrinsic = Math.max(0, inp.right === 'C' ? inp.S - inp.K * Math.exp(-inp.r * inp.T) : inp.K * Math.exp(-inp.r * inp.T) - inp.S);
  if (!(price > intrinsic - 1e-9) || inp.T <= 0) return NaN;
  let lo = 1e-4;
  let hi = 5;
  if (blackScholes({ ...inp, sigma: hi }).price < price) return NaN;
  for (let i = 0; i < 100; i++) {
    const mid = (lo + hi) / 2;
    if (blackScholes({ ...inp, sigma: mid }).price > price) hi = mid;
    else lo = mid;
    if (hi - lo < 1e-6) break;
  }
  return (lo + hi) / 2;
}

export function yearsTo(expiration: ISODate, from: ISODate): number {
  // Options expire at the close; count calendar days, include the expiration day partially.
  return Math.max(0, (daysBetween(from, expiration) + 0.7) / 365);
}

/** Probability the option finishes in the money under the lognormal model (risk-neutral N(d2)). */
export function probITM(inp: BsInput): number {
  if (inp.T <= 0) return (inp.right === 'C' ? inp.S > inp.K : inp.S < inp.K) ? 1 : 0;
  const d2 = (Math.log(inp.S / inp.K) + (inp.r - (inp.q ?? 0) - 0.5 * inp.sigma ** 2) * inp.T) / (inp.sigma * Math.sqrt(inp.T));
  return inp.right === 'C' ? normCdf(d2) : normCdf(-d2);
}

export interface Leg {
  kind: 'option' | 'stock';
  right?: 'C' | 'P';
  strike?: number;
  expiration?: ISODate;
  /** Positive = long, negative = short (contracts for options, shares for stock). */
  qty: number;
  /** Entry price per share (premium for options). */
  entry: number;
  iv?: number;
  multiplier?: number;
}

/** P&L of a multi-leg position at underlying price S on date `at` (BS valuation before expiration). */
export function strategyPnl(legs: Leg[], S: number, at: ISODate, r: number, defaultIv: number): number {
  let pnl = 0;
  for (const l of legs) {
    if (l.kind === 'stock') {
      pnl += (S - l.entry) * l.qty;
      continue;
    }
    const m = l.multiplier ?? 100;
    const T = yearsTo(l.expiration!, at);
    const expired = at >= l.expiration!;
    const v = expired
      ? Math.max(0, l.right === 'C' ? S - l.strike! : l.strike! - S)
      : blackScholes({ S, K: l.strike!, T, r, sigma: l.iv ?? defaultIv, right: l.right! }).price;
    pnl += (v - l.entry) * l.qty * m;
  }
  return pnl;
}

export function strategyGreeks(legs: Leg[], S: number, at: ISODate, r: number, defaultIv: number) {
  const g = { delta: 0, gamma: 0, theta: 0, vega: 0 };
  for (const l of legs) {
    if (l.kind === 'stock') {
      g.delta += l.qty;
      continue;
    }
    const m = (l.multiplier ?? 100) * l.qty;
    const x = blackScholes({ S, K: l.strike!, T: yearsTo(l.expiration!, at), r, sigma: l.iv ?? defaultIv, right: l.right! });
    g.delta += x.delta * m;
    g.gamma += x.gamma * m;
    g.theta += x.theta * m;
    g.vega += x.vega * m;
  }
  return g;
}

/** Break-even prices at expiration (sign changes of the expiration payoff). */
export function breakevens(legs: Leg[], lo: number, hi: number, lastExp: ISODate): number[] {
  const out: number[] = [];
  const N = 2000;
  let prev = strategyPnl(legs, lo, lastExp, 0, 0.3);
  for (let i = 1; i <= N; i++) {
    const S = lo + ((hi - lo) * i) / N;
    const cur = strategyPnl(legs, S, lastExp, 0, 0.3);
    if ((prev < 0 && cur >= 0) || (prev > 0 && cur <= 0)) out.push(Math.round(S * 100) / 100);
    prev = cur;
  }
  return out;
}

/** Probability of profit at expiration under a lognormal distribution with volatility sigma. */
export function probabilityOfProfit(legs: Leg[], S0: number, T: number, sigma: number, r: number, lastExp: ISODate): number {
  const N = 400;
  let p = 0;
  for (let i = 0; i < N; i++) {
    const z = -4 + (8 * (i + 0.5)) / N;
    const S = S0 * Math.exp((r - 0.5 * sigma * sigma) * T + sigma * Math.sqrt(T) * z);
    if (strategyPnl(legs, S, lastExp, r, sigma) > 0) p += normPdf(z) * (8 / N);
  }
  return Math.min(1, p);
}
