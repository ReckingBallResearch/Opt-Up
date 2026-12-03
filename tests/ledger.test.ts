import { describe, expect, it } from 'vitest';
import { runLedger } from '../shared/ledger';
import type { Account, Txn } from '../shared/types';
import { isLongTerm, longTermDate } from '../shared/dates';
import { formatOcc, normalizeSymbol, parseOptionSymbol, resolveInstrument } from '../shared/instruments';

const A: Account = { id: 'A', name: 'Brokerage', type: 'taxable', basisReported: true };
const B: Account = { id: 'B', name: 'Second broker', type: 'taxable', basisReported: true };
const IRA: Account = { id: 'IRA', name: 'IRA', type: 'ira', basisReported: true };
let n = 0;
const tx = (p: Partial<Txn> & Pick<Txn, 'date' | 'action' | 'symbol'>): Txn => ({
  id: `t${++n}`, accountId: 'A', quantity: 0, price: 0, fees: 0, ...p,
});
const run = (txns: Txn[], extra: Partial<Parameters<typeof runLedger>[0]> = {}) =>
  runLedger({ txns, accounts: [A, B, IRA], asOf: '2030-01-01', ...extra });
const c = (x: number) => Math.round(x * 100) / 100;

describe('dates / holding period', () => {
  it('one year exactly is short-term; the next day is long-term', () => {
    expect(isLongTerm('2024-01-15', '2025-01-15')).toBe(false);
    expect(isLongTerm('2024-01-15', '2025-01-16')).toBe(true);
    expect(longTermDate('2024-01-15')).toBe('2025-01-16');
  });
  it('Feb 29 acquisition', () => {
    expect(isLongTerm('2024-02-29', '2025-02-28')).toBe(false);
    expect(isLongTerm('2024-02-29', '2025-03-01')).toBe(true);
  });
});

describe('option symbols', () => {
  it('parses OCC and broker formats to the same contract', () => {
    const want = 'AAPL250117C00150000';
    for (const s of ['AAPL  250117C00150000', 'AAPL250117C00150000', '-AAPL250117C150', 'AAPL 01/17/2025 150.00 C', 'AAPL 01/17/2025 150 Call', 'AAPL Jan 17 2025 150 Call', 'AAPL 17 JAN 25 150 C']) {
      expect(normalizeSymbol(s)).toBe(want);
    }
    expect(formatOcc({ root: 'SPXW', expiration: '2026-12-18', right: 'P', strike: 5925.5 })).toBe('SPXW261218P05925500');
    expect(parseOptionSymbol('SPXW261218P05925500')).toEqual({ root: 'SPXW', expiration: '2026-12-18', right: 'P', strike: 5925.5 });
  });
  it('flags broad-based index options as 1256, ETF options not', () => {
    expect(resolveInstrument('SPX261218C06000000').is1256).toBe(true);
    expect(resolveInstrument('SPY261218C00600000').is1256).toBe(false);
  });
});

