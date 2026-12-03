import { useEffect, useMemo, useState } from 'react';
import { ResponsiveContainer, ComposedChart, Area, Line, XAxis, YAxis, CartesianGrid, Tooltip, BarChart, Bar, ReferenceLine } from 'recharts';
import { useStore, useAsync } from '../store';
import { api } from '../api';
import { Card, Stat, Field, NumInput, Seg, Tabs, Legend, Alert } from '../components/ui';
import { axis, grid, tip, compactUsd } from '../charts/rc';
import { TimeChart, type TSeries } from '../charts/TimeChart';
import { buildPositions } from '../../shared/analytics/portfolio';
import { monteCarlo, estimateParams, priceCone, logTrend, holt } from '../../shared/analytics/forecast';
import { usd, pct, sPct, num, SERIES } from '../format';

export function Forecast() {
  const [tab, setTab] = useState<'portfolio' | 'symbol'>('portfolio');
  return (
    <div>
      <div className="page-head"><h1>Forecast</h1></div>
      <Tabs value={tab} onChange={setTab} tabs={[['portfolio', 'Portfolio Monte Carlo'], ['symbol', 'Single symbol']]} />
      {tab === 'portfolio' ? <PortfolioMC /> : <SymbolForecast />}
      <div style={{ marginTop: 12 }}><Alert level="info">Forecasts are statistical models of past prices, not predictions. Ranges show what the model considers plausible if future volatility and drift resemble your inputs; real markets have fatter tails, regime changes and events these models do not capture.</Alert></div>
    </div>
  );
}

