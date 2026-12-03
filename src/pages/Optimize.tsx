import { useEffect, useMemo, useState } from 'react';
import { ResponsiveContainer, ScatterChart, Scatter, XAxis, YAxis, CartesianGrid, Tooltip, ZAxis } from 'recharts';
import { useStore } from '../store';
import { api } from '../api';
import { Card, Tabs, Stat, Field, NumInput, Legend, Alert, DataTable, Money, Seg, type Col } from '../components/ui';
import { axis, grid, tip } from '../charts/rc';
import { buildPositions, harvestCandidates, longTermSoon, type HarvestCandidate } from '../../shared/analytics/portfolio';
import { covarianceMatrix, correlation, optimize, efficientFrontier, randomPortfolios, portStats } from '../../shared/analytics/forecast';
import { defaultProfile, marginalRates, summarizeInvestments, type TaxProfile } from '../../shared/tax/compute';
import { describeInstrument, resolveInstrument, isEquityLike, underlyingOf } from '../../shared/instruments';
import { addDays, yearOf } from '../../shared/dates';
import { usd, sUsd, pct, num, usDate, SERIES } from '../format';

type Tab = 'frontier' | 'rebalance' | 'harvest' | 'lt';

export function Optimize() {
  const params = new URLSearchParams(location.hash.split('?')[1] ?? '');
  const [tab, setTab] = useState<Tab>((params.get('tab') as Tab) ?? 'frontier');
  return (
    <div>
      <div className="page-head"><h1>Optimize</h1></div>
      <Tabs value={tab} onChange={setTab} tabs={[['frontier', 'Allocation (efficient frontier)'], ['rebalance', 'Rebalance'], ['harvest', 'Tax-loss harvesting'], ['lt', 'Wait for long-term']]} />
      {tab === 'frontier' && <Frontier />}
      {tab === 'rebalance' && <Rebalance />}
      {tab === 'harvest' && <Harvest />}
      {tab === 'lt' && <LongTerm />}
    </div>
  );
}

function useTaxRates() {
  const { state, ledger, asOf } = useStore();
  return useMemo(() => {
    const year = yearOf(asOf);
    const pr: TaxProfile = (state!.taxProfiles[String(year)] as TaxProfile | undefined) ?? defaultProfile(year, state!.settings.defaultFilingStatus ?? 'single');
    const inv = summarizeInvestments(ledger?.realized ?? [], ledger?.income ?? [], year);
    return { rates: marginalRates(pr, inv), hasProfile: !!state!.taxProfiles[String(year)], year };
  }, [state, ledger, asOf]);
}

function useEquityPositions() {
  const { state, ledger, prices, asOf } = useStore();
  return useMemo(() => (ledger ? buildPositions(ledger, prices, state!.instruments, asOf) : []).filter((p) => isEquityLike(p.inst.assetClass) && p.side === 'long'), [ledger, prices, state, asOf]);
}

