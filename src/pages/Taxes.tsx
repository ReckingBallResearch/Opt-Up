import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useStore } from '../store';
import { api, download } from '../api';
import { Card, Tabs, Stat, Field, NumInput, Alert, DataTable, Money, type Col } from '../components/ui';
import { defaultProfile, summarizeInvestments, computeAll, marginalRates, estimatedPayments, type TaxProfile, type FullTaxResult } from '../../shared/tax/compute';
import { build8949, build6781, form8949Csv, form6781Csv, type Row8949, type Box8949 } from '../../shared/tax/forms';
import { yearsWithActivity } from '../../shared/analytics/portfolio';
import { yearOf } from '../../shared/dates';
import type { FilingStatus } from '../../shared/types';
import { usd, sUsd, pct, usDate, cls } from '../format';

type Tab = 'summary' | 'income' | '8949' | '6781' | 'estimates' | 'whatif' | 'sources';
const FS: [FilingStatus, string][] = [['single', 'Single'], ['mfj', 'Married filing jointly'], ['mfs', 'Married filing separately'], ['hoh', 'Head of household']];
const BOX_INFO: Record<Box8949, string> = {
  A: 'Short-term, basis reported to the IRS (1099-B)', B: 'Short-term, basis NOT reported to the IRS', C: 'Short-term, no 1099-B',
  D: 'Long-term, basis reported to the IRS', E: 'Long-term, basis NOT reported to the IRS', F: 'Long-term, no 1099-B',
};

function merge(p: Partial<TaxProfile> | undefined, year: number, fs: FilingStatus): TaxProfile {
  const d = defaultProfile(year, fs);
  if (!p) return d;
  return { ...d, ...p, itemized: { ...d.itemized, ...(p.itemized ?? {}) }, carryover: { ...d.carryover, ...(p.carryover ?? {}) }, whatIf: { ...d.whatIf, ...(p.whatIf ?? {}) }, year };
}

