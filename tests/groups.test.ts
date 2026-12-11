import { describe, expect, it } from 'vitest';
import { groupBars, groupQuote, slugGroupId } from '../shared/groups';
import { parseHistory } from '../shared/history';

const D = 86400;
const bar = (t: number, c: number, o = c) => ({ time: t * D, open: o, high: Math.max(o, c) + 1, low: Math.min(o, c) - 1, close: c, volume: 10 });

describe('groups', () => {
  const data = {
    A: [bar(1, 100), bar(2, 110), bar(3, 121)],
    B: [bar(1, 50), bar(2, 50), bar(3, 45)],
  };
  it('weights: rebalanced every bar, 100 at the start', () => {
    const g = groupBars({ method: 'weights', members: [{ symbol: 'A', amount: 1 }, { symbol: 'B', amount: 1 }] }, data);
    expect(g.map((b) => b.close)).toEqual([100, 105, 105]);
  });
  it('weights: arithmetic check and custom weights', () => {
    const g = groupBars({ method: 'weights', members: [{ symbol: 'A', amount: 3 }, { symbol: 'B', amount: 1 }] }, data);
    expect(g[1].close).toBeCloseTo(100 * (1 + 0.75 * 0.1), 10);
    expect(g[2].close).toBeCloseTo(g[1].close * (1 + 0.75 * 0.1 + 0.25 * -0.1), 10);
    expect(g.every((b) => b.high >= Math.max(b.open, b.close) && b.low <= Math.min(b.open, b.close))).toBe(true);
  });
  it('weights: rebased to 100 at the base date', () => {
    const g = groupBars({ method: 'weights', members: [{ symbol: 'A', amount: 1 }] }, data, 2 * D);
    expect(g[1].close).toBeCloseTo(100, 10);
    expect(g[2].close).toBeCloseTo(110, 10);
  });
  it('weights: a member that starts later joins without a jump', () => {
    const g = groupBars({ method: 'weights', members: [{ symbol: 'A', amount: 1 }, { symbol: 'C', amount: 1 }] }, { A: data.A, C: [bar(2, 10), bar(3, 20)] });
    expect(g[1].close).toBeCloseTo(110, 10); // only A has a return on day 2
    expect(g[2].close).toBeCloseTo(110 * (1 + (0.1 + 1) / 2), 10);
  });
  it('shares: basket value, only once every member has a price', () => {
    const g = groupBars({ method: 'shares', members: [{ symbol: 'A', amount: 2 }, { symbol: 'B', amount: 10 }] }, { A: data.A, B: data.B.slice(1) });
    expect(g.map((b) => b.close)).toEqual([2 * 110 + 500, 2 * 121 + 450]);
  });
  it('quotes', () => {
    const q = { A: { price: 110, prevClose: 100 }, B: { price: 45, prevClose: 50 } };
    const s = groupQuote({ method: 'shares', members: [{ symbol: 'A', amount: 2 }, { symbol: 'B', amount: 10 }] }, q);
    expect(s.price).toBe(670);
    expect(s.prevClose).toBe(700);
    const w = groupQuote({ method: 'weights', members: [{ symbol: 'A', amount: 1 }, { symbol: 'B', amount: 1 }, { symbol: 'Z', amount: 1 }] }, q, 120);
    expect(w.changePct).toBeCloseTo(0, 10);
    expect(w.price).toBeCloseTo(120, 10);
    expect(w.missing).toBe(1);
  });
  it('ids', () => {
    expect(slugGroupId('AI infra & chips!')).toBe('AIINFRACHIPS');
    expect(slugGroupId('   ')).toBe('GROUP');
  });
});

describe('parseHistory: PDF-style and spreadsheet text', () => {
  it('skips title rows above the header (tab separated)', () => {
    const t = 'Acme Brokerage\nPrice history for QQQ\nGenerated 12/01/2026\nDate\tOpen\tHigh\tLow\tClose\tAdj Close\tVolume\n12/01/2026\t600.1\t605\t598\t603.2\t603.2\t1,234,567\n12/02/2026\t603\t610\t601\t609.9\t609.9\t2,000,000\nPage 1 of 1';
    const r = parseHistory(t);
    expect(r.errors).toEqual([]);
    expect(r.candles).toHaveLength(2);
    expect(r.candles[1]).toMatchObject({ open: 603, close: 609.9, volume: 2000000 });
    expect(r.skipped).toBe(1);
  });
  it('reads rows without a header by counting numbers', () => {
    const r = parseHistory('2026-12-01\t600\t605\t598\t603\t1000\n2026-12-02\t610\n2026-12-03\t09:30\t1\t2\t0.5\t1.5', 'UTC');
    expect(r.candles).toHaveLength(3);
    expect(r.candles[0]).toMatchObject({ open: 600, high: 605, low: 598, close: 603, volume: 1000 });
    expect(r.candles[1]).toMatchObject({ open: 610, close: 610 });
    expect(r.candles[2].time).toBe(Date.UTC(2026, 11, 3, 9, 30) / 1000);
  });
});
