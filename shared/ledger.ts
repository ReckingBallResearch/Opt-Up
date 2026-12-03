/**
 * Tax-lot ledger: turns a list of transactions into open lots, closed lots (Form 8949/6781 rows),
 * income events, wash-sale adjustments and warnings.
 *
 * Rules implemented (IRS Pub. 550 unless noted):
 *  - Holding period starts the day after acquisition; long-term if held more than 1 year.
 *  - Long option expires: loss of premium; term from holding period.
 *  - Long call exercised: premium added to basis of stock; stock holding period starts at exercise.
 *  - Long put exercised: premium reduces amount realized on the stock sale.
 *  - Written option expires / closed: short-term gain or loss regardless of holding period.
 *  - Written call assigned: premium increases amount realized on the stock sale.
 *  - Written put assigned: premium reduces basis of the stock bought; holding period starts on purchase.
 *  - Section 1256 contracts: 60% long-term / 40% short-term; open positions marked to market at year end.
 *  - Wash sales: loss disallowed when substantially identical stock/securities (or a contract/option to
 *    acquire them) are acquired within 30 days before or after the sale; disallowed loss added to the
 *    replacement's basis; holding period tacked; replacement shares matched in acquisition order;
 *    IRA replacement => loss permanently disallowed, no basis increase.
 *  - Form 8949 short sales: columns (b) and (c) are the date the closing property was acquired/delivered.
 */
import type {
  Account, DerivedTrade, IncomeEvent, Instrument, ISODate, LedgerResult, Lot, LotMethod, Realized,
  Settings, Term, Txn, WashEvent, Warning, CloseType,
} from './types';
import { DEFAULT_SETTINGS } from './types';
import { addDays, daysBetween, isLongTerm, toDays, yearOf, today, fromDays } from './dates';
import {
  caExemptInterest, describeInstrument, describeQty, fedExemptInterest, multiplierOf, resolveInstrument,
  shareEquivalent, underlyingOf,
} from './instruments';

export interface LedgerInput {
  txns: Txn[];
  accounts: Account[];
  instruments?: Record<string, Instrument>;
  settings?: Partial<Settings>;
  /** 1256 year-end marks are applied for every year that ends before this date. Default: today. */
  asOf?: ISODate;
  /** Also mark open 1256 contracts at the end of the asOf year (projection), using these prices. */
  projectYearEndMarks?: Record<string, number>;
}

const EPS = 1e-9;

interface Reservation {
  shares: number; // share-equivalents reserved
  perShare: number; // disallowed loss per share-equivalent
  tackDays: number;
  permanent: boolean;
  cross: boolean; // replacement is a different instrument (call option for a stock loss)
  realized: Realized;
  event: WashEvent;
}

interface Ctx {
  settings: Settings;
  accounts: Map<string, Account>;
  instruments: Record<string, Instrument>;
  lots: Map<string, Lot[]>; // key: account|symbol
  realized: Realized[];
  income: IncomeEvent[];
  warnings: Warning[];
  washEvents: WashEvent[];
  derived: DerivedTrade[];
  cash: Record<string, number>;
  sorted: Txn[];
  index: number; // index of txn being processed
  reservations: Map<string, Reservation[]>; // key: txnId|symbol
  reservedShares: Map<string, number>;
  counters: Map<string, number>;
}

export function runLedger(input: LedgerInput): LedgerResult {
  const settings: Settings = { ...DEFAULT_SETTINGS, ...(input.settings ?? {}) };
  const ctx: Ctx = {
    settings,
    accounts: new Map(input.accounts.map((a) => [a.id, a])),
    instruments: input.instruments ?? {},
    lots: new Map(),
    realized: [],
    income: [],
    warnings: [],
    washEvents: [],
    derived: [],
    cash: {},
    sorted: sortTxns(input.txns),
    index: 0,
    reservations: new Map(),
    reservedShares: new Map(),
    counters: new Map(),
  };
  const asOf = input.asOf ?? today();
  let markedThrough = ctx.sorted.length ? yearOf(ctx.sorted[0].date) - 1 : yearOf(asOf);

  for (let i = 0; i < ctx.sorted.length; i++) {
    const t = ctx.sorted[i];
    // Year-end mark-to-market for 1256 contracts before processing the first txn of a later year.
    const y = yearOf(t.date);
    while (markedThrough < y - 1) {
      markedThrough++;
      if (`${markedThrough}-12-31` < asOf) markToMarket(ctx, markedThrough);
    }
    ctx.index = i;
    if (!ctx.accounts.has(t.accountId)) {
      ctx.accounts.set(t.accountId, { id: t.accountId, name: t.accountId, type: 'taxable', basisReported: true });
      warn(ctx, t, 'warn', `Unknown account "${t.accountId}" — treated as a taxable account.`);
    }
    try {
      processTxn(ctx, t);
    } catch (e) {
      warn(ctx, t, 'error', `Could not process: ${(e as Error).message}`);
    }
    // Reservations on this txn that did not turn into a new position (e.g. the buy closed a short instead).
    for (const [key, list] of [...ctx.reservations]) {
      if (!key.startsWith(`${t.id}|`)) continue;
      ctx.reservations.delete(key);
      for (const r of list) releaseReservation(ctx, r, r.shares, 'the replacement transaction did not open a new position');
    }
  }
  const lastYear = yearOf(asOf);
  while (markedThrough < lastYear - 1) {
    markedThrough++;
    if (`${markedThrough}-12-31` < asOf) markToMarket(ctx, markedThrough);
  }
  if (input.projectYearEndMarks) markToMarket(ctx, lastYear, input.projectYearEndMarks, true);

  // Any reservation never consumed (should not happen) -> release.
  for (const [key, list] of ctx.reservations) {
    for (const r of list) releaseReservation(ctx, r, r.shares, `replacement acquisition ${key} never processed`);
  }

  const openLots = [...ctx.lots.values()].flat().filter((l) => l.qty > EPS);
  for (const l of openLots) {
    const li = inst(ctx, l.symbol);
    if (li.assetClass === 'option' && li.expiration && li.expiration < asOf) {
      ctx.warnings.push({ level: 'error', symbol: l.symbol, date: li.expiration, message: `${describeInstrument(li)} expired ${li.expiration} but is still open in ${l.accountId}: record EXPIRE, EXERCISE or ASSIGN.` });
    }
  }
  return {
    openLots,
    realized: ctx.realized,
    income: ctx.income,
    warnings: ctx.warnings,
    washEvents: ctx.washEvents,
    derived: ctx.derived,
    cash: ctx.cash,
  };
}

