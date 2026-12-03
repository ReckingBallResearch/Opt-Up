// Federal (Form 1040 + Schedule D + QDCG worksheet + Form 8960/8959) and California (Form 540) estimates.
import type { FilingStatus, IncomeEvent, Realized } from '../types';
import { yearOf } from '../dates';
import { caParams, fedParams, type CaParams, type FedParams } from './params';

export interface TaxProfile {
  year: number;
  filingStatus: FilingStatus;
  /** Number of filers age 65+ / blind (0-2). */
  age65: number;
  blind: number;
  dependents: number;
  /** W-2 box 1 wages (already excludes pre-tax 401(k)/HSA/health premiums). */
  wages: number;
  /** W-2 box 5 Medicare wages (defaults to wages). */
  medicareWages?: number;
  /** W-2 box 16 California wages (defaults to wages). */
  caWages?: number;
  fedWithholding: number;
  caWithholding: number;
  /** Other ordinary income (self-employment net, bonuses on 1099, unemployment, etc.). */
  otherIncome: number;
  /** Federal above-the-line adjustments (traditional IRA, student-loan interest, ...), excluding HSA. */
  adjustments: number;
  /** HSA deduction (Form 8889). California does not allow it. */
  hsaDeduction: number;
  caAdditions: number;
  caSubtractions: number;
  deductionMode: 'auto' | 'standard' | 'itemized';
  itemized: {
    /** State income tax paid in the year (defaults to CA withholding + CA estimated payments). */
    stateIncomeTax?: number;
    propertyTax: number;
    mortgageInterest: number;
    charity: number;
    medical: number; // deductible portion (after the 7.5% floor)
    other: number;
  };
  fedEstimatedPayments: number;
  caEstimatedPayments: number;
  fedCredits: number;
  caCredits: number;
  /** Capital loss carryovers INTO this year, as positive numbers. */
  carryover: { fedST: number; fedLT: number; caST: number; caLT: number };
  /** Hypothetical extra amounts for what-if analysis. */
  whatIf: { st: number; lt: number; s1256: number; ordinary: number };
  /** Prior-year total tax and AGI (for estimated-payment safe harbors). */
  priorYear?: { fedTax: number; caTax: number; agi: number };
}

export function defaultProfile(year: number, filingStatus: FilingStatus = 'single'): TaxProfile {
  return {
    year, filingStatus, age65: 0, blind: 0, dependents: 0, wages: 0, fedWithholding: 0, caWithholding: 0,
    otherIncome: 0, adjustments: 0, hsaDeduction: 0, caAdditions: 0, caSubtractions: 0, deductionMode: 'auto',
    itemized: { propertyTax: 0, mortgageInterest: 0, charity: 0, medical: 0, other: 0 },
    fedEstimatedPayments: 0, caEstimatedPayments: 0, fedCredits: 0, caCredits: 0,
    carryover: { fedST: 0, fedLT: 0, caST: 0, caLT: 0 },
    whatIf: { st: 0, lt: 0, s1256: 0, ordinary: 0 },
  };
}

export interface InvestmentSummary {
  /** Net short-term / long-term gain from Form 8949 rows (taxable accounts, after wash-sale adjustments). */
  st: number;
  lt: number;
  /** Net Section 1256 gain (Form 6781), before the 60/40 split. */
  s1256: number;
  ordinaryDividends: number;
  qualifiedDividends: number;
  /** Fed-taxable interest incl. T-bill discount / OID, net of accrued interest paid. */
  taxableInterest: number;
  taxExemptInterest: number;
  /** Fed-taxable interest/dividends exempt from CA (US Treasuries) -> CA subtraction. */
  caSubtract: number;
  /** Fed-exempt income taxable by CA (out-of-state munis) -> CA addition. */
  caAdd: number;
  investmentFees: number;
  /** Disallowed wash-sale losses this year. */
  washDisallowed: number;
}

