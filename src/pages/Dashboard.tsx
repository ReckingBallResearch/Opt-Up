import { useEffect, useMemo, useState } from 'react';
import { ResponsiveContainer, BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, Cell, ReferenceLine } from 'recharts';
import { useStore } from '../store';
import { navigate } from '../App';
import { Card, Stat, Seg, Alert, DataTable, Money, type Col } from '../components/ui';
import { Donut, axis, grid, tip, compactUsd } from '../charts/rc';
import { buildPositions, longTermSoon, harvestCandidates, type Position } from '../../shared/analytics/portfolio';
import { describeInstrument, resolveInstrument } from '../../shared/instruments';
import { yearOf, daysBetween } from '../../shared/dates';
import { usd, sUsd, sPct, pct, cls, usDate, freshText } from '../format';
import { api } from '../api';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function Dashboard() {
  const { state, ledger, prices, quotes, asOf, watch } = useStore();
  const [alloc, setAlloc] = useState<'class' | 'symbol' | 'sector' | 'account'>('class');
  const year = yearOf(asOf);
  const wl = state!.watchlists.Default ?? [];
  useEffect(() => { watch(wl); }, [wl, watch]);

  const positions = useMemo(() => (ledger ? buildPositions(ledger, prices, state!.instruments, asOf) : []), [ledger, prices, state, asOf]);
  const totals = useMemo(() => {
    let mv = 0, basis = 0, unreal = 0, uST = 0, uLT = 0, day = 0, missing = 0;
    for (const p of positions) {
      if (p.marketValue === undefined) { missing++; continue; }
      mv += p.marketValue;
      basis += p.side === 'long' ? p.basis : -p.basis;
      unreal += p.unrealized ?? 0;
      uST += p.unrealizedST ?? 0;
      uLT += p.unrealizedLT ?? 0;
      day += p.dayChange ?? 0;
    }
    const cash = Object.values(ledger?.cash ?? {}).reduce((s, x) => s + x, 0);
    return { mv, basis, unreal, uST, uLT, day, missing, cash };
  }, [positions, ledger]);

  const ytd = useMemo(() => {
    const r = (ledger?.realized ?? []).filter((x) => yearOf(x.dateSold) === year && x.taxable);
    const st = r.filter((x) => x.term === 'ST').reduce((s, x) => s + x.gain, 0);
    const lt = r.filter((x) => x.term === 'LT').reduce((s, x) => s + x.gain, 0);
    const s1256 = r.filter((x) => x.term === '1256').reduce((s, x) => s + x.gain, 0);
    const inc = (ledger?.income ?? []).filter((x) => yearOf(x.date) === year && x.kind !== 'fee' && x.kind !== 'roc').reduce((s, x) => s + x.amount, 0);
    const wash = r.reduce((s, x) => s + x.washDisallowed, 0);
    const monthly = MONTHS.map((m, i) => ({ m, gain: r.filter((x) => Number(x.dateSold.slice(5, 7)) === i + 1).reduce((s, x) => s + x.gain, 0) }));
    return { st, lt, s1256, total: st + lt + s1256, inc, wash, monthly };
  }, [ledger, year]);

  const allocData = useMemo(() => {
    const m = new Map<string, number>();
    const acctName = Object.fromEntries(state!.accounts.map((a) => [a.id, a.name]));
    for (const p of positions) {
      const v = p.marketValue ?? (p.side === 'long' ? p.basis : -p.basis);
      if (v <= 0) continue;
      const k = alloc === 'class' ? (p.inst.assetClass === 'option' ? 'Options (long)' : p.inst.assetClass === 'bond' ? `Bonds · ${p.inst.bondKind ?? 'other'}` : p.inst.assetClass.toUpperCase() === 'ETF' ? 'ETFs' : p.inst.assetClass === 'fund' ? 'Funds' : 'Stocks')
        : alloc === 'symbol' ? (p.inst.assetClass === 'option' ? p.inst.underlying ?? p.symbol : p.symbol)
        : alloc === 'sector' ? (p.inst.sector ?? (p.inst.assetClass === 'bond' ? 'Fixed income' : p.inst.assetClass === 'etf' ? 'ETF / fund' : 'Unclassified'))
        : acctName[p.accountId] ?? p.accountId;
      m.set(k, (m.get(k) ?? 0) + v);
    }
    if (totals.cash > 0) m.set('Cash', totals.cash);
    return [...m.entries()].map(([name, value]) => ({ name, value }));
  }, [positions, alloc, totals.cash, state]);

  const expiring = useMemo(() => positions.filter((p) => p.inst.assetClass === 'option' && p.inst.expiration && daysBetween(asOf, p.inst.expiration) <= 14).sort((a, b) => a.inst.expiration!.localeCompare(b.inst.expiration!)), [positions, asOf]);
  const ltSoon = useMemo(() => (ledger ? longTermSoon(ledger, prices, state!.instruments, asOf, 45) : []), [ledger, prices, state, asOf]);
  const harvest = useMemo(() => (ledger ? harvestCandidates(ledger, state!.txns, prices, state!.instruments, asOf, state!.accounts) : []), [ledger, prices, state, asOf]);
  const errors = (ledger?.warnings ?? []).filter((w) => w.level === 'error');

  const [yields, setYields] = useState<{ label: string; yield: number; change?: number }[]>([]);
  useEffect(() => { api.yields().then((y) => setYields(y.filter((x) => Number.isFinite(x.yield)))).catch(() => undefined); }, []);

  const cols: Col<Position>[] = [
    { key: 'sym', label: 'Position', render: (p) => <a onClick={(e) => { e.preventDefault(); navigate('charts', { symbol: p.inst.assetClass === 'option' ? p.inst.underlying ?? p.symbol : p.symbol }); }} href="#">{describeInstrument(p.inst)}</a>, sort: (p) => p.symbol },
    { key: 'qty', label: 'Qty', num: true, render: (p) => `${p.side === 'short' ? '−' : ''}${p.qty.toLocaleString()}`, sort: (p) => p.qty },
    { key: 'px', label: 'Price', num: true, render: (p) => usd(p.price), sort: (p) => p.price ?? 0 },
    { key: 'day', label: 'Day', num: true, render: (p) => <Money v={p.dayChange} />, sort: (p) => p.dayChange ?? 0 },
    { key: 'mv', label: 'Value', num: true, render: (p) => usd(p.marketValue), sort: (p) => p.marketValue ?? 0 },
    { key: 'u', label: 'Unrealized', num: true, render: (p) => <Money v={p.unrealized} />, sort: (p) => p.unrealized ?? 0 },
    { key: 'w', label: 'Weight', num: true, render: (p) => (p.marketValue !== undefined && totals.mv ? pct(p.marketValue / totals.mv, 1) : '—'), sort: (p) => p.marketValue ?? 0 },
  ];

  if (!state!.txns.length) {
    return (
      <div>
        <div className="page-head"><h1>Welcome to Opt-Up</h1></div>
        <div className="grid g3">
          <Card title="1 · Add your accounts">Settings → Accounts: brokerage, IRA, Roth… Retirement accounts are tracked but excluded from taxable gains.<div style={{ marginTop: 10 }}><button className="btn" onClick={() => navigate('settings')}>Open settings</button></div></Card>
          <Card title="2 · Enter or import trades">Add trades by hand (stocks, ETFs, options, Treasuries, munis, CDs) or import your broker's CSV export.<div className="row" style={{ marginTop: 10 }}><button className="btn primary" onClick={() => navigate('transactions', { add: '1' })}>Add transaction</button><button className="btn" onClick={() => navigate('transactions')}>Import CSV</button></div></Card>
          <Card title="3 · Add your income for taxes">Taxes → enter W-2 wages and withholding. Filing status defaults to Single (federal and California).<div style={{ marginTop: 10 }}><button className="btn" onClick={() => navigate('taxes')}>Open taxes</button></div></Card>
        </div>
        <div style={{ marginTop: 12 }}><Watchlist symbols={wl} quotes={quotes} /></div>
      </div>
    );
  }

  return (
    <div>
      <div className="page-head">
        <h1>Dashboard</h1>
        <span className="faint">as of {usDate(asOf)}</span>
        <div className="spacer" />
        <button className="btn primary" onClick={() => navigate('transactions', { add: '1' })}>+ Add transaction</button>
      </div>
      {errors.length > 0 && <div style={{ marginBottom: 12 }}><Alert level="error">{errors.length} ledger problem{errors.length > 1 ? 's' : ''} (e.g. “{errors[0].message}”). <a href="#/transactions">Review transactions</a></Alert></div>}
      <div className="grid g6" style={{ marginBottom: 12 }}>
        <Stat label="Market value" value={usd(totals.mv, 0)} sub={totals.missing ? `${totals.missing} position(s) without a price` : `Cash ${usd(totals.cash, 0)}`} />
        <Stat label="Today" value={sUsd(totals.day, 0)} tone={totals.day} sub={totals.mv ? sPct(totals.day / (totals.mv - totals.day)) : undefined} />
        <Stat label="Unrealized P&L" value={sUsd(totals.unreal, 0)} tone={totals.unreal} sub={<>ST <span className={cls(totals.uST)}>{sUsd(totals.uST, 0)}</span> · LT <span className={cls(totals.uLT)}>{sUsd(totals.uLT, 0)}</span></>} />
        <Stat label={`Realized ${year} (taxable)`} value={sUsd(ytd.total, 0)} tone={ytd.total} sub={<>ST {sUsd(ytd.st, 0)} · LT {sUsd(ytd.lt, 0)}{ytd.s1256 ? ` · 1256 ${sUsd(ytd.s1256, 0)}` : ''}</>} />
        <Stat label={`Dividends & interest ${year}`} value={usd(ytd.inc, 0)} />
        <Stat label={`Wash-sale disallowed ${year}`} value={usd(ytd.wash, 0)} sub="added to replacement basis" />
      </div>
      <div className="grid g3" style={{ marginBottom: 12 }}>
        <Card title="Allocation" actions={<Seg value={alloc} onChange={setAlloc} options={[['class', 'Class'], ['symbol', 'Symbol'], ['sector', 'Sector'], ['account', 'Account']]} />}>
          <Donut data={allocData} height={190} center={<><b style={{ fontSize: 15 }}>{usd(totals.mv + Math.max(0, totals.cash), 0)}</b><span className="faint">total</span></>} />
        </Card>
        <Card title={`Realized P&L by month · ${year}`} sub="Taxable accounts, after wash-sale adjustments">
          <div style={{ height: 230 }}>
            <ResponsiveContainer>
              <BarChart data={ytd.monthly} margin={{ top: 8, right: 4, left: 4, bottom: 0 }}>
                <CartesianGrid {...grid} />
                <XAxis dataKey="m" {...axis} />
                <YAxis {...axis} tickFormatter={compactUsd} width={54} />
                <ReferenceLine y={0} stroke="#707074" />
                <Tooltip {...tip} formatter={(v) => [sUsd(Number(v)), 'Realized']} />
                <Bar dataKey="gain" radius={[3, 3, 0, 0]} isAnimationActive={false}>
                  {ytd.monthly.map((d) => <Cell key={d.m} fill={d.gain >= 0 ? '#0aac23' : '#eb6263'} />)}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        </Card>
        <Card title="Action items">
          <div className="col small">
            {expiring.length > 0 && <div><b>Options expiring within 14 days</b>{expiring.map((p) => <div key={p.key} className="row"><span>{describeInstrument(p.inst)}</span><span className="faint">{p.side} {p.qty}</span><span className="spacer" style={{ flex: 1 }} /><span>{daysBetween(asOf, p.inst.expiration!)}d</span></div>)}<div className="faint">Record EXPIRE / ASSIGN / EXERCISE after expiration so basis stays right.</div></div>}
            {ltSoon.length > 0 && <div><b>Turning long-term soon (gains)</b>{ltSoon.slice(0, 5).map((x) => <div key={x.lot.id} className="row"><span>{x.lot.symbol}</span><span className="faint">{x.lot.qty} on {usDate(x.longTermDate)}</span><span style={{ flex: 1 }} /><Money v={x.unrealized} digits={0} /></div>)}<div className="faint">Selling before that date taxes the gain at ordinary rates.</div></div>}
            {harvest.length > 0 && <div><b>Tax-loss harvesting</b><div>{harvest.length} lot(s) with losses totalling <span className="neg">{sUsd(harvest.reduce((s, h) => s + h.unrealized, 0), 0)}</span>.</div><a href="#/optimize?tab=harvest">See candidates and wash-sale risk →</a></div>}
            {!expiring.length && !ltSoon.length && !harvest.length && <div className="faint">Nothing needs attention right now.</div>}
            {yields.length > 0 && (<><div className="hr" /><b>Treasury yields</b><div className="kv">{yields.map((y) => <span key={y.label} style={{ display: 'contents' }}><span>{y.label}</span><span>{y.yield.toFixed(3)}%{y.change !== undefined && <span className={cls(y.change)}> {y.change >= 0 ? '+' : '−'}{Math.abs(y.change * 100).toFixed(1)}bp</span>}</span></span>)}</div></>)}
          </div>
        </Card>
      </div>
      <div className="grid" style={{ gridTemplateColumns: 'minmax(0, 2.3fr) minmax(300px, 1fr)' }}>
        <Card title="Positions" actions={<button className="btn sm" onClick={() => navigate('positions')}>Lots & details →</button>}>
          <DataTable rows={positions} cols={cols} rowKey={(p) => p.key} initialSort={['mv', 'desc']} maxHeight={420} />
        </Card>
        <Watchlist symbols={wl} quotes={quotes} />
      </div>
    </div>
  );
}

