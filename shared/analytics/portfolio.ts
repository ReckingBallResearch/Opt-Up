// Positions, performance (equity curve, TWR), risk statistics and tax-aware alerts.
import type { Account, Instrument, ISODate, LedgerResult, Lot, Realized, Txn } from '../types';
import { addDays, daysBetween, isLongTerm, longTermDate, toDays, fromDays, yearOf } from '../dates';
import { multiplierOf, resolveInstrument, underlyingOf } from '../instruments';
import { sortTxns } from '../ledger';

export interface Position {
  key: string;
  accountId: string;
  symbol: string;
  inst: Instrument;
  side: 'long' | 'short';
  qty: number;
  basis: number;
  avgCost: number; // per unit price (per share / per contract-share / % of par)
  price?: number;
  marketValue?: number; // signed: short positions negative
  unrealized?: number;
  unrealizedST?: number;
  unrealizedLT?: number;
  dayChange?: number;
  lots: Lot[];
  nextLongTermDate?: ISODate;
  washAdj: number;
}

export function buildPositions(ledger: LedgerResult, prices: Record<string, { price: number; prevClose?: number } | undefined>, instruments: Record<string, Instrument>, asOf: ISODate): Position[] {
  const map = new Map<string, Position>();
  for (const l of ledger.openLots) {
    const key = `${l.accountId}|${l.symbol}|${l.side}`;
    let p = map.get(key);
    if (!p) {
      const inst = resolveInstrument(l.symbol, instruments);
      p = { key, accountId: l.accountId, symbol: l.symbol, inst, side: l.side, qty: 0, basis: 0, avgCost: 0, lots: [], washAdj: 0 };
      map.set(key, p);
    }
    p.qty += l.qty;
    p.basis += l.basis;
    p.washAdj += l.washAdj;
    p.lots.push(l);
  }
  for (const p of map.values()) {
    const m = multiplierOf(p.inst);
    p.avgCost = p.basis / (p.qty * m);
    const q = prices[p.symbol];
    const sign = p.side === 'long' ? 1 : -1;
    if (q && isFinite(q.price)) {
      p.price = q.price;
      p.marketValue = sign * q.price * p.qty * m;
      p.unrealized = p.side === 'long' ? q.price * p.qty * m - p.basis : p.basis - q.price * p.qty * m;
      p.unrealizedST = 0;
      p.unrealizedLT = 0;
      for (const l of p.lots) {
        const u = l.side === 'long' ? q.price * l.qty * m - l.basis : l.basis - q.price * l.qty * m;
        if (l.side === 'long' && isLongTerm(l.hpStart, asOf) && !l.is1256) p.unrealizedLT += u;
        else p.unrealizedST += u;
      }
      if (q.prevClose) p.dayChange = sign * (q.price - q.prevClose) * p.qty * m;
    }
    const pending = p.lots.filter((l) => l.side === 'long' && !l.is1256 && !isLongTerm(l.hpStart, asOf)).map((l) => longTermDate(l.hpStart)).sort();
    p.nextLongTermDate = pending[0];
  }
  return [...map.values()].sort((a, b) => Math.abs(b.marketValue ?? b.basis) - Math.abs(a.marketValue ?? a.basis));
}

// --- Equity curve -----------------------------------------------------------------------------

export type PriceHistory = Record<string, { date: ISODate; close: number }[]>;

export interface EquityPoint {
  date: ISODate;
  value: number; // market value of positions (+ cash when tracked)
  invested: number; // cumulative net contributions
  flow: number; // external flow on this date
  twrIndex: number; // time-weighted return index (starts at 1)
}

/**
 * Daily portfolio value reconstructed from transactions and closing prices.
 * If the user records DEPOSIT/WITHDRAW, cash is part of the portfolio and those are the external flows.
 * Otherwise each trade's cash is treated as an external flow (money in to buy, out on sale).
 */
