import { useEffect, useMemo, useState } from 'react';
import { ResponsiveContainer, BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ReferenceLine, Cell } from 'recharts';
import { useStore } from '../store';
import { api } from '../api';
import { Card, Stat, Seg, Alert, DataTable, Money, Legend, type Col } from '../components/ui';
import { TimeChart, type TSeries } from '../charts/TimeChart';
import { axis, grid, tip, compactUsd } from '../charts/rc';
import { equityCurve, riskStats, maxDrawdown, realizedBy, type PriceHistory } from '../../shared/analytics/portfolio';
import { resolveInstrument, underlyingOf } from '../../shared/instruments';
import { daysBetween, yearOf, addDays } from '../../shared/dates';
import { usd, sUsd, pct, sPct, num, SERIES, cls } from '../format';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Loads daily closes for every stock/ETF/fund ever held plus the benchmark (cached server-side for 12h). */
function useHistories(symbols: string[], firstDate: string | undefined, asOf: string) {
  const [hist, setHist] = useState<PriceHistory>({});
  const [errors, setErrors] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const key = symbols.join(',');
  useEffect(() => {
    if (!symbols.length || !firstDate) return;
    let alive = true;
    const days = daysBetween(firstDate, asOf);
    const range = days < 360 ? '1y' : days < 720 ? '2y' : days < 1800 ? '5y' : days < 3600 ? '10y' : 'max';
    setLoading(true);
    (async () => {
      const out: PriceHistory = {};
      const errs: string[] = [];
      const queue = [...symbols];
      await Promise.all(Array.from({ length: 4 }, async () => {
        while (queue.length) {
          const s = queue.shift()!;
          try {
            const h = await api.history(s, range, '1d');
            out[s] = h.candles.map((c) => ({ date: new Date(c.time * 1000).toISOString().slice(0, 10), close: c.close }));
          } catch (e) { errs.push(`${s}: ${(e as Error).message}`); }
        }
      }));
      if (alive) { setHist(out); setErrors(errs); setLoading(false); }
    })();
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, firstDate, asOf]);
  return { hist, errors, loading };
}