export function summarizeInvestments(realized: Realized[], income: IncomeEvent[], year: number): InvestmentSummary {
  const s: InvestmentSummary = {
    st: 0, lt: 0, s1256: 0, ordinaryDividends: 0, qualifiedDividends: 0, taxableInterest: 0, taxExemptInterest: 0,
    caSubtract: 0, caAdd: 0, investmentFees: 0, washDisallowed: 0,
  };
  for (const r of realized) {
    if (!r.taxable || yearOf(r.dateSold) !== year) continue;
    if (r.term === '1256') s.s1256 += r.gain;
    else if (r.term === 'LT') s.lt += r.gain;
    else s.st += r.gain;
    s.washDisallowed += r.washDisallowed;
  }
  for (const e of income) {
    if (!e.taxable || yearOf(e.date) !== year) continue;
    if (e.kind === 'dividend') {
      if (e.fedExempt) {
        s.taxExemptInterest += e.amount; // exempt-interest dividends (1099-DIV box 12)
        if (!e.caExempt) s.caAdd += e.amount;
      } else {
        s.ordinaryDividends += e.amount;
        if (e.qualified) s.qualifiedDividends += e.amount;
        if (e.caExempt) s.caSubtract += e.amount;
      }
    } else if (e.kind === 'interest' || e.kind === 'oid' || e.kind === 'accrued-interest-paid') {
      if (e.fedExempt) {
        s.taxExemptInterest += e.amount;
        if (!e.caExempt) s.caAdd += e.amount;
      } else {
        s.taxableInterest += e.amount;
        if (e.caExempt) s.caSubtract += e.amount;
      }
    } else if (e.kind === 'fee') {
      s.investmentFees += -e.amount;
    }
  }
  return s;
}

// --- bracket math -----------------------------------------------------------------------------

/**
 * Rate-schedule tax: "base tax of the bracket + rate x excess over the bracket floor". Base amounts are
 * accumulated and rounded to cents per bracket, which is how the IRS and FTB print their schedules.
 */
export function bracketTax(income: number, thresholds: number[], rates: number[]): number {
  if (income <= 0) return 0;
  let base = 0;
  let lower = 0;
  for (let i = 0; i < rates.length; i++) {
    const upper = i < thresholds.length ? thresholds[i] : Infinity;
    if (income <= upper) return base + (income - lower) * rates[i];
    base = Math.round((base + (upper - lower) * rates[i]) * 100) / 100;
    lower = upper;
  }
  return base;
}

export function marginalRate(income: number, thresholds: number[], rates: number[]): number {
  let i = 0;
  while (i < thresholds.length && income > thresholds[i]) i++;
  return rates[i];
}

/**
 * Federal tax on ordinary taxable income. Below $100,000 the IRS Tax Table applies, which taxes the
 * midpoint of each $50 row ($25 rows under $3,000) and rounds to whole dollars.
 */
export function fedOrdinaryTax(ti: number, p: FedParams, fs: FilingStatus): number {
  if (ti <= 0) return 0;
  const th = p.thresholds[fs];
  if (ti < 100_000) {
    let mid: number;
    if (ti < 5) return 0;
    if (ti < 15) mid = 10;
    else if (ti < 25) mid = 20;
    else if (ti < 3000) mid = Math.floor(ti / 25) * 25 + 12.5;
    else mid = Math.floor(ti / 50) * 50 + 25;
    return Math.round(bracketTax(mid, th, p.rates) + 1e-9);
  }
  return bracketTax(ti, th, p.rates);
}

export interface ScheduleD {
  /** Line 7: net short-term (incl. 40% of 1256, less ST carryover). */
  line7: number;
  /** Line 15: net long-term (incl. 60% of 1256, less LT carryover). */
  line15: number;
  line16: number;
  /** Amount on Form 1040 line 7 (loss limited). */
  onReturn: number;
  /** Net capital gain eligible for 0/15/20% rates. */
  netCapitalGain: number;
  limitedLoss: number;
}

export function scheduleD(st: number, lt: number, s1256: number, carryST: number, carryLT: number, limit: number): ScheduleD {
  const line7 = st + 0.4 * s1256 - carryST;
  const line15 = lt + 0.6 * s1256 - carryLT;
  const line16 = line7 + line15;
  const onReturn = line16 >= 0 ? line16 : Math.max(line16, -limit);
  const netCapitalGain = line15 > 0 && line16 > 0 ? Math.min(line15, line16) : 0;
  return { line7, line15, line16, onReturn, netCapitalGain, limitedLoss: line16 < 0 ? -onReturn : 0 };
}

/** Capital Loss Carryover Worksheet (Schedule D instructions), producing carryovers into next year. */
export function carryoverWorksheet(taxableIncomeRaw: number, d: ScheduleD): { st: number; lt: number } {
  if (d.line16 >= 0) return { st: 0, lt: 0 };
  const l1 = taxableIncomeRaw;
  const l2 = d.limitedLoss;
  const l3 = Math.max(0, l1 + l2);
  const l4 = Math.min(l2, l3);
  let st = 0;
  let lt = 0;
  const l5 = d.line7 < 0 ? -d.line7 : 0;
  if (l5 > 0) {
    const l6 = d.line15 > 0 ? d.line15 : 0;
    const l7 = l4 + l6;
    st = Math.max(0, l5 - l7);
  }
  const l9 = d.line15 < 0 ? -d.line15 : 0;
  if (l9 > 0) {
    const l10 = d.line7 > 0 ? d.line7 : 0;
    const l11 = Math.max(0, l4 - l5);
    const l12 = l10 + l11;
    lt = Math.max(0, l9 - l12);
  }
  return { st, lt };
}

