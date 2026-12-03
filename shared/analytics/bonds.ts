// Fixed-income math: cash flows, yield to maturity, duration, convexity, accrued interest (30/360 and actual/actual).
import type { ISODate } from '../types';
import { daysBetween, toDays, fromDays } from '../dates';

export interface BondSpec {
  face: number; // total face amount
  couponRate: number; // annual percent, e.g. 4.25
  freq: number; // coupons per year (2 = semiannual); 0 = zero coupon
  maturity: ISODate;
}

export interface CashFlow { date: ISODate; amount: number; kind: 'coupon' | 'principal' }

function addMonths(d: ISODate, m: number): ISODate {
  const [y, mo, dd] = d.split('-').map(Number);
  const total = y * 12 + (mo - 1) + m;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  const last = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
  return `${ny}-${String(nm).padStart(2, '0')}-${String(Math.min(dd, last)).padStart(2, '0')}`;
}

/** Coupon dates counted back from maturity, strictly after `from`. */
export function cashFlows(b: BondSpec, from: ISODate): CashFlow[] {
  const out: CashFlow[] = [];
  if (b.maturity <= from) return out;
  if (!b.freq || !b.couponRate) return [{ date: b.maturity, amount: b.face, kind: 'principal' }];
  const step = 12 / b.freq;
  const cpn = (b.face * b.couponRate) / 100 / b.freq;
  const dates: ISODate[] = [];
  for (let k = 0; ; k++) {
    const d = addMonths(b.maturity, -step * k);
    if (d <= from) break;
    dates.unshift(d);
    if (k > 1200) break;
  }
  for (const d of dates) out.push({ date: d, amount: cpn, kind: 'coupon' });
  out.push({ date: b.maturity, amount: b.face, kind: 'principal' });
  return out;
}

export function previousCoupon(b: BondSpec, settle: ISODate): ISODate {
  const step = 12 / (b.freq || 1);
  let d = b.maturity;
  for (let k = 1; d > settle && k < 2000; k++) d = addMonths(b.maturity, -step * k);
  return d;
}

/** Accrued interest (actual/actual, the Treasury convention). */
export function accruedInterest(b: BondSpec, settle: ISODate): number {
  if (!b.freq || !b.couponRate) return 0;
  const prev = previousCoupon(b, settle);
  const next = addMonths(prev, 12 / b.freq);
  const frac = daysBetween(prev, settle) / Math.max(1, daysBetween(prev, next));
  return ((b.face * b.couponRate) / 100 / b.freq) * frac;
}

/** Full (dirty) price for a given annual yield (compounded at the coupon frequency). */
export function priceFromYield(b: BondSpec, settle: ISODate, y: number): number {
  const f = b.freq || 2;
  const flows = cashFlows(b, settle);
  let pv = 0;
  for (const cf of flows) {
    const t = daysBetween(settle, cf.date) / 365.25;
    pv += cf.amount / Math.pow(1 + y / f, t * f);
  }
  return pv;
}

/** Yield to maturity from a clean price quoted as % of par. */
export function yieldToMaturity(b: BondSpec, settle: ISODate, cleanPricePct: number): number {
  const target = (cleanPricePct / 100) * b.face + accruedInterest(b, settle);
  let lo = -0.5;
  let hi = 2;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    if (priceFromYield(b, settle, mid) > target) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

export function durationConvexity(b: BondSpec, settle: ISODate, y: number) {
  const f = b.freq || 2;
  const flows = cashFlows(b, settle);
  const P = priceFromYield(b, settle, y);
  let mac = 0;
  let conv = 0;
  for (const cf of flows) {
    const t = daysBetween(settle, cf.date) / 365.25;
    const df = Math.pow(1 + y / f, -t * f);
    mac += t * cf.amount * df;
    conv += cf.amount * df * t * (t + 1 / f);
  }
  mac /= P;
  const modified = mac / (1 + y / f);
  const convexity = conv / (P * Math.pow(1 + y / f, 2));
  return { price: P, macaulay: mac, modified, convexity, dv01: (modified * P) / 10000 };
}

/** Bank-discount yield → bond-equivalent yield for a T-bill. */
export function billYield(pricePct: number, settle: ISODate, maturity: ISODate) {
  const days = daysBetween(settle, maturity);
  const discount = ((100 - pricePct) / 100) * (360 / days);
  const bey = ((100 - pricePct) / pricePct) * (365 / days);
  return { days, discountYield: discount, bondEquivalentYield: bey };
}

export function upcomingCoupons(bonds: (BondSpec & { symbol: string })[], from: ISODate, toDate: ISODate) {
  const out: (CashFlow & { symbol: string })[] = [];
  for (const b of bonds) for (const cf of cashFlows(b, from)) if (cf.date <= toDate) out.push({ ...cf, symbol: b.symbol });
  return out.sort((a, c) => toDays(a.date) - toDays(c.date));
}

export { fromDays };