export function sortTxns(txns: Txn[]): Txn[] {
  return txns
    .map((t, i) => ({ t, i }))
    .sort((a, b) => (a.t.date < b.t.date ? -1 : a.t.date > b.t.date ? 1 : (a.t.seq ?? 0) - (b.t.seq ?? 0) || a.i - b.i))
    .map((x) => x.t);
}

// ---------------------------------------------------------------------------------------------

function inst(ctx: Ctx, symbol: string): Instrument {
  return resolveInstrument(symbol, ctx.instruments);
}

function warn(ctx: Ctx, t: Txn | undefined, level: Warning['level'], message: string) {
  ctx.warnings.push({ txnId: t?.id, date: t?.date, symbol: t?.symbol, level, message });
}

function addCash(ctx: Ctx, accountId: string, amt: number) {
  ctx.cash[accountId] = (ctx.cash[accountId] ?? 0) + amt;
}

function nextId(ctx: Ctx, base: string): string {
  const n = (ctx.counters.get(base) ?? 0) + 1;
  ctx.counters.set(base, n);
  return `${base}:${n}`;
}

function lotsFor(ctx: Ctx, accountId: string, symbol: string): Lot[] {
  const k = `${accountId}|${symbol}`;
  let l = ctx.lots.get(k);
  if (!l) ctx.lots.set(k, (l = []));
  return l;
}

function isTaxable(ctx: Ctx, accountId: string): boolean {
  return (ctx.accounts.get(accountId)?.type ?? 'taxable') === 'taxable';
}

function processTxn(ctx: Ctx, t: Txn) {
  if (!(t.quantity >= 0)) throw new Error('quantity must be a non-negative number');
  const fees = t.fees ?? 0;
  switch (t.action) {
    case 'BUY':
    case 'BTO':
    case 'BTC':
    case 'COVER': {
      const i = inst(ctx, t.symbol);
      const cost = t.quantity * t.price * multiplierOf(i) + fees;
      if (t.action === 'BTC' || t.action === 'COVER') expectPosition(ctx, t, 'short');
      if (t.action === 'BTO') expectNoOpposite(ctx, t, 'short');
      trade(ctx, t, t.accountId, t.symbol, 'buy', t.quantity, cost, 'sale');
      addCash(ctx, t.accountId, -cost);
      bondAccrued(ctx, t, i, -1);
      break;
    }
    case 'SELL':
    case 'STC':
    case 'STO':
    case 'SHORT': {
      const i = inst(ctx, t.symbol);
      const net = t.quantity * t.price * multiplierOf(i) - fees;
      if (t.action === 'STC') expectPosition(ctx, t, 'long');
      if (t.action === 'STO' || t.action === 'SHORT') expectNoOpposite(ctx, t, 'long');
      trade(ctx, t, t.accountId, t.symbol, 'sell', t.quantity, net, 'sale');
      addCash(ctx, t.accountId, net);
      bondAccrued(ctx, t, i, +1);
      break;
    }
    case 'EXPIRE':
      return expire(ctx, t);
    case 'EXERCISE':
      return exerciseOrAssign(ctx, t, 'long');
    case 'ASSIGN':
      return exerciseOrAssign(ctx, t, 'short');
    case 'MATURE':
      return mature(ctx, t);
    case 'DIVIDEND':
    case 'INTEREST': {
      const i = inst(ctx, t.symbol);
      const amount = t.amount ?? t.quantity * t.price;
      const isInt = t.action === 'INTEREST';
      ctx.income.push({
        id: nextId(ctx, t.id),
        accountId: t.accountId,
        date: t.date,
        symbol: t.symbol,
        kind: isInt ? 'interest' : 'dividend',
        amount,
        qualified: !isInt && !!t.qualified,
        fedExempt: t.fedExempt ?? (isInt && fedExemptInterest(i)),
        caExempt: t.caExempt ?? (isInt && caExemptInterest(i)),
        taxable: isTaxable(ctx, t.accountId),
      });
      addCash(ctx, t.accountId, amount - fees);
      break;
    }
    case 'FEE': {
      const amount = t.amount ?? fees;
      ctx.income.push({
        id: nextId(ctx, t.id), accountId: t.accountId, date: t.date, symbol: t.symbol, kind: 'fee', amount: -amount,
        qualified: false, fedExempt: false, caExempt: false, taxable: isTaxable(ctx, t.accountId),
      });
      addCash(ctx, t.accountId, -amount);
      break;
    }
    case 'DEPOSIT':
      addCash(ctx, t.accountId, t.amount ?? 0);
      break;
    case 'WITHDRAW':
      addCash(ctx, t.accountId, -(t.amount ?? 0));
      break;
    case 'ROC':
      return returnOfCapital(ctx, t);
    case 'SPLIT':
      return split(ctx, t);
    case 'TRANSFER_IN': {
      const i = inst(ctx, t.symbol);
      const basis = t.costBasis ?? t.quantity * t.price * multiplierOf(i);
      const acq = t.acquiredDate ?? t.date;
      const lots = lotsFor(ctx, t.accountId, t.symbol);
      lots.push(newLot(ctx, t, t.symbol, 'long', t.quantity, basis, acq));
      if (!t.costBasis && !t.price) warn(ctx, t, 'warn', 'Transfer-in without cost basis: basis set to $0.');
      break;
    }
    default:
      throw new Error(`Unsupported action ${(t as Txn).action}`);
  }
}

function bondAccrued(ctx: Ctx, t: Txn, i: Instrument, sign: 1 | -1) {
  if (!t.accruedInterest) return;
  ctx.income.push({
    id: nextId(ctx, t.id),
    accountId: t.accountId,
    date: t.date,
    symbol: t.symbol,
    kind: sign < 0 ? 'accrued-interest-paid' : 'interest',
    amount: sign * t.accruedInterest,
    qualified: false,
    fedExempt: fedExemptInterest(i),
    caExempt: caExemptInterest(i),
    taxable: isTaxable(ctx, t.accountId),
  });
  addCash(ctx, t.accountId, sign * t.accruedInterest);
}