/** Qualified Dividends and Capital Gain Tax Worksheet (Form 1040 instructions), lines 1-25. */
export function qdcgTax(ti: number, qd: number, ncg: number, p: FedParams, fs: FilingStatus) {
  const l1 = ti;
  const l4 = Math.max(0, qd + ncg);
  const l5 = Math.max(0, l1 - l4);
  const l6 = p.capGain0Max[fs];
  const l7 = Math.min(l1, l6);
  const l8 = Math.min(l5, l7);
  const l9 = l7 - l8; // taxed at 0%
  const l10 = Math.min(l1, l4);
  const l12 = l10 - l9;
  const l13 = p.capGain15Max[fs];
  const l14 = Math.min(l1, l13);
  const l15 = l5 + l9;
  const l16 = Math.max(0, l14 - l15);
  const l17 = Math.min(l12, l16); // taxed at 15%
  const l18 = l17 * 0.15;
  const l19 = l9 + l17;
  const l20 = l10 - l19; // taxed at 20%
  const l21 = l20 * 0.2;
  const l22 = fedOrdinaryTax(l5, p, fs);
  const l23 = l18 + l21 + l22;
  const l24 = fedOrdinaryTax(l1, p, fs);
  return { tax: Math.min(l23, l24), at0: l9, at15: l17, at20: l20, ordinaryPortion: l5 };
}

export function saltCap(agi: number, p: FedParams, fs: FilingStatus): number {
  const mfs = fs === 'mfs';
  const cap = mfs ? p.salt.mfsCap : p.salt.cap;
  const th = mfs ? p.salt.mfsThreshold : p.salt.threshold;
  const floor = mfs ? p.salt.mfsFloor : p.salt.floor;
  if (agi <= th) return cap;
  return Math.max(floor, cap - p.salt.phaseRate * (agi - th));
}

export interface FedResult {
  params: FedParams & { fallback: boolean };
  schD: ScheduleD;
  agi: number;
  standardDeduction: number;
  itemizedDeduction: number;
  saltAllowed: number;
  deduction: number;
  usedItemized: boolean;
  taxableIncomeRaw: number;
  taxableIncome: number;
  incomeTax: number;
  at0: number;
  at15: number;
  at20: number;
  niit: number;
  netInvestmentIncome: number;
  addlMedicare: number;
  credits: number;
  totalTax: number;
  payments: number;
  balanceDue: number; // positive = owe, negative = refund
  marginalOrdinary: number;
  effectiveRate: number;
  carryoverNext: { st: number; lt: number };
}

export function computeFederal(pr: TaxProfile, inv: InvestmentSummary, overrides?: Partial<FedParams>): FedResult {
  const p = fedParams(pr.year, overrides);
  const fs = pr.filingStatus;
  const st = inv.st + pr.whatIf.st;
  const lt = inv.lt + pr.whatIf.lt;
  const s1256 = inv.s1256 + pr.whatIf.s1256;
  const schD = scheduleD(st, lt, s1256, pr.carryover.fedST, pr.carryover.fedLT, p.capitalLossLimit[fs]);
  const agi = pr.wages + pr.otherIncome + pr.whatIf.ordinary + inv.taxableInterest + inv.ordinaryDividends + schD.onReturn
    - pr.adjustments - pr.hsaDeduction;
  const married = fs === 'mfj' || fs === 'mfs';
  const std = p.standardDeduction[fs] + (pr.age65 + pr.blind) * (married ? p.additionalStd.married : p.additionalStd.unmarried);
  const stateTax = pr.itemized.stateIncomeTax ?? pr.caWithholding + pr.caEstimatedPayments;
  const saltAllowed = Math.min(saltCap(agi, p, fs), stateTax + pr.itemized.propertyTax);
  const itemized = saltAllowed + pr.itemized.mortgageInterest + pr.itemized.charity + pr.itemized.medical + pr.itemized.other;
  const usedItemized = pr.deductionMode === 'itemized' || (pr.deductionMode === 'auto' && itemized > std);
  const deduction = usedItemized ? itemized : std;
  const tiRaw = agi - deduction;
  const ti = Math.max(0, tiRaw);
  const qd = Math.min(inv.qualifiedDividends, inv.ordinaryDividends);
  const q = qd + schD.netCapitalGain > 0
    ? qdcgTax(ti, qd, schD.netCapitalGain, p, fs)
    : { tax: fedOrdinaryTax(ti, p, fs), at0: 0, at15: 0, at20: 0, ordinaryPortion: ti };
  const nii = Math.max(0, inv.taxableInterest + inv.ordinaryDividends + schD.onReturn);
  const niit = p.niitRate * Math.min(nii, Math.max(0, agi - p.niitThreshold[fs]));
  const addlMedicare = p.addlMedicareRate * Math.max(0, (pr.medicareWages ?? pr.wages) - p.addlMedicareThreshold[fs]);
  const totalTax = Math.max(0, q.tax - pr.fedCredits) + niit + addlMedicare;
  const payments = pr.fedWithholding + pr.fedEstimatedPayments;
  return {
    params: p, schD, agi, standardDeduction: std, itemizedDeduction: itemized, saltAllowed, deduction, usedItemized,
    taxableIncomeRaw: tiRaw, taxableIncome: ti, incomeTax: q.tax, at0: q.at0, at15: q.at15, at20: q.at20,
    niit, netInvestmentIncome: nii, addlMedicare, credits: pr.fedCredits, totalTax, payments, balanceDue: totalTax - payments,
    marginalOrdinary: marginalRate(Math.max(q.ordinaryPortion, 0), p.thresholds[fs], p.rates),
    effectiveRate: agi > 0 ? totalTax / agi : 0,
    carryoverNext: carryoverWorksheet(tiRaw, schD),
  };
}