function PortfolioMC() {
  const { state, ledger, prices, asOf } = useStore();
  const bench = state!.settings.benchmark || 'SPY';
  const mv = useMemo(() => {
    const ps = ledger ? buildPositions(ledger, prices, state!.instruments, asOf) : [];
    const cash = Object.values(ledger?.cash ?? {}).reduce((s, x) => s + Math.max(0, x), 0);
    return ps.reduce((s, p) => s + (p.marketValue ?? 0), 0) + cash;
  }, [ledger, prices, state, asOf]);
  const hist = useAsync(() => api.history(bench, '10y', '1d'), [bench]);
  const est = useMemo(() => (hist.data && hist.data.candles.length > 300 ? estimateParams(hist.data.candles.map((c) => c.close)) : null), [hist.data]);

  const [start, setStart] = useState<number | undefined>();
  const [years, setYears] = useState(10);
  const [mu, setMu] = useState<number | undefined>();
  const [sigma, setSigma] = useState<number | undefined>();
  const [contrib, setContrib] = useState(0);
  const [infl, setInfl] = useState(2.5);
  const [drag, setDrag] = useState(0.2);
  const [method, setMethod] = useState<'gbm' | 'boot'>('gbm');
  const [target, setTarget] = useState<number | undefined>();
  const [real, setReal] = useState(true);
  const S0 = start ?? (mv > 0 ? Math.round(mv) : 100000);
  const muV = mu ?? (est ? Math.round(est.mu * 1000) / 10 : 8);
  const sigV = sigma ?? (est ? Math.round(est.sigma * 1000) / 10 : 16);

  const res = useMemo(() => monteCarlo({
    start: S0, years, mu: muV / 100, sigma: sigV / 100, annualContribution: contrib, inflation: real ? infl / 100 : 0, drag: drag / 100,
    paths: 3000, bootstrapDaily: method === 'boot' && est ? est.dailyLog.map((x) => Math.exp(x) - 1) : undefined,
  }), [S0, years, muV, sigV, contrib, infl, drag, method, est, real]);

  const data = useMemo(() => res.months.filter((m) => m % (years > 15 ? 3 : 1) === 0 || m === res.months.length - 1).map((m) => ({
    m, label: m % 12 === 0 ? `Y${m / 12}` : '',
    band90: [res.percentiles.p5[m], res.percentiles.p95[m]] as [number, number],
    band50: [res.percentiles.p25[m], res.percentiles.p75[m]] as [number, number],
    p50: res.percentiles.p50[m],
    invested: S0 + contrib * (m / 12),
  })), [res, years, S0, contrib]);

  const hist2 = useMemo(() => {
    const f = [...res.finalDistribution].sort((a, b) => a - b);
    const lo = f[Math.floor(f.length * 0.01)];
    const hi = f[Math.floor(f.length * 0.99)];
    const bins = 40;
    const w = (hi - lo) / bins || 1;
    const out = Array.from({ length: bins }, (_, i) => ({ x: lo + w * (i + 0.5), n: 0 }));
    for (const v of f) { const i = Math.floor((v - lo) / w); if (i >= 0 && i < bins) out[i].n++; }
    return out;
  }, [res]);
  const goal = target ?? Math.round(S0 * 2);
  const pGoal = res.finalDistribution.filter((x) => x >= goal).length / res.finalDistribution.length;

  return (
    <div className="col">
      <Card title="Assumptions" sub={est ? `Defaults estimated from ${hist.data?.candles.length} daily closes of ${bench} (10 years): ${pct(est.mu, 1)} return, ${pct(est.sigma, 1)} volatility. Change any input.` : `Loading ${bench} history for defaults…`}>
        <div className="form-grid">
          <Field label="Starting value" hint={mv > 0 ? `Portfolio now: ${usd(mv, 0)}` : undefined}><NumInput value={S0} onChange={setStart} /></Field>
          <Field label="Years"><NumInput value={years} onChange={(v) => setYears(Math.max(1, Math.min(60, v ?? 10)))} /></Field>
          <Field label="Expected return % / yr"><NumInput value={muV} onChange={setMu} /></Field>
          <Field label="Volatility % / yr"><NumInput value={sigV} onChange={setSigma} /></Field>
          <Field label="Contribution $ / yr (− = withdraw)"><NumInput value={contrib} onChange={(v) => setContrib(v ?? 0)} /></Field>
          <Field label="Fees + tax drag % / yr"><NumInput value={drag} onChange={(v) => setDrag(v ?? 0)} /></Field>
          <Field label="Inflation % / yr"><NumInput value={infl} onChange={(v) => setInfl(v ?? 0)} /></Field>
          <Field label="Goal value"><NumInput value={goal} onChange={setTarget} /></Field>
          <Field label="Model"><Seg value={method} onChange={setMethod} options={[['gbm', 'Lognormal'], ['boot', `Bootstrap ${bench}`]]} /></Field>
          <Field label="Show values in"><Seg value={real ? 'real' : 'nominal'} onChange={(v) => setReal(v === 'real')} options={[['real', "Today's $"], ['nominal', 'Future $']]} /></Field>
        </div>
      </Card>
      <div className="grid g4">
        <Stat label="Median outcome" value={usd(res.percentiles.p50[res.months.length - 1], 0)} sub={`after ${years} years${real ? ", today's dollars" : ''}`} />
        <Stat label="Bad case (5th pct.)" value={usd(res.percentiles.p5[res.months.length - 1], 0)} sub={`Good case (95th): ${usd(res.percentiles.p95[res.months.length - 1], 0)}`} />
        <Stat label={`Chance of reaching ${usd(goal, 0)}`} value={pct(pGoal, 0)} />
        <Stat label="Chance of ending below money put in" value={pct(res.probLoss, 0)} sub={`Mean outcome ${usd(res.expectedFinal, 0)}`} />
      </div>
      <div className="grid" style={{ gridTemplateColumns: '2fr 1fr' }}>
        <Card title="Projected value" sub="3,000 simulated paths, seeded so results are repeatable">
          <Legend items={[{ label: '5th–95th percentile', color: `${SERIES[0]}55` }, { label: '25th–75th percentile', color: `${SERIES[0]}aa` }, { label: 'Median', color: SERIES[0] }, { label: 'Money put in', color: SERIES[3], dash: true }]} />
          <div style={{ height: 320 }}>
            <ResponsiveContainer>
              <ComposedChart data={data} margin={{ top: 8, right: 10, left: 4, bottom: 0 }}>
                <CartesianGrid {...grid} />
                <XAxis dataKey="m" {...axis} tickFormatter={(m) => (m % 12 === 0 ? `Y${m / 12}` : '')} interval={0} minTickGap={20} />
                <YAxis {...axis} tickFormatter={compactUsd} width={64} />
                <Tooltip {...tip} labelFormatter={(m) => `Month ${m} (year ${(Number(m) / 12).toFixed(1)})`} formatter={(v, n) => [Array.isArray(v) ? `${usd(Number(v[0]), 0)} – ${usd(Number(v[1]), 0)}` : usd(Number(v), 0), n === 'band90' ? '5th–95th' : n === 'band50' ? '25th–75th' : n === 'p50' ? 'Median' : 'Money put in']} />
                <Area dataKey="band90" stroke="none" fill={SERIES[0]} fillOpacity={0.18} isAnimationActive={false} />
                <Area dataKey="band50" stroke="none" fill={SERIES[0]} fillOpacity={0.35} isAnimationActive={false} />
                <Line dataKey="p50" stroke={SERIES[0]} strokeWidth={2} dot={false} isAnimationActive={false} />
                <Line dataKey="invested" stroke={SERIES[3]} strokeDasharray="5 4" dot={false} isAnimationActive={false} />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        </Card>
        <Card title={`Distribution after ${years} years`}>
          <div style={{ height: 320 }}>
            <ResponsiveContainer>
              <BarChart data={hist2} margin={{ top: 8, right: 4, left: 0, bottom: 0 }}>
                <CartesianGrid {...grid} />
                <XAxis dataKey="x" {...axis} tickFormatter={compactUsd} minTickGap={30} />
                <YAxis {...axis} width={36} />
                <ReferenceLine x={hist2.reduce((b, d) => (Math.abs(d.x - goal) < Math.abs(b.x - goal) ? d : b), hist2[0]).x} stroke={SERIES[1]} label={{ value: 'goal', fill: '#9c9c9c', fontSize: 11, position: 'top' }} />
                <Tooltip {...tip} labelFormatter={(x) => `≈ ${usd(Number(x), 0)}`} formatter={(v) => [`${v} paths`, '']} />
                <Bar dataKey="n" fill={SERIES[0]} isAnimationActive={false} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </Card>
      </div>
    </div>
  );
}

