import { describe, expect, it } from 'vitest';
import { parseHistory, parseTime, resample, mergeBars, barsForInterval, bucketStart, rangeStart, detectInterval } from '../shared/history';
import { maOf, rma, hma, cci, williamsR, roc, shift, sma, ema, keltner, atr, sourceOf } from '../shared/analytics/indicators';

const day = (s: string) => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10)) / 1000;

describe('parseTime', () => {
  it('reads common date formats as UTC midnight', () => {
    expect(parseTime('2024-01-02')).toBe(day('2024-01-02'));
    expect(parseTime('01/02/2024')).toBe(day('2024-01-02'));
    expect(parseTime('20240102')).toBe(day('2024-01-02'));
    expect(parseTime('1704153600')).toBe(1704153600);
    expect(parseTime('1704153600000')).toBe(1704153600);
  });
  it('reads exchange-local times in New York, with DST', () => {
    expect(parseTime('2024-01-02 09:30')).toBe(Date.UTC(2024, 0, 2, 14, 30) / 1000); // EST
    expect(parseTime('2024-07-02 09:30:00')).toBe(Date.UTC(2024, 6, 2, 13, 30) / 1000); // EDT
    expect(parseTime('07/02/2024 1:15 PM', 'UTC')).toBe(Date.UTC(2024, 6, 2, 13, 15) / 1000);
    expect(parseTime('2024-07-02T09:30:00-04:00')).toBe(Date.UTC(2024, 6, 2, 13, 30) / 1000);
    expect(parseTime('2024-07-02T13:30:00Z')).toBe(Date.UTC(2024, 6, 2, 13, 30) / 1000);
  });
  it('rejects junk', () => {
    expect(parseTime('hello')).toBeNull();
    expect(parseTime('2024-13-01')).toBeNull();
  });
});

describe('parseHistory', () => {
  it('parses a Yahoo CSV, preferring Close over Adj Close', () => {
    const r = parseHistory('Date,Open,High,Low,Close,Adj Close,Volume\n2024-01-03,10,12,9,11,10.5,1000\n2024-01-02,9,10,8,9.5,9.1,900\nbad,row\n');
    expect(r.errors).toEqual([]);
    expect(r.candles.map((c) => c.close)).toEqual([9.5, 11]);
    expect(r.candles[0].time).toBe(day('2024-01-02'));
    expect(r.skipped).toBe(1);
    expect(r.interval).toBe('1d');
  });
  it('parses a Nasdaq export with $ prices and Close/Last', () => {
    const r = parseHistory('Date,Close/Last,Volume,Open,High,Low\n01/03/2024,"$184.25",58414460,"$184.22","$185.88","$183.43"\n01/02/2024,$185.64,82488670,$187.15,$188.44,$183.885');
    expect(r.candles).toHaveLength(2);
    expect(r.candles[1]).toMatchObject({ open: 184.22, high: 185.88, low: 183.43, close: 184.25, volume: 58414460 });
  });
  it('parses TradingView exports with unix time and extra columns, and separate date/time columns', () => {
    const tv = parseHistory('time,open,high,low,close,EMA,Volume\n1704205800,1,2,0.5,1.5,1.2,10\n1704206100,1.5,2,1,1.8,1.3,20');
    expect(tv.candles).toHaveLength(2);
    expect(tv.interval).toBe('5m');
    const dt = parseHistory('Date;Time;Open;High;Low;Close;Volume\n2024-01-02;09:30;1;2;1;1.5;5\n2024-01-02;09:31;1.5;2;1;1.6;5', 'UTC');
    expect(dt.candles[0].time).toBe(Date.UTC(2024, 0, 2, 9, 30) / 1000);
    expect(dt.interval).toBe('1m');
  });
  it('fills missing OHLC from close and parses JSON', () => {
    const c = parseHistory('date,close\n2024-01-02,5');
    expect(c.candles[0]).toMatchObject({ open: 5, high: 5, low: 5, close: 5, volume: 0 });
    const j = parseHistory(JSON.stringify({ candles: [{ time: 1704153600, open: 1, high: 2, low: 1, close: 2, volume: 3 }] }));
    expect(j.candles).toHaveLength(1);
  });
  it('reports missing columns', () => {
    expect(parseHistory('foo,bar\n1,2').errors.length).toBeGreaterThan(0);
  });
});