function Frontier() {
  const { state, reload } = useStore();
  const positions = useEquityPositions();
  const held = useMemo(() => {
    const m = new Map<string, number>();
    for (const p of positions) m.set(p.symbol, (m.get(p.symbol) ?? 0) + (p.marketValue ?? p.basis));
    return m;
  }, [positions]);
  const [extra, setExtra] = useState<string[]>([]);
  const [add, setAdd] = useState('');
  const universe = useMemo(() => [...new Set([...held.keys(), ...extra])].sort(), [held, extra]);
  const [cap, setCap] = useState(40);
  const [shrink, setShrink] = useState(50);
  const [lookback, setLookback] = useState<'1y' | '3y' | '5y'>('3y');
  const rf = state!.settings.riskFreeRate ?? 0.04;
  const [hist, setHist] = useState<Record<string, { date: string; close: number }[]>>({});
  const [err, setErr] = useState<string[]>([]);
  const key = universe.join(',');
  useEffect(() => {
    let alive = true;
    (async () => {
      const out: typeof hist = {};
      const e: string[] = [];
      await Promise.all(universe.map(async (s) => {
        try { const h = await api.history(s, lookback === '3y' ? '5y' : lookback, '1d'); out[s] = h.candles.map((c) => ({ date: new Date(c.time * 1000).toISOString().slice(0, 10), close: c.close })); } catch (x) { e.push(`${s}: ${(x as Error).message}`); }
      }));
      if (alive) { setHist(out); setErr(e); }
    })();
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, lookback]);

  const model = useMemo(() => {
    const syms = universe.filter((s) => (hist[s]?.length ?? 0) > 120);
    if (syms.length < 2) return null;
    const cutoff = addDays(new Date().toISOString().slice(0, 10), lookback === '1y' ? -365 : lookback === '3y' ? -1095 : -1826);
    const sets = syms.map((s) => new Map(hist[s].filter((x) => x.date >= cutoff).map((x) => [x.date, x.close])));
    const dates = [...sets[0].keys()].filter((d) => sets.every((m) => m.has(d))).sort();
    if (dates.length < 60) return null;
    const rets = sets.map((m) => dates.slice(1).map((d, i) => m.get(d)! / m.get(dates[i])! - 1));
    const cov = covarianceMatrix(rets);
    const hm = rets.map((r) => (r.reduce((a, b) => a + b, 0) / r.length) * 252);
    const avg = hm.reduce((a, b) => a + b, 0) / hm.length;
    const mu = hm.map((m) => (1 - shrink / 100) * m + (shrink / 100) * avg);
    const c = Math.max(cap / 100, 1 / syms.length + 1e-6);
    const minV = optimize(mu, cov, { objective: 'minVar', cap: c });
    const maxS = optimize(mu, cov, { objective: 'maxSharpe', cap: c, rf });
    const tot = syms.reduce((s, x) => s + (held.get(x) ?? 0), 0);
    const cur = syms.map((s) => (tot ? (held.get(s) ?? 0) / tot : 1 / syms.length));
    return {
      syms, mu, hm, cov, corr: correlation(cov), dates,
      minV, maxS, cur,
      sMin: portStats(minV, mu, cov, rf), sMax: portStats(maxS, mu, cov, rf), sCur: portStats(cur, mu, cov, rf),
      frontier: efficientFrontier(mu, cov, c, rf, 30).map((p) => ({ vol: p.vol * 100, ret: p.ret * 100 })),
      cloud: randomPortfolios(mu, cov, 1200, rf).map((p) => ({ vol: p.vol * 100, ret: p.ret * 100 })),
    };
  }, [universe, hist, lookback, shrink, cap, rf, held]);

  const saveTargets = async (w: number[]) => {
    if (!model) return;
    for (let i = 0; i < model.syms.length; i++) {
      const s = model.syms[i];
      await api.saveInstrument({ ...resolveInstrument(s, state!.instruments), ...(state!.instruments[s] ?? {}), symbol: s, targetWeight: Math.round(w[i] * 10000) / 10000 });
    }
    await reload();
  };

  return (
    <div className="col">
      <Card>
        <div className="row">
          <span className="faint">Universe:</span>
          <div className="chips">{universe.map((s) => <span key={s} className="chip">{s}{!held.has(s) && <button onClick={() => setExtra(extra.filter((x) => x !== s))} aria-label={`Remove ${s}`}>✕</button>}</span>)}</div>
          <form onSubmit={(e) => { e.preventDefault(); const s = add.trim().toUpperCase(); if (s && !universe.includes(s)) setExtra([...extra, s]); setAdd(''); }}><input value={add} onChange={(e) => setAdd(e.target.value)} placeholder="+ symbol to consider" style={{ width: 140 }} /></form>
        </div>
        <div className="form-grid" style={{ marginTop: 10 }}>
          <Field label="History"><Seg value={lookback} onChange={setLookback} options={[['1y', '1Y'], ['3y', '3Y'], ['5y', '5Y']]} /></Field>
          <Field label={`Max weight per holding: ${cap}%`}><input type="range" min={5} max={100} step={5} value={cap} onChange={(e) => setCap(Number(e.target.value))} /></Field>
          <Field label={`Shrink returns toward average: ${shrink}%`} hint="Past returns are noisy; shrinking reduces extreme bets"><input type="range" min={0} max={100} step={10} value={shrink} onChange={(e) => setShrink(Number(e.target.value))} /></Field>
          <Field label="Risk-free rate"><span>{pct(rf, 2)} <span className="faint">(Settings)</span></span></Field>
        </div>
      </Card>
      {err.length > 0 && <Alert>No history for {err.join('; ')}</Alert>}
      {!model ? <div className="empty">Need at least two stocks/ETFs with overlapping price history. Add symbols above.</div> : (
        <>
          <div className="grid g3">
            <Stat label="Your current mix" value={`${pct(model.sCur.ret, 1)} return / ${pct(model.sCur.vol, 1)} risk`} sub={`Sharpe ${num(model.sCur.sharpe, 2)}`} />
            <Stat label="Max Sharpe" value={`${pct(model.sMax.ret, 1)} / ${pct(model.sMax.vol, 1)}`} sub={`Sharpe ${num(model.sMax.sharpe, 2)}`} />
            <Stat label="Minimum variance" value={`${pct(model.sMin.ret, 1)} / ${pct(model.sMin.vol, 1)}`} sub={`Sharpe ${num(model.sMin.sharpe, 2)}`} />
          </div>
          <div className="grid" style={{ gridTemplateColumns: '3fr 2fr' }}>
            <Card title="Risk vs return" sub={`Annualized from ${model.dates.length} common trading days; long-only, ≤ ${cap}% per holding`}>
              <Legend items={[{ label: 'Random mixes', color: '#707074' }, { label: 'Efficient frontier', color: SERIES[0] }, { label: 'Current', color: SERIES[1] }, { label: 'Max Sharpe', color: SERIES[2] }, { label: 'Min variance', color: SERIES[3] }]} />
              <div style={{ height: 360 }}>
                <ResponsiveContainer>
                  <ScatterChart margin={{ top: 10, right: 10, left: 4, bottom: 10 }}>
                    <CartesianGrid {...grid} vertical />
                    <XAxis type="number" dataKey="vol" name="Risk" unit="%" {...axis} domain={['auto', 'auto']} label={{ value: 'Volatility (annual)', fill: '#9c9c9c', fontSize: 11, position: 'insideBottom', offset: -4 }} />
                    <YAxis type="number" dataKey="ret" name="Return" unit="%" {...axis} domain={['auto', 'auto']} width={50} />
                    <ZAxis range={[14, 14]} />
                    <Tooltip {...tip} formatter={(v, n) => [`${Number(v).toFixed(2)}%`, n]} />
                    <Scatter name="Random" data={model.cloud} fill="#707074" fillOpacity={0.35} isAnimationActive={false} />
                    <Scatter name="Frontier" data={model.frontier} fill={SERIES[0]} line={{ stroke: SERIES[0], strokeWidth: 2 }} isAnimationActive={false} />
                    <Scatter name="Current" data={[{ vol: model.sCur.vol * 100, ret: model.sCur.ret * 100 }]} fill={SERIES[1]} shape="diamond" isAnimationActive={false} />
                    <Scatter name="Max Sharpe" data={[{ vol: model.sMax.vol * 100, ret: model.sMax.ret * 100 }]} fill={SERIES[2]} shape="star" isAnimationActive={false} />
                    <Scatter name="Min variance" data={[{ vol: model.sMin.vol * 100, ret: model.sMin.ret * 100 }]} fill={SERIES[3]} shape="triangle" isAnimationActive={false} />
                  </ScatterChart>
                </ResponsiveContainer>
              </div>
            </Card>
            <Card title="Weights" actions={<><button className="btn sm" onClick={() => saveTargets(model.maxS)}>Use max-Sharpe as targets</button><button className="btn sm" onClick={() => saveTargets(model.minV)}>Use min-var</button></>}>
              <table className="t small">
                <thead><tr><th>Symbol</th><th className="num">Exp. ret.</th><th className="num">Vol</th><th className="num">Current</th><th className="num">Max Sharpe</th><th className="num">Min var</th><th className="num">Target</th></tr></thead>
                <tbody>
                  {model.syms.map((s, i) => (
                    <tr key={s}>
                      <td>{s}</td>
                      <td className="num" title={`Historical ${pct(model.hm[i], 1)}`}>{pct(model.mu[i], 1)}</td>
                      <td className="num">{pct(Math.sqrt(model.cov[i][i]), 1)}</td>
                      <td className="num">{pct(model.cur[i], 1)}</td>
                      <td className="num">{pct(model.maxS[i], 1)}</td>
                      <td className="num">{pct(model.minV[i], 1)}</td>
                      <td className="num faint">{state!.instruments[s]?.targetWeight !== undefined ? pct(state!.instruments[s].targetWeight, 1) : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <h3 style={{ margin: '14px 0 6px' }}>Correlation</h3>
              <div className="table-wrap">
                <table className="t small">
                  <thead><tr><th />{model.syms.map((s) => <th key={s} className="num">{s}</th>)}</tr></thead>
                  <tbody>
                    {model.syms.map((s, i) => (
                      <tr key={s}><td>{s}</td>{model.corr[i].map((c, j) => <td key={j} className="num" style={{ background: c >= 0 ? `rgba(51,140,237,${Math.abs(c) * 0.5})` : `rgba(231,102,36,${Math.abs(c) * 0.5})` }}>{c.toFixed(2)}</td>)}</tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          </div>
          <div className="src">Mean-variance optimization (Markowitz). Expected returns from history are unreliable; treat output as a risk-budgeting aid, not a forecast.</div>
        </>
      )}
    </div>
  );
}

function Rebalance() {
  const { state, ledger, prices, asOf } = useStore();
  const positions = useEquityPositions();
  const { rates, hasProfile } = useTaxRates();
  const [cashAdd, setCashAdd] = useState(0);
  const rows = useMemo(() => {
    const bySym = new Map<string, { value: number; st: number; lt: number; price?: number }>();
    for (const p of positions) {
      const o = bySym.get(p.symbol) ?? { value: 0, st: 0, lt: 0, price: p.price };
      o.value += p.marketValue ?? 0;
      o.st += p.unrealizedST ?? 0;
      o.lt += p.unrealizedLT ?? 0;
      bySym.set(p.symbol, o);
    }
    for (const [s, i] of Object.entries(state!.instruments)) if (i.targetWeight !== undefined && !bySym.has(s)) bySym.set(s, { value: 0, st: 0, lt: 0, price: prices[s]?.price });
    const total = [...bySym.values()].reduce((a, b) => a + b.value, 0) + cashAdd;
    return [...bySym.entries()].map(([s, o]) => {
      const tw = state!.instruments[s]?.targetWeight;
      const target = tw !== undefined ? tw * total : undefined;
      const trade = target !== undefined ? target - o.value : undefined;
      // Tax if selling: pro-rata share of unrealized gains (long-term lots first is usually cheaper — use Specific lots when you trade).
      const frac = trade !== undefined && trade < 0 && o.value > 0 ? Math.min(1, -trade / o.value) : 0;
      const tax = frac ? Math.max(0, o.st * frac) * rates.shortTerm + Math.max(0, o.lt * frac) * rates.longTerm : 0;
      return { s, ...o, weight: total ? o.value / total : 0, tw, target, trade, shares: trade !== undefined && o.price ? trade / o.price : undefined, tax };
    }).sort((a, b) => b.value - a.value);
  }, [positions, state, prices, cashAdd, rates]);
  type R = (typeof rows)[number];
  const cols: Col<R>[] = [
    { key: 's', label: 'Symbol', render: (r) => r.s, sort: (r) => r.s },
    { key: 'v', label: 'Value', num: true, render: (r) => usd(r.value, 0), sort: (r) => r.value },
    { key: 'w', label: 'Weight', num: true, render: (r) => pct(r.weight, 1), sort: (r) => r.weight },
    { key: 't', label: 'Target', num: true, render: (r) => (r.tw !== undefined ? pct(r.tw, 1) : <span className="faint">not set</span>), sort: (r) => r.tw ?? -1 },
    { key: 'tr', label: 'Trade', num: true, render: (r) => (r.trade !== undefined ? <Money v={r.trade} digits={0} /> : ''), sort: (r) => r.trade ?? 0 },
    { key: 'sh', label: 'Shares', num: true, render: (r) => (r.shares !== undefined ? `${r.shares >= 0 ? 'Buy' : 'Sell'} ${num(Math.abs(r.shares), 2)}` : '') },
    { key: 'tax', label: 'Est. tax on sale', num: true, title: 'Pro-rata share of unrealized short-/long-term gains × your marginal Fed+CA rates', render: (r) => (r.tax ? usd(r.tax, 0) : ''), sort: (r) => r.tax },
  ];
  const totalTax = rows.reduce((s, r) => s + r.tax, 0);
  void ledger; void asOf;
  return (
    <div className="col">
      {!rows.some((r) => r.tw !== undefined) && <Alert level="info">No targets yet. Set them from the Allocation tab (“Use max-Sharpe as targets”) or per symbol in Settings → Instruments.</Alert>}
      {!hasProfile && <Alert>Tax estimates use a default Single profile with no wages. Enter your income on the Taxes page for accurate marginal rates.</Alert>}
      <div className="grid g4">
        <Field label="New cash to invest ($)"><NumInput value={cashAdd} onChange={(v) => setCashAdd(v ?? 0)} /></Field>
        <Stat label="Est. tax from rebalancing sells" value={usd(totalTax, 0)} />
        <Stat label="Marginal rate · short-term" value={pct(rates.shortTerm, 1)} sub="federal + California" />
        <Stat label="Marginal rate · long-term" value={pct(rates.longTerm, 1)} sub="federal + California" />
      </div>
      <Card><DataTable rows={rows} cols={cols} rowKey={(r) => r.s} initialSort={['v', 'desc']} /></Card>
      <div className="src">Tip: rebalance with new cash or inside IRAs first to avoid realizing gains; when selling in taxable accounts pick specific lots (highest cost / long-term) on the transaction form.</div>
    </div>
  );
}

function Harvest() {
  const { state, ledger, prices, asOf } = useStore();
  const { rates, hasProfile } = useTaxRates();
  const list = useMemo(() => (ledger ? harvestCandidates(ledger, state!.txns, prices, state!.instruments, asOf, state!.accounts) : []), [ledger, state, prices, asOf]);
  const acctName = Object.fromEntries(state!.accounts.map((a) => [a.id, a.name]));
  const iraIds = new Set(state!.accounts.filter((a) => a.type !== 'taxable').map((a) => a.id));
  const total = list.reduce((s, h) => s + h.unrealized, 0);
  const saved = list.reduce((s, h) => s + -h.unrealized * (h.term === 'ST' ? rates.harvestST : rates.harvestLT), 0);
  const cols: Col<HarvestCandidate>[] = [
    { key: 's', label: 'Lot', render: (h) => describeInstrument(resolveInstrument(h.symbol, state!.instruments)), sort: (h) => h.symbol },
    { key: 'a', label: 'Account', render: (h) => acctName[h.accountId] },
    { key: 'd', label: 'Acquired', render: (h) => usDate(h.lot.openDate), sort: (h) => h.lot.openDate },
    { key: 'q', label: 'Qty', num: true, render: (h) => h.lot.qty },
    { key: 'u', label: 'Unrealized loss', num: true, render: (h) => <Money v={h.unrealized} digits={0} />, sort: (h) => h.unrealized },
    { key: 't', label: 'Term', render: (h) => <span className={`badge ${h.term === 'LT' ? 'good' : ''}`}>{h.term}</span> },
    { key: 'sv', label: 'Est. tax saved', num: true, title: 'Loss × marginal Fed+CA rate on that type of gain (assumes the loss offsets gains or the $3,000 ordinary-income allowance)', render: (h) => usd(-h.unrealized * (h.term === 'ST' ? rates.harvestST : rates.harvestLT), 0), sort: (h) => h.unrealized },
    { key: 'w', label: 'Wash-sale risk', render: (h) => (h.washRisk.length ? <span className="badge bad" title={`Bought ${underlyingOf(resolveInstrument(h.symbol, state!.instruments))} (or options on it) on ${h.washRisk.map(usDate).join(', ')}`}>bought within 30 days — wait until {usDate(h.safeAfter!)}</span> : <span className="badge good">none found</span>) },
    { key: 'n', label: "Don't rebuy before", render: () => usDate(addDays(asOf, 31)) },
  ];
  return (
    <div className="col">
      {!hasProfile && <Alert>Tax savings use a default Single profile. Enter your income on the Taxes page for accurate rates.</Alert>}
      <div className="grid g4">
        <Stat label="Harvestable losses" value={sUsd(total, 0)} tone={total} sub={`${list.length} lots in taxable accounts`} />
        <Stat label="Est. tax saved (Fed + CA)" value={usd(saved, 0)} sub="at current marginal rates" />
        <Stat label="Saved per $1 of short-term loss" value={pct(rates.harvestST, 1)} />
        <Stat label="Saved per $1 of long-term loss" value={pct(rates.harvestLT, 1)} />
      </div>
      <Card><DataTable rows={list} cols={cols} rowKey={(h) => h.lot.id} initialSort={['u', 'asc']} empty="No lots with unrealized losses in taxable accounts." /></Card>
      <Alert level="info">
        Wash-sale rule: the loss is disallowed if you buy the same or a substantially identical security — including call options on it — within 30 days before or after the sale, in any account you control. Buying it in an IRA/Roth disallows the loss permanently.
        {iraIds.size > 0 && ' Check your retirement accounts’ automatic investments and dividend reinvestment.'} California applies the same rule (R&TC §18031 adopts IRC Subchapter O, which includes §1091).
        Sources: <a href="https://www.irs.gov/publications/p550" target="_blank" rel="noreferrer">IRS Publication 550, “Wash Sales”</a>; <a href="https://law.justia.com/codes/california/2005/rtc/18031-18044.html" target="_blank" rel="noreferrer">Cal. R&TC §18031</a>; <a href="https://ota.ca.gov/wp-content/uploads/sites/54/2026/04/L.-Coleman.pdf" target="_blank" rel="noreferrer">CA Office of Tax Appeals, Appeal of L. Coleman (2026)</a>.
      </Alert>
    </div>
  );
}

function LongTerm() {
  const { state, ledger, prices, asOf } = useStore();
  const { rates } = useTaxRates();
  const list = useMemo(() => (ledger ? longTermSoon(ledger, prices, state!.instruments, asOf, 120) : []), [ledger, prices, state, asOf]);
  type L = (typeof list)[number];
  const cols: Col<L>[] = [
    { key: 's', label: 'Lot', render: (x) => describeInstrument(resolveInstrument(x.lot.symbol, state!.instruments)) },
    { key: 'a', label: 'Acquired', render: (x) => usDate(x.lot.openDate) },
    { key: 'q', label: 'Qty', num: true, render: (x) => x.lot.qty },
    { key: 'l', label: 'Long-term on', render: (x) => `${usDate(x.longTermDate)} (${x.daysLeft}d)`, sort: (x) => x.daysLeft },
    { key: 'u', label: 'Unrealized gain', num: true, render: (x) => <Money v={x.unrealized} digits={0} />, sort: (x) => x.unrealized ?? 0 },
    { key: 'sv', label: 'Tax saved by waiting', num: true, title: 'Gain × (short-term − long-term marginal Fed+CA rate)', render: (x) => usd((x.unrealized ?? 0) * Math.max(0, rates.shortTerm - rates.longTerm), 0) },
  ];
  return (
    <div className="col">
      <div className="grid g3">
        <Stat label="Short-term marginal rate" value={pct(rates.shortTerm, 1)} sub="federal + CA" />
        <Stat label="Long-term marginal rate" value={pct(rates.longTerm, 1)} sub="federal + CA (CA has no lower rate)" />
        <Stat label="Lots turning long-term in 120 days" value={String(list.length)} />
      </div>
      <Card><DataTable rows={list} cols={cols} rowKey={(x) => x.lot.id} initialSort={['l', 'asc']} empty="No gaining lots turn long-term in the next 120 days." /></Card>
      <div className="src">A lot is long-term when sold more than one year after acquisition (IRS Pub. 550, “Holding Period”). California taxes all capital gains as ordinary income (<a href="https://www.ftb.ca.gov/file/personal/income-types/capital-gains-and-losses.html" target="_blank" rel="noreferrer">FTB: Capital gains and losses</a>), so only the federal rate drops.</div>
    </div>
  );
}