describe('stocks', () => {
  it('FIFO with fees, ST vs LT split', () => {
    const r = run([
      tx({ date: '2023-01-10', action: 'BUY', symbol: 'MSFT', quantity: 10, price: 100, fees: 1 }),
      tx({ date: '2024-06-01', action: 'BUY', symbol: 'MSFT', quantity: 10, price: 200, fees: 1 }),
      tx({ date: '2024-09-01', action: 'SELL', symbol: 'MSFT', quantity: 15, price: 300, fees: 1.5 }),
    ]);
    expect(r.realized).toHaveLength(2);
    const [lt, st] = r.realized;
    expect(lt.term).toBe('LT');
    expect(c(lt.proceeds)).toBe(2999);
    expect(c(lt.costBasis)).toBe(1001);
    expect(st.term).toBe('ST');
    expect(c(st.proceeds)).toBe(1499.5);
    expect(c(st.costBasis)).toBe(1000.5);
    expect(c(r.openLots[0].qty)).toBe(5);
    expect(c(r.openLots[0].basis)).toBe(1000.5);
  });
  it('HIFO picks the highest-cost lot', () => {
    const r = run([
      tx({ date: '2024-01-02', action: 'BUY', symbol: 'X', quantity: 10, price: 10 }),
      tx({ date: '2024-01-03', action: 'BUY', symbol: 'X', quantity: 10, price: 30 }),
      tx({ date: '2024-01-04', action: 'BUY', symbol: 'X', quantity: 10, price: 20 }),
      tx({ date: '2024-03-01', action: 'SELL', symbol: 'X', quantity: 10, price: 25 }),
    ], { settings: { lotMethod: 'HIFO' } });
    expect(c(r.realized[0].costBasis)).toBe(300);
  });
  it('specific lot identification', () => {
    const txns = [
      tx({ id: 'b1', date: '2024-01-02', action: 'BUY', symbol: 'X', quantity: 10, price: 10 }),
      tx({ id: 'b2', date: '2024-01-03', action: 'BUY', symbol: 'X', quantity: 10, price: 30 }),
    ];
    const lotId = run(txns).openLots.find((l) => l.openTxnId === 'b2')!.id;
    const r = run([...txns, tx({ date: '2024-02-01', action: 'SELL', symbol: 'X', quantity: 4, price: 40, lots: [{ lotId, quantity: 4 }] })]);
    expect(c(r.realized[0].costBasis)).toBe(120);
  });
  it('short sale and cover: short-term, 8949 dates are the cover date', () => {
    const r = run([
      tx({ date: '2024-01-02', action: 'SHORT', symbol: 'Z', quantity: 10, price: 50, fees: 1 }),
      tx({ date: '2024-03-01', action: 'COVER', symbol: 'Z', quantity: 10, price: 40, fees: 1 }),
    ]);
    const x = r.realized[0];
    expect(x.side).toBe('short');
    expect(c(x.proceeds)).toBe(499);
    expect(c(x.costBasis)).toBe(401);
    expect(c(x.gain)).toBe(98);
    expect(x.term).toBe('ST');
    expect(x.dateAcquired).toBe('2024-03-01');
    expect(x.dateSold).toBe('2024-03-01');
  });
  it('split adjusts quantity, keeps basis', () => {
    const r = run([
      tx({ date: '2024-01-02', action: 'BUY', symbol: 'NVDA', quantity: 10, price: 500 }),
      tx({ date: '2024-06-10', action: 'SPLIT', symbol: 'NVDA', splitRatio: 10 }),
      tx({ date: '2024-07-01', action: 'SELL', symbol: 'NVDA', quantity: 100, price: 60 }),
    ]);
    expect(c(r.realized[0].gain)).toBe(1000);
  });
});

describe('options — open/close/expire', () => {
  const C = 'AAPL250117C00150000';
  it('long call bought and sold: gain = premium difference x 100, fees included', () => {
    const r = run([
      tx({ date: '2024-12-02', action: 'BTO', symbol: C, quantity: 2, price: 3.5, fees: 1.3 }),
      tx({ date: '2024-12-20', action: 'STC', symbol: C, quantity: 2, price: 5.25, fees: 1.32 }),
    ]);
    const x = r.realized[0];
    expect(c(x.costBasis)).toBe(701.3);
    expect(c(x.proceeds)).toBe(1048.68);
    expect(c(x.gain)).toBe(347.38);
    expect(x.term).toBe('ST');
  });
  it('long option expiring worthless: loss of premium dated at expiration', () => {
    const r = run([
      tx({ date: '2024-12-02', action: 'BTO', symbol: C, quantity: 1, price: 2, fees: 0.65 }),
      tx({ date: '2025-01-17', action: 'EXPIRE', symbol: C, quantity: 1 }),
    ]);
    expect(c(r.realized[0].gain)).toBe(-200.65);
    expect(r.realized[0].dateSold).toBe('2025-01-17');
    expect(r.realized[0].closeType).toBe('expire');
  });
  it('long option held over a year is long-term', () => {
    const L = 'AAPL260116C00200000';
    const r = run([
      tx({ date: '2024-11-01', action: 'BTO', symbol: L, quantity: 1, price: 20 }),
      tx({ date: '2025-11-03', action: 'STC', symbol: L, quantity: 1, price: 30 }),
    ]);
    expect(r.realized[0].term).toBe('LT');
  });
  it('written option expiring: short-term gain of premium even if open > 1 year', () => {
    const L = 'AAPL260116P00100000';
    const r = run([
      tx({ date: '2024-11-01', action: 'STO', symbol: L, quantity: 1, price: 4, fees: 0.65 }),
      tx({ date: '2026-01-16', action: 'EXPIRE', symbol: L, quantity: 1 }),
    ]);
    expect(c(r.realized[0].gain)).toBe(399.35);
    expect(r.realized[0].term).toBe('ST');
  });
  it('written option bought back: short-term', () => {
    const r = run([
      tx({ date: '2024-12-02', action: 'STO', symbol: C, quantity: 3, price: 2, fees: 1.95 }),
      tx({ date: '2024-12-10', action: 'BTC', symbol: C, quantity: 3, price: 0.5, fees: 1.95 }),
    ]);
    expect(c(r.realized[0].gain)).toBe(446.1);
    expect(r.realized[0].side).toBe('short');
  });
});

