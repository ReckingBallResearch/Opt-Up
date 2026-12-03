// Forecasting & optimization: Monte Carlo (GBM / bootstrap), trend models, mean-variance optimizer.
import { mean, std } from './portfolio';

/** Seeded PRNG (mulberry32) so simulations are reproducible. */
export function rng(seed = 42) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function gaussian(r: () => number) {
  let u = 0;
  while (u === 0) u = r();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * r());
}

export interface MonteCarloInput {
  start: number;
  years: number;
  /** Annual expected arithmetic return and volatility (decimals). */
  mu: number;
  sigma: number;
  /** Contribution per year (negative = withdrawals), added monthly. */
  annualContribution: number;
  /** Optional annual inflation to report real values. */
  inflation?: number;
  paths?: number;
  seed?: number;
  /** If provided, bootstrap from these historical daily returns instead of GBM. */
  bootstrapDaily?: number[];
  /** Annual fee drag / tax drag (decimal). */
  drag?: number;
}

export interface MonteCarloResult {
  months: number[];
  percentiles: Record<'p5' | 'p25' | 'p50' | 'p75' | 'p95', number[]>;
  finalDistribution: number[];
  probLoss: number;
  probDouble: number;
  expectedFinal: number;
}

export function monteCarlo(inp: MonteCarloInput): MonteCarloResult {
  const paths = inp.paths ?? 2000;
  const r = rng(inp.seed ?? 7);
  const months = Math.max(1, Math.round(inp.years * 12));
  const dt = 1 / 12;
  const drift = (inp.mu - (inp.drag ?? 0) - 0.5 * inp.sigma * inp.sigma) * dt;
  const vol = inp.sigma * Math.sqrt(dt);
  const all: Float64Array[] = Array.from({ length: months + 1 }, () => new Float64Array(paths));
  const contrib = inp.annualContribution / 12;
  const boot = inp.bootstrapDaily && inp.bootstrapDaily.length > 60 ? inp.bootstrapDaily : undefined;
  const infl = inp.inflation ?? 0;
  for (let p = 0; p < paths; p++) {
    let v = inp.start;
    all[0][p] = v;
    for (let m = 1; m <= months; m++) {
      let g: number;
      if (boot) {
        g = 1;
        for (let d = 0; d < 21; d++) g *= 1 + boot[Math.floor(r() * boot.length)];
        g *= Math.exp(-(inp.drag ?? 0) * dt);
      } else {
        g = Math.exp(drift + vol * gaussian(r));
      }
      v = v * g + contrib;
      all[m][p] = v / Math.pow(1 + infl, m / 12);
    }
  }
  const pct = (arr: Float64Array, q: number) => {
    const s = Array.from(arr).sort((a, b) => a - b);
    return s[Math.min(s.length - 1, Math.floor(q * s.length))];
  };
  const keys = { p5: 0.05, p25: 0.25, p50: 0.5, p75: 0.75, p95: 0.95 } as const;
  const percentiles = Object.fromEntries(Object.entries(keys).map(([k, q]) => [k, all.map((a) => pct(a, q))])) as MonteCarloResult['percentiles'];
  const final = Array.from(all[months]);
  const invested = inp.start + inp.annualContribution * inp.years;
  return {
    months: all.map((_, i) => i),
    percentiles,
    finalDistribution: final,
    probLoss: final.filter((x) => x < invested).length / paths,
    probDouble: final.filter((x) => x >= 2 * invested).length / paths,
    expectedFinal: mean(final),
  };
}

/** Annualized drift/vol estimates from daily closes. */
export function estimateParams(closes: number[]) {
  const r = closes.slice(1).map((c, i) => Math.log(c / closes[i]));
  const m = mean(r);
  const s = std(r);
  return { mu: m * 252 + 0.5 * s * s * 252, sigma: s * Math.sqrt(252), dailyLog: r };
}