function positionQty(ctx: Ctx, accountId: string, symbol: string, side: 'long' | 'short'): number {
  return lotsFor(ctx, accountId, symbol).filter((l) => l.side === side).reduce((s, l) => s + l.qty, 0);
}

function expectPosition(ctx: Ctx, t: Txn, side: 'long' | 'short') {
  const q = positionQty(ctx, t.accountId, t.symbol, side);
  if (q + EPS < t.quantity) {
    warn(ctx, t, 'warn', `${t.action} of ${t.quantity} but only ${round(q)} ${side} open — the excess opens a ${side === 'long' ? 'short' : 'long'} position. Check for a missing opening trade.`);
  }
}

function expectNoOpposite(ctx: Ctx, t: Txn, opposite: 'long' | 'short') {
  const q = positionQty(ctx, t.accountId, t.symbol, opposite);
  if (q > EPS) warn(ctx, t, 'info', `${t.action} while ${round(q)} ${opposite} open in the same account — treated as closing the ${opposite} position first (brokers net positions).`);
}

function newLot(ctx: Ctx, t: Txn, symbol: string, side: 'long' | 'short', qty: number, basis: number, openDate: ISODate): Lot {
  const i = inst(ctx, symbol);
  return {
    id: nextId(ctx, `${t.id}${symbol === t.symbol ? '' : '>' + symbol}`),
    accountId: t.accountId,
    symbol,
    side,
    openTxnId: t.id,
    openDate,
    hpStart: openDate,
    qty,
    basis,
    washAdj: 0,
    washAdjOffBroker: 0,
    isReplacement: false,
    washCapacityUsed: 0,
    is1256: !!i.is1256,
    notes: [],
  };
}

/**
 * Core trade. `total` is the full cash amount: for a buy, the total cost (incl. fees and any embedded
 * option premium); for a sell, the net amount realized. A buy first closes short lots, a sell first closes
 * long lots; any remainder opens a new lot.
 */
function trade(
  ctx: Ctx, t: Txn, accountId: string, symbol: string, side: 'buy' | 'sell', qty: number, total: number,
  closeType: CloseType, note?: string,
) {
  if (qty <= EPS) return;
  const lots = lotsFor(ctx, accountId, symbol);
  const closingSide = side === 'buy' ? 'short' : 'long';
  const available = lots.filter((l) => l.side === closingSide).reduce((s, l) => s + l.qty, 0);
  const closeQty = Math.min(qty, available);
  const unit = total / qty;
  if (closeQty > EPS) {
    closeLots(ctx, t, accountId, symbol, closingSide, closeQty, unit * closeQty, closeType === 'sale' && side === 'buy' ? 'cover' : closeType, note);
  }
  const openQty = qty - closeQty;
  if (openQty > EPS) {
    const openSide = side === 'buy' ? 'long' : 'short';
    if (openSide === 'short' && inst(ctx, symbol).assetClass !== 'option' && closeType === 'sale' && t.action === 'SELL') {
      warn(ctx, t, 'warn', `SELL exceeds shares held — opening a short position of ${round(openQty)}. Use SHORT to make this explicit.`);
    }
    openLots(ctx, t, accountId, symbol, openSide, openQty, unit * openQty, note);
  }
}

function openLots(ctx: Ctx, t: Txn, accountId: string, symbol: string, side: 'long' | 'short', qty: number, basis: number, note?: string) {
  const lots = lotsFor(ctx, accountId, symbol);
  const i = inst(ctx, symbol);
  const se = shareEquivalent(i);
  const key = `${t.id}|${symbol}`;
  const res = ctx.reservations.get(key) ?? [];
  ctx.reservations.delete(key);
  let remaining = qty;
  let remainingBasis = basis;
  const created: Lot[] = [];
  for (const r of res) {
    if (r.cross) continue; // applied to the whole lot below
    const unitsWanted = r.shares / se;
    const q = Math.min(remaining, unitsWanted);
    if (q > EPS) {
      const b = remaining - q <= EPS ? remainingBasis : (remainingBasis * q) / remaining;
      remaining -= q;
      remainingBasis -= b;
      const lot = newLot(ctx, t, symbol, side, q, b, t.date);
      const dis = r.perShare * q * se;
      applyWashToLot(lot, r, dis, t.date);
      created.push(lot);
      if (q * se + EPS < r.shares) releaseReservation(ctx, r, r.shares - q * se, 'replacement acquisition was smaller than expected');
    } else {
      releaseReservation(ctx, r, r.shares, 'replacement acquisition did not open a position');
    }
  }
  if (remaining > EPS) created.push(newLot(ctx, t, symbol, side, remaining, remainingBasis, t.date));
  const cross = res.filter((r) => r.cross);
  for (const r of cross) {
    const target = created[created.length - 1];
    const dis = r.perShare * r.shares;
    if (!r.permanent) {
      target.basis += dis;
      target.washAdj += dis;
      target.washAdjOffBroker += dis;
    }
    target.washCapacityUsed += r.shares;
    target.notes.push(`Wash sale: ${r.permanent ? 'permanently disallowed (IRA)' : `$${dis.toFixed(2)} disallowed loss added to basis`} from ${r.realized.symbol} sold ${r.realized.dateSold}`);
  }
  for (const l of created) {
    if (note) l.notes.push(note);
    lots.push(l);
  }
}

function applyWashToLot(lot: Lot, r: Reservation, dis: number, acqDate: ISODate) {
  lot.isReplacement = true;
  if (r.permanent) {
    lot.notes.push(`Wash sale replacement (IRA): $${dis.toFixed(2)} loss on ${r.realized.symbol} permanently disallowed`);
    return;
  }
  if (lot.side === 'long') lot.basis += dis;
  else lot.basis -= dis; // short lot: basis = proceeds; disallowed loss reduces net proceeds
  lot.washAdj += dis;
  if (!r.event.brokerReportable) lot.washAdjOffBroker += dis;
  if (lot.side === 'long' && r.tackDays > 0) lot.hpStart = addDays(acqDate, -r.tackDays);
  lot.notes.push(`Wash sale: $${dis.toFixed(2)} disallowed loss from ${r.realized.symbol} sold ${r.realized.dateSold} added to basis${lot.side === 'long' && r.tackDays > 0 ? `; holding period tacked ${r.tackDays} days` : ''}`);
}

