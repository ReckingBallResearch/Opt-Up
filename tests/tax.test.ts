import { describe, expect, it } from 'vitest';
import {
  bracketTax, carryoverWorksheet, computeAll, computeCalifornia, computeFederal, defaultProfile, fedOrdinaryTax,
  marginalRates, saltCap, scheduleD, summarizeInvestments, type InvestmentSummary,
} from '../shared/tax/compute';
import { FED, fedParams, caParams } from '../shared/tax/params';
import { build6781, build8949, form8949Csv } from '../shared/tax/forms';
import { runLedger } from '../shared/ledger';
import type { Txn } from '../shared/types';

const inv0: InvestmentSummary = {
  st: 0, lt: 0, s1256: 0, ordinaryDividends: 0, qualifiedDividends: 0, taxableInterest: 0, taxExemptInterest: 0,
  caSubtract: 0, caAdd: 0, investmentFees: 0, washDisallowed: 0,
};
const c = (x: number) => Math.round(x * 100) / 100;

describe('federal brackets', () => {
  it('2026 single bracket base amounts match Rev. Proc. 2025-32 table', () => {
    const p = FED[2026];
    // "Over $50,400 but not over $105,700: $5,800 plus 22% of the excess over $50,400"
    expect(c(bracketTax(50_400, p.thresholds.single, p.rates))).toBe(5_800);
    expect(c(bracketTax(105_700, p.thresholds.single, p.rates))).toBe(17_966);
    expect(c(bracketTax(201_775, p.thresholds.single, p.rates))).toBe(41_024);
    expect(c(bracketTax(256_225, p.thresholds.single, p.rates))).toBe(58_448);
    expect(c(bracketTax(640_600, p.thresholds.single, p.rates))).toBe(192_979.25);
  });
  it('2025 MFJ base amounts match Rev. Proc. 2024-40 table', () => {
    const p = FED[2025];
    expect(c(bracketTax(96_950, p.thresholds.mfj, p.rates))).toBe(11_157);
    expect(c(bracketTax(751_600, p.thresholds.mfj, p.rates))).toBe(202_154.5);
  });
  it('tax table midpoint rule under $100,000', () => {
    // 2025 single, TI 84,250 -> row 84,250-84,300, midpoint 84,275
    expect(fedOrdinaryTax(84_250, fedParams(2025), 'single')).toBe(13_455);
  });
});

describe('California rate schedule', () => {
  it('2025 Schedule X base amounts match the published schedule', () => {
    const p = caParams(2025);
    expect(c(bracketTax(72_724, p.thresholds.single, p.rates))).toBe(3_201.97);
    expect(c(bracketTax(371_479, p.thresholds.single, p.rates))).toBe(30_986.19);
    expect(c(bracketTax(742_953, p.thresholds.single, p.rates))).toBe(72_219.84);
  });
  it('2025 Schedule Z (HoH) base amounts', () => {
    const p = caParams(2025);
    expect(c(bracketTax(98_990, p.thresholds.hoh, p.rates))).toBe(3_616.45);
    expect(c(bracketTax(1_010_417, p.thresholds.hoh, p.rates))).toBe(97_472.91);
  });
  it('2026 CA values are flagged as estimates', () => {
    expect(caParams(2026).estimated).toBe(true);
    expect(caParams(2025).estimated).toBe(false);
  });
});

describe('Schedule D & carryover', () => {
  it('loss limited to $3,000 with ST carryover from the worksheet', () => {
    const d = scheduleD(-10_000, 2_000, 0, 0, 0, 3000);
    expect(d.onReturn).toBe(-3000);
    expect(carryoverWorksheet(41_250, d)).toEqual({ st: 5_000, lt: 0 });
  });
  it('LT loss carryover when ST is a gain', () => {
    const d = scheduleD(1_000, -9_000, 0, 0, 0, 3000);
    expect(carryoverWorksheet(50_000, d)).toEqual({ st: 0, lt: 5_000 });
  });
  it('small taxable income limits the carryover reduction', () => {
    const d = scheduleD(-10_000, 0, 0, 0, 0, 3000);
    // TI before floor = -2,000 -> line3 = 1,000 -> only 1,000 of the loss "used"
    expect(carryoverWorksheet(-2_000, d)).toEqual({ st: 9_000, lt: 0 });
  });
  it('Section 1256 net gain splits 40% ST / 60% LT', () => {
    const d = scheduleD(0, 0, 10_000, 0, 0, 3000);
    expect(d.line7).toBe(4_000);
    expect(d.line15).toBe(6_000);
  });
});