function SymbolForecast() {
  const { state } = useStore();
  const [sym, setSym] = useState(state!.settings.benchmark || 'SPY');
  const [input, setInput] = useState(sym);
  const [horizon, setHorizon] = useState(126);
  const [lookback, setLookback] = useState<'1y' | '2y' | '5y'>('2y');
  const [models, setModels] = useState({ cone: true, trend: true, holt: false });
  const h = useAsync(() => api.history(sym, lookback, '1d'), [sym, lookback]);
  useEffect(() => setInput(sym), [sym]);

  const out = useMemo(() => {
    const c = h.data?.candles ?? [];
    if (c.length < 60) return null;
    const closes = c.map((x) => x.close);
    const last = closes[closes.length - 1];
    const lastT = c[c.length - 1].time;
    const p = estimateParams(closes);
    const cone = priceCone(last, p.mu, p.sigma, horizon);
    const tr = logTrend(closes, horizon);
    const ho = holt(closes, horizon);
    // Future trading-day timestamps (skip weekends).
    const fut: number[] = [];
    let t = lastT;
    while (fut.length < horizon) { t += 86400; const d = new Date(t * 1000).getUTCDay(); if (d !== 0 && d !== 6) fut.push(t); }
    const series: TSeries[] = [{ id: 'px', label: `${sym} close`, color: '#efefef', lineWidth: 1, data: c.map((x) => ({ time: x.time, value: x.close })) }];
    if (models.cone) {
      series.push({ id: 'c50', label: 'Lognormal median', color: SERIES[0], data: fut.map((tt, i) => ({ time: tt, value: cone[i + 1].p50 })) });
      series.push({ id: 'c95', label: 'Lognormal 95th', color: SERIES[0], dashed: true, lineWidth: 1, data: fut.map((tt, i) => ({ time: tt, value: cone[i + 1].p95 })) });
      series.push({ id: 'c5', label: 'Lognormal 5th', color: SERIES[0], dashed: true, lineWidth: 1, data: fut.map((tt, i) => ({ time: tt, value: cone[i + 1].p5 })) });
    }
    if (models.trend) {
      series.push({ id: 'tf', label: 'Log-linear trend', color: SERIES[1], lineWidth: 1, data: [...c.map((x, i) => ({ time: x.time, value: tr.fit[i] })), ...fut.map((tt, i) => ({ time: tt, value: tr.forecast[i].mid }))] });
    }
    if (models.holt) {
      series.push({ id: 'h', label: 'Holt smoothing', color: SERIES[2], data: fut.map((tt, i) => ({ time: tt, value: ho[i].mid })) });
      series.push({ id: 'hl', label: 'Holt 95% low', color: SERIES[2], dashed: true, lineWidth: 1, data: fut.map((tt, i) => ({ time: tt, value: ho[i].lo })) });
      series.push({ id: 'hh', label: 'Holt 95% high', color: SERIES[2], dashed: true, lineWidth: 1, data: fut.map((tt, i) => ({ time: tt, value: ho[i].hi })) });
    }
    return { last, p, cone, tr, ho, series };
  }, [h.data, horizon, models, sym]);

  return (
    <div className="col">
      <Card>
        <div className="row">
          <form onSubmit={(e) => { e.preventDefault(); if (input.trim()) setSym(input.trim().toUpperCase()); }}><input value={input} onChange={(e) => setInput(e.target.value)} style={{ width: 110, fontWeight: 600 }} aria-label="Symbol" /></form>
          <span className="faint">Fit on</span><Seg value={lookback} onChange={setLookback} options={[['1y', '1Y'], ['2y', '2Y'], ['5y', '5Y']]} />
          <span className="faint">Horizon</span><Seg value={String(horizon)} onChange={(v) => setHorizon(Number(v))} options={[['21', '1M'], ['63', '3M'], ['126', '6M'], ['252', '1Y']]} />
          <label className="check"><input type="checkbox" checked={models.cone} onChange={(e) => setModels({ ...models, cone: e.target.checked })} />Lognormal cone</label>
          <label className="check"><input type="checkbox" checked={models.trend} onChange={(e) => setModels({ ...models, trend: e.target.checked })} />Log-linear trend</label>
          <label className="check"><input type="checkbox" checked={models.holt} onChange={(e) => setModels({ ...models, holt: e.target.checked })} />Holt smoothing</label>
        </div>
      </Card>
      {h.error && <Alert level="error">{h.error}</Alert>}
      {out && (
        <>
          <div className="grid g4">
            <Stat label="Last close" value={usd(out.last)} />
            <Stat label="Historical drift / volatility" value={`${sPct(out.p.mu, 1)} / ${pct(out.p.sigma, 1)}`} sub={`annualized, ${lookback} fit`} />
            <Stat label={`Lognormal range in ${horizon} trading days`} value={`${usd(out.cone[horizon].p5, 0)} – ${usd(out.cone[horizon].p95, 0)}`} sub={`median ${usd(out.cone[horizon].p50, 0)} (90% band)`} />
            <Stat label="Trend fit" value={`${sPct(out.tr.annualGrowth, 1)} / yr`} sub={`R² ${num(out.tr.r2, 2)}; trend says ${usd(out.tr.forecast[horizon - 1].mid, 0)}`} />
          </div>
          <Card>
            <Legend items={out.series.filter((s) => !/5th|low|high/.test(s.label)).map((s) => ({ label: s.label.replace('95th', '5th–95th band'), color: s.color, dash: s.dashed }))} />
            <TimeChart series={out.series} height={420} valueFormat={(v) => usd(v)} />
          </Card>
        </>
      )}
    </div>
  );
}