function selectLots(ctx: Ctx, t: Txn, lots: Lot[], side: 'long' | 'short', method: LotMethod): Lot[] {
  const c = lots.filter((l) => l.side === side && l.qty > EPS);
  const unit = (l: Lot) => l.basis / l.qty;
  const byDate = (a: Lot, b: Lot) => (a.openDate < b.openDate ? -1 : a.openDate > b.openDate ? 1 : 0);
  switch (method) {
    case 'LIFO':
      return c.slice().reverse().sort((a, b) => -byDate(a, b));
    case 'HIFO':
      // long: highest cost first; short: lowest proceeds first (minimizes gain in both cases)
      return c.slice().sort((a, b) => (side === 'long' ? unit(b) - unit(a) : unit(a) - unit(b)) || byDate(a, b));
    case 'LOFO':
      return c.slice().sort((a, b) => (side === 'long' ? unit(a) - unit(b) : unit(b) - unit(a)) || byDate(a, b));
    case 'SPECIFIC': {
      const picked: Lot[] = [];
      for (const s of t.lots ?? []) {
        const l = c.find((x) => x.id === s.lotId);
        if (l) picked.push(l);
        else warn(ctx, t, 'warn', `Specific lot ${s.lotId} not found or already closed; falling back to FIFO.`);
      }
      return [...picked, ...c.filter((l) => !picked.includes(l)).sort(byDate)];
    }
    default:
      return c.slice().sort(byDate);
  }
}

function lotMethodFor(ctx: Ctx, t: Txn, accountId: string, symbol: string): LotMethod {
  if (t.lots?.length && accountId === t.accountId && symbol === t.symbol) return 'SPECIFIC';
  return ctx.accounts.get(accountId)?.lotMethod ?? ctx.settings.lotMethod;
}

/** Remove qty from lots; returns removed pieces (no realized rows). */
function takeLots(ctx: Ctx, t: Txn, accountId: string, symbol: string, side: 'long' | 'short', qty: number) {
  const lots = lotsFor(ctx, accountId, symbol);
  const order = selectLots(ctx, t, lots, side, lotMethodFor(ctx, t, accountId, symbol));
  const specific = new Map((t.lots ?? []).map((s) => [s.lotId, s.quantity]));
  const pieces: { lot: Lot; qty: number; basis: number; washAdj: number; off: number }[] = [];
  let need = qty;
  for (const lot of order) {
    if (need <= EPS) break;
    const cap = specific.has(lot.id) ? Math.min(specific.get(lot.id)!, lot.qty) : lot.qty;
    const q = Math.min(need, cap);
    if (q <= EPS) continue;
    const full = Math.abs(q - lot.qty) <= EPS;
    const b = full ? lot.basis : (lot.basis * q) / lot.qty;
    const w = full ? lot.washAdj : (lot.washAdj * q) / lot.qty;
    const off = full ? lot.washAdjOffBroker : (lot.washAdjOffBroker * q) / lot.qty;
    const piece = { lot: { ...lot, notes: [...lot.notes] }, qty: full ? lot.qty : q, basis: b, washAdj: w, off };
    lot.qty = full ? 0 : lot.qty - q;
    lot.basis -= b;
    lot.washAdj -= w;
    lot.washAdjOffBroker -= off;
    if (lot.washCapacityUsed > 0) lot.washCapacityUsed = Math.max(0, lot.washCapacityUsed - q * shareEquivalent(inst(ctx, symbol)));
    pieces.push(piece);
    need -= q;
  }
  const idx = lots.filter((l) => l.qty <= EPS);
  for (const l of idx) lots.splice(lots.indexOf(l), 1);
  return { pieces, shortfall: need > EPS ? need : 0 };
}

function closeLots(
  ctx: Ctx, t: Txn, accountId: string, symbol: string, side: 'long' | 'short', qty: number, amount: number,
  closeType: CloseType, note?: string,
): Realized[] {
  const i = inst(ctx, symbol);
  const acct = ctx.accounts.get(accountId)!;
  const { pieces } = takeLots(ctx, t, accountId, symbol, side, qty);
  const out: Realized[] = [];
  for (const p of pieces) {
    const share = amount * (p.qty / qty);
    const proceeds = side === 'long' ? share : p.basis;
    const cost = side === 'long' ? p.basis : share;
    let term: Term;
    if (p.lot.is1256) term = '1256';
    else if (side === 'short') term = 'ST';
    else term = isLongTerm(p.lot.hpStart, t.date) ? 'LT' : 'ST';
    const notes = [...p.lot.notes];
    if (note) notes.push(note);
    if (side === 'long' && p.lot.hpStart !== p.lot.openDate) notes.push(`Acquired ${p.lot.openDate}; holding period adjusted by wash sale`);
    if (side === 'short' && i.assetClass !== 'option') notes.push('Short sale: gain/loss treated as short-term (check IRC §1233 if you held substantially identical stock).');
    const r: Realized = {
      id: nextId(ctx, `${t.id}#r`),
      accountId,
      accountType: acct.type,
      symbol,
      underlying: underlyingOf(i),
      assetClass: i.assetClass,
      description: describeQty(i, p.qty),
      side,
      qty: p.qty,
      openDate: p.lot.openDate,
      dateAcquired: side === 'long' ? p.lot.hpStart : t.date,
      dateSold: t.date,
      proceeds,
      costBasis: cost,
      washDisallowed: 0,
      washNotOnBroker1099: 0,
      basisAdjOffBroker: p.off,
      washPermanent: false,
      gain: proceeds - cost,
      ordinaryIncome: 0,
      term,
      closeType,
      is1256: p.lot.is1256,
      basisReported: acct.basisReported,
      taxable: acct.type === 'taxable',
      txnId: t.id,
      lotId: p.lot.id,
      notes,
    };
    if (i.assetClass === 'bond' && side === 'long') treasuryBillOrdinary(ctx, t, i, r);
    ctx.realized.push(r);
    out.push(r);
    if (r.gain < -0.005 && r.taxable) washSaleCheck(ctx, t, r, p.lot);
  }
  return out;
}