describe('options — exercise & assignment', () => {
  it('long call exercised: premium + fees added to stock basis; stock HP starts at exercise', () => {
    const C = 'MSFT250620C00400000';
    const r = run([
      tx({ date: '2025-01-02', action: 'BTO', symbol: C, quantity: 1, price: 10, fees: 0.65 }),
      tx({ date: '2025-06-20', action: 'EXERCISE', symbol: C, quantity: 1, fees: 5 }),
    ]);
    expect(r.realized).toHaveLength(0);
    const lot = r.openLots.find((l) => l.symbol === 'MSFT')!;
    expect(lot.qty).toBe(100);
    expect(c(lot.basis)).toBe(40000 + 1000.65 + 5);
    expect(lot.openDate).toBe('2025-06-20');
    expect(r.openLots.find((l) => l.symbol === C)).toBeUndefined();
  });
  it('long put exercised against shares: premium reduces amount realized', () => {
    const P = 'XYZ250620P00050000';
    const r = run([
      tx({ date: '2024-01-02', action: 'BUY', symbol: 'XYZ', quantity: 100, price: 60 }),
      tx({ date: '2025-03-03', action: 'BTO', symbol: P, quantity: 1, price: 2 }),
      tx({ date: '2025-06-20', action: 'EXERCISE', symbol: P, quantity: 1 }),
    ]);
    const x = r.realized[0];
    expect(x.symbol).toBe('XYZ');
    expect(c(x.proceeds)).toBe(5000 - 200);
    expect(c(x.costBasis)).toBe(6000);
    expect(x.term).toBe('LT');
    expect(x.closeType).toBe('exercise');
  });
  it('covered call assigned: premium increases amount realized, stock term from stock HP', () => {
    const C = 'KO250117C00065000';
    const r = run([
      tx({ date: '2023-06-01', action: 'BUY', symbol: 'KO', quantity: 200, price: 60, fees: 0 }),
      tx({ date: '2024-12-01', action: 'STO', symbol: C, quantity: 2, price: 1.5, fees: 1.3 }),
      tx({ date: '2025-01-17', action: 'ASSIGN', symbol: C, quantity: 2, fees: 0 }),
    ]);
    expect(r.realized).toHaveLength(1);
    const x = r.realized[0];
    expect(x.symbol).toBe('KO');
    expect(c(x.proceeds)).toBe(13000 + 300 - 1.3);
    expect(c(x.costBasis)).toBe(12000);
    expect(x.term).toBe('LT');
    expect(x.closeType).toBe('assign');
  });
  it('cash-secured put assigned: premium reduces stock basis; HP starts on assignment', () => {
    const P = 'AMD250117P00120000';
    const r = run([
      tx({ date: '2024-12-01', action: 'STO', symbol: P, quantity: 1, price: 4, fees: 0.65 }),
      tx({ date: '2025-01-17', action: 'ASSIGN', symbol: P, quantity: 1 }),
      tx({ date: '2026-01-20', action: 'SELL', symbol: 'AMD', quantity: 100, price: 150 }),
    ]);
    const lotReal = r.realized[0];
    expect(c(lotReal.costBasis)).toBe(12000 - 399.35);
    expect(lotReal.openDate).toBe('2025-01-17');
    expect(lotReal.term).toBe('LT');
    expect(c(lotReal.gain)).toBe(c(15000 - 11600.65));
  });
  it('call assigned without shares opens a short stock position', () => {
    const C = 'TSLA250117C00300000';
    const r = run([
      tx({ date: '2024-12-01', action: 'STO', symbol: C, quantity: 1, price: 10 }),
      tx({ date: '2025-01-17', action: 'ASSIGN', symbol: C, quantity: 1 }),
    ]);
    const short = r.openLots.find((l) => l.symbol === 'TSLA')!;
    expect(short.side).toBe('short');
    expect(c(short.basis)).toBe(31000);
  });
  it('cash-settled SPX exercise: 1256 gain at intrinsic value', () => {
    const C = 'SPX251219C06000000';
    const r = run([
      tx({ date: '2025-10-01', action: 'BTO', symbol: C, quantity: 1, price: 50 }),
      tx({ date: '2025-12-19', action: 'EXERCISE', symbol: C, quantity: 1, settlementPrice: 6100 }),
    ]);
    const x = r.realized[0];
    expect(x.term).toBe('1256');
    expect(c(x.proceeds)).toBe(10000);
    expect(c(x.gain)).toBe(5000);
  });
});