describe('resample / merge', () => {
  const daily = ['2024-01-01', '2024-01-02', '2024-01-05', '2024-01-08', '2024-02-01'].map((d, i) => ({ time: day(d), open: 10 + i, high: 20 + i, low: 5 - i, close: 11 + i, volume: 100 }));
  it('builds weekly bars starting Monday and monthly bars', () => {
    expect(bucketStart(day('2024-01-05'), '1wk')).toBe(day('2024-01-01'));
    expect(bucketStart(day('2024-01-07'), '1wk')).toBe(day('2024-01-01'));
    const w = resample(daily, '1wk');
    expect(w).toHaveLength(3);
    expect(w[0]).toEqual({ time: day('2024-01-01'), open: 10, high: 22, low: 3, close: 13, volume: 300 });
    const m = resample(daily, '1mo');
    expect(m.map((x) => x.time)).toEqual([day('2024-01-01'), day('2024-02-01')]);
  });
  it('merges by period and honours the preference', () => {
    const prov = [{ time: day('2024-01-02') + 14.5 * 3600, open: 1, high: 1, low: 1, close: 99, volume: 1 }, { time: day('2024-02-02') + 14.5 * 3600, open: 1, high: 1, low: 1, close: 98, volume: 1 }];
    const mine = mergeBars(prov, daily, '1d', 'mine');
    expect(mine).toHaveLength(6);
    expect(mine.find((b) => bucketStart(b.time, '1d') === day('2024-01-02'))!.close).toBe(12);
    const theirs = mergeBars(prov, daily, '1d', 'provider');
    expect(theirs.find((b) => bucketStart(b.time, '1d') === day('2024-01-02'))!.close).toBe(99);
    expect(theirs.every((b, i) => i === 0 || b.time > theirs[i - 1].time)).toBe(true);
  });
  it('uses the finest finer series for a coarser request', () => {
    const s = { '1d': daily, '5m': [] };
    expect(barsForInterval(s, '1d')).toBe(daily);
    expect(barsForInterval(s, '1wk')).toHaveLength(3);
    expect(barsForInterval(s, '1h')).toEqual([]);
  });
  it('range start and interval detection', () => {
    const now = day('2024-06-15');
    expect(rangeStart('ytd', now)).toBe(day('2024-01-01'));
    expect(rangeStart('max', now)).toBe(-Infinity);
    expect(rangeStart('5d', now)).toBe(now - 5 * 86400);
    expect(detectInterval([0, 3600, 7200])).toBe('1h');
    expect(detectInterval(daily.map((d) => d.time))).toBe('1d');
  });
});

describe('extra indicators', () => {
  const v = Array.from({ length: 60 }, (_, i) => 100 + Math.sin(i / 3) * 5 + i * 0.2);
  const bars = v.map((c, i) => ({ time: i, open: c - 0.5, high: c + 1, low: c - 1, close: c, volume: 1000 + i }));
  it('maOf matches the base functions and skips leading NaNs', () => {
    expect(maOf('SMA', v, 10)).toEqual(sma(v, 10));
    expect(maOf('EMA', v, 10)).toEqual(ema(v, 10));
    const withNaN = [NaN, NaN, ...v.slice(0, 20)];
    const m = maOf('SMA', withNaN, 5);
    expect(m[6]).toBeCloseTo(v.slice(0, 5).reduce((a, b) => a + b) / 5, 10);
    expect(isNaN(m[5])).toBe(true);
  });
  it('RMA equals the ATR smoothing; HMA tracks a line exactly', () => {
    const tr = bars.map((x, i) => (i === 0 ? x.high - x.low : Math.max(x.high - x.low, Math.abs(x.high - bars[i - 1].close), Math.abs(x.low - bars[i - 1].close))));
    expect(rma(tr, 14)).toEqual(atr(bars, 14));
    const line = Array.from({ length: 40 }, (_, i) => 2 * i + 1);
    expect(hma(line, 9)[39]).toBeCloseTo(79, 8);
  });
  it('CCI, Williams %R, ROC, shift, Keltner, sources', () => {
    const c = cci(bars, 20);
    expect(isNaN(c[18])).toBe(true);
    expect(isFinite(c[19])).toBe(true);
    const w = williamsR(bars, 14);
    expect(w.slice(13).every((x) => x <= 0 && x >= -100)).toBe(true);
    expect(roc([10, 11, 12], 1)[1]).toBeCloseTo(10, 10);
    expect(shift([1, 2, 3], 1)).toEqual([NaN, 1, 2]);
    expect(shift([1, 2, 3], -1)).toEqual([2, 3, NaN]);
    const k = keltner(bars, 20, 2, 10);
    expect(k.upper[30] - k.mid[30]).toBeCloseTo(2 * atr(bars, 10)[30], 10);
    expect(sourceOf(bars, 'hl2')[0]).toBeCloseTo(v[0], 10);
  });
});
