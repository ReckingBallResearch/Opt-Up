// Form 8949 / Schedule D / Form 6781 builders and CSV export.
import type { Realized } from '../types';
import { yearOf } from '../dates';

export type Box8949 = 'A' | 'B' | 'C' | 'D' | 'E' | 'F';

export interface Row8949 {
  box: Box8949;
  description: string; // (a)
  dateAcquired: string; // (b)
  dateSold: string; // (c)
  proceeds: number; // (d)
  cost: number; // (e)
  code: string; // (f)
  adjustment: number; // (g)
  gain: number; // (h)
  accountId: string;
  realizedId: string;
  notes: string[];
}

export interface Form8949 {
  rows: Row8949[];
  totals: Record<Box8949, { proceeds: number; cost: number; adjustment: number; gain: number; count: number }>;
  shortTerm: number;
  longTerm: number;
}

/**
 * Builds Form 8949 rows for non-1256 dispositions in taxable accounts.
 * Box A/D: basis reported to the IRS; B/E: basis not reported; C/F: no Form 1099-B.
 * Column (f) codes: W = wash sale loss disallowed (adjustment positive), B = basis on 1099-B is incorrect
 * (here: the broker would not include a cross-account/option wash-sale basis adjustment).
 */
export function build8949(realized: Realized[], year: number, no1099Accounts: Set<string> = new Set()): Form8949 {
  const rows: Row8949[] = [];
  for (const r of realized) {
    if (!r.taxable || r.is1256 || yearOf(r.dateSold) !== year) continue;
    const st = r.term === 'ST';
    const box: Box8949 = no1099Accounts.has(r.accountId) ? (st ? 'C' : 'F') : r.basisReported ? (st ? 'A' : 'D') : (st ? 'B' : 'E');
    const codes: string[] = [];
    if (r.washDisallowed > 0.005) codes.push('W');
    if (r.basisAdjOffBroker > 0.005 && (box === 'A' || box === 'D')) codes.push('B');
    rows.push({
      box,
      description: r.description,
      dateAcquired: r.dateAcquired,
      dateSold: r.dateSold,
      proceeds: r.proceeds,
      cost: r.costBasis,
      code: codes.join(''),
      adjustment: r.washDisallowed,
      gain: r.gain,
      accountId: r.accountId,
      realizedId: r.id,
      notes: r.notes,
    });
  }
  rows.sort((a, b) => a.box.localeCompare(b.box) || a.dateSold.localeCompare(b.dateSold));
  const totals = Object.fromEntries((['A', 'B', 'C', 'D', 'E', 'F'] as Box8949[]).map((b) => [b, { proceeds: 0, cost: 0, adjustment: 0, gain: 0, count: 0 }])) as Form8949['totals'];
  for (const r of rows) {
    const t = totals[r.box];
    t.proceeds += r.proceeds;
    t.cost += r.cost;
    t.adjustment += r.adjustment;
    t.gain += r.gain;
    t.count++;
  }
  const sum = (bs: Box8949[]) => bs.reduce((s, b) => s + totals[b].gain, 0);
  return { rows, totals, shortTerm: sum(['A', 'B', 'C']), longTerm: sum(['D', 'E', 'F']) };
}

export interface Form6781 {
  byAccount: { accountId: string; gain: number; rows: Realized[] }[];
  total: number;
  shortTerm40: number;
  longTerm60: number;
}

/** Form 6781 Part I: Section 1256 contracts marked to market; 40% short-term / 60% long-term. */
export function build6781(realized: Realized[], year: number): Form6781 {
  const map = new Map<string, Realized[]>();
  for (const r of realized) {
    if (!r.taxable || !r.is1256 || yearOf(r.dateSold) !== year) continue;
    const l = map.get(r.accountId) ?? [];
    l.push(r);
    map.set(r.accountId, l);
  }
  const byAccount = [...map.entries()].map(([accountId, rows]) => ({ accountId, rows, gain: rows.reduce((s, r) => s + r.gain, 0) }));
  const total = byAccount.reduce((s, a) => s + a.gain, 0);
  return { byAccount, total, shortTerm40: 0.4 * total, longTerm60: 0.6 * total };
}

const money = (n: number) => n.toFixed(2);
const esc = (s: string) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
const usDate = (d: string) => { const [y, m, dd] = d.split('-'); return `${m}/${dd}/${y}`; };

export function form8949Csv(f: Form8949, accountNames: Record<string, string> = {}): string {
  const head = ['Part', 'Box', '(a) Description', '(b) Date acquired', '(c) Date sold', '(d) Proceeds', '(e) Cost or other basis', '(f) Code', '(g) Adjustment', '(h) Gain or (loss)', 'Account', 'Notes'];
  const lines = [head.join(',')];
  for (const r of f.rows) {
    lines.push([
      'ABC'.includes(r.box) ? 'I (Short-term)' : 'II (Long-term)', r.box, esc(r.description), usDate(r.dateAcquired), usDate(r.dateSold),
      money(r.proceeds), money(r.cost), r.code, r.adjustment ? money(r.adjustment) : '', money(r.gain),
      esc(accountNames[r.accountId] ?? r.accountId), esc(r.notes.join(' | ')),
    ].join(','));
  }
  return lines.join('\n');
}

export function form6781Csv(f: Form6781, accountNames: Record<string, string> = {}): string {
  const lines = ['Account,Contract,Date opened,Date closed/marked,Proceeds,Cost,Gain or (loss),Type'];
  for (const a of f.byAccount) {
    for (const r of a.rows) {
      lines.push([esc(accountNames[a.accountId] ?? a.accountId), esc(r.description), usDate(r.openDate), usDate(r.dateSold), money(r.proceeds), money(r.costBasis), money(r.gain), r.closeType === 'mtm' ? 'Year-end mark' : 'Closed'].join(','));
    }
  }
  lines.push(`,,,,,Total,${money(f.total)},`);
  lines.push(`,,,,,Short-term (40%),${money(f.shortTerm40)},`);
  lines.push(`,,,,,Long-term (60%),${money(f.longTerm60)},`);
  return lines.join('\n');
}