describe('Section 1256 year-end mark-to-market', () => {
  const C = 'SPX260116C06000000';
  it('marks open contracts at year end and resets basis', () => {
    const txns = [
      tx({ date: '2025-11-03', action: 'BTO', symbol: C, quantity: 1, price: 100 }),
      tx({ date: '2026-01-09', action: 'STC', symbol: C, quantity: 1, price: 130 }),
    ];
    const r = run(txns, { settings: { marks: { '2025': { [C]: 150 } } } });
    const mtm = r.realized.find((x) => x.closeType === 'mtm')!;
    expect(mtm.dateSold).toBe('2025-12-31');
    expect(c(mtm.gain)).toBe(5000);
    const close = r.realized.find((x) => x.closeType !== 'mtm')!;
    expect(c(close.costBasis)).toBe(15000);
    expect(c(close.gain)).toBe(-2000);
  });
  it('warns when a mark is missing', () => {
    const r = run([tx({ date: '2025-11-03', action: 'BTO', symbol: C, quantity: 1, price: 100 })], { asOf: '2026-01-05' });
    expect(r.warnings.some((w) => w.message.includes('year-end'))).toBe(true);
  });
  it('1256 losses are not wash sales by default', () => {
    const P = 'SPX251219P05000000';
    const r = run([
      tx({ date: '2025-03-01', action: 'BTO', symbol: P, quantity: 1, price: 50 }),
      tx({ date: '2025-03-10', action: 'STC', symbol: P, quantity: 1, price: 20 }),
      tx({ date: '2025-03-12', action: 'BTO', symbol: P, quantity: 1, price: 22 }),
      tx({ date: '2025-03-20', action: 'STC', symbol: P, quantity: 1, price: 25 }),
    ]);
    expect(r.realized[0].washDisallowed).toBe(0);
  });
});