function Watchlist({ symbols, quotes }: { symbols: string[]; quotes: ReturnType<typeof useStore>['quotes'] }) {
  const { state, reload } = useStore();
  const [add, setAdd] = useState('');
  const save = async (list: string[]) => { await api.put('watchlists', 'Default', list); await reload(); };
  return (
    <Card title="Watchlist">
      <table className="t">
        <thead><tr><th>Symbol</th><th className="num">Last</th><th className="num">Change</th><th></th></tr></thead>
        <tbody>
          {symbols.map((s) => {
            const q = quotes[s];
            return (
              <tr key={s}>
                <td><a href={`#/charts?symbol=${encodeURIComponent(s)}`}>{s}</a> {q && q.freshness !== 'realtime' && !(q.freshness === 'unknown' && (q.ageSec ?? 0) < 60) && freshText(q) && <span className="badge" title={`Source: ${q.source}`}>{freshText(q)}</span>}</td>
                <td className="num">{usd(q?.price)}</td>
                <td className={`num ${cls(q?.changePct)}`}>{q?.changePct !== undefined ? sPct(q.changePct / 100) : '—'}</td>
                <td><button className="btn ghost sm" aria-label={`Remove ${s}`} onClick={() => save(symbols.filter((x) => x !== s))}>✕</button></td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <form className="row" style={{ marginTop: 8 }} onSubmit={(e) => { e.preventDefault(); const s = add.trim().toUpperCase(); if (s && !symbols.includes(s)) save([...symbols, s]); setAdd(''); }}>
        <input placeholder="Add symbol" value={add} onChange={(e) => setAdd(e.target.value)} style={{ flex: 1 }} />
        <button className="btn sm">Add</button>
      </form>
      {state && <div className="src" style={{ marginTop: 6 }}>Quotes refresh every {state.settings.quoteRefreshSec ?? 30}s while this tab is visible.</div>}
    </Card>
  );
}

export { resolveInstrument };