/** Lognormal price cone for a single symbol: percentile bands for each future trading day. */
export function priceCone(last: number, mu: number, sigma: number, days: number) {
  const z = { p5: -1.645, p25: -0.674, p50: 0, p75: 0.674, p95: 1.645 } as const;
  const out: { day: number; p5: number; p25: number; p50: number; p75: number; p95: number }[] = [];
  for (let d = 0; d <= days; d++) {
    const t = d / 252;
    const m = Math.log(last) + (mu - 0.5 * sigma * sigma) * t;
    const s = sigma * Math.sqrt(t);
    out.push({ day: d, p5: Math.exp(m + z.p5 * s), p25: Math.exp(m + z.p25 * s), p50: Math.exp(m + z.p50 * s), p75: Math.exp(m + z.p75 * s), p95: Math.exp(m + z.p95 * s) });
  }
  return out;
}

/** Ordinary least squares on log prices: trend line + forecast with a 95% prediction band. */
export function logTrend(closes: number[], ahead: number) {
  const n = closes.length;
  const y = closes.map(Math.log);
  const xs = y.map((_, i) => i);
  const mx = mean(xs);
  const my = mean(y);
  let sxy = 0;
  let sxx = 0;
  for (let i = 0; i < n; i++) {
    sxy += (xs[i] - mx) * (y[i] - my);
    sxx += (xs[i] - mx) ** 2;
  }
  const b = sxx ? sxy / sxx : 0;
  const a = my - b * mx;
  const resid = y.map((v, i) => v - (a + b * i));
  const se = std(resid);
  const fit = xs.map((i) => Math.exp(a + b * i));
  const fc = Array.from({ length: ahead }, (_, k) => {
    const i = n + k;
    const pe = se * Math.sqrt(1 + 1 / n + (i - mx) ** 2 / (sxx || 1));
    return { mid: Math.exp(a + b * i), lo: Math.exp(a + b * i - 1.96 * pe), hi: Math.exp(a + b * i + 1.96 * pe) };
  });
  const ssTot = y.reduce((s, v) => s + (v - my) ** 2, 0);
  const r2 = ssTot ? 1 - resid.reduce((s, v) => s + v * v, 0) / ssTot : 0;
  return { fit, forecast: fc, annualGrowth: Math.exp(b * 252) - 1, r2 };
}

/** Holt's linear exponential smoothing (level + trend) on log prices. */
export function holt(closes: number[], ahead: number, alpha = 0.2, beta = 0.05) {
  const y = closes.map(Math.log);
  let level = y[0];
  let trend = y.length > 1 ? y[1] - y[0] : 0;
  const errs: number[] = [];
  for (let i = 1; i < y.length; i++) {
    const pred = level + trend;
    errs.push(y[i] - pred);
    const nl = alpha * y[i] + (1 - alpha) * (level + trend);
    trend = beta * (nl - level) + (1 - beta) * trend;
    level = nl;
  }
  const se = std(errs);
  return Array.from({ length: ahead }, (_, k) => {
    const h = k + 1;
    const m = level + h * trend;
    const w = se * Math.sqrt(h);
    return { mid: Math.exp(m), lo: Math.exp(m - 1.96 * w), hi: Math.exp(m + 1.96 * w) };
  });
}

// --- Mean-variance optimization ---------------------------------------------------------------

export function covarianceMatrix(returns: number[][]): number[][] {
  const k = returns.length;
  const n = Math.min(...returns.map((r) => r.length));
  const means = returns.map((r) => mean(r.slice(0, n)));
  const cov = Array.from({ length: k }, () => new Array(k).fill(0));
  for (let i = 0; i < k; i++) {
    for (let j = i; j < k; j++) {
      let s = 0;
      for (let t = 0; t < n; t++) s += (returns[i][t] - means[i]) * (returns[j][t] - means[j]);
      cov[i][j] = cov[j][i] = (s / (n - 1)) * 252;
    }
  }
  return cov;
}

export function correlation(cov: number[][]): number[][] {
  return cov.map((row, i) => row.map((v, j) => v / Math.sqrt(cov[i][i] * cov[j][j] || 1)));
}

function portStats(w: number[], mu: number[], cov: number[][], rf: number) {
  let r = 0;
  let v = 0;
  for (let i = 0; i < w.length; i++) {
    r += w[i] * mu[i];
    for (let j = 0; j < w.length; j++) v += w[i] * w[j] * cov[i][j];
  }
  const vol = Math.sqrt(Math.max(v, 0));
  return { ret: r, vol, sharpe: vol ? (r - rf) / vol : 0 };
}