describe('wash sales', () => {
  it('repurchase within 30 days after: loss disallowed, added to basis, holding period tacked', () => {
    const r = run([
      tx({ date: '2025-01-02', action: 'BUY', symbol: 'Q', quantity: 100, price: 50 }),
      tx({ date: '2025-03-03', action: 'SELL', symbol: 'Q', quantity: 100, price: 40 }),
      tx({ date: '2025-03-20', action: 'BUY', symbol: 'Q', quantity: 100, price: 42 }),
    ]);
    const loss = r.realized[0];
    expect(c(loss.washDisallowed)).toBe(1000);
    expect(c(loss.gain)).toBe(0);
    const lot = r.openLots[0];
    expect(c(lot.basis)).toBe(4200 + 1000);
    // sold lot held 2025-01-02 -> 2025-03-03 = 60 days, tacked onto 2025-03-20
    expect(lot.hpStart).toBe('2025-01-19');
  });
  it('repurchase within 30 days before (still held) triggers wash sale', () => {
    const r = run([
      tx({ date: '2025-01-02', action: 'BUY', symbol: 'Q', quantity: 100, price: 50 }),
      tx({ date: '2025-02-20', action: 'BUY', symbol: 'Q', quantity: 100, price: 41 }),
      tx({ date: '2025-03-03', action: 'SELL', symbol: 'Q', quantity: 100, price: 40 }),
    ]);
    expect(c(r.realized[0].washDisallowed)).toBe(1000);
    expect(c(r.openLots[0].basis)).toBe(5100);
  });
  it('31 days later is not a wash sale', () => {
    const r = run([
      tx({ date: '2025-01-02', action: 'BUY', symbol: 'Q', quantity: 100, price: 50 }),
      tx({ date: '2025-03-03', action: 'SELL', symbol: 'Q', quantity: 100, price: 40 }),
      tx({ date: '2025-04-03', action: 'BUY', symbol: 'Q', quantity: 100, price: 42 }),
    ]);
    expect(r.realized[0].washDisallowed).toBe(0);
  });
  it('partial replacement: only matched shares are disallowed', () => {
    const r = run([
      tx({ date: '2025-01-02', action: 'BUY', symbol: 'Q', quantity: 100, price: 50 }),
      tx({ date: '2025-03-03', action: 'SELL', symbol: 'Q', quantity: 100, price: 40 }),
      tx({ date: '2025-03-10', action: 'BUY', symbol: 'Q', quantity: 30, price: 41 }),
    ]);
    expect(c(r.realized[0].washDisallowed)).toBe(300);
    expect(c(r.realized[0].gain)).toBe(-700);
  });
  it('replacement matched in acquisition order and split off', () => {
    const r = run([
      tx({ date: '2025-01-02', action: 'BUY', symbol: 'Q', quantity: 50, price: 50 }),
      tx({ date: '2025-03-03', action: 'SELL', symbol: 'Q', quantity: 50, price: 40 }),
      tx({ date: '2025-03-05', action: 'BUY', symbol: 'Q', quantity: 30, price: 41 }),
      tx({ date: '2025-03-06', action: 'BUY', symbol: 'Q', quantity: 100, price: 42 }),
    ]);
    const lots = r.openLots.filter((l) => l.symbol === 'Q');
    const adj = lots.filter((l) => l.washAdj > 0);
    expect(c(adj.reduce((s, l) => s + l.washAdj, 0))).toBe(500);
    expect(c(lots.reduce((s, l) => s + l.qty, 0))).toBe(130);
    const second = adj.find((l) => l.openDate === '2025-03-06')!;
    expect(c(second.qty)).toBe(20);
  });
  it('gain is never a wash sale', () => {
    const r = run([
      tx({ date: '2025-01-02', action: 'BUY', symbol: 'Q', quantity: 100, price: 50 }),
      tx({ date: '2025-03-03', action: 'SELL', symbol: 'Q', quantity: 100, price: 60 }),
      tx({ date: '2025-03-10', action: 'BUY', symbol: 'Q', quantity: 100, price: 41 }),
    ]);
    expect(r.washEvents).toHaveLength(0);
  });
  it('cascading wash sales carry the adjustment forward', () => {
    const r = run([
      tx({ date: '2025-01-02', action: 'BUY', symbol: 'Q', quantity: 10, price: 100 }),
      tx({ date: '2025-02-03', action: 'SELL', symbol: 'Q', quantity: 10, price: 90 }), // -100
      tx({ date: '2025-02-10', action: 'BUY', symbol: 'Q', quantity: 10, price: 91 }), // basis 910+100
      tx({ date: '2025-02-20', action: 'SELL', symbol: 'Q', quantity: 10, price: 85 }), // -160, washed
      tx({ date: '2025-03-01', action: 'BUY', symbol: 'Q', quantity: 10, price: 86 }), // basis 860+160
      tx({ date: '2025-06-02', action: 'SELL', symbol: 'Q', quantity: 10, price: 95 }), // 950-1020 = -70 allowed
    ]);
    const g = r.realized.map((x) => c(x.gain));
    expect(g).toEqual([0, 0, -70]);
    // total economic loss = (90-100+85-91+95-86)*10 = -70
  });
  it('IRS mode: purchase in another account counts; broker mode ignores it', () => {
    const txns = [
      tx({ date: '2025-01-02', action: 'BUY', symbol: 'Q', quantity: 100, price: 50 }),
      tx({ date: '2025-03-03', action: 'SELL', symbol: 'Q', quantity: 100, price: 40 }),
      tx({ date: '2025-03-10', action: 'BUY', symbol: 'Q', quantity: 100, price: 41, accountId: 'B' }),
    ];
    const irs = run(txns);
    expect(c(irs.realized[0].washDisallowed)).toBe(1000);
    expect(c(irs.realized[0].washNotOnBroker1099)).toBe(1000);
    const brk = run(txns, { settings: { washSaleMode: 'broker' } });
    expect(brk.realized[0].washDisallowed).toBe(0);
  });
  it('IRA repurchase: loss permanently disallowed, IRA basis not increased', () => {
    const r = run([
      tx({ date: '2025-01-02', action: 'BUY', symbol: 'Q', quantity: 100, price: 50 }),
      tx({ date: '2025-03-03', action: 'SELL', symbol: 'Q', quantity: 100, price: 40 }),
      tx({ date: '2025-03-10', action: 'BUY', symbol: 'Q', quantity: 100, price: 41, accountId: 'IRA' }),
    ]);
    expect(r.realized[0].washPermanent).toBe(true);
    expect(c(r.realized[0].washDisallowed)).toBe(1000);
    expect(c(r.openLots.find((l) => l.accountId === 'IRA')!.basis)).toBe(4100);
  });
  it('IRS mode: buying a call within 30 days of a stock loss is a wash sale (option to acquire)', () => {
    const C = 'Q250620C00045000';
    const r = run([
      tx({ date: '2025-01-02', action: 'BUY', symbol: 'Q', quantity: 100, price: 50 }),
      tx({ date: '2025-03-03', action: 'SELL', symbol: 'Q', quantity: 100, price: 40 }),
      tx({ date: '2025-03-10', action: 'BTO', symbol: C, quantity: 1, price: 2 }),
    ]);
    expect(c(r.realized[0].washDisallowed)).toBe(1000);
    expect(c(r.openLots.find((l) => l.symbol === C)!.basis)).toBe(1200);
    const brk = run(r.realized.length ? [] : [], {});
    expect(brk.realized).toHaveLength(0);
  });
  it('option loss rebought in the identical contract is a wash sale', () => {
    const C = 'Q250620C00045000';
    const r = run([
      tx({ date: '2025-03-01', action: 'BTO', symbol: C, quantity: 1, price: 5 }),
      tx({ date: '2025-03-05', action: 'STC', symbol: C, quantity: 1, price: 3 }),
      tx({ date: '2025-03-06', action: 'BTO', symbol: C, quantity: 1, price: 3.2 }),
    ]);
    expect(c(r.realized[0].washDisallowed)).toBe(200);
    expect(c(r.openLots[0].basis)).toBe(520);
  });
  it('short option rolled at a loss into the same contract adjusts the new short lot', () => {
    const P = 'Q250620P00040000';
    const r = run([
      tx({ date: '2025-03-01', action: 'STO', symbol: P, quantity: 1, price: 2 }),
      tx({ date: '2025-03-05', action: 'BTC', symbol: P, quantity: 1, price: 3 }),
      tx({ date: '2025-03-06', action: 'STO', symbol: P, quantity: 1, price: 3.1 }),
      tx({ date: '2025-03-20', action: 'BTC', symbol: P, quantity: 1, price: 1 }),
    ]);
    expect(c(r.realized[0].washDisallowed)).toBe(100);
    expect(c(r.realized[1].gain)).toBe(310 - 100 - 100);
  });
  it('remaining shares of the same purchase are not their own replacement', () => {
    const r = run([
      tx({ date: '2025-03-01', action: 'BUY', symbol: 'Q', quantity: 100, price: 50 }),
      tx({ date: '2025-03-10', action: 'SELL', symbol: 'Q', quantity: 50, price: 40 }),
    ]);
    expect(r.realized[0].washDisallowed).toBe(0);
  });
  it('a later buy that only covers a short does not count as replacement', () => {
    const r = run([
      tx({ date: '2025-01-02', action: 'BUY', symbol: 'Q', quantity: 100, price: 50, accountId: 'B' }),
      tx({ date: '2025-02-01', action: 'SHORT', symbol: 'Q', quantity: 100, price: 45 }),
      tx({ date: '2025-03-03', action: 'SELL', symbol: 'Q', quantity: 100, price: 40, accountId: 'B' }),
      tx({ date: '2025-03-10', action: 'COVER', symbol: 'Q', quantity: 100, price: 39 }),
    ]);
    const loss = r.realized.find((x) => x.accountId === 'B')!;
    expect(loss.washDisallowed).toBe(0);
  });
  it('exercise of a call is an acquisition for wash-sale purposes', () => {
    const C = 'Q250321C00030000';
    const r = run([
      tx({ date: '2024-06-03', action: 'BTO', symbol: C, quantity: 1, price: 1 }),
      tx({ date: '2025-01-02', action: 'BUY', symbol: 'Q', quantity: 100, price: 50 }),
      tx({ date: '2025-03-10', action: 'SELL', symbol: 'Q', quantity: 100, price: 40 }),
      tx({ date: '2025-03-21', action: 'EXERCISE', symbol: C, quantity: 1 }),
    ], { settings: { washSaleOptionsAsReplacement: false } });
    expect(c(r.realized[0].washDisallowed)).toBe(1000);
    const lot = r.openLots.find((l) => l.symbol === 'Q')!;
    expect(c(lot.basis)).toBe(3000 + 100 + 1000);
  });
});