describe('full federal + California computation', () => {
  it('2025 single, $100k wages only', () => {
    const pr = { ...defaultProfile(2025), wages: 100_000 };
    const r = computeAll(pr, inv0);
    expect(r.fed.taxableIncome).toBe(84_250);
    expect(r.fed.incomeTax).toBe(13_455);
    // CA: TI 94,294 -> 3,201.97 + 9.3% x 21,570 = 5,207.98, less $153 personal credit
    expect(r.ca.taxableIncome).toBe(94_294);
    expect(c(r.ca.totalTax)).toBe(5_054.98);
  });
  it('2026 single with LTCG + qualified dividends: QDCG worksheet, NIIT, CA ordinary treatment and credit phase-out', () => {
    const pr = { ...defaultProfile(2026), wages: 200_000 };
    const inv = { ...inv0, lt: 50_000, ordinaryDividends: 5_000, qualifiedDividends: 5_000 };
    const r = computeAll(pr, inv);
    expect(r.fed.agi).toBe(255_000);
    expect(r.fed.taxableIncome).toBe(238_900);
    expect(c(r.fed.incomeTax)).toBe(44_984);
    expect(c(r.fed.at15)).toBe(55_000);
    expect(c(r.fed.niit)).toBe(2_090);
    expect(c(r.fed.totalTax)).toBe(47_074);
    expect(r.ca.taxableIncome).toBe(249_294);
    expect(c(r.ca.tax)).toBe(19_622.98);
    expect(r.ca.exemptionCredits).toBe(141);
    expect(c(r.ca.totalTax)).toBe(19_481.98);
  });
  it('Treasury interest: fed-taxable, subtracted for CA', () => {
    const pr = { ...defaultProfile(2025), wages: 80_000 };
    const inv = { ...inv0, taxableInterest: 1_000, caSubtract: 1_000 };
    const fed = computeFederal(pr, inv);
    const ca = computeCalifornia(pr, inv, fed);
    expect(fed.agi).toBe(81_000);
    expect(ca.agi).toBe(80_000);
  });
  it('HSA deduction is added back for California', () => {
    const pr = { ...defaultProfile(2025), wages: 80_000, hsaDeduction: 4_000 };
    const fed = computeFederal(pr, inv0);
    expect(computeCalifornia(pr, inv0, fed).agi).toBe(80_000);
  });
  it('SALT cap phases down 30% above the threshold to a $10,000 floor', () => {
    const p = fedParams(2026);
    expect(saltCap(400_000, p, 'single')).toBe(40_400);
    expect(c(saltCap(605_000, p, 'single'))).toBe(10_400);
    expect(saltCap(900_000, p, 'single')).toBe(10_000);
  });
  it('Mental Health Services Tax: 1% over $1M of CA taxable income', () => {
    const pr = { ...defaultProfile(2025), wages: 1_505_706 };
    const r = computeAll(pr, inv0);
    expect(r.ca.taxableIncome).toBe(1_500_000);
    expect(c(r.ca.mhst)).toBe(5_000);
  });
  it('marginal rates: CA taxes LT gains like ordinary income', () => {
    const pr = { ...defaultProfile(2025), wages: 150_000 };
    const m = marginalRates(pr, inv0);
    expect(c(m.longTerm)).toBe(c(0.15 + 0.093));
    expect(c(m.shortTerm)).toBe(c(0.24 + 0.093));
  });
});

describe('ledger -> forms integration', () => {
  const accounts = [{ id: 'A', name: 'Broker', type: 'taxable' as const, basisReported: true }];
  const t = (p: Partial<Txn> & Pick<Txn, 'id' | 'date' | 'action' | 'symbol'>): Txn => ({ accountId: 'A', quantity: 0, price: 0, fees: 0, ...p });
  const txns: Txn[] = [
    t({ id: '1', date: '2025-01-02', action: 'BUY', symbol: 'Q', quantity: 100, price: 50 }),
    t({ id: '2', date: '2025-03-03', action: 'SELL', symbol: 'Q', quantity: 100, price: 40 }),
    t({ id: '3', date: '2025-03-20', action: 'BUY', symbol: 'Q', quantity: 100, price: 42 }),
    t({ id: '4', date: '2025-05-01', action: 'SELL', symbol: 'Q', quantity: 100, price: 45 }),
    t({ id: '5', date: '2025-02-03', action: 'BTO', symbol: 'SPX250321C06000000', quantity: 1, price: 30 }),
    t({ id: '6', date: '2025-03-10', action: 'STC', symbol: 'SPX250321C06000000', quantity: 1, price: 50 }),
    t({ id: '7', date: '2025-06-02', action: 'DIVIDEND', symbol: 'Q', amount: 120, qualified: true }),
  ];
  const L = runLedger({ txns, accounts, asOf: '2026-01-15' });
  it('8949 rows carry code W and the adjustment; 1256 goes to 6781', () => {
    const f = build8949(L.realized, 2025);
    expect(f.rows).toHaveLength(2);
    expect(f.rows[0].code).toBe('W');
    expect(c(f.rows[0].adjustment)).toBe(1000);
    expect(c(f.rows[0].gain)).toBe(0);
    expect(c(f.rows[1].gain)).toBe(4500 - 5200);
    expect(f.rows.every((r) => r.box === 'A')).toBe(true);
    const g = build6781(L.realized, 2025);
    expect(c(g.total)).toBe(2000);
    expect(c(g.longTerm60)).toBe(1200);
    expect(form8949Csv(f)).toContain('(f) Code');
  });
  it('summary feeds the tax computation', () => {
    const inv = summarizeInvestments(L.realized, L.income, 2025);
    expect(c(inv.st)).toBe(-700);
    expect(c(inv.s1256)).toBe(2000);
    expect(inv.qualifiedDividends).toBe(120);
    const r = computeAll({ ...defaultProfile(2025), wages: 90_000 }, inv);
    expect(c(r.fed.schD.line7)).toBe(c(-700 + 800));
    expect(c(r.fed.schD.line15)).toBe(1200);
  });
});