/** Short-term government obligations (T-bills): gain is ordinary to the extent of ratably accrued discount (IRC §1271(a)(4)). */
function treasuryBillOrdinary(ctx: Ctx, t: Txn, i: Instrument, r: Realized) {
  if (i.bondKind !== 'treasury' || (i.couponRate ?? 0) !== 0 || !i.maturity) return;
  const termDays = daysBetween(r.openDate, i.maturity);
  if (termDays <= 0 || termDays > 366) {
    if (termDays > 366) warn(ctx, t, 'info', `${i.symbol}: zero-coupon Treasury longer than 1 year — annual OID accrual is not modeled.`);
    return;
  }
  const par = r.qty; // face dollars
  const discount = par - r.costBasis;
  if (discount <= 0 || r.gain <= 0) return;
  const held = Math.max(0, daysBetween(r.openDate, r.dateSold));
  const accrued = (discount * Math.min(held, termDays)) / termDays;
  const ord = Math.min(r.gain, accrued);
  if (ord <= 0.005) return;
  r.ordinaryIncome = ord;
  r.costBasis += ord; // basis increased by discount included in income
  r.gain = r.proceeds - r.costBasis;
  r.notes.push(`$${ord.toFixed(2)} of gain is T-bill acquisition discount reported as interest (CA-exempt), basis increased accordingly.`);
  ctx.income.push({
    id: nextId(ctx, t.id), accountId: r.accountId, date: r.dateSold, symbol: r.symbol, kind: 'oid', amount: ord,
    qualified: false, fedExempt: false, caExempt: caExemptInterest(i), taxable: r.taxable,
  });
}

// --- Wash sales ---------------------------------------------------------------------------------

interface Candidate {
  date: ISODate;
  order: number; // tie-breaker: lots first by date, then txn index
  shares: number; // capacity in share-equivalents
  accountId: string;
  symbol: string;
  cross: boolean;
  permanent: boolean;
  lot?: Lot; // look-back
  txnKey?: string; // look-ahead reservation key
}

function washSaleCheck(ctx: Ctx, t: Txn, r: Realized, soldLot: Lot) {
  const s = ctx.settings;
  if (s.washSaleMode === 'off') return;
  if (r.is1256 && !s.washSale1256) return;
  const soldInst = inst(ctx, r.symbol);
  const se = shareEquivalent(soldInst);
  const soldShares = r.qty * se;
  const loss = -r.gain;
  const perShare = loss / soldShares;
  const D = r.dateSold;
  const lo = addDays(D, -30);
  const hi = addDays(D, 30);
  const broker = s.washSaleMode === 'broker';
  const allowCross = !broker && s.washSaleOptionsAsReplacement && soldInst.assetClass !== 'option' && r.side === 'long';
  const underlying = underlyingOf(soldInst);
  const inScopeAcct = (a: string) => (broker ? a === r.accountId : true);
  const permanentAcct = (a: string) => (ctx.accounts.get(a)?.type ?? 'taxable') !== 'taxable';

  const cands: Candidate[] = [];
  // Look-back: lots still open, acquired within the window.
  for (const lots of ctx.lots.values()) {
    for (const lot of lots) {
      if (lot.qty <= EPS || !inScopeAcct(lot.accountId)) continue;
      if (lot.openDate < lo || lot.openDate > D) continue;
      if (lot.openTxnId === soldLot.openTxnId && lot.symbol === soldLot.symbol) continue; // same purchase is not its own replacement
      if (lot.symbol === r.symbol && lot.side === r.side) {
        if (lot.isReplacement) continue;
        cands.push({ date: lot.openDate, order: -1, shares: lot.qty * se, accountId: lot.accountId, symbol: lot.symbol, cross: false, permanent: permanentAcct(lot.accountId), lot });
      } else if (allowCross && lot.side === 'long') {
        const li = inst(ctx, lot.symbol);
        if (li.assetClass === 'option' && li.right === 'C' && underlyingOf(li) === underlying) {
          const cap = lot.qty * shareEquivalent(li) - lot.washCapacityUsed;
          if (cap > EPS) cands.push({ date: lot.openDate, order: -1, shares: cap, accountId: lot.accountId, symbol: lot.symbol, cross: true, permanent: permanentAcct(lot.accountId), lot });
        }
      }
    }
  }
  // Look-ahead: later transactions within 30 days that acquire replacement shares.
  for (let j = ctx.index + 1; j < ctx.sorted.length; j++) {
    const u = ctx.sorted[j];
    if (u.date > hi) break;
    if (!inScopeAcct(u.accountId)) continue;
    for (const acq of acquisitions(ctx, u, r.side)) {
      let cross = false;
      if (acq.symbol === r.symbol) cross = false;
      else if (allowCross && acq.isCall && acq.underlying === underlying) cross = true;
      else continue;
      const key = `${u.id}|${acq.symbol}`;
      const cap = acq.shares - (ctx.reservedShares.get(key) ?? 0);
      if (cap > EPS) cands.push({ date: u.date, order: j, shares: cap, accountId: u.accountId, symbol: acq.symbol, cross, permanent: permanentAcct(u.accountId), txnKey: key });
    }
  }
  cands.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.order - b.order));

  let need = soldShares;
  const tackDays = Math.max(0, daysBetween(soldLot.hpStart, D));
  for (const c of cands) {
    if (need <= EPS) break;
    const m = Math.min(need, c.shares);
    const dis = perShare * m;
    need -= m;
    const event: WashEvent = {
      lossRealizedId: r.id,
      symbol: r.symbol,
      date: D,
      replacementSymbol: c.symbol,
      replacementDate: c.date,
      replacementAccountId: c.accountId,
      sharesMatched: m,
      disallowed: dis,
      permanent: c.permanent,
      brokerReportable: !c.cross && c.accountId === r.accountId && !c.permanent,
    };
    ctx.washEvents.push(event);
    r.washDisallowed += dis;
    if (!event.brokerReportable) r.washNotOnBroker1099 += dis;
    if (c.permanent) r.washPermanent = true;
    r.gain = r.proceeds - r.costBasis + r.washDisallowed;
    const res: Reservation = { shares: m, perShare, tackDays, permanent: c.permanent, cross: c.cross, realized: r, event };
    if (c.lot) {
      applyLookBack(ctx, c.lot, res, m);
    } else if (c.txnKey) {
      const list = ctx.reservations.get(c.txnKey) ?? [];
      list.push(res);
      ctx.reservations.set(c.txnKey, list);
      ctx.reservedShares.set(c.txnKey, (ctx.reservedShares.get(c.txnKey) ?? 0) + m);
    }
  }
  if (r.washDisallowed > 0) {
    r.notes.push(`Wash sale: $${r.washDisallowed.toFixed(2)} of the $${loss.toFixed(2)} loss disallowed (Form 8949 code W)${r.washPermanent ? ' — includes IRA replacement: permanently disallowed' : ''}.`);
  }
}