describe('bonds', () => {
  const instruments = {
    TBILL: { symbol: 'TBILL', assetClass: 'bond' as const, bondKind: 'treasury' as const, couponRate: 0, maturity: '2025-06-26' },
    MUNI: { symbol: 'MUNI', assetClass: 'bond' as const, bondKind: 'municipal' as const, couponRate: 4, maturity: '2030-01-01', issuerState: 'NY' },
  };
  it('T-bill held to maturity: discount is CA-exempt interest, no capital gain', () => {
    const r = run([
      tx({ date: '2025-01-02', action: 'BUY', symbol: 'TBILL', quantity: 10000, price: 97.9 }),
      tx({ date: '2025-06-26', action: 'MATURE', symbol: 'TBILL', quantity: 10000 }),
    ], { instruments });
    expect(c(r.realized[0].gain)).toBe(0);
    const oid = r.income.find((i) => i.kind === 'oid')!;
    expect(c(oid.amount)).toBe(210);
    expect(oid.caExempt).toBe(true);
  });
  it('T-bill sold early: ratable discount is interest, rest capital', () => {
    const r = run([
      tx({ date: '2025-01-02', action: 'BUY', symbol: 'TBILL', quantity: 10000, price: 98 }),
      tx({ date: '2025-03-31', action: 'SELL', symbol: 'TBILL', quantity: 10000, price: 99.5 }),
    ], { instruments });
    const x = r.realized[0];
    const accrued = (200 * 88) / 175;
    expect(c(x.ordinaryIncome)).toBe(c(accrued));
    expect(c(x.gain)).toBe(c(150 - accrued));
  });
  it('accrued interest paid reduces interest income; out-of-state muni interest is CA-taxable', () => {
    const r = run([
      tx({ date: '2025-01-15', action: 'BUY', symbol: 'MUNI', quantity: 5000, price: 101, accruedInterest: 25 }),
      tx({ date: '2025-07-01', action: 'INTEREST', symbol: 'MUNI', amount: 100 }),
    ], { instruments });
    const paid = r.income.find((i) => i.kind === 'accrued-interest-paid')!;
    expect(paid.amount).toBe(-25);
    const int = r.income.find((i) => i.kind === 'interest')!;
    expect(int.fedExempt).toBe(true);
    expect(int.caExempt).toBe(false);
  });
});

describe('warnings', () => {
  it('flags expired options never closed', () => {
    const r = run([tx({ date: '2025-01-02', action: 'BTO', symbol: 'AAPL250117C00150000', quantity: 1, price: 1 })]);
    expect(r.warnings.some((w) => w.message.includes('still open'))).toBe(true);
  });
  it('flags closing more than held', () => {
    const r = run([tx({ date: '2025-01-02', action: 'STC', symbol: 'AAPL250117C00150000', quantity: 1, price: 1 })]);
    expect(r.warnings.some((w) => w.level === 'warn')).toBe(true);
  });
});
