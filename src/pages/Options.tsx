import { useEffect, useMemo, useState } from 'react';
import { ResponsiveContainer, LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ReferenceLine, BarChart, Bar, Cell } from 'recharts';
import { useStore, useAsync } from '../store';
import { api, type Chain, type ChainRow } from '../api';
import { navigate } from '../App';
import { Card, Tabs, Stat, Alert, Field, NumInput, Legend, DataTable, Money, type Col } from '../components/ui';
import { axis, grid, tip, compactUsd } from '../charts/rc';
import { blackScholes, impliedVol, yearsTo, strategyPnl, strategyGreeks, breakevens, probabilityOfProfit, type Leg } from '../../shared/analytics/options';
import { optionStats, realizedBy } from '../../shared/analytics/portfolio';
import { resolveInstrument, describeInstrument, formatOcc } from '../../shared/instruments';
import { addDays, daysBetween, yearOf } from '../../shared/dates';
import { usd, sUsd, pct, num, usDate, SERIES, cls, freshText } from '../format';

type Tab = 'chain' | 'builder' | 'stats';
type BLeg = Leg & { id: string; label?: string };

const mid = (r: ChainRow) => (r.bid !== undefined && r.ask !== undefined && r.ask > 0 ? (r.bid + r.ask) / 2 : r.last);

export function Options({ params }: { params: URLSearchParams }) {
  const [tab, setTab] = useState<Tab>((params.get('tab') as Tab) ?? 'chain');
  const { state } = useStore();
  const [sym, setSym] = useState((params.get('symbol') ?? state!.settings.benchmark ?? 'SPY').toUpperCase());
  const [legs, setLegs] = useState<BLeg[]>([]);
  return (
    <div>
      <div className="page-head">
        <h1>Options</h1>
        <form onSubmit={(e) => { e.preventDefault(); const v = (new FormData(e.currentTarget).get('s') as string).trim().toUpperCase(); if (v) setSym(v); }}>
          <input name="s" defaultValue={sym} key={sym} style={{ width: 120, fontWeight: 600 }} aria-label="Underlying" />
        </form>
        <div className="spacer" />
        <button className="btn sm" onClick={() => navigate('charts', { symbol: sym })}>Chart {sym}</button>
      </div>
      <Tabs value={tab} onChange={setTab} tabs={[['chain', 'Chain'], ['builder', `Strategy builder${legs.length ? ` (${legs.length})` : ''}`], ['stats', 'My options results']]} />
      {tab === 'chain' && <ChainView sym={sym} onAdd={(l) => { setLegs((x) => [...x, l]); }} legsCount={legs.length} goBuilder={() => setTab('builder')} />}
      {tab === 'builder' && <Builder sym={sym} legs={legs} setLegs={setLegs} />}
      {tab === 'stats' && <Stats />}
    </div>
  );
}