/** Project onto {w : sum w = 1, 0 <= w_i <= cap}. */
function projectCapped(w: number[], cap: number): number[] {
  let lo = -1;
  let hi = 1;
  const f = (tau: number) => w.reduce((s, x) => s + Math.min(cap, Math.max(0, x - tau)), 0);
  lo = Math.min(...w) - 1;
  hi = Math.max(...w);
  for (let i = 0; i < 100; i++) {
    const mid = (lo + hi) / 2;
    if (f(mid) > 1) lo = mid;
    else hi = mid;
  }
  const tau = (lo + hi) / 2;
  return w.map((x) => Math.min(cap, Math.max(0, x - tau)));
}

/** Projected-gradient optimizer for: min variance, max Sharpe, or target-return min variance. Long-only with a per-asset cap. */
export function optimize(mu: number[], cov: number[][], opts: { objective: 'minVar' | 'maxSharpe' | 'target'; target?: number; cap?: number; rf?: number }): number[] {
  const n = mu.length;
  const cap = Math.max(opts.cap ?? 1, 1 / n);
  const rf = opts.rf ?? 0.04;
  let w = new Array(n).fill(1 / n);
  const penalty = 200;
  const f = (x: number[]) => {
    const s = portStats(x, mu, cov, rf);
    if (opts.objective === 'minVar') return s.vol * s.vol;
    if (opts.objective === 'maxSharpe') return -s.sharpe;
    return s.vol * s.vol + penalty * Math.max(0, (opts.target ?? 0) - s.ret) ** 2;
  };
  let lr = 1;
  let fw = f(w);
  for (let it = 0; it < 800; it++) {
    const g = new Array(n).fill(0);
    const s = portStats(w, mu, cov, rf);
    for (let i = 0; i < n; i++) {
      let cw = 0;
      for (let j = 0; j < n; j++) cw += cov[i][j] * w[j];
      if (opts.objective === 'minVar') g[i] = 2 * cw;
      else if (opts.objective === 'maxSharpe') g[i] = -((mu[i] - rf) * s.vol - (s.ret - rf) * (cw / (s.vol || 1e-9))) / (s.vol * s.vol || 1e-9);
      else g[i] = 2 * cw - 2 * penalty * Math.max(0, (opts.target ?? 0) - s.ret) * mu[i];
    }
    // backtracking line search on the projected step
    let improved = false;
    while (lr > 1e-12) {
      const cand = projectCapped(w.map((x, i) => x - lr * g[i]), cap);
      const fc = f(cand);
      if (fc < fw - 1e-15) {
        w = cand;
        fw = fc;
        improved = true;
        lr *= 2;
        break;
      }
      lr /= 2;
    }
    if (!improved) break;
  }
  return w;
}

export function efficientFrontier(mu: number[], cov: number[][], cap = 1, rf = 0.04, points = 25) {
  const minW = optimize(mu, cov, { objective: 'minVar', cap });
  const minS = portStats(minW, mu, cov, rf);
  const maxRet = Math.max(...mu);
  const out: { ret: number; vol: number; weights: number[] }[] = [];
  for (let k = 0; k < points; k++) {
    const target = minS.ret + ((maxRet - minS.ret) * k) / (points - 1);
    const w = optimize(mu, cov, { objective: 'target', target, cap });
    const s = portStats(w, mu, cov, rf);
    out.push({ ret: s.ret, vol: s.vol, weights: w });
  }
  return out;
}

export function randomPortfolios(mu: number[], cov: number[][], count = 1500, rf = 0.04, seed = 3) {
  const r = rng(seed);
  return Array.from({ length: count }, () => {
    const raw = mu.map(() => -Math.log(r() || 1e-9));
    const s = raw.reduce((a, b) => a + b, 0);
    const w = raw.map((x) => x / s);
    return { ...portStats(w, mu, cov, rf), weights: w };
  });
}

export { portStats };