export function Taxes({ params }: { params: URLSearchParams }) {
  const { state, ledger, asOf, reload } = useStore();
  const cur = yearOf(asOf);
  const years = useMemo(() => [...new Set([...yearsWithActivity(state!.txns), cur - 1, cur, cur + 1])].sort().reverse(), [state, cur]);
  const [year, setYear] = useState(Number(params.get('year')) || cur);
  const [tab, setTab] = useState<Tab>((params.get('tab') as Tab) ?? 'summary');
  const fsDefault = state!.settings.defaultFilingStatus ?? 'single';
  const stored = state!.taxProfiles[String(year)] as Partial<TaxProfile> | undefined;
  const [pr, setPr] = useState<TaxProfile>(() => merge(stored, year, fsDefault));
  const [saveState, setSaveState] = useState<'saved' | 'saving' | 'unsaved'>('saved');
  const timer = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => { setPr(merge(state!.taxProfiles[String(year)] as Partial<TaxProfile> | undefined, year, fsDefault)); setSaveState('saved'); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [year]);

  const update = (p: Partial<TaxProfile>) => {
    const next = { ...pr, ...p };
    setPr(next);
    setSaveState('saving');
    clearTimeout(timer.current);
    timer.current = setTimeout(() => { api.put('taxProfiles', String(year), next).then(() => { setSaveState('saved'); reload(); }).catch(() => setSaveState('unsaved')); }, 700);
  };

  const inv = useMemo(() => summarizeInvestments(ledger?.realized ?? [], ledger?.income ?? [], year), [ledger, year]);
  const res = useMemo(() => computeAll(pr, inv), [pr, inv]);
  const base = useMemo(() => computeAll({ ...pr, whatIf: { st: 0, lt: 0, s1256: 0, ordinary: 0 } }, inv), [pr, inv]);
  const rates = useMemo(() => marginalRates({ ...pr, whatIf: { st: 0, lt: 0, s1256: 0, ordinary: 0 } }, inv), [pr, inv]);
  const f8949 = useMemo(() => build8949(ledger?.realized ?? [], year), [ledger, year]);
  const f6781 = useMemo(() => build6781(ledger?.realized ?? [], year), [ledger, year]);
  const acctNames = useMemo(() => Object.fromEntries(state!.accounts.map((a) => [a.id, a.name])), [state]);

  // Prior year (for carryovers and safe-harbor) when the prior year's profile exists in the app.
  const prior = useMemo(() => {
    const pp = state!.taxProfiles[String(year - 1)] as Partial<TaxProfile> | undefined;
    if (!pp) return null;
    const p = merge(pp, year - 1, fsDefault);
    const r = computeAll({ ...p, whatIf: { st: 0, lt: 0, s1256: 0, ordinary: 0 } }, summarizeInvestments(ledger?.realized ?? [], ledger?.income ?? [], year - 1));
    return { r, p };
  }, [state, year, ledger, fsDefault]);

  const errors = (ledger?.warnings ?? []).filter((w) => w.level === 'error' && (!w.date || yearOf(w.date) <= year));
  const whatIfActive = Object.values(pr.whatIf).some((v) => v !== 0);

  return (
    <div>
      <div className="page-head">
        <h1>Taxes · federal + California</h1>
        <select value={year} onChange={(e) => setYear(Number(e.target.value))} aria-label="Tax year">{years.map((y) => <option key={y} value={y}>{y}</option>)}</select>
        <select value={pr.filingStatus} onChange={(e) => update({ filingStatus: e.target.value as FilingStatus })} aria-label="Filing status">{FS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
        <span className="faint small">{saveState === 'saving' ? 'saving…' : saveState === 'saved' ? 'saved' : 'not saved'}</span>
        <div className="spacer" />
        <button className="btn no-print" onClick={() => download(`form-8949-${year}.csv`, form8949Csv(f8949, acctNames))} disabled={!f8949.rows.length}>8949 CSV</button>
        <button className="btn no-print" onClick={() => download(`form-6781-${year}.csv`, form6781Csv(f6781, acctNames))} disabled={!f6781.byAccount.length}>6781 CSV</button>
        <button className="btn no-print" onClick={() => window.print()}>Print packet</button>
      </div>
      {(res.fed.params.fallback || res.ca.params.estimated) && (
        <div style={{ marginBottom: 10 }}><Alert>
          {res.fed.params.fallback && <>Federal {year} amounts are not built in yet; the nearest year’s brackets are used. </>}
          {res.ca.params.estimated && <>California {year} brackets/credits are estimates (FTB publishes indexed amounts late in the year; prior-year values are used). Check the FTB 540 booklet before filing. </>}
        </Alert></div>
      )}
      {errors.length > 0 && <div style={{ marginBottom: 10 }}><Alert level="error">{errors.length} unresolved ledger problem(s) can change these numbers — e.g. “{errors[0].message}”. <a href="#/transactions">Fix in Transactions</a>.</Alert></div>}
      {whatIfActive && <div style={{ marginBottom: 10 }}><Alert level="info">What-if amounts are included below. <button className="btn sm" onClick={() => update({ whatIf: { st: 0, lt: 0, s1256: 0, ordinary: 0 } })}>Clear what-if</button></Alert></div>}

      <div className="grid g4" style={{ marginBottom: 12 }}>
        <Stat label="Federal tax" value={usd(res.fed.totalTax, 0)} sub={`effective ${pct(res.fed.effectiveRate, 1)} · marginal ${pct(res.fed.marginalOrdinary, 0)}`} />
        <Stat label="California tax" value={usd(res.ca.totalTax, 0)} sub={`effective ${pct(res.ca.effectiveRate, 1)} · marginal ${pct(res.ca.marginalRate, 1)}`} />
        <Stat label={res.fed.balanceDue >= 0 ? 'Federal owed' : 'Federal refund'} value={usd(Math.abs(res.fed.balanceDue), 0)} tone={-res.fed.balanceDue} sub={`paid ${usd(res.fed.payments, 0)}`} />
        <Stat label={res.ca.balanceDue >= 0 ? 'California owed' : 'California refund'} value={usd(Math.abs(res.ca.balanceDue), 0)} tone={-res.ca.balanceDue} sub={`paid ${usd(res.ca.payments, 0)}`} />
      </div>

      <div className="no-print">
        <Tabs value={tab} onChange={setTab} tabs={[['summary', 'Return summary'], ['income', 'Your income & deductions'], ['8949', `Form 8949 (${f8949.rows.length})`], ['6781', `Form 6781 (${f6781.byAccount.reduce((s, a) => s + a.rows.length, 0)})`], ['estimates', 'Estimated payments'], ['whatif', 'What-if & marginal rates'], ['sources', 'Sources & method']]} />
      </div>
      {tab === 'summary' && <Summary res={res} pr={pr} year={year} />}
      {tab === 'income' && <IncomeForm pr={pr} update={update} prior={prior} year={year} />}
      {tab === '8949' && <Form8949View f={f8949} acctNames={acctNames} year={year} />}
      {tab === '6781' && <Form6781View f={f6781} acctNames={acctNames} year={year} />}
      {tab === 'estimates' && <Estimates pr={pr} res={res} update={update} prior={prior} />}
      {tab === 'whatif' && <WhatIf pr={pr} update={update} res={res} base={base} rates={rates} />}
      {tab === 'sources' && <Sources res={res} />}
      <div className="src" style={{ marginTop: 12 }}>Estimates for planning and for checking your tax software or preparer — not tax advice. Your Form 1099-B / 1099-DIV / 1099-INT and W-2 are the documents you file from; use the reconciliation below to find differences.</div>
    </div>
  );
}

function Line({ n, label, v, strong, note }: { n?: string; label: ReactNode; v: number; strong?: boolean; note?: ReactNode }) {
  return (
    <tr style={strong ? { fontWeight: 600 } : undefined}>
      <td className="faint" style={{ width: 54 }}>{n}</td>
      <td>{label}{note && <div className="faint small">{note}</div>}</td>
      <td className={`num ${v < -0.005 ? 'neg' : ''}`}>{v < -0.005 ? `(${usd(-v, 0)})` : usd(Math.abs(v), 0)}</td>
    </tr>
  );
}

function Summary({ res, pr, year }: { res: FullTaxResult; pr: TaxProfile; year: number }) {
  const { fed, ca, inv } = res;
  const capLine = fed.schD.onReturn;
  return (
    <div className="grid g2">
      <Card title={`Federal Form 1040 · ${year}`} sub="Key lines (estimates)">
        <table className="t">
          <tbody>
            <Line label="Wages (W-2 box 1)" v={pr.wages} />
            <Line label="Tax-exempt interest" v={inv.taxExemptInterest} note="not taxed; shown for reference" />
            <Line label="Taxable interest" v={inv.taxableInterest} note="incl. T-bill discount, net of accrued interest paid" />
            <Line label="Qualified dividends" v={inv.qualifiedDividends} />
            <Line label="Ordinary dividends" v={inv.ordinaryDividends} />
            <Line label="Capital gain or (loss) from Schedule D" v={capLine} note={fed.schD.line16 < 0 ? `Net loss ${usd(-fed.schD.line16, 0)}; deduction limited to ${usd(fed.schD.limitedLoss, 0)}` : undefined} />
            <Line label="Other income" v={pr.otherIncome + pr.whatIf.ordinary} />
            <Line label="Adjustments (incl. HSA)" v={-(pr.adjustments + pr.hsaDeduction)} />
            <Line label="Adjusted gross income" v={fed.agi} strong />
            <Line label={fed.usedItemized ? 'Itemized deductions (Schedule A)' : 'Standard deduction'} v={-fed.deduction} note={fed.usedItemized ? `SALT allowed ${usd(fed.saltAllowed, 0)}` : `Itemized would be ${usd(fed.itemizedDeduction, 0)}`} />
            <Line label="Taxable income" v={fed.taxableIncome} strong />
            <Line label="Income tax (QDCG worksheet)" v={fed.incomeTax} note={fed.at15 + fed.at20 + fed.at0 > 0 ? `Gains/qualified dividends taxed at 0%: ${usd(fed.at0, 0)} · 15%: ${usd(fed.at15, 0)} · 20%: ${usd(fed.at20, 0)}` : undefined} />
            <Line label="Credits" v={-fed.credits} />
            <Line n="8960" label="Net investment income tax (3.8%)" v={fed.niit} note={`NII ${usd(fed.netInvestmentIncome, 0)}`} />
            <Line n="8959" label="Additional Medicare tax (0.9%)" v={fed.addlMedicare} />
            <Line label="Total tax" v={fed.totalTax} strong />
            <Line label="Withholding + estimated payments" v={-fed.payments} />
            <Line label={fed.balanceDue >= 0 ? 'Amount you owe' : 'Refund'} v={Math.abs(fed.balanceDue)} strong />
          </tbody>
        </table>
      </Card>
      <Card title={`California Form 540 · ${year}`} sub="Starts from federal AGI; Schedule CA adjustments">
        <table className="t">
          <tbody>
            <Line label="Federal AGI" v={fed.agi} />
            {ca.adjustmentsFromFederal.map((a) => <Line key={a.label} n="Sch CA" label={a.label} v={a.amount} />)}
            <Line label="California AGI" v={ca.agi} strong />
            <Line label={ca.usedItemized ? 'CA itemized deductions' : 'CA standard deduction'} v={-ca.deduction} note={ca.usedItemized ? 'No SALT cap; state income tax not deductible; investment fees over 2% of AGI allowed' : `CA itemized would be ${usd(ca.itemizedDeduction, 0)}`} />
            <Line label="Taxable income" v={ca.taxableIncome} strong />
            <Line label="Tax (capital gains taxed as ordinary income)" v={ca.tax} />
            <Line label="Exemption credits" v={-ca.exemptionCredits} />
            <Line label="Other credits" v={-ca.credits} />
            <Line label="Behavioral health services tax (1% over $1M)" v={ca.mhst} />
            <Line label="Total tax" v={ca.totalTax} strong />
            <Line label="Withholding + estimated payments" v={-ca.payments} />
            <Line label={ca.balanceDue >= 0 ? 'Amount you owe' : 'Refund'} v={Math.abs(ca.balanceDue)} strong />
          </tbody>
        </table>
      </Card>
      <Card title="Investment income in this return">
        <div className="kv">
          <span>Short-term gain/loss (8949 A–C)</span><span><Money v={inv.st} digits={0} /></span>
          <span>Long-term gain/loss (8949 D–F)</span><span><Money v={inv.lt} digits={0} /></span>
          <span>Section 1256 net (6781): 40% ST / 60% LT</span><span><Money v={inv.s1256} digits={0} /> → <Money v={0.4 * inv.s1256} digits={0} /> / <Money v={0.6 * inv.s1256} digits={0} /></span>
          <span>Wash-sale losses disallowed (deferred into basis)</span><span>{usd(inv.washDisallowed, 0)}</span>
          <span>US Treasury interest (CA subtraction)</span><span>{usd(inv.caSubtract, 0)}</span>
          <span>Out-of-state muni interest (CA addition)</span><span>{usd(inv.caAdd, 0)}</span>
          <span>Investment fees (CA misc. itemized only)</span><span>{usd(inv.investmentFees, 0)}</span>
        </div>
      </Card>
      <Card title="Schedule D & carryovers">
        <div className="kv">
          <span>Line 7 net short-term (after carryover {usd(pr.carryover.fedST, 0)})</span><span><Money v={fed.schD.line7} digits={0} /></span>
          <span>Line 15 net long-term (after carryover {usd(pr.carryover.fedLT, 0)})</span><span><Money v={fed.schD.line15} digits={0} /></span>
          <span>Line 16 combined</span><span><Money v={fed.schD.line16} digits={0} /></span>
          <span>Net capital gain at 0/15/20% rates</span><span>{usd(fed.schD.netCapitalGain, 0)}</span>
          <span><b>Federal carryover to {year + 1}</b> ST / LT</span><span>{usd(fed.carryoverNext.st, 0)} / {usd(fed.carryoverNext.lt, 0)}</span>
          <span><b>California carryover to {year + 1}</b> ST / LT</span><span>{usd(ca.carryoverNext.st, 0)} / {usd(ca.carryoverNext.lt, 0)}</span>
        </div>
      </Card>
    </div>
  );
}

function IncomeForm({ pr, update, prior, year }: { pr: TaxProfile; update: (p: Partial<TaxProfile>) => void; prior: { r: FullTaxResult } | null; year: number }) {
  const n = (k: keyof TaxProfile) => <NumInput value={pr[k] as number | undefined} onChange={(v) => update({ [k]: v ?? 0 } as Partial<TaxProfile>)} />;
  const opt = (k: 'medicareWages' | 'caWages') => <NumInput value={pr[k]} placeholder="same as box 1" onChange={(v) => update({ [k]: v } as Partial<TaxProfile>)} />;
  const it = (k: keyof TaxProfile['itemized']) => <NumInput value={pr.itemized[k]} placeholder={k === 'stateIncomeTax' ? 'auto: CA withholding + estimates' : undefined} onChange={(v) => update({ itemized: { ...pr.itemized, [k]: k === 'stateIncomeTax' ? v : v ?? 0 } })} />;
  const co = (k: keyof TaxProfile['carryover']) => <NumInput value={pr.carryover[k]} onChange={(v) => update({ carryover: { ...pr.carryover, [k]: v ?? 0 } })} />;
  return (
    <div className="col">
      <Card title="W-2 wages and withholding" sub="Add up all W-2s. Investment income comes from your transactions automatically.">
        <div className="form-grid">
          <Field label="Wages — box 1">{n('wages')}</Field>
          <Field label="Federal withholding — box 2">{n('fedWithholding')}</Field>
          <Field label="Medicare wages — box 5">{opt('medicareWages')}</Field>
          <Field label="CA wages — box 16" hint="Usually higher than box 1 if you have HSA payroll contributions">{opt('caWages')}</Field>
          <Field label="CA withholding — box 17">{n('caWithholding')}</Field>
        </div>
      </Card>
      <Card title="Other income and adjustments">
        <div className="form-grid">
          <Field label="Other ordinary income" hint="1099-NEC net, 1099-MISC, unemployment, interest/dividends not tracked here">{n('otherIncome')}</Field>
          <Field label="Above-the-line adjustments" hint="Traditional IRA, student-loan interest, SE tax half… (not HSA)">{n('adjustments')}</Field>
          <Field label="HSA deduction (Form 8889)" hint="Not allowed by California — added back automatically">{n('hsaDeduction')}</Field>
          <Field label="Other CA additions" hint="e.g. HSA interest/dividends (CA taxes them yearly)">{n('caAdditions')}</Field>
          <Field label="Other CA subtractions">{n('caSubtractions')}</Field>
          <Field label="Filers 65 or older (0–2)">{n('age65')}</Field>
          <Field label="Filers who are blind (0–2)">{n('blind')}</Field>
          <Field label="Dependents">{n('dependents')}</Field>
        </div>
      </Card>
      <Card title="Deductions">
        <div className="row" style={{ marginBottom: 10 }}>
          {(['auto', 'standard', 'itemized'] as const).map((m) => <label key={m} className="check"><input type="radio" checked={pr.deductionMode === m} onChange={() => update({ deductionMode: m })} />{m === 'auto' ? 'Whichever is larger (separately for Fed and CA)' : m === 'standard' ? 'Standard' : 'Itemize'}</label>)}
        </div>
        <div className="form-grid">
          <Field label="State income tax paid (Fed SALT)">{it('stateIncomeTax')}</Field>
          <Field label="Property tax">{it('propertyTax')}</Field>
          <Field label="Mortgage interest">{it('mortgageInterest')}</Field>
          <Field label="Charity">{it('charity')}</Field>
          <Field label="Medical (after 7.5% floor)">{it('medical')}</Field>
          <Field label="Other itemized">{it('other')}</Field>
        </div>
      </Card>
      <Card title="Payments, credits and carryovers">
        <div className="form-grid">
          <Field label="Federal estimated payments">{n('fedEstimatedPayments')}</Field>
          <Field label="CA estimated payments">{n('caEstimatedPayments')}</Field>
          <Field label="Federal credits">{n('fedCredits')}</Field>
          <Field label="CA credits (besides exemptions)">{n('caCredits')}</Field>
          <Field label="Fed ST loss carryover in">{co('fedST')}</Field>
          <Field label="Fed LT loss carryover in">{co('fedLT')}</Field>
          <Field label="CA ST loss carryover in">{co('caST')}</Field>
          <Field label="CA LT loss carryover in">{co('caLT')}</Field>
        </div>
        {prior && (
          <div className="row" style={{ marginTop: 10 }}>
            <span className="small muted">{year - 1} return in this app carries over Fed {usd(prior.r.fed.carryoverNext.st, 0)} ST / {usd(prior.r.fed.carryoverNext.lt, 0)} LT, CA {usd(prior.r.ca.carryoverNext.st, 0)} / {usd(prior.r.ca.carryoverNext.lt, 0)}.</span>
            <button className="btn sm" onClick={() => update({ carryover: { fedST: prior.r.fed.carryoverNext.st, fedLT: prior.r.fed.carryoverNext.lt, caST: prior.r.ca.carryoverNext.st, caLT: prior.r.ca.carryoverNext.lt } })}>Use these</button>
          </div>
        )}
      </Card>
    </div>
  );
}

function Form8949View({ f, acctNames, year }: { f: ReturnType<typeof build8949>; acctNames: Record<string, string>; year: number }) {
  const [box, setBox] = useState<Box8949 | ''>('');
  const rows = f.rows.filter((r) => !box || r.box === box);
  const cols: Col<Row8949>[] = [
    { key: 'box', label: 'Box', render: (r) => <span className="badge" title={BOX_INFO[r.box]}>{r.box}</span>, sort: (r) => r.box },
    { key: 'a', label: '(a) Description', render: (r) => r.description, sort: (r) => r.description },
    { key: 'b', label: '(b) Acquired', render: (r) => usDate(r.dateAcquired), sort: (r) => r.dateAcquired },
    { key: 'c', label: '(c) Sold', render: (r) => usDate(r.dateSold), sort: (r) => r.dateSold },
    { key: 'd', label: '(d) Proceeds', num: true, render: (r) => usd(r.proceeds), sort: (r) => r.proceeds },
    { key: 'e', label: '(e) Cost', num: true, render: (r) => usd(r.cost), sort: (r) => r.cost },
    { key: 'f', label: '(f) Code', render: (r) => r.code },
    { key: 'g', label: '(g) Adjustment', num: true, render: (r) => (r.adjustment ? usd(r.adjustment) : ''), sort: (r) => r.adjustment },
    { key: 'h', label: '(h) Gain/(loss)', num: true, render: (r) => <Money v={r.gain} />, sort: (r) => r.gain },
    { key: 'acct', label: 'Account', render: (r) => acctNames[r.accountId] },
    { key: 'n', label: 'Notes', render: (r) => <span className="small muted" title={r.notes.join('\n')}>{r.notes.join('; ').slice(0, 60)}</span> },
  ];
  // Reconciliation with each broker's 1099-B.
  const recon = useMemo(() => {
    const m = new Map<string, { acct: string; box: Box8949; proceeds: number; cost: number; wash: number; gain: number; n: number }>();
    for (const r of f.rows) {
      const k = `${r.accountId}|${r.box}`;
      const o = m.get(k) ?? { acct: acctNames[r.accountId] ?? r.accountId, box: r.box, proceeds: 0, cost: 0, wash: 0, gain: 0, n: 0 };
      o.proceeds += r.proceeds; o.cost += r.cost; o.wash += r.adjustment; o.gain += r.gain; o.n++;
      m.set(k, o);
    }
    return [...m.values()].sort((a, b) => a.acct.localeCompare(b.acct) || a.box.localeCompare(b.box));
  }, [f, acctNames]);
  return (
    <div className="col">
      <div className="grid g6">
        {(['A', 'B', 'C', 'D', 'E', 'F'] as Box8949[]).map((b) => (
          <div key={b} className="card stat" style={{ cursor: 'pointer', outline: box === b ? '1px solid var(--accent)' : undefined }} onClick={() => setBox(box === b ? '' : b)} title={BOX_INFO[b]}>
            <div className="label">Box {b} · {f.totals[b].count} rows</div>
            <div className={`value ${cls(f.totals[b].gain)}`} style={{ fontSize: 18 }}>{sUsd(f.totals[b].gain, 0)}</div>
            <div className="sub">{BOX_INFO[b]}</div>
          </div>
        ))}
      </div>
      <Card title={`Form 8949 · ${year}${box ? ` · box ${box}` : ''}`} sub="Code W = wash sale loss disallowed (adjustment in column g). Code B = basis on 1099-B is wrong because the broker could not see a cross-account or option replacement; the corrected basis is in column (e).">
        <DataTable rows={rows} cols={cols} rowKey={(r) => r.realizedId} initialSort={['c', 'asc']} maxHeight={560} empty="No sales of stocks, ETFs, bonds or equity options this year." />
      </Card>
      <Card title="Reconcile with your 1099-B" sub="Totals by account and box — these should match each broker’s 1099-B summary unless a code B row explains the difference">
        <table className="t small">
          <thead><tr><th>Account</th><th>Box</th><th className="num">Rows</th><th className="num">Proceeds</th><th className="num">Cost basis</th><th className="num">Wash sale disallowed</th><th className="num">Gain/(loss)</th></tr></thead>
          <tbody>{recon.map((r) => <tr key={`${r.acct}${r.box}`}><td>{r.acct}</td><td>{r.box}</td><td className="num">{r.n}</td><td className="num">{usd(r.proceeds)}</td><td className="num">{usd(r.cost)}</td><td className="num">{usd(r.wash)}</td><td className="num"><Money v={r.gain} /></td></tr>)}</tbody>
        </table>
        <div className="src" style={{ marginTop: 6 }}>Box A/D rows with no codes may be reported as totals directly on Schedule D lines 1a/8a (see the Schedule D instructions); everything else goes on Form 8949.</div>
      </Card>
    </div>
  );
}

function Form6781View({ f, acctNames, year }: { f: ReturnType<typeof build6781>; acctNames: Record<string, string>; year: number }) {
  return (
    <div className="col">
      <div className="grid g3">
        <Stat label="Section 1256 net (Form 6781 Part I)" value={sUsd(f.total, 0)} tone={f.total} />
        <Stat label="40% short-term → Schedule D line 4" value={sUsd(f.shortTerm40, 0)} tone={f.shortTerm40} />
        <Stat label="60% long-term → Schedule D line 11" value={sUsd(f.longTerm60, 0)} tone={f.longTerm60} />
      </div>
      {f.byAccount.map((a) => (
        <Card key={a.accountId} title={`${acctNames[a.accountId] ?? a.accountId} · ${year}`} sub={`Compare with 1099-B box 11 (aggregate profit or loss on contracts): ${sUsd(a.gain)}`}>
          <table className="t small">
            <thead><tr><th>Contract</th><th>Opened</th><th>Closed / marked</th><th className="num">Proceeds</th><th className="num">Cost</th><th className="num">Gain/(loss)</th><th>Type</th></tr></thead>
            <tbody>{a.rows.map((r) => <tr key={r.id}><td>{r.description}</td><td>{usDate(r.openDate)}</td><td>{usDate(r.dateSold)}</td><td className="num">{usd(r.proceeds)}</td><td className="num">{usd(r.costBasis)}</td><td className="num"><Money v={r.gain} /></td><td>{r.closeType === 'mtm' ? <span className="badge info">Dec 31 mark</span> : r.closeType}</td></tr>)}</tbody>
          </table>
        </Card>
      ))}
      {!f.byAccount.length && <div className="empty">No Section 1256 contracts (index options like SPX/XSP/NDX/RUT/VIX, or futures) this year.</div>}
      <Alert level="info">Open 1256 positions are treated as sold at fair market value on the last business day of the year; next year’s gain or loss is measured from that mark. Enter those settlement prices in Settings → Year-end marks. Source: <a href="https://www.irs.gov/forms-pubs/about-form-6781" target="_blank" rel="noreferrer">IRS Form 6781 and instructions</a>.</Alert>
    </div>
  );
}

function Estimates({ pr, res, update, prior }: { pr: TaxProfile; res: FullTaxResult; update: (p: Partial<TaxProfile>) => void; prior: { r: FullTaxResult } | null }) {
  const est = estimatedPayments(pr, res);
  const py = pr.priorYear;
  return (
    <div className="col">
      <Card title="Prior-year amounts (for the safe harbor)">
        <div className="form-grid">
          <Field label={`${pr.year - 1} total federal tax`}><NumInput value={py?.fedTax} onChange={(v) => update({ priorYear: { fedTax: v ?? 0, caTax: py?.caTax ?? 0, agi: py?.agi ?? 0 } })} /></Field>
          <Field label={`${pr.year - 1} total California tax`}><NumInput value={py?.caTax} onChange={(v) => update({ priorYear: { fedTax: py?.fedTax ?? 0, caTax: v ?? 0, agi: py?.agi ?? 0 } })} /></Field>
          <Field label={`${pr.year - 1} AGI`}><NumInput value={py?.agi} onChange={(v) => update({ priorYear: { fedTax: py?.fedTax ?? 0, caTax: py?.caTax ?? 0, agi: v ?? 0 } })} /></Field>
        </div>
        {prior && <div style={{ marginTop: 8 }}><button className="btn sm" onClick={() => update({ priorYear: { fedTax: prior.r.fed.totalTax, caTax: prior.r.ca.totalTax, agi: prior.r.fed.agi } })}>Fill from the {pr.year - 1} return in this app</button></div>}
      </Card>
      <div className="grid g2">
        {(['fed', 'ca'] as const).map((k) => {
          const e = est[k];
          const per = e.split.map((s) => s * e.requiredAnnual);
          return (
            <Card key={k} title={k === 'fed' ? 'Federal (Form 1040-ES)' : 'California (Form 540-ES)'}>
              <div className="kv" style={{ marginBottom: 10 }}>
                <span>Required annual payment (safe harbor)</span><span>{usd(e.requiredAnnual, 0)}</span>
                <span>Withholding + payments so far</span><span>{usd(k === 'fed' ? res.fed.payments : res.ca.payments, 0)}</span>
                <span><b>Shortfall</b></span><span className={e.shortfall > 0 ? 'neg' : 'pos'}>{usd(e.shortfall, 0)}</span>
              </div>
              <table className="t small">
                <thead><tr><th>Due</th><th className="num">Share</th><th className="num">Installment</th></tr></thead>
                <tbody>{e.dueDates.map((d, i) => <tr key={d}><td>{usDate(d)}</td><td className="num">{pct(e.split[i], 0)}</td><td className="num">{usd(per[i], 0)}</td></tr>)}</tbody>
              </table>
              <div className="src" style={{ marginTop: 6 }}>
                {k === 'fed'
                  ? <>Pay the smaller of 90% of this year’s tax or 100% of last year’s (110% if last year’s AGI was over $150,000). Withholding counts as paid evenly. <a href="https://www.irs.gov/forms-pubs/about-form-1040-es" target="_blank" rel="noreferrer">IRS Form 1040-ES</a>.</>
                  : <>California installments are 30% / 40% / 0% / 30%; safe harbor is the smaller of 90% of this year’s tax or 100% of last year’s (110% if last year’s CA AGI was over $150,000). Due dates on a weekend or holiday move to the next business day. <a href="https://www.ftb.ca.gov/forms/2026/2026-540-es-instructions.html" target="_blank" rel="noreferrer">FTB 2026 Form 540-ES instructions</a>.</>}
              </div>
            </Card>
          );
        })}
      </div>
    </div>
  );
}

function WhatIf({ pr, update, res, base, rates }: { pr: TaxProfile; update: (p: Partial<TaxProfile>) => void; res: FullTaxResult; base: FullTaxResult; rates: ReturnType<typeof marginalRates> }) {
  const w = (k: keyof TaxProfile['whatIf'], label: string, hint: string) => (
    <Field label={label} hint={hint}><NumInput value={pr.whatIf[k]} onChange={(v) => update({ whatIf: { ...pr.whatIf, [k]: v ?? 0 } })} /></Field>
  );
  const dF = res.fed.totalTax - base.fed.totalTax;
  const dC = res.ca.totalTax - base.ca.totalTax;
  return (
    <div className="col">
      <Card title="What if I…" sub="Add hypothetical gains (negative = losses) to see the tax effect before you trade">
        <div className="form-grid">
          {w('st', 'Extra short-term gain', 'e.g. selling a lot held < 1 year')}
          {w('lt', 'Extra long-term gain', 'held > 1 year')}
          {w('s1256', 'Extra Section 1256 gain', 'index options/futures, 60/40')}
          {w('ordinary', 'Extra ordinary income', 'bonus, side income')}
        </div>
        <div className="grid g3" style={{ marginTop: 12 }}>
          <Stat label="Federal change" value={sUsd(dF, 0)} tone={-dF} />
          <Stat label="California change" value={sUsd(dC, 0)} tone={-dC} />
          <Stat label="Total change" value={sUsd(dF + dC, 0)} tone={-(dF + dC)} sub={pr.whatIf.st + pr.whatIf.lt + pr.whatIf.s1256 + pr.whatIf.ordinary ? `${pct((dF + dC) / (pr.whatIf.st + pr.whatIf.lt + pr.whatIf.s1256 + pr.whatIf.ordinary), 1)} of the amount` : undefined} />
        </div>
      </Card>
      <Card title="Your marginal rates (federal + California, on the next $1,000)">
        <div className="grid g6">
          <Stat label="Short-term gain" value={pct(rates.shortTerm, 1)} />
          <Stat label="Long-term gain" value={pct(rates.longTerm, 1)} />
          <Stat label="Section 1256 gain" value={pct(rates.section1256, 1)} />
          <Stat label="Ordinary income" value={pct(rates.ordinary, 1)} />
          <Stat label="Saved per $ ST loss" value={pct(rates.harvestST, 1)} />
          <Stat label="Saved per $ LT loss" value={pct(rates.harvestLT, 1)} />
        </div>
        <div className="src" style={{ marginTop: 6 }}>Includes NIIT, bracket changes, deduction phase-downs and the $3,000 loss limit at your current numbers.</div>
      </Card>
    </div>
  );
}

function Sources({ res }: { res: FullTaxResult }) {
  return (
    <div className="col">
      <Card title="Where the numbers come from">
        <ul className="small" style={{ lineHeight: 1.7, margin: 0, paddingLeft: 18 }}>
          {[...res.fed.params.sources, ...res.ca.params.sources].map((s) => <li key={s.url + s.label}><a href={s.url} target="_blank" rel="noreferrer">{s.label}</a>{s.note && <span className="faint"> — {s.note}</span>}</li>)}
          <li><a href="https://www.irs.gov/publications/p550" target="_blank" rel="noreferrer">IRS Publication 550</a> — holding period, wash sales, options, Section 1256, T-bills</li>
          <li><a href="https://www.irs.gov/instructions/i8949" target="_blank" rel="noreferrer">Instructions for Form 8949</a> — boxes A–F, codes W and B</li>
          <li><a href="https://www.ftb.ca.gov/file/personal/income-types/capital-gains-and-losses.html" target="_blank" rel="noreferrer">FTB: Capital gains and losses</a> — CA taxes capital gains as ordinary income</li>
          <li><a href="https://www.ftb.ca.gov/forms/2024/2024-540-ca-instructions.html" target="_blank" rel="noreferrer">FTB Instructions for Schedule CA (540)</a> — US obligation interest subtraction, HSA add-back</li>
          <li><a href="https://www.ftb.ca.gov/forms/2025/2025-1001-publication.pdf" target="_blank" rel="noreferrer">FTB Publication 1001 (2025)</a> — California adjustments (HSA non-conformity)</li>
        </ul>
      </Card>
      <Card title="Method">
        <ul className="small muted" style={{ lineHeight: 1.7, margin: 0, paddingLeft: 18 }}>
          <li>Federal tax uses the Qualified Dividends and Capital Gain Tax Worksheet; under $100,000 of taxable income the IRS Tax Table midpoint rule is applied so results match the printed table.</li>
          <li>Schedule D nets short- and long-term results including 40/60 of Section 1256, applies carryovers, limits a net loss to $3,000 ($1,500 MFS) and computes next year’s carryover with the Capital Loss Carryover Worksheet.</li>
          <li>California starts from federal AGI and applies Schedule CA differences: Treasury interest out, out-of-state muni interest in, HSA deduction added back, CA wages, separate CA loss carryovers. All capital gains are taxed at ordinary CA rates; exemption credits phase out above the AGI threshold; 1% behavioral-health tax over $1,000,000.</li>
          <li>Cost basis per lot follows your lot method (FIFO default, or specific lots chosen per sale) and includes fees, option premiums from exercise/assignment, and wash-sale adjustments.</li>
        </ul>
      </Card>
    </div>
  );
}