function applyLookBack(ctx: Ctx, lot: Lot, r: Reservation, shares: number) {
  const li = inst(ctx, lot.symbol);
  const se = shareEquivalent(li);
  const dis = r.perShare * shares;
  if (r.cross) {
    if (!r.permanent) {
      lot.basis += dis;
      lot.washAdj += dis;
      lot.washAdjOffBroker += dis;
    }
    lot.washCapacityUsed += shares;
    lot.notes.push(`Wash sale: ${r.permanent ? 'permanently disallowed (IRA)' : `$${dis.toFixed(2)} disallowed loss added to basis`} from ${r.realized.symbol} sold ${r.realized.dateSold}`);
    return;
  }
  const units = shares / se;
  const lots = lotsFor(ctx, lot.accountId, lot.symbol);
  let target = lot;
  if (units + EPS < lot.qty) {
    // split: carve out the replacement units into their own lot
    const b = (lot.basis * units) / lot.qty;
    const w = (lot.washAdj * units) / lot.qty;
    const off = (lot.washAdjOffBroker * units) / lot.qty;
    target = { ...lot, id: `${lot.id}.w${lots.length}`, qty: units, basis: b, washAdj: w, washAdjOffBroker: off, notes: [...lot.notes] };
    lot.qty -= units;
    lot.basis -= b;
    lot.washAdj -= w;
    lot.washAdjOffBroker -= off;
    lots.splice(lots.indexOf(lot), 0, target);
  }
  applyWashToLot(target, r, dis, target.openDate);
}

function releaseReservation(ctx: Ctx, r: Reservation, shares: number, why: string) {
  const amt = r.perShare * shares;
  r.realized.washDisallowed = Math.max(0, r.realized.washDisallowed - amt);
  if (!r.event.brokerReportable) r.realized.washNotOnBroker1099 = Math.max(0, r.realized.washNotOnBroker1099 - amt);
  r.realized.gain = r.realized.proceeds - r.realized.costBasis + r.realized.washDisallowed;
  r.event.sharesMatched -= shares;
  r.event.disallowed -= amt;
  ctx.warnings.push({ level: 'warn', symbol: r.realized.symbol, date: r.realized.dateSold, message: `Wash-sale match of ${round(shares)} shares released (${why}).` });
}

/** What replacement positions does a transaction acquire? (share-equivalents) */
function acquisitions(ctx: Ctx, u: Txn, side: 'long' | 'short'): { symbol: string; shares: number; isCall: boolean; underlying: string }[] {
  const ui = inst(ctx, u.symbol);
  const se = shareEquivalent(ui);
  const out: { symbol: string; shares: number; isCall: boolean; underlying: string }[] = [];
  const isCall = ui.assetClass === 'option' && ui.right === 'C';
  if (side === 'long') {
    if (['BUY', 'BTO'].includes(u.action)) out.push({ symbol: u.symbol, shares: u.quantity * se, isCall, underlying: underlyingOf(ui) });
    if (ui.assetClass === 'option' && !ui.cashSettled) {
      const und = underlyingOf(ui);
      const sh = u.quantity * multiplierOf(ui);
      if (u.action === 'EXERCISE' && ui.right === 'C') out.push({ symbol: und, shares: sh, isCall: false, underlying: und });
      if (u.action === 'ASSIGN' && ui.right === 'P') out.push({ symbol: und, shares: sh, isCall: false, underlying: und });
    }
  } else {
    if (['SELL', 'STO', 'SHORT'].includes(u.action)) out.push({ symbol: u.symbol, shares: u.quantity * se, isCall, underlying: underlyingOf(ui) });
  }
  return out;
}

// --- Option lifecycle ---------------------------------------------------------------------------

function expire(ctx: Ctx, t: Txn) {
  const i = inst(ctx, t.symbol);
  if (i.assetClass !== 'option') throw new Error('EXPIRE applies to option symbols only');
  if (i.expiration && t.date !== i.expiration) warn(ctx, t, 'info', `Expiration recorded on ${t.date}; contract expiration is ${i.expiration}.`);
  const longQ = positionQty(ctx, t.accountId, t.symbol, 'long');
  const shortQ = positionQty(ctx, t.accountId, t.symbol, 'short');
  const qty = t.quantity || longQ + shortQ;
  if (longQ + shortQ <= EPS) throw new Error('no open position to expire');
  const fees = t.fees ?? 0;
  if (longQ > EPS) {
    const q = Math.min(qty, longQ);
    closeLots(ctx, t, t.accountId, t.symbol, 'long', q, -fees * (q / qty), 'expire', 'Expired worthless');
  }
  if (shortQ > EPS) {
    const q = Math.min(Math.max(0, qty - longQ), shortQ) || Math.min(qty, shortQ);
    closeLots(ctx, t, t.accountId, t.symbol, 'short', q, fees * (q / qty), 'expire', 'Written option expired');
  }
  addCash(ctx, t.accountId, -fees);
}