export function equityCurve(txns: Txn[], instruments: Record<string, Instrument>, history: PriceHistory, from: ISODate, to: ISODate, accounts?: Account[]): EquityPoint[] {
  const sorted = sortTxns(txns.filter((t) => !accounts || accounts.some((a) => a.id === t.accountId)));
  if (!sorted.length) return [];
  const trackCash = sorted.some((t) => t.action === 'DEPOSIT');
  const start = from < sorted[0].date ? sorted[0].date : from;
  const qty = new Map<string, number>();
  const lastPx = new Map<string, number>();
  const costPx = new Map<string, number>();
  const idx = new Map<string, number>();
  let cash = 0;
  let invested = 0;
  let i = 0;
  const out: EquityPoint[] = [];
  let prevValue = 0;
  let twr = 1;
  const hist = (s: string) => history[s] ?? [];
  for (let d = toDays(start); d <= toDays(to); d++) {
    const date = fromDays(d);
    let flow = 0;
    while (i < sorted.length && sorted[i].date <= date) {
      const t = sorted[i++];
      const inst = resolveInstrument(t.symbol, instruments);
      const m = multiplierOf(inst);
      const signed = (s: string, dq: number) => qty.set(s, (qty.get(s) ?? 0) + dq);
      const cashAmt = (() => {
        switch (t.action) {
          case 'BUY': case 'BTO': case 'BTC': case 'COVER':
            signed(t.symbol, t.quantity); costPx.set(t.symbol, t.price); return -(t.quantity * t.price * m + t.fees) - (t.accruedInterest ?? 0);
          case 'SELL': case 'STC': case 'STO': case 'SHORT':
            signed(t.symbol, -t.quantity); costPx.set(t.symbol, t.price); return t.quantity * t.price * m - t.fees + (t.accruedInterest ?? 0);
          case 'EXPIRE': { const q = qty.get(t.symbol) ?? 0; qty.set(t.symbol, 0); void q; return -t.fees; }
          case 'EXERCISE': case 'ASSIGN': {
            const q = qty.get(t.symbol) ?? 0;
            const n = Math.min(t.quantity, Math.abs(q));
            qty.set(t.symbol, q - Math.sign(q) * n);
            if (inst.cashSettled) {
              const intr = t.settlementPrice !== undefined ? Math.max(0, inst.right === 'C' ? t.settlementPrice - inst.strike! : inst.strike! - t.settlementPrice) : t.price;
              return Math.sign(q) * intr * m * n - t.fees;
            }
            const und = underlyingOf(inst);
            const sh = n * m;
            const buys = (t.action === 'EXERCISE' && inst.right === 'C') || (t.action === 'ASSIGN' && inst.right === 'P');
            signed(und, buys ? sh : -sh);
            return (buys ? -1 : 1) * inst.strike! * sh - t.fees;
          }
          case 'MATURE': { const q = qty.get(t.symbol) ?? 0; qty.set(t.symbol, 0); return q * m * 100 - t.fees; }
          case 'SPLIT': qty.set(t.symbol, (qty.get(t.symbol) ?? 0) * (t.splitRatio ?? 1)); return 0;
          case 'TRANSFER_IN': signed(t.symbol, t.quantity); if (trackCash) { flow += t.costBasis ?? t.quantity * t.price * m; } else { invested += t.costBasis ?? t.quantity * t.price * m; flow += t.costBasis ?? t.quantity * t.price * m; } return 0;
          case 'DIVIDEND': case 'INTEREST': case 'ROC': return (t.amount ?? 0) - t.fees;
          case 'FEE': return -(t.amount ?? t.fees);
          case 'DEPOSIT': return t.amount ?? 0;
          case 'WITHDRAW': return -(t.amount ?? 0);
        }
        return 0;
      })();
      if (trackCash) {
        cash += cashAmt;
        if (t.action === 'DEPOSIT') { flow += t.amount ?? 0; invested += t.amount ?? 0; }
        if (t.action === 'WITHDRAW') { flow -= t.amount ?? 0; invested -= t.amount ?? 0; }
      } else if (!['DIVIDEND', 'INTEREST', 'ROC', 'FEE', 'DEPOSIT', 'WITHDRAW'].includes(t.action)) {
        // trade cash comes from / goes to outside the portfolio; income is kept as cash
        flow += -cashAmt;
        invested += -cashAmt;
      } else {
        cash += cashAmt;
      }
    }
    // value positions at the last close on or before date
    let value = trackCash ? cash : cash;
    for (const [s, q] of qty) {
      if (Math.abs(q) < 1e-9) continue;
      const h = hist(s);
      let j = idx.get(s) ?? 0;
      while (j < h.length && h[j].date <= date) j++;
      idx.set(s, j);
      const px = j > 0 ? h[j - 1].close : lastPx.get(s) ?? costPx.get(s) ?? 0;
      lastPx.set(s, px);
      value += q * px * multiplierOf(resolveInstrument(s, instruments));
    }
    if (out.length) {
      const base = prevValue + flow;
      if (Math.abs(base) > 1e-6) twr *= value / base;
    }
    out.push({ date, value, invested, flow, twrIndex: twr });
    prevValue = value;
  }
  return out;
}

