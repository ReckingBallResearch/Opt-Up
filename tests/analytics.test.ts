import { describe, expect, it } from 'vitest';
import { blackScholes, impliedVol, strategyPnl, breakevens } from '../shared/analytics/options';
import { yieldToMaturity, durationConvexity, cashFlows, accruedInterest } from '../shared/analytics/bonds';
import { sma, ema, rsi, macd } from '../shared/analytics/indicators';
import { optimize, monteCarlo, priceCone } from '../shared/analytics/forecast';
import { maxDrawdown, riskStats } from '../shared/analytics/portfolio';

describe('Black-Scholes', () => {
  it('matches the textbook value and put-call parity', () => {
    // Hull: S=42, K=40, r=10%, sigma=20%, T=0.5 -> call 4.76, put 0.81
    const c = blackScholes({ S: 42, K: 40, r: 0.1, sigma: 0.2, T: 0.5, right: 'C' });
    const p = blackScholes({ S: 42, K: 40, r: 0.1, sigma: 0.2, T: 0.5, right: 'P' });
    expect(c.price).toBeCloseTo(4.76, 2);
    expect(p.price).toBeCloseTo(0.81, 2);
    expect(c.price - p.price).toBeCloseTo(42 - 40 * Math.exp(-0.05), 6);
  });
  it('implied vol round-trips', () => {
    const price = blackScholes({ S: 100, K: 110, r: 0.04, sigma: 0.37, T: 0.25, right: 'C' }).price;
    expect(impliedVol(price, { S: 100, K: 110, r: 0.04, T: 0.25, right: 'C' })).toBeCloseTo(0.37, 4);
  });
  it('covered call payoff and breakeven at expiration', () => {
    const legs = [
      { kind: 'stock' as const, qty: 100, entry: 50 },
      { kind: 'option' as const, right: 'C' as const, strike: 55, expiration: '2026-01-16', qty: -1, entry: 2 },
    ];
    expect(strategyPnl(legs, 60, '2026-01-16', 0.04, 0.3)).toBeCloseTo(700, 6);
    expect(strategyPnl(legs, 40, '2026-01-16', 0.04, 0.3)).toBeCloseTo(-800, 6);
    expect(breakevens(legs, 30, 70, '2026-01-16')[0]).toBeCloseTo(48, 1);
  });
});

describe('bonds', () => {
  it('a bond priced at par on a coupon date yields its coupon', () => {
    const b = { face: 1000, couponRate: 5, freq: 2, maturity: '2031-06-15' };
    expect(yieldToMaturity(b, '2026-06-15', 100)).toBeCloseTo(0.05, 3);
    expect(cashFlows(b, '2026-06-15')).toHaveLength(11);
    expect(accruedInterest(b, '2026-06-15')).toBeCloseTo(0, 6);
    const d = durationConvexity(b, '2026-06-15', 0.05);
    expect(d.modified).toBeGreaterThan(4);
    expect(d.modified).toBeLessThan(4.6);
  });
});

describe('indicators', () => {
  const v = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  it('sma/ema', () => {
    expect(sma(v, 3)[2]).toBe(2);
    expect(ema(v, 3)[2]).toBe(2);
    expect(ema(v, 3)[3]).toBe(3);
  });
  it('rsi of a monotonic rise is 100; macd defined', () => {
    expect(rsi(v, 5)[9]).toBe(100);
    expect(isNaN(macd(Array.from({ length: 60 }, (_, i) => 100 + i)).signal[59])).toBe(false);
  });
});

describe('optimization & simulation', () => {
  it('min-variance weights are inverse to variance for uncorrelated assets', () => {
    const w = optimize([0.05, 0.05], [[0.04, 0], [0, 0.01]], { objective: 'minVar' });
    expect(w[0]).toBeCloseTo(0.2, 2);
    expect(w[1]).toBeCloseTo(0.8, 2);
  });
  it('monte carlo median tracks the drift; cone is ordered', () => {
    const r = monteCarlo({ start: 100_000, years: 10, mu: 0.07, sigma: 0.15, annualContribution: 0, paths: 3000 });
    const med = r.percentiles.p50[120];
    expect(med).toBeGreaterThan(100_000 * Math.exp((0.07 - 0.01125) * 10) * 0.9);
    expect(med).toBeLessThan(100_000 * Math.exp((0.07 - 0.01125) * 10) * 1.1);
    const c = priceCone(100, 0.08, 0.25, 252)[252];
    expect(c.p5).toBeLessThan(c.p50);
    expect(c.p50).toBeLessThan(c.p95);
  });
  it('drawdown and risk stats', () => {
    expect(maxDrawdown([100, 120, 90, 130]).maxDrawdown).toBeCloseTo(-0.25, 6);
    const s = riskStats([0.01, -0.01, 0.02, -0.005], 0);
    expect(s.volatility).toBeGreaterThan(0);
  });
});