export interface CaResult {
  params: CaParams & { fallback: boolean };
  schD: ScheduleD;
  agi: number;
  adjustmentsFromFederal: { label: string; amount: number }[];
  standardDeduction: number;
  itemizedDeduction: number;
  deduction: number;
  usedItemized: boolean;
  taxableIncomeRaw: number;
  taxableIncome: number;
  tax: number;
  exemptionCredits: number;
  mhst: number;
  credits: number;
  totalTax: number;
  payments: number;
  balanceDue: number;
  marginalRate: number;
  effectiveRate: number;
  carryoverNext: { st: number; lt: number };
}

/**
 * California Form 540. California taxes capital gains as ordinary income (no preferential rate), exempts
 * interest on US obligations, taxes out-of-state municipal interest, and does not allow the HSA deduction.
 */
export function computeCalifornia(pr: TaxProfile, inv: InvestmentSummary, fed: FedResult, overrides?: Partial<CaParams>): CaResult {
  const p = caParams(pr.year, overrides);
  const fs = pr.filingStatus;
  const st = inv.st + pr.whatIf.st;
  const lt = inv.lt + pr.whatIf.lt;
  const s1256 = inv.s1256 + pr.whatIf.s1256;
  const schD = scheduleD(st, lt, s1256, pr.carryover.caST, pr.carryover.caLT, p.capitalLossLimit[fs]);
  const adj: { label: string; amount: number }[] = [];
  const push = (label: string, amount: number) => { if (Math.abs(amount) > 0.005) adj.push({ label, amount }); };
  push('US Treasury / other US-obligation interest (CA-exempt)', -inv.caSubtract);
  push('Out-of-state municipal interest (CA-taxable)', inv.caAdd);
  push('HSA deduction not allowed in CA', pr.hsaDeduction);
  push('CA wages differ from federal (W-2 box 16 vs box 1)', (pr.caWages ?? pr.wages) - pr.wages);
  push('Capital gain/loss difference (CA carryovers)', schD.onReturn - fed.schD.onReturn);
  push('Other CA additions', pr.caAdditions);
  push('Other CA subtractions', -pr.caSubtractions);
  const agi = fed.agi + adj.reduce((s, a) => s + a.amount, 0);
  const std = p.standardDeduction[fs];
  // CA itemized: no SALT cap, no state income tax, keeps 2%-floor miscellaneous deductions (investment fees).
  const misc = Math.max(0, inv.investmentFees - 0.02 * agi);
  let itemized = pr.itemized.propertyTax + pr.itemized.mortgageInterest + pr.itemized.charity + pr.itemized.medical + pr.itemized.other + misc;
  if (agi > p.phaseoutAgi[fs]) itemized -= Math.min(0.06 * (agi - p.phaseoutAgi[fs]), 0.8 * itemized);
  const usedItemized = pr.deductionMode === 'itemized' || (pr.deductionMode === 'auto' && itemized > std);
  const deduction = usedItemized ? itemized : std;
  const tiRaw = agi - deduction;
  const ti = Math.max(0, tiRaw);
  const tax = bracketTax(ti, p.thresholds[fs], p.rates);
  // Exemption credits with phase-out: each credit reduced by $6 per $2,500 ($1,250 MFS) or part of AGI over the threshold.
  const nPersonal = fs === 'mfj' ? 2 : 1;
  const perPersonal = p.personalCredit[fs] / nPersonal;
  const credits: number[] = [
    ...Array(nPersonal).fill(perPersonal),
    ...Array(pr.age65).fill(p.seniorCredit),
    ...Array(pr.blind).fill(p.blindCredit),
    ...Array(pr.dependents).fill(p.dependentCredit),
  ];
  const excess = Math.max(0, agi - p.phaseoutAgi[fs]);
  const steps = Math.ceil(excess / (fs === 'mfs' ? 1250 : 2500));
  const exemptionCredits = credits.reduce((s, c) => s + Math.max(0, c - 6 * steps), 0);
  const mhst = p.mhstRate * Math.max(0, ti - p.mhstThreshold);
  const totalTax = Math.max(0, tax - exemptionCredits - pr.caCredits) + mhst;
  const payments = pr.caWithholding + pr.caEstimatedPayments;
  return {
    params: p, schD, agi, adjustmentsFromFederal: adj, standardDeduction: std, itemizedDeduction: itemized, deduction,
    usedItemized, taxableIncomeRaw: tiRaw, taxableIncome: ti, tax, exemptionCredits, mhst, credits: pr.caCredits, totalTax,
    payments, balanceDue: totalTax - payments,
    marginalRate: marginalRate(ti, p.thresholds[fs], p.rates) + (ti > p.mhstThreshold ? p.mhstRate : 0),
    effectiveRate: agi > 0 ? totalTax / agi : 0,
    carryoverNext: carryoverWorksheet(tiRaw, schD),
  };
}