// --- Risk statistics --------------------------------------------------------------------------

export function returnsFromIndex(idx: number[]): number[] {
  const r: number[] = [];
  for (let i = 1; i < idx.length; i++) if (idx[i - 1] > 0) r.push(idx[i] / idx[i - 1] - 1);
  return r;
}

export function mean(a: number[]) { return a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0; }
export function std(a: number[]) {
  if (a.length < 2) return 0;
  const m = mean(a);
  return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1));
}

export function maxDrawdown(values: number[]) {
  let peak = -Infinity;
  let mdd = 0;
  const series = values.map((v) => {
    peak = Math.max(peak, v);
    const dd = peak > 0 ? v / peak - 1 : 0;
    mdd = Math.min(mdd, dd);
    return dd;
  });
  return { maxDrawdown: mdd, series };
}

export function riskStats(dailyReturns: number[], rf = 0.04, benchReturns?: number[]) {
  const ann = 252;
  const m = mean(dailyReturns);
  const s = std(dailyReturns);
  const downside = Math.sqrt(mean(dailyReturns.map((r) => Math.min(0, r - rf / ann) ** 2)));
  const cumulative = dailyReturns.reduce((p, r) => p * (1 + r), 1) - 1;
  const years = dailyReturns.length / ann;
  const cagr = years > 0 ? Math.pow(1 + cumulative, 1 / years) - 1 : 0;
  let beta: number | undefined;
  let alpha: number | undefined;
  let correlation: number | undefined;
  if (benchReturns && benchReturns.length === dailyReturns.length && dailyReturns.length > 2) {
    const mb = mean(benchReturns);
    let cov = 0;
    let vb = 0;
    for (let i = 0; i < dailyReturns.length; i++) {
      cov += (dailyReturns[i] - m) * (benchReturns[i] - mb);
      vb += (benchReturns[i] - mb) ** 2;
    }
    beta = vb ? cov / vb : undefined;
    const sb = std(benchReturns);
    correlation = s && sb ? cov / (dailyReturns.length - 1) / (s * sb) : undefined;
    if (beta !== undefined) alpha = (m - rf / ann - beta * (mb - rf / ann)) * ann;
  }
  const sorted = [...dailyReturns].sort((a, b) => a - b);
  const var95 = sorted.length ? -sorted[Math.floor(0.05 * sorted.length)] : 0;
  const tail = sorted.slice(0, Math.max(1, Math.floor(0.05 * sorted.length)));
  return {
    cumulative, cagr, volatility: s * Math.sqrt(ann),
    sharpe: s ? ((m - rf / ann) / s) * Math.sqrt(ann) : 0,
    sortino: downside ? ((m - rf / ann) / downside) * Math.sqrt(ann) : 0,
    beta, alpha, correlation, var95, cvar95: -mean(tail),
    bestDay: sorted[sorted.length - 1] ?? 0, worstDay: sorted[0] ?? 0,
    winRate: dailyReturns.length ? dailyReturns.filter((r) => r > 0).length / dailyReturns.length : 0,
  };
}

/** Align a price series to dates and compute daily returns. */
export function alignedReturns(series: { date: ISODate; close: number }[], dates: ISODate[]): number[] {
  const m = new Map(series.map((x) => [x.date, x.close]));
  let last = NaN;
  const px = dates.map((d) => {
    const v = m.get(d);
    if (v !== undefined) last = v;
    return last;
  });
  const r: number[] = [];
  for (let i = 1; i < px.length; i++) r.push(isFinite(px[i]) && isFinite(px[i - 1]) && px[i - 1] ? px[i] / px[i - 1] - 1 : 0);
  return r;
}

// --- Realized P&L breakdowns ------------------------------------------------------------------