function exerciseOrAssign(ctx: Ctx, t: Txn, side: 'long' | 'short') {
  const i = inst(ctx, t.symbol);
  if (i.assetClass !== 'option') throw new Error(`${t.action} applies to option symbols only`);
  const fees = t.fees ?? 0;
  const mult = multiplierOf(i);
  const K = i.strike ?? 0;
  const have = positionQty(ctx, t.accountId, t.symbol, side);
  if (have + EPS < t.quantity) warn(ctx, t, 'error', `${t.action} of ${t.quantity} contracts but only ${round(have)} ${side} open.`);
  const qty = Math.min(t.quantity, have);
  if (qty <= EPS) throw new Error(`no ${side} position to ${t.action.toLowerCase()}`);
  const kind: CloseType = side === 'long' ? 'exercise' : 'assign';

  if (i.cashSettled) {
    let intrinsic: number;
    if (t.settlementPrice !== undefined) {
      intrinsic = Math.max(0, i.right === 'C' ? t.settlementPrice - K : K - t.settlementPrice);
    } else {
      intrinsic = t.price ?? 0;
      if (!t.price) warn(ctx, t, 'warn', 'Cash-settled option: enter settlementPrice (index level) or price (intrinsic value per share).');
    }
    const cashAmt = intrinsic * mult * qty;
    if (side === 'long') {
      closeLots(ctx, t, t.accountId, t.symbol, 'long', qty, cashAmt - fees, 'cash-settle', `Cash-settled exercise at intrinsic $${intrinsic.toFixed(2)}`);
      addCash(ctx, t.accountId, cashAmt - fees);
    } else {
      closeLots(ctx, t, t.accountId, t.symbol, 'short', qty, cashAmt + fees, 'cash-settle', `Cash-settled assignment at intrinsic $${intrinsic.toFixed(2)}`);
      addCash(ctx, t.accountId, -(cashAmt + fees));
    }
    return;
  }

  // Physical delivery: the option position disappears without its own gain/loss; its premium moves into the stock leg.
  const { pieces } = takeLots(ctx, t, t.accountId, t.symbol, side, qty);
  const premium = pieces.reduce((s, p) => s + p.basis, 0); // long: premium paid (cost); short: premium received (net proceeds)
  const shares = qty * mult;
  const und = underlyingOf(i);
  const strikeCash = K * shares;
  const desc = `${t.action === 'EXERCISE' ? 'Exercise' : 'Assignment'} of ${round(qty)} ${describeInstrument(i)}`;
  if (side === 'long' && i.right === 'C') {
    // Buy shares at strike; premium paid added to basis.
    const total = strikeCash + premium + fees;
    trade(ctx, t, t.accountId, und, 'buy', shares, total, 'exercise', `${desc}: premium $${premium.toFixed(2)} added to basis`);
    ctx.derived.push({ fromTxnId: t.id, date: t.date, accountId: t.accountId, symbol: und, side: 'buy', quantity: shares, price: K, description: desc });
    addCash(ctx, t.accountId, -(strikeCash + fees));
  } else if (side === 'long' && i.right === 'P') {
    // Sell shares at strike; premium paid reduces amount realized.
    const total = strikeCash - premium - fees;
    trade(ctx, t, t.accountId, und, 'sell', shares, total, 'exercise', `${desc}: premium $${premium.toFixed(2)} reduced amount realized`);
    ctx.derived.push({ fromTxnId: t.id, date: t.date, accountId: t.accountId, symbol: und, side: 'sell', quantity: shares, price: K, description: desc });
    addCash(ctx, t.accountId, strikeCash - fees);
  } else if (side === 'short' && i.right === 'C') {
    // Deliver shares at strike; premium received increases amount realized.
    const total = strikeCash + premium - fees;
    trade(ctx, t, t.accountId, und, 'sell', shares, total, 'assign', `${desc}: premium $${premium.toFixed(2)} added to amount realized`);
    ctx.derived.push({ fromTxnId: t.id, date: t.date, accountId: t.accountId, symbol: und, side: 'sell', quantity: shares, price: K, description: desc });
    addCash(ctx, t.accountId, strikeCash - fees);
  } else {
    // Short put assigned: buy shares at strike; premium received reduces basis.
    const total = strikeCash - premium + fees;
    trade(ctx, t, t.accountId, und, 'buy', shares, total, 'assign', `${desc}: premium $${premium.toFixed(2)} reduced basis`);
    ctx.derived.push({ fromTxnId: t.id, date: t.date, accountId: t.accountId, symbol: und, side: 'buy', quantity: shares, price: K, description: desc });
    addCash(ctx, t.accountId, -(strikeCash + fees));
  }
  if (pieces.some((p) => p.washAdj !== 0)) warn(ctx, t, 'info', 'Option lots carried wash-sale adjustments; they flow into the stock leg.');
}

// --- Bonds ------------------------------------------------------------------------------------

function mature(ctx: Ctx, t: Txn) {
  const i = inst(ctx, t.symbol);
  const have = positionQty(ctx, t.accountId, t.symbol, 'long');
  const qty = t.quantity || have;
  if (have <= EPS) throw new Error('no bond position to mature');
  const { pieces } = takeLots(ctx, t, t.accountId, t.symbol, 'long', Math.min(qty, have));
  const acct = ctx.accounts.get(t.accountId)!;
  for (const p of pieces) {
    const par = p.qty * multiplierOf(i) * 100; // face
    let cost = p.basis;
    let ordinary = 0;
    const notes = [...p.lot.notes];
    const discount = par - cost;
    const isBill = i.bondKind === 'treasury' && (i.couponRate ?? 0) === 0 && daysBetween(p.lot.openDate, i.maturity ?? t.date) <= 366;
    if (discount > 0.005) {
      const years = Math.floor(daysBetween(p.lot.openDate, i.maturity ?? t.date) / 365.25);
      const deMinimis = 0.0025 * par * years;
      if (isBill) {
        ordinary = discount;
        notes.push('T-bill acquisition discount reported as interest.');
      } else if (i.bondKind === 'municipal' && discount >= deMinimis) {
        ordinary = discount;
        notes.push('Market discount on municipal bond is taxable ordinary income (not tax-exempt interest).');
      } else if (discount >= deMinimis) {
        ordinary = discount;
        notes.push('Market discount taxed as ordinary interest at maturity (IRC §1276).');
      } else {
        notes.push('De minimis market discount (< 1/4% × full years to maturity) treated as capital gain.');
      }
    } else if (discount < -0.005) {
      if (i.bondKind === 'municipal') {
        cost = par; // tax-exempt bond premium must be amortized; no deductible loss
        notes.push('Municipal bond premium is amortized (no deductible loss).');
      } else {
        notes.push('Bond premium not amortized: capital loss at maturity (taxable bonds may elect §171 amortization instead).');
      }
    }
    if (ordinary > 0) {
      cost += ordinary;
      ctx.income.push({
        id: nextId(ctx, t.id), accountId: t.accountId, date: t.date, symbol: t.symbol, kind: 'oid', amount: ordinary,
        qualified: false, fedExempt: false, caExempt: isBill ? caExemptInterest(i) : i.bondKind === 'treasury',
        taxable: acct.type === 'taxable',
      });
    }
    const r: Realized = {
      id: nextId(ctx, `${t.id}#r`), accountId: t.accountId, accountType: acct.type, symbol: t.symbol, underlying: t.symbol,
      assetClass: 'bond', description: describeQty(i, p.qty), side: 'long', qty: p.qty, openDate: p.lot.openDate,
      dateAcquired: p.lot.hpStart, dateSold: t.date, proceeds: par, costBasis: cost, washDisallowed: 0, washNotOnBroker1099: 0, basisAdjOffBroker: p.off,
      washPermanent: false, gain: par - cost, ordinaryIncome: ordinary, term: isLongTerm(p.lot.hpStart, t.date) ? 'LT' : 'ST',
      closeType: 'mature', is1256: false, basisReported: acct.basisReported, taxable: acct.type === 'taxable', txnId: t.id, lotId: p.lot.id, notes,
    };
    ctx.realized.push(r); // zero-gain rows kept: redemptions are reported on Form 1099-B
    addCash(ctx, t.accountId, par);
  }
  if (t.fees) addCash(ctx, t.accountId, -t.fees);
}