export interface FullTaxResult {
  fed: FedResult;
  ca: CaResult;
  total: number;
  balanceDue: number;
  inv: InvestmentSummary;
}

export function computeAll(pr: TaxProfile, inv: InvestmentSummary): FullTaxResult {
  const fed = computeFederal(pr, inv);
  const ca = computeCalifornia(pr, inv, fed);
  return { fed, ca, inv, total: fed.totalTax + ca.totalTax, balanceDue: fed.balanceDue + ca.balanceDue };
}

/** Marginal combined (federal + CA) rate on an extra $1,000 of each income type. */
export function marginalRates(pr: TaxProfile, inv: InvestmentSummary, step = 1000) {
  const base = computeAll(pr, inv).total;
  const bump = (k: keyof TaxProfile['whatIf']) => {
    const p2 = { ...pr, whatIf: { ...pr.whatIf, [k]: pr.whatIf[k] + step } };
    return (computeAll(p2, inv).total - base) / step;
  };
  const harvest = (k: 'st' | 'lt') => {
    const p2 = { ...pr, whatIf: { ...pr.whatIf, [k]: pr.whatIf[k] - step } };
    return (base - computeAll(p2, inv).total) / step;
  };
  return {
    shortTerm: bump('st'),
    longTerm: bump('lt'),
    section1256: bump('s1256'),
    ordinary: bump('ordinary'),
    /** Tax saved per $1 of additional short-/long-term loss harvested. */
    harvestST: harvest('st'),
    harvestLT: harvest('lt'),
  };
}

/** Estimated-tax safe harbors and remaining quarterly payments. */
export function estimatedPayments(pr: TaxProfile, r: FullTaxResult) {
  const highIncome = (pr.priorYear?.agi ?? 0) > (pr.filingStatus === 'mfs' ? 75_000 : 150_000);
  const prior = pr.priorYear;
  const fedRequired = Math.min(0.9 * r.fed.totalTax, prior ? (highIncome ? 1.1 : 1.0) * prior.fedTax : Infinity);
  const caRequired = Math.min(0.9 * r.ca.totalTax, prior ? (highIncome ? 1.1 : 1.0) * prior.caTax : Infinity);
  const y = pr.year;
  return {
    fed: {
      requiredAnnual: fedRequired,
      shortfall: Math.max(0, fedRequired - r.fed.payments),
      dueDates: [`${y}-04-15`, `${y}-06-15`, `${y}-09-15`, `${y + 1}-01-15`],
      split: [0.25, 0.25, 0.25, 0.25],
    },
    ca: {
      requiredAnnual: caRequired,
      shortfall: Math.max(0, caRequired - r.ca.payments),
      dueDates: [`${y}-04-15`, `${y}-06-15`, `${y}-09-15`, `${y + 1}-01-15`],
      split: [0.3, 0.4, 0, 0.3],
    },
  };
}