export function realizedBy<K extends string>(rows: Realized[], key: (r: Realized) => K) {
  const m = new Map<K, { gain: number; st: number; lt: number; s1256: number; count: number; wins: number; wash: number }>();
  for (const r of rows) {
    const k = key(r);
    const o = m.get(k) ?? { gain: 0, st: 0, lt: 0, s1256: 0, count: 0, wins: 0, wash: 0 };
    o.gain += r.gain;
    if (r.term === 'ST') o.st += r.gain; else if (r.term === 'LT') o.lt += r.gain; else o.s1256 += r.gain;
    o.count++;
    if (r.gain > 0) o.wins++;
    o.wash += r.washDisallowed;
    m.set(k, o);
  }
  return m;
}

export function optionStats(rows: Realized[]) {
  const opts = rows.filter((r) => r.assetClass === 'option' && r.closeType !== 'mtm');
  const shorts = opts.filter((r) => r.side === 'short');
  const longs = opts.filter((r) => r.side === 'long');
  const s = (a: Realized[]) => ({
    count: a.length,
    pnl: a.reduce((x, r) => x + r.gain, 0),
    winRate: a.length ? a.filter((r) => r.gain > 0).length / a.length : 0,
    avgWin: mean(a.filter((r) => r.gain > 0).map((r) => r.gain)),
    avgLoss: mean(a.filter((r) => r.gain <= 0).map((r) => r.gain)),
    expired: a.filter((r) => r.closeType === 'expire').length,
  });
  return { all: s(opts), short: s(shorts), long: s(longs), premiumCollected: shorts.reduce((x, r) => x + r.proceeds, 0) };
}

// --- Tax-aware alerts -------------------------------------------------------------------------

export interface HarvestCandidate {
  accountId: string;
  symbol: string;
  lot: Lot;
  unrealized: number;
  term: 'ST' | 'LT';
  washRisk: ISODate[]; // dates of purchases within the last 30 days in any account
  safeAfter?: ISODate;
}

export function harvestCandidates(ledger: LedgerResult, txns: Txn[], prices: Record<string, { price: number } | undefined>, instruments: Record<string, Instrument>, asOf: ISODate, accounts: Account[]): HarvestCandidate[] {
  const taxable = new Set(accounts.filter((a) => a.type === 'taxable').map((a) => a.id));
  const out: HarvestCandidate[] = [];
  for (const l of ledger.openLots) {
    if (!taxable.has(l.accountId) || l.side !== 'long' || l.is1256) continue;
    const q = prices[l.symbol];
    if (!q) continue;
    const inst = resolveInstrument(l.symbol, instruments);
    const u = q.price * l.qty * multiplierOf(inst) - l.basis;
    if (u >= -1) continue;
    const und = underlyingOf(inst);
    const recent = txns.filter((t) => ['BUY', 'BTO'].includes(t.action) && daysBetween(t.date, asOf) <= 30 && daysBetween(t.date, asOf) >= 0
      && (t.symbol === l.symbol || underlyingOf(resolveInstrument(t.symbol, instruments)) === und) && t.id !== l.openTxnId).map((t) => t.date);
    out.push({
      accountId: l.accountId, symbol: l.symbol, lot: l, unrealized: u,
      term: isLongTerm(l.hpStart, asOf) ? 'LT' : 'ST', washRisk: recent,
      safeAfter: recent.length ? addDays(recent.sort().slice(-1)[0], 31) : undefined,
    });
  }
  return out.sort((a, b) => a.unrealized - b.unrealized);
}

export function longTermSoon(ledger: LedgerResult, prices: Record<string, { price: number } | undefined>, instruments: Record<string, Instrument>, asOf: ISODate, withinDays = 60) {
  return ledger.openLots
    .filter((l) => l.side === 'long' && !l.is1256 && !isLongTerm(l.hpStart, asOf))
    .map((l) => {
      const ltd = longTermDate(l.hpStart);
      const q = prices[l.symbol];
      const u = q ? q.price * l.qty * multiplierOf(resolveInstrument(l.symbol, instruments)) - l.basis : undefined;
      return { lot: l, longTermDate: ltd, daysLeft: daysBetween(asOf, ltd), unrealized: u };
    })
    .filter((x) => x.daysLeft <= withinDays && (x.unrealized ?? 0) > 0)
    .sort((a, b) => a.daysLeft - b.daysLeft);
}

export function yearsWithActivity(txns: Txn[]): number[] {
  return [...new Set(txns.map((t) => yearOf(t.date)))].sort();
}