export function Performance() {
  const { state, ledger, asOf } = useStore();
  const [acct, setAcct] = useState('');
  const [period, setPeriod] = useState<'ytd' | '1y' | '3y' | 'all'>('all');
  const bench = state!.settings.benchmark || 'SPY';
  const rf = state!.settings.riskFreeRate ?? 0.04;
  const accounts = useMemo(() => state!.accounts.filter((a) => !acct || a.id === acct), [state, acct]);
  const txns = useMemo(() => state!.txns.filter((t) => accounts.some((a) => a.id === t.accountId)), [state, accounts]);
  const firstDate = useMemo(() => txns.map((t) => t.date).sort()[0], [txns]);
  const symbols = useMemo(() => {
    const s = new Set<string>([bench]);
    for (const t of txns) {
      const i = resolveInstrument(t.symbol, state!.instruments);
      if (t.symbol === 'CASH') continue;
      if (i.assetClass === 'option') { if (!i.cashSettled) s.add(underlyingOf(i)); continue; }
      if (i.assetClass === 'bond') continue;
      s.add(t.symbol);
    }
    return [...s].sort();
  }, [txns, state, bench]);
  const { hist, errors, loading } = useHistories(symbols, firstDate, asOf);

  const from = period === 'ytd' ? `${yearOf(asOf)}-01-01` : period === '1y' ? addDays(asOf, -365) : period === '3y' ? addDays(asOf, -1095) : firstDate ?? asOf;
  const curve = useMemo(() => (firstDate && Object.keys(hist).length ? equityCurve(txns, state!.instruments, hist, firstDate, asOf, accounts) : []), [txns, state, hist, firstDate, asOf, accounts]);

  const analysis = useMemo(() => {
    const tradingDays = new Set((hist[bench] ?? []).map((x) => x.date));
    const pts = curve.filter((p) => p.date >= from && (tradingDays.size ? tradingDays.has(p.date) : true));
    if (pts.length < 3) return null;
    const base = pts[0].twrIndex;
    const idx = pts.map((p) => p.twrIndex / base);
    const daily = idx.slice(1).map((v, i) => v / idx[i] - 1);
    const bmap = new Map((hist[bench] ?? []).map((x) => [x.date, x.close]));
    let last = NaN;
    const bpx = pts.map((p) => { const v = bmap.get(p.date); if (v !== undefined) last = v; return last; });
    const b0 = bpx.find((x) => isFinite(x)) ?? NaN;
    const bIdx = bpx.map((v) => v / b0);
    const bDaily = bIdx.slice(1).map((v, i) => (isFinite(v) && isFinite(bIdx[i]) ? v / bIdx[i] - 1 : 0));
    const stats = riskStats(daily, rf, bDaily);
    const bStats = riskStats(bDaily, rf);
    const dd = maxDrawdown(idx);
    // Monthly returns grid from the TWR index.
    const monthly = new Map<string, number>();
    let prevEnd = idx[0];
    for (let i = 1; i < pts.length; i++) {
      const ym = pts[i].date.slice(0, 7);
      const nextYm = pts[i + 1]?.date.slice(0, 7);
      if (nextYm !== ym) { monthly.set(ym, idx[i] / prevEnd - 1); prevEnd = idx[i]; }
    }
    return { pts, idx, bIdx, daily, stats, bStats, dd, monthly };
  }, [curve, from, hist, bench, rf]);

  const series = useMemo<TSeries[]>(() => analysis ? [
    { id: 'p', label: 'Portfolio (time-weighted)', color: SERIES[0], data: analysis.pts.map((p, i) => ({ time: p.date, value: (analysis.idx[i] - 1) * 100 })) },
    { id: 'b', label: bench, color: SERIES[1], dashed: true, data: analysis.pts.map((p, i) => ({ time: p.date, value: (analysis.bIdx[i] - 1) * 100 })) },
  ] : [], [analysis, bench]);
  const valueSeries = useMemo<TSeries[]>(() => analysis ? [
    { id: 'v', label: 'Market value', color: SERIES[0], kind: 'area', data: analysis.pts.map((p) => ({ time: p.date, value: p.value })) },
    { id: 'i', label: 'Net invested', color: SERIES[3], dashed: true, data: analysis.pts.map((p) => ({ time: p.date, value: p.invested })) },
  ] : [], [analysis]);
  const ddSeries = useMemo<TSeries[]>(() => analysis ? [
    { id: 'dd', label: 'Drawdown', color: '#eb6263', kind: 'baseline', baseValue: 0, data: analysis.pts.map((p, i) => ({ time: p.date, value: analysis.dd.series[i] * 100 })) },
  ] : [], [analysis]);

  // Realized results (tax view)
  const realized = useMemo(() => (ledger?.realized ?? []).filter((r) => accounts.some((a) => a.id === r.accountId)), [ledger, accounts]);
  const byYear = useMemo(() => [...realizedBy(realized.filter((r) => r.taxable), (r) => String(yearOf(r.dateSold))).entries()].map(([k, v]) => ({ k, ...v })).sort((a, b) => a.k.localeCompare(b.k)), [realized]);
  const bySym = useMemo(() => [...realizedBy(realized, (r) => r.underlying || r.symbol).entries()].map(([k, v]) => ({ k, ...v })), [realized]);
  const income = useMemo(() => {
    const m = new Map<string, { k: string; dividends: number; interest: number }>();
    for (const e of ledger?.income ?? []) {
      if (!accounts.some((a) => a.id === e.accountId) || e.kind === 'fee' || e.kind === 'roc') continue;
      const k = e.date.slice(0, 7);
      const o = m.get(k) ?? { k, dividends: 0, interest: 0 };
      if (e.kind === 'dividend') o.dividends += e.amount; else o.interest += e.amount;
      m.set(k, o);
    }
    return [...m.values()].sort((a, b) => a.k.localeCompare(b.k)).slice(-36);
  }, [ledger, accounts]);

  type S = (typeof bySym)[number];
  const symCols: Col<S>[] = [
    { key: 'k', label: 'Symbol', render: (r) => <a href={`#/charts?symbol=${r.k}`}>{r.k}</a>, sort: (r) => r.k },
    { key: 'n', label: 'Closed lots', num: true, render: (r) => r.count, sort: (r) => r.count },
    { key: 'w', label: 'Win %', num: true, render: (r) => pct(r.wins / r.count, 0), sort: (r) => r.wins / r.count },
    { key: 'st', label: 'Short-term', num: true, render: (r) => <Money v={r.st} />, sort: (r) => r.st },
    { key: 'lt', label: 'Long-term', num: true, render: (r) => <Money v={r.lt} />, sort: (r) => r.lt },
    { key: 's', label: '1256', num: true, render: (r) => <Money v={r.s1256} />, sort: (r) => r.s1256 },
    { key: 'g', label: 'Total', num: true, render: (r) => <Money v={r.gain} />, sort: (r) => r.gain },
  ];
  const years = analysis ? [...new Set([...analysis.monthly.keys()].map((k) => k.slice(0, 4)))].sort().reverse() : [];

  return (
    <div>
      <div className="page-head">
        <h1>Performance</h1>
        <div className="spacer" />
        <select value={acct} onChange={(e) => setAcct(e.target.value)}><option value="">All accounts</option>{state!.accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select>
        <Seg value={period} onChange={setPeriod} options={[['ytd', 'YTD'], ['1y', '1Y'], ['3y', '3Y'], ['all', 'All']]} />
      </div>
      {!txns.length ? <div className="empty">Add transactions to see performance.</div> : (
        <>
          {loading && <div className="faint small" style={{ marginBottom: 8 }}>Loading price history for {symbols.length} symbols…</div>}
          {errors.length > 0 && <div style={{ marginBottom: 8 }}><Alert>No history for: {errors.join('; ')}. Those holdings are valued at their last trade price.</Alert></div>}
          {analysis && (
            <>
              <div className="grid g6" style={{ marginBottom: 12 }}>
                <Stat label="Time-weighted return" value={sPct(analysis.stats.cumulative)} tone={analysis.stats.cumulative} sub={`${bench} ${sPct(analysis.bStats.cumulative)}`} />
                <Stat label="Annualized" value={sPct(analysis.stats.cagr)} tone={analysis.stats.cagr} sub={`${bench} ${sPct(analysis.bStats.cagr)}`} />
                <Stat label="Volatility (ann.)" value={pct(analysis.stats.volatility, 1)} sub={`${bench} ${pct(analysis.bStats.volatility, 1)}`} />
                <Stat label="Sharpe / Sortino" value={`${num(analysis.stats.sharpe, 2)} / ${num(analysis.stats.sortino, 2)}`} sub={`rf ${pct(rf, 1)}`} />
                <Stat label="Max drawdown" value={pct(analysis.dd.maxDrawdown, 1)} tone={analysis.dd.maxDrawdown} sub={`${bench} ${pct(maxDrawdown(analysis.bIdx.filter(isFinite)).maxDrawdown, 1)}`} />
                <Stat label={`Beta / alpha vs ${bench}`} value={`${num(analysis.stats.beta, 2)} / ${sPct(analysis.stats.alpha, 1)}`} sub={`correlation ${num(analysis.stats.correlation, 2)}`} />
              </div>
              <div className="grid g2" style={{ marginBottom: 12 }}>
                <Card title="Growth vs benchmark" sub="Time-weighted: deposits and withdrawals don’t count as performance">
                  <Legend items={series.map((s) => ({ label: s.label, color: s.color, dash: s.dashed }))} />
                  <TimeChart series={series} height={280} valueFormat={(v) => `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(2)}%`} />
                </Card>
                <Card title="Value vs money invested">
                  <Legend items={valueSeries.map((s) => ({ label: s.label, color: s.color, dash: s.dashed }))} />
                  <TimeChart series={valueSeries} height={280} valueFormat={(v) => usd(v, 0)} />
                </Card>
              </div>
              <div className="grid g2" style={{ marginBottom: 12 }}>
                <Card title="Drawdown" sub="Decline from the previous peak of the time-weighted index">
                  <TimeChart series={ddSeries} height={220} valueFormat={(v) => `${v.toFixed(2)}%`} />
                </Card>
                <Card title="Monthly returns" sub="Time-weighted, by calendar month">
                  <div className="table-wrap">
                    <table className="t small compact">
                      <thead><tr><th>Year</th>{MONTHS.map((m) => <th key={m} className="num">{m}</th>)}<th className="num">Year</th></tr></thead>
                      <tbody>
                        {years.map((y) => {
                          const vals = MONTHS.map((_, i) => analysis.monthly.get(`${y}-${String(i + 1).padStart(2, '0')}`));
                          const yr = vals.reduce<number>((p, v) => (v !== undefined ? p * (1 + v) : p), 1) - 1;
                          return (
                            <tr key={y}>
                              <td>{y}</td>
                              {vals.map((v, i) => <td key={i} className="num" style={v !== undefined ? { background: v >= 0 ? `rgba(10,172,35,${Math.min(0.55, Math.abs(v) * 6)})` : `rgba(235,98,99,${Math.min(0.55, Math.abs(v) * 6)})` } : undefined}>{v !== undefined ? sPct(v, 1) : ''}</td>)}
                              <td className={`num ${cls(yr)}`}><b>{sPct(yr, 1)}</b></td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                  <div className="kv" style={{ marginTop: 10 }}>
                    <span>Best / worst day</span><span>{sPct(analysis.stats.bestDay)} / {sPct(analysis.stats.worstDay)}</span>
                    <span>1-day VaR / CVaR (95%)</span><span>{pct(analysis.stats.var95)} / {pct(analysis.stats.cvar95)}</span>
                    <span>Up days</span><span>{pct(analysis.stats.winRate, 0)}</span>
                  </div>
                </Card>
              </div>
            </>
          )}
          <div className="grid g2" style={{ marginBottom: 12 }}>
            <Card title="Realized gains by tax year" sub="Taxable accounts; Section 1256 shown before the 60/40 split">
              {byYear.length ? (
                <>
                  <Legend items={[{ label: 'Short-term', color: SERIES[1] }, { label: 'Long-term', color: SERIES[0] }, { label: 'Section 1256', color: SERIES[6] }]} />
                  <div style={{ height: 240 }}>
                    <ResponsiveContainer>
                      <BarChart data={byYear} margin={{ top: 8, right: 4, left: 4, bottom: 0 }}>
                        <CartesianGrid {...grid} />
                        <XAxis dataKey="k" {...axis} />
                        <YAxis {...axis} tickFormatter={compactUsd} width={56} />
                        <ReferenceLine y={0} stroke="#707074" />
                        <Tooltip {...tip} formatter={(v, n) => [sUsd(Number(v)), n === 'st' ? 'Short-term' : n === 'lt' ? 'Long-term' : 'Section 1256']} />
                        <Bar dataKey="st" fill={SERIES[1]} isAnimationActive={false} />
                        <Bar dataKey="lt" fill={SERIES[0]} isAnimationActive={false} />
                        <Bar dataKey="s1256" fill={SERIES[6]} isAnimationActive={false} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </>
              ) : <div className="empty">No closed positions yet.</div>}
            </Card>
            <Card title="Dividends & interest by month">
              {income.length ? (
                <>
                  <Legend items={[{ label: 'Dividends', color: SERIES[2] }, { label: 'Interest', color: SERIES[3] }]} />
                  <div style={{ height: 240 }}>
                    <ResponsiveContainer>
                      <BarChart data={income} margin={{ top: 8, right: 4, left: 4, bottom: 0 }}>
                        <CartesianGrid {...grid} />
                        <XAxis dataKey="k" {...axis} />
                        <YAxis {...axis} tickFormatter={compactUsd} width={56} />
                        <Tooltip {...tip} formatter={(v, n) => [usd(Number(v)), n === 'dividends' ? 'Dividends' : 'Interest']} />
                        <Bar dataKey="dividends" stackId="a" fill={SERIES[2]} isAnimationActive={false} />
                        <Bar dataKey="interest" stackId="a" fill={SERIES[3]} radius={[3, 3, 0, 0]} isAnimationActive={false} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </>
              ) : <div className="empty">No dividends or interest recorded.</div>}
            </Card>
          </div>
          <Card title="Realized P&L by symbol" sub="All accounts in the filter, options grouped under their underlying">
            <TopBottom rows={bySym} />
            <DataTable rows={bySym} cols={symCols} rowKey={(r) => r.k} initialSort={['g', 'desc']} maxHeight={420} />
          </Card>
        </>
      )}
    </div>
  );
}

function TopBottom({ rows }: { rows: { k: string; gain: number }[] }) {
  const sorted = [...rows].sort((a, b) => b.gain - a.gain);
  const pick = sorted.length > 16 ? [...sorted.slice(0, 8), ...sorted.slice(-8)] : sorted;
  if (!pick.length) return null;
  return (
    <div style={{ height: Math.max(140, pick.length * 22 + 30), marginBottom: 12 }}>
      <ResponsiveContainer>
        <BarChart data={pick} layout="vertical" margin={{ top: 4, right: 20, left: 10, bottom: 0 }}>
          <CartesianGrid {...grid} horizontal={false} vertical />
          <XAxis type="number" {...axis} tickFormatter={compactUsd} />
          <YAxis type="category" dataKey="k" {...axis} width={70} />
          <ReferenceLine x={0} stroke="#707074" />
          <Tooltip {...tip} formatter={(v) => [sUsd(Number(v)), 'Realized']} />
          <Bar dataKey="gain" isAnimationActive={false} radius={[0, 3, 3, 0]}>{pick.map((d) => <Cell key={d.k} fill={d.gain >= 0 ? '#0aac23' : '#eb6263'} />)}</Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