function ChainView({ sym, onAdd, legsCount, goBuilder }: { sym: string; onAdd: (l: BLeg) => void; legsCount: number; goBuilder: () => void }) {
  const { state, quotes, watch, asOf } = useStore();
  const [exp, setExp] = useState('');
  const [strikes, setStrikes] = useState(20);
  useEffect(() => { watch([sym]); setExp(''); }, [sym, watch]);
  const base = useAsync(() => api.chain(sym), [sym]);
  const expirations = base.data?.expirations ?? [];
  const chosen = exp || expirations.find((e) => daysBetween(asOf, e) >= 7) || expirations[0] || '';
  const full = useAsync<Chain | null>(() => (chosen ? api.chain(sym, chosen) : Promise.resolve(null)), [sym, chosen]);
  const S = quotes[sym]?.price ?? full.data?.underlyingPrice ?? base.data?.underlyingPrice;
  const r = state!.settings.riskFreeRate ?? 0.04;

  const rows = useMemo(() => {
    const data = full.data?.rows ?? [];
    const byK = new Map<number, { K: number; C?: ChainRow & { iv2?: number; d?: number; th?: number }; P?: ChainRow & { iv2?: number; d?: number; th?: number } }>();
    for (const row of data) {
      if (row.expiration !== chosen) continue;
      const o = byK.get(row.strike) ?? { K: row.strike };
      let iv2: number | undefined;
      let d: number | undefined;
      let th: number | undefined;
      const m = mid(row);
      if (S && m && m > 0) {
        const T = yearsTo(row.expiration, asOf);
        const iv = row.iv ?? impliedVol(m, { S, K: row.strike, T, r, right: row.right });
        if (isFinite(iv)) {
          iv2 = iv;
          const g = blackScholes({ S, K: row.strike, T, r, sigma: iv, right: row.right });
          d = row.delta ?? g.delta;
          th = g.theta;
        }
      }
      o[row.right] = { ...row, iv2, d, th };
      byK.set(row.strike, o);
    }
    const all = [...byK.values()].sort((a, b) => a.K - b.K);
    if (!S || all.length <= strikes * 2) return all;
    const atm = all.reduce((b, x, i) => (Math.abs(x.K - S) < Math.abs(all[b].K - S) ? i : b), 0);
    return all.slice(Math.max(0, atm - strikes), atm + strikes + 1);
  }, [full.data, chosen, S, r, asOf, strikes]);

  const add = (row: ChainRow, side: 1 | -1) => {
    const price = side > 0 ? row.ask ?? mid(row) ?? 0 : row.bid ?? mid(row) ?? 0;
    const T = yearsTo(row.expiration, asOf);
    const iv = S && price ? impliedVol(mid(row) ?? price, { S, K: row.strike, T, r, right: row.right }) : NaN;
    onAdd({ id: `l${Date.now()}${Math.random()}`, kind: 'option', right: row.right, strike: row.strike, expiration: row.expiration, qty: side, entry: price, iv: isFinite(iv) ? iv : undefined });
  };

  const atmIv = useMemo(() => {
    if (!S || !rows.length) return undefined;
    const near = [...rows].sort((a, b) => Math.abs(a.K - S) - Math.abs(b.K - S))[0];
    const v = [near.C?.iv2, near.P?.iv2].filter((x): x is number => x !== undefined);
    return v.length ? v.reduce((s, x) => s + x, 0) / v.length : undefined;
  }, [rows, S]);
  const dte = chosen ? daysBetween(asOf, chosen) : 0;
  const move = S && atmIv ? S * atmIv * Math.sqrt(Math.max(dte, 0.5) / 365) : undefined;

  const cell = (row: (ChainRow & { iv2?: number; d?: number }) | undefined, right: 'C' | 'P') => {
    if (!row) return <><td /><td /><td /><td /><td /><td /></>;
    const itm = S !== undefined && (right === 'C' ? row.strike < S : row.strike > S);
    const bg = itm ? { background: '#338ced14' } : undefined;
    const cells = [
      <td key="b" className="num" style={bg}><button className="btn ghost sm" title="Sell at bid" onClick={() => add(row, -1)}>{row.bid?.toFixed(2) ?? '—'}</button></td>,
      <td key="a" className="num" style={bg}><button className="btn ghost sm" title="Buy at ask" onClick={() => add(row, 1)}>{row.ask?.toFixed(2) ?? '—'}</button></td>,
      <td key="l" className="num faint" style={bg}>{row.last?.toFixed(2) ?? ''}</td>,
      <td key="iv" className="num" style={bg}>{row.iv2 !== undefined ? pct(row.iv2, 1) : '—'}</td>,
      <td key="d" className="num" style={bg}>{row.d !== undefined ? row.d.toFixed(2) : '—'}</td>,
      <td key="v" className="num faint" style={bg} title="Volume / open interest">{row.volume ?? 0}/{row.openInterest ?? 0}</td>,
    ];
    return right === 'C' ? <>{cells}</> : <>{[cells[3], cells[4], cells[0], cells[1], cells[2], cells[5]]}</>;
  };

  return (
    <div className="col">
      <div className="grid g4">
        <Stat label={`${sym} last`} value={usd(S)} sub={quotes[sym] ? [quotes[sym].source, freshText(quotes[sym])].filter(Boolean).join(' · ') : undefined} />
        <Stat label="Days to expiration" value={chosen ? `${dte}` : '—'} sub={chosen ? usDate(chosen) : undefined} />
        <Stat label="ATM implied vol" value={atmIv !== undefined ? pct(atmIv, 1) : '—'} sub="from bid/ask midpoint (Black-Scholes)" />
        <Stat label="Expected move (±1σ)" value={move ? `±${usd(move)}` : '—'} sub={move && S ? `${usd(S - move)} – ${usd(S + move)}` : undefined} />
      </div>
      <Card title="Option chain" sub={full.data ? `Source: ${full.data.source}. IV and delta computed here from the bid/ask midpoint (Black-Scholes, r = ${pct(r, 2)}, no dividends); 0-day expirations give unreliable IV.` : undefined}
        actions={<>
          <select value={chosen} onChange={(e) => setExp(e.target.value)} aria-label="Expiration" style={{ minWidth: 190 }}>
            {expirations.map((e) => <option key={e} value={e}>{usDate(e)} ({daysBetween(asOf, e)}d){resolveInstrument(formatOcc({ root: sym, expiration: e, right: 'C', strike: 1 })).is1256 ? ' · 1256' : ''}</option>)}
          </select>
          <select value={strikes} onChange={(e) => setStrikes(Number(e.target.value))} aria-label="Strikes shown" style={{ minWidth: 120 }}><option value={10}>±10 strikes</option><option value={20}>±20 strikes</option><option value={50}>±50 strikes</option><option value={1000}>All strikes</option></select>
          {legsCount > 0 && <button className="btn primary sm" onClick={goBuilder}>Analyze {legsCount} leg{legsCount > 1 ? 's' : ''} →</button>}
        </>}>
        {base.error && <Alert level="error">{base.error}</Alert>}
        {(base.loading || full.loading) && !rows.length && <div className="empty">Loading chain…</div>}
        {rows.length > 0 && (
          <div className="table-wrap" style={{ maxHeight: 640 }}>
            <table className="t small">
              <thead>
                <tr><th colSpan={6} style={{ textAlign: 'center' }}>Calls</th><th /><th colSpan={6} style={{ textAlign: 'center' }}>Puts</th></tr>
                <tr><th className="num">Bid</th><th className="num">Ask</th><th className="num">Last</th><th className="num">IV</th><th className="num">Δ</th><th className="num">Vol/OI</th><th style={{ textAlign: 'center' }}>Strike</th><th className="num">IV</th><th className="num">Δ</th><th className="num">Bid</th><th className="num">Ask</th><th className="num">Last</th><th className="num">Vol/OI</th></tr>
              </thead>
              <tbody>
                {rows.map((x, i) => (
                  <tr key={x.K} style={S && i > 0 && rows[i - 1].K < S && x.K >= S ? { borderTop: '2px solid var(--accent)' } : undefined}>
                    {cell(x.C, 'C')}
                    <td style={{ textAlign: 'center', fontWeight: 600, background: 'var(--surface-2)' }}>{x.K}</td>
                    {cell(x.P, 'P')}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="src" style={{ marginTop: 6 }}>Click a bid to add a short leg, or an ask to add a long leg, to the strategy builder. Shaded rows are in the money.</div>
      </Card>
    </div>
  );
}

const TEMPLATES: [string, string][] = [
  ['long-call', 'Long call'], ['long-put', 'Long put'], ['covered-call', 'Covered call'], ['csp', 'Cash-secured put'], ['bull-call', 'Bull call spread'],
  ['bear-put', 'Bear put spread'], ['put-credit', 'Put credit spread'], ['iron-condor', 'Iron condor'], ['straddle', 'Long straddle'], ['strangle', 'Short strangle'], ['collar', 'Collar'],
];

function roundStrike(x: number) {
  const step = x < 25 ? 0.5 : x < 200 ? 1 : x < 500 ? 5 : 10;
  return Math.round(x / step) * step;
}

function Builder({ sym, legs, setLegs }: { sym: string; legs: BLeg[]; setLegs: (f: (l: BLeg[]) => BLeg[]) => void }) {
  const { state, quotes, asOf, ledger, watch } = useStore();
  useEffect(() => { watch([sym]); }, [sym, watch]);
  const S0 = quotes[sym]?.price;
  const [Soverride, setSoverride] = useState<number | undefined>();
  const S = Soverride ?? S0 ?? 100;
  const r = state!.settings.riskFreeRate ?? 0.04;
  const [iv, setIv] = useState(0.3);
  const [evalDays, setEvalDays] = useState(0);
  const [ivShift, setIvShift] = useState(0);
  const optionLegs = legs.filter((l) => l.kind === 'option');
  const lastExp = optionLegs.map((l) => l.expiration!).sort().pop() ?? addDays(asOf, 30);
  const firstExp = optionLegs.map((l) => l.expiration!).sort()[0] ?? lastExp;
  const evalDate = addDays(asOf, Math.min(evalDays, Math.max(0, daysBetween(asOf, firstExp))));
  const shifted = useMemo(() => legs.map((l) => ({ ...l, iv: (l.iv ?? iv) + ivShift })), [legs, iv, ivShift]);

  const template = (k: string) => {
    const exp = addDays(asOf, 35);
    const fri = (() => { let d = exp; for (let i = 0; i < 7; i++) { if (new Date(`${d}T12:00:00Z`).getUTCDay() === 5) return d; d = addDays(d, 1); } return exp; })();
    const T = yearsTo(fri, asOf);
    const px = (K: number, right: 'C' | 'P') => Math.max(0.01, Number(blackScholes({ S, K, T, r, sigma: iv, right }).price.toFixed(2)));
    const o = (right: 'C' | 'P', mult: number, qty: number): BLeg => { const K = roundStrike(S * mult); return { id: `l${Math.random()}`, kind: 'option', right, strike: K, expiration: fri, qty, entry: px(K, right) }; };
    const stock = (qty: number): BLeg => ({ id: `l${Math.random()}`, kind: 'stock', qty, entry: S });
    const sets: Record<string, BLeg[]> = {
      'long-call': [o('C', 1, 1)], 'long-put': [o('P', 1, 1)], 'covered-call': [stock(100), o('C', 1.05, -1)], csp: [o('P', 0.95, -1)],
      'bull-call': [o('C', 1, 1), o('C', 1.05, -1)], 'bear-put': [o('P', 1, 1), o('P', 0.95, -1)], 'put-credit': [o('P', 0.95, -1), o('P', 0.9, 1)],
      'iron-condor': [o('P', 0.9, 1), o('P', 0.95, -1), o('C', 1.05, -1), o('C', 1.1, 1)], straddle: [o('C', 1, 1), o('P', 1, 1)],
      strangle: [o('P', 0.92, -1), o('C', 1.08, -1)], collar: [stock(100), o('P', 0.95, 1), o('C', 1.05, -1)],
    };
    setLegs(() => sets[k] ?? []);
  };

  const loadMine = () => {
    const mine: BLeg[] = [];
    for (const l of ledger?.openLots ?? []) {
      const i = resolveInstrument(l.symbol, state!.instruments);
      const und = i.assetClass === 'option' ? i.underlying : l.symbol;
      if (und !== sym) continue;
      const sign = l.side === 'long' ? 1 : -1;
      if (i.assetClass === 'option') mine.push({ id: l.id, kind: 'option', right: i.right, strike: i.strike, expiration: i.expiration, qty: sign * l.qty, entry: l.basis / (l.qty * 100), label: 'held' });
      else mine.push({ id: l.id, kind: 'stock', qty: sign * l.qty, entry: l.basis / l.qty, label: 'held' });
    }
    setLegs(() => mine);
  };

  const analysis = useMemo(() => {
    if (!legs.length) return null;
    const strikes = optionLegs.map((l) => l.strike!);
    const lo = Math.max(0.01, Math.min(S, ...strikes) * 0.7);
    const hi = Math.max(S, ...strikes) * 1.3;
    const N = 160;
    const pts = Array.from({ length: N + 1 }, (_, i) => {
      const x = lo + ((hi - lo) * i) / N;
      return { S: Number(x.toFixed(2)), expiry: strategyPnl(shifted, x, lastExp, r, iv), now: strategyPnl(shifted, x, evalDate, r, iv) };
    });
    const exp = pts.map((p) => p.expiry);
    // Unlimited if the payoff keeps growing at the edges.
    const slopeHi = exp[N] - exp[N - 1];
    const slopeLo = exp[1] - exp[0];
    const maxP = slopeHi > 1e-6 ? Infinity : Math.max(...exp, slopeLo < -1e-6 ? Infinity : -Infinity);
    const maxL = slopeHi < -1e-6 || slopeLo > 1e-6 ? -Infinity : Math.min(...exp);
    const T = yearsTo(lastExp, asOf);
    const be = breakevens(shifted, lo, hi, lastExp);
    const pop = optionLegs.length ? probabilityOfProfit(shifted, S, Math.max(T, 1 / 365), iv + ivShift, r, lastExp) : undefined;
    const g = strategyGreeks(shifted, S, evalDate, r, iv);
    const cost = legs.reduce((s, l) => s + l.entry * l.qty * (l.kind === 'option' ? l.multiplier ?? 100 : 1), 0);
    return { pts, maxP, maxL, be, pop, g, cost, nowPnl: strategyPnl(shifted, S, evalDate, r, iv) };
  }, [legs, shifted, S, lastExp, evalDate, r, iv, ivShift, asOf, optionLegs]);

  const upd = (id: string, p: Partial<BLeg>) => setLegs((ls) => ls.map((l) => (l.id === id ? { ...l, ...p } : l)));

  return (
    <div className="col">
      <div className="row">
        <select value="" onChange={(e) => e.target.value && template(e.target.value)} aria-label="Strategy template">
          <option value="">Start from a template…</option>
          {TEMPLATES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
        <button className="btn sm" onClick={loadMine}>Load my {sym} positions</button>
        <button className="btn sm" onClick={() => setLegs((l) => [...l, { id: `l${Math.random()}`, kind: 'option', right: 'C', strike: roundStrike(S), expiration: addDays(asOf, 30), qty: 1, entry: 1 }])}>+ Option leg</button>
        <button className="btn sm" onClick={() => setLegs((l) => [...l, { id: `l${Math.random()}`, kind: 'stock', qty: 100, entry: S }])}>+ Stock leg</button>
        {legs.length > 0 && <button className="btn sm ghost" onClick={() => setLegs(() => [])}>Clear</button>}
      </div>
      <div className="col">
        <Card title="Legs">
          {!legs.length ? <div className="empty">Pick a template, load your positions, or click bid/ask in the chain.</div> : (
            <table className="t small">
              <thead><tr><th>Type</th><th>Strike</th><th>Expiration</th><th className="num">Qty (±)</th><th className="num">Price</th><th className="num">IV</th><th /></tr></thead>
              <tbody>
                {legs.map((l) => (
                  <tr key={l.id}>
                    <td>{l.kind === 'stock' ? 'Stock' : <select value={l.right} onChange={(e) => upd(l.id, { right: e.target.value as 'C' | 'P' })}><option value="C">Call</option><option value="P">Put</option></select>}{l.label && <span className="badge" style={{ marginLeft: 4 }}>{l.label}</span>}</td>
                    <td>{l.kind === 'option' && <input type="number" step="any" value={l.strike} onChange={(e) => upd(l.id, { strike: Number(e.target.value) })} style={{ width: 70 }} />}</td>
                    <td>{l.kind === 'option' && <input type="date" value={l.expiration} onChange={(e) => upd(l.id, { expiration: e.target.value })} />}</td>
                    <td className="num"><input type="number" value={l.qty} onChange={(e) => upd(l.id, { qty: Number(e.target.value) })} style={{ width: 64 }} /></td>
                    <td className="num"><input type="number" step="0.01" value={l.entry} onChange={(e) => upd(l.id, { entry: Number(e.target.value) })} style={{ width: 70 }} /></td>
                    <td className="num">{l.kind === 'option' && <input type="number" step="1" placeholder={String(Math.round(iv * 100))} value={l.iv !== undefined ? Math.round(l.iv * 1000) / 10 : ''} onChange={(e) => upd(l.id, { iv: e.target.value === '' ? undefined : Number(e.target.value) / 100 })} style={{ width: 56 }} title="Implied volatility, %" />}</td>
                    <td><button className="btn ghost sm" onClick={() => setLegs((ls) => ls.filter((x) => x.id !== l.id))} aria-label="Remove leg">✕</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <div className="hr" />
          <div className="form-grid" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))' }}>
            <Field label={`Underlying price${S0 ? ` (live ${usd(S0)})` : ''}`}><NumInput value={Soverride ?? S0} onChange={setSoverride} /></Field>
            <Field label="Default IV %"><NumInput value={Math.round(iv * 1000) / 10} onChange={(v) => setIv((v ?? 30) / 100)} /></Field>
            <Field label={`Evaluate in ${evalDays} days (${usDate(evalDate)})`}><input type="range" min={0} max={Math.max(1, daysBetween(asOf, firstExp))} value={evalDays} onChange={(e) => setEvalDays(Number(e.target.value))} /></Field>
            <Field label={`IV shift ${ivShift >= 0 ? '+' : ''}${Math.round(ivShift * 100)} pts`}><input type="range" min={-30} max={30} value={Math.round(ivShift * 100)} onChange={(e) => setIvShift(Number(e.target.value) / 100)} /></Field>
          </div>
        </Card>
        <Card title="Profit / loss" sub={`At expiration (${usDate(lastExp)}) and on ${usDate(evalDate)}; Black-Scholes, r = ${pct(r, 2)}`}>
          {analysis ? (
            <>
              <Legend items={[{ label: 'At expiration', color: SERIES[0] }, { label: `On ${usDate(evalDate)}`, color: SERIES[1], dash: true }]} />
              <div style={{ height: 300 }}>
                <ResponsiveContainer>
                  <LineChart data={analysis.pts} margin={{ top: 24, right: 10, left: 4, bottom: 0 }}>
                    <CartesianGrid {...grid} />
                    <XAxis dataKey="S" type="number" domain={['dataMin', 'dataMax']} {...axis} tickFormatter={(v) => `$${v}`} />
                    <YAxis {...axis} tickFormatter={compactUsd} width={60} />
                    <ReferenceLine y={0} stroke="#707074" />
                    <ReferenceLine x={Number(S.toFixed(2))} stroke="#9c9c9c" strokeDasharray="4 4" label={{ value: `Now ${usd(S)}`, fill: '#9c9c9c', fontSize: 11, position: 'top' }} />
                    {analysis.be.map((b) => <ReferenceLine key={b} x={b} stroke="#d28e05" strokeDasharray="2 3" />)}
                    <Tooltip {...tip} labelFormatter={(v) => `Underlying ${usd(Number(v))}`} formatter={(v, n) => [sUsd(Number(v)), n === 'expiry' ? 'At expiration' : `On ${usDate(evalDate)}`]} />
                    <Line dataKey="expiry" stroke={SERIES[0]} dot={false} strokeWidth={2} isAnimationActive={false} />
                    <Line dataKey="now" stroke={SERIES[1]} dot={false} strokeWidth={2} strokeDasharray="5 4" isAnimationActive={false} />
                  </LineChart>
                </ResponsiveContainer>
              </div>
              <div className="grid g4" style={{ marginTop: 10 }}>
                <div className="kv"><span>Net {analysis.cost >= 0 ? 'debit' : 'credit'}</span><span>{usd(Math.abs(analysis.cost))}</span><span>P&L now</span><span className={cls(analysis.nowPnl)}>{sUsd(analysis.nowPnl)}</span></div>
                <div className="kv"><span>Max profit</span><span className="pos">{analysis.maxP === Infinity ? 'Unlimited' : sUsd(analysis.maxP)}</span><span>Max loss</span><span className="neg">{analysis.maxL === -Infinity ? 'Unlimited' : sUsd(analysis.maxL)}</span></div>
                <div className="kv"><span>Breakevens</span><span>{analysis.be.map((b) => usd(b)).join(', ') || '—'}</span><span>Prob. of profit</span><span title="Lognormal model at the default IV — a model estimate, not a forecast">{analysis.pop !== undefined ? pct(analysis.pop, 1) : '—'}</span></div>
                <div className="kv"><span>Delta (shares)</span><span>{num(analysis.g.delta, 1)}</span><span>Gamma</span><span>{num(analysis.g.gamma, 2)}</span><span>Theta / day</span><span className={cls(analysis.g.theta)}>{sUsd(analysis.g.theta)}</span><span>Vega / 1 pt</span><span>{sUsd(analysis.g.vega)}</span></div>
              </div>
            </>
          ) : <div className="empty">Add legs to see the payoff diagram.</div>}
        </Card>
      </div>
    </div>
  );
}

function Stats() {
  const { state, ledger, asOf } = useStore();
  const [year, setYear] = useState('');
  const rows = useMemo(() => (ledger?.realized ?? []).filter((r) => r.assetClass === 'option' && (!year || yearOf(r.dateSold) === Number(year))), [ledger, year]);
  const s = useMemo(() => optionStats(rows), [rows]);
  const pf = useMemo(() => {
    const live = rows.filter((r) => r.closeType !== 'mtm');
    const w = live.filter((r) => r.gain > 0).reduce((a, r) => a + r.gain, 0);
    const l = -live.filter((r) => r.gain < 0).reduce((a, r) => a + r.gain, 0);
    return l ? w / l : undefined;
  }, [rows]);
  const byUnd = useMemo(() => [...realizedBy(rows, (r) => r.underlying).entries()].map(([k, v]) => ({ k, ...v })).sort((a, b) => b.gain - a.gain), [rows]);
  const byMonth = useMemo(() => [...realizedBy(rows.filter((r) => r.closeType !== 'mtm'), (r) => r.dateSold.slice(0, 7)).entries()].map(([k, v]) => ({ k, gain: v.gain })).sort((a, b) => a.k.localeCompare(b.k)), [rows]);
  const years = [...new Set((ledger?.realized ?? []).filter((r) => r.assetClass === 'option').map((r) => yearOf(r.dateSold)))].sort().reverse();
  const open = (ledger?.openLots ?? []).filter((l) => resolveInstrument(l.symbol, state!.instruments).assetClass === 'option');

  type U = (typeof byUnd)[number];
  const cols: Col<U>[] = [
    { key: 'k', label: 'Underlying', render: (r) => r.k, sort: (r) => r.k },
    { key: 'n', label: 'Closed lots', num: true, render: (r) => r.count, sort: (r) => r.count },
    { key: 'w', label: 'Win rate', num: true, render: (r) => pct(r.wins / r.count, 0), sort: (r) => r.wins / r.count },
    { key: 'st', label: 'Short-term', num: true, render: (r) => <Money v={r.st} />, sort: (r) => r.st },
    { key: 'lt', label: 'Long-term', num: true, render: (r) => <Money v={r.lt} />, sort: (r) => r.lt },
    { key: '1256', label: '1256', num: true, render: (r) => <Money v={r.s1256} />, sort: (r) => r.s1256 },
    { key: 'g', label: 'Total', num: true, render: (r) => <Money v={r.gain} />, sort: (r) => r.gain },
  ];

  return (
    <div className="col">
      <div className="row">
        <select value={year} onChange={(e) => setYear(e.target.value)}><option value="">All years</option>{years.map((y) => <option key={y}>{y}</option>)}</select>
        <span className="faint small">{open.length} open option lot(s)</span>
      </div>
      <div className="grid g6">
        <Stat label="Options P&L" value={sUsd(s.all.pnl, 0)} tone={s.all.pnl} sub={`${s.all.count} closed lots`} />
        <Stat label="Win rate" value={pct(s.all.winRate, 0)} sub={`avg win ${usd(s.all.avgWin, 0)} · avg loss ${usd(s.all.avgLoss, 0)}`} />
        <Stat label="Short premium collected" value={usd(s.premiumCollected, 0)} sub={`${s.short.count} short lots, ${pct(s.short.winRate, 0)} won`} />
        <Stat label="Short options P&L" value={sUsd(s.short.pnl, 0)} tone={s.short.pnl} sub={`${s.short.expired} expired worthless`} />
        <Stat label="Long options P&L" value={sUsd(s.long.pnl, 0)} tone={s.long.pnl} sub={`${s.long.count} long lots, ${s.long.expired} expired`} />
        <Stat label="Profit factor" value={pf !== undefined ? num(pf, 2) : '—'} sub="gross wins ÷ gross losses" />
      </div>
      <div className="grid g2">
        <Card title="Options P&L by month">
          {byMonth.length ? (
            <div style={{ height: 240 }}>
              <ResponsiveContainer>
                <BarChart data={byMonth} margin={{ top: 8, right: 4, left: 4, bottom: 0 }}>
                  <CartesianGrid {...grid} />
                  <XAxis dataKey="k" {...axis} />
                  <YAxis {...axis} tickFormatter={compactUsd} width={56} />
                  <ReferenceLine y={0} stroke="#707074" />
                  <Tooltip {...tip} formatter={(v) => [sUsd(Number(v)), 'P&L']} />
                  <Bar dataKey="gain" isAnimationActive={false} radius={[3, 3, 0, 0]}>{byMonth.map((d) => <Cell key={d.k} fill={d.gain >= 0 ? '#0aac23' : '#eb6263'} />)}</Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          ) : <div className="empty">No closed option trades yet.</div>}
        </Card>
        <Card title="By underlying"><DataTable rows={byUnd} cols={cols} rowKey={(r) => r.k} initialSort={['g', 'desc']} maxHeight={260} /></Card>
      </div>
      <Card title="How option events are taxed here" sub="Sources: IRS Publication 550 (Options; Section 1256 contracts) and Form 6781 instructions">
        <ul className="small muted" style={{ margin: 0, paddingLeft: 18, lineHeight: 1.6 }}>
          <li>Expired long option: loss on the expiration date; holding period decides short/long-term. Expired short option: the premium is a short-term gain on the expiration date.</li>
          <li>Exercised long call: premium + fees are added to the basis of the stock bought; the stock’s holding period starts the day after exercise. Exercised long put: premium reduces the sale proceeds of the stock delivered.</li>
          <li>Assigned short put: premium received reduces the basis of the stock you buy. Assigned short call: premium is added to the sale proceeds of the stock you deliver.</li>
          <li>Broad-based index options (SPX, XSP, NDX, RUT, VIX…) are Section 1256 contracts: 60% long-term / 40% short-term regardless of holding period, and open positions are marked to market at year end (Form 6781). Enter the Dec 31 settlement prices in Settings → Year-end marks.</li>
          <li>Options on stock or ETFs (including SPY/QQQ) are not Section 1256 and go on Form 8949.</li>
        </ul>
        <div className="src" style={{ marginTop: 6 }}><a href="https://www.irs.gov/publications/p550" target="_blank" rel="noreferrer">IRS Pub. 550</a> · <a href="https://www.irs.gov/forms-pubs/about-form-6781" target="_blank" rel="noreferrer">Form 6781</a> · as of {usDate(asOf)}</div>
      </Card>
    </div>
  );
}

export { describeInstrument };