// --- Corporate actions ------------------------------------------------------------------------

function split(ctx: Ctx, t: Txn) {
  const ratio = t.splitRatio ?? 0;
  if (!(ratio > 0)) throw new Error('SPLIT needs splitRatio > 0');
  let touched = 0;
  for (const lots of ctx.lots.values()) {
    for (const l of lots) {
      if (l.symbol === t.symbol && (l.accountId === t.accountId || !t.accountId)) {
        l.qty *= ratio;
        touched++;
      }
    }
  }
  if (!touched) warn(ctx, t, 'info', `Split recorded for ${t.symbol} but no open lots in this account.`);
  const hasOptions = [...ctx.lots.values()].flat().some((l) => {
    const li = inst(ctx, l.symbol);
    return li.assetClass === 'option' && underlyingOf(li) === t.symbol && l.qty > EPS;
  });
  if (hasOptions) warn(ctx, t, 'warn', `Open options on ${t.symbol}: OCC adjusts contract terms after splits — record the adjusted contracts manually.`);
}

function returnOfCapital(ctx: Ctx, t: Txn) {
  const amount = t.amount ?? 0;
  const lots = lotsFor(ctx, t.accountId, t.symbol).filter((l) => l.side === 'long');
  const totalQty = lots.reduce((s, l) => s + l.qty, 0);
  addCash(ctx, t.accountId, amount);
  if (totalQty <= EPS) {
    warn(ctx, t, 'warn', 'Return of capital with no open lots — not applied.');
    return;
  }
  let excess = 0;
  for (const l of lots) {
    const share = (amount * l.qty) / totalQty;
    const reduce = Math.min(share, l.basis);
    l.basis -= reduce;
    excess += share - reduce;
    l.notes.push(`Basis reduced $${reduce.toFixed(2)} by return of capital on ${t.date}`);
  }
  ctx.income.push({
    id: nextId(ctx, t.id), accountId: t.accountId, date: t.date, symbol: t.symbol, kind: 'roc', amount,
    qualified: false, fedExempt: true, caExempt: true, taxable: isTaxable(ctx, t.accountId),
  });
  if (excess > 0.005) warn(ctx, t, 'warn', `Return of capital exceeds basis by $${excess.toFixed(2)}; the excess is a capital gain — record it manually.`);
}

// --- Section 1256 year-end marks ----------------------------------------------------------------

function markToMarket(ctx: Ctx, year: number, projected?: Record<string, number>, isProjection = false) {
  const date = `${year}-12-31`;
  const marks = projected ?? ctx.settings.marks[String(year)] ?? {};
  for (const lots of ctx.lots.values()) {
    for (const lot of lots) {
      if (!lot.is1256 || lot.qty <= EPS) continue;
      if (lot.openDate > date) continue;
      const acct = ctx.accounts.get(lot.accountId)!;
      if (acct.type !== 'taxable') continue;
      const i = inst(ctx, lot.symbol);
      if (i.expiration && i.expiration <= date && !isProjection) continue; // should have been closed by an EXPIRE txn
      const mark = marks[lot.symbol];
      if (mark === undefined) {
        ctx.warnings.push({
          level: 'error', symbol: lot.symbol, date,
          message: `Section 1256 contract ${lot.symbol} open at ${year} year-end: enter its fair market value (Settings → Year-end marks) for Form 6781.`,
        });
        continue;
      }
      const value = mark * multiplierOf(i) * lot.qty;
      const proceeds = lot.side === 'long' ? value : lot.basis;
      const cost = lot.side === 'long' ? lot.basis : value;
      ctx.realized.push({
        id: `${lot.id}#mtm${year}`, accountId: lot.accountId, accountType: acct.type, symbol: lot.symbol, underlying: underlyingOf(i),
        assetClass: i.assetClass, description: describeQty(i, lot.qty) + (isProjection ? ' (projected year-end mark)' : ' (year-end mark)'),
        side: lot.side, qty: lot.qty, openDate: lot.openDate, dateAcquired: lot.openDate, dateSold: date, proceeds, costBasis: cost,
        washDisallowed: 0, washNotOnBroker1099: 0, basisAdjOffBroker: 0, washPermanent: false, gain: proceeds - cost, ordinaryIncome: 0, term: '1256',
        closeType: 'mtm', is1256: true, basisReported: acct.basisReported, taxable: true, txnId: '', lotId: lot.id,
        notes: [`Marked to market at $${mark} on ${date} (IRC §1256)${isProjection ? ' — projection' : ''}`],
      });
      if (!isProjection) {
        lot.basis = value;
        lot.notes.push(`Basis reset to year-end ${year} mark $${mark}`);
      }
    }
  }
}

function round(n: number): number {
  return Math.round(n * 1e6) / 1e6;
}

// --- Convenience queries ----------------------------------------------------------------------

export function realizedForYear(realized: Realized[], year: number): Realized[] {
  return realized.filter((r) => yearOf(r.dateSold) === year);
}

export function daysUntil(d: ISODate, from: ISODate): number {
  return toDays(d) - toDays(from);
}

export { fromDays };
