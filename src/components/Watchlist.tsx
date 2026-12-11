// Full watchlist: every symbol you hold, your watched symbols, Treasury yields and your groups, with day and 52-week ranges.
import { useEffect, useMemo, useState } from 'react';
import { useStore } from '../store';
import { api, type Quote } from '../api';
import { Card, DataTable, Seg, type Col } from './ui';
import type { Position } from '../../shared/analytics/portfolio';
import { groupSymbol, type SymbolGroup } from '../../shared/groups';
import { usd, sUsd, sPct, cls, freshText } from '../format';

export const RATES: [string, string][] = [['^IRX', '13-week T-bill yield'], ['^FVX', '5-year Treasury yield'], ['^TNX', '10-year Treasury yield'], ['^TYX', '30-year Treasury yield']];
const RATE_SET = new Set(RATES.map(([s]) => s));

type Kind = 'held' | 'watch' | 'rate' | 'group';
interface Row { symbol: string; kinds: Set<Kind>; name?: string; q?: Quote; value?: number; unreal?: number; day?: number; manualPrice?: number }

function Range({ lo, hi, v }: { lo?: number; hi?: number; v?: number }) {
  if (lo === undefined || hi === undefined || v === undefined || !(hi > lo)) return <span className="faint">—</span>;
  const f = Math.max(0, Math.min(1, (v - lo) / (hi - lo)));
  const d = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: n < 10 ? 3 : 2 });
  return (
    <span className="range" title={`Low ${d(lo)} · High ${d(hi)} · now ${d(v)} (${Math.round(f * 100)}% of the range)`}>
      <span className="faint">{d(lo)}</span>
      <span className="range-track"><span className="range-dot" style={{ left: `${f * 100}%` }} /></span>
      <span className="faint">{d(hi)}</span>
    </span>
  );
}

export function Watchlist({ positions }: { positions: Position[] }) {
  const { state, quotes, quoteErrors, watch, patch } = useStore();
  const [filter, setFilter] = useState<'all' | Kind>('all');
  const [text, setText] = useState('');
  const [add, setAdd] = useState('');
  const wl = state!.watchlists.Default ?? [];
  const groups = Object.values(state!.groups ?? {}) as SymbolGroup[];

  const rows = useMemo(() => {
    const m = new Map<string, Row>();
    const row = (s: string) => { let r = m.get(s); if (!r) { r = { symbol: s, kinds: new Set() }; m.set(s, r); } return r; };
    for (const p of positions) {
      const s = p.inst.assetClass === 'option' ? p.inst.underlying ?? p.symbol : p.symbol;
      const r = row(s);
      r.kinds.add('held');
      if (p.inst.assetClass !== 'option' || s === p.symbol) r.name ??= p.inst.name;
      r.value = (r.value ?? 0) + (p.marketValue ?? 0);
      r.unreal = (r.unreal ?? 0) + (p.unrealized ?? 0);
      r.day = (r.day ?? 0) + (p.dayChange ?? 0);
      if (p.inst.manualPrice !== undefined) r.manualPrice = p.inst.manualPrice;
    }
    for (const s of wl) row(s).kinds.add(RATE_SET.has(s) ? 'rate' : 'watch');
    for (const [s, n] of RATES) { const r = row(s); r.kinds.add('rate'); r.name = n; }
    for (const g of groups) { const r = row(groupSymbol(g.id)); r.kinds.add('group'); r.name = `${g.name} · ${g.members.length} symbols`; }
    for (const r of m.values()) { r.q = quotes[r.symbol]; r.name ??= r.q?.name; }
    return [...m.values()];
  }, [positions, wl, groups, quotes]);

  const symKey = rows.filter((r) => r.manualPrice === undefined).map((r) => r.symbol).join(',');
  useEffect(() => { if (symKey) watch(symKey.split(',')); }, [symKey, watch]);

  const shown = rows.filter((r) => (filter === 'all' || r.kinds.has(filter)) && (!text || `${r.symbol} ${r.name ?? ''}`.toLowerCase().includes(text.toLowerCase())));
  const saveWl = async (list: string[]) => {
    await api.put('watchlists', 'Default', list);
    patch((s) => ({ ...s, watchlists: { ...s.watchlists, Default: list } }));
  };
  const isRate = (r: Row) => r.kinds.has('rate');
  const fmtPx = (r: Row) => (r.q ? (isRate(r) ? `${r.q.price.toFixed(3)}%` : usd(r.q.price)) : r.manualPrice !== undefined ? <span title="Manual price">{r.manualPrice.toFixed(3)} ✎</span> : '—');
  const offHigh = (r: Row) => (r.q?.high52 ? r.q.price / r.q.high52 - 1 : undefined);

  const cols: Col<Row>[] = [
    {
      key: 'sym', label: 'Symbol', sort: (r) => r.symbol,
      render: (r) => (
        <span className="wl-sym">
          <a href={`#/charts?symbol=${encodeURIComponent(r.symbol)}`}><b>{r.symbol}</b></a>
          {r.kinds.has('held') && <span className="badge info" title="You hold this">held</span>}
          {r.kinds.has('group') && <span className="badge">group</span>}
          {r.q && r.q.freshness !== 'realtime' && !(r.q.freshness === 'unknown' && (r.q.ageSec ?? 0) < 60) && freshText(r.q) && <span className="badge" title={`Source: ${r.q.source}`}>{freshText(r.q)}</span>}
          {!r.q && quoteErrors[r.symbol] && <span className="badge warn" title={quoteErrors[r.symbol]}>no quote</span>}
          <span className="faint small wl-name">{r.name}</span>
        </span>
      ),
    },
    { key: 'px', label: 'Last', num: true, render: fmtPx, sort: (r) => r.q?.price ?? r.manualPrice ?? 0 },
    { key: 'chg', label: 'Change', num: true, render: (r) => (r.q?.change !== undefined ? <span className={cls(r.q.change)}>{isRate(r) ? `${r.q.change >= 0 ? '+' : '−'}${Math.abs(r.q.change * 100).toFixed(1)}bp` : sUsd(r.q.change)}</span> : '—'), sort: (r) => r.q?.change ?? 0 },
    { key: 'pct', label: '%', num: true, render: (r) => (r.q?.changePct !== undefined ? <span className={cls(r.q.changePct)}>{sPct(r.q.changePct / 100)}</span> : '—'), sort: (r) => r.q?.changePct ?? -999 },
    { key: 'day', label: 'Day range', render: (r) => <Range lo={r.q?.dayLow} hi={r.q?.dayHigh} v={r.q?.price} /> },
    { key: 'r52', label: '52-week range', render: (r) => <Range lo={r.q?.low52} hi={r.q?.high52} v={r.q?.price} /> },
    { key: 'off', label: 'From 52w high', num: true, title: 'How far below the 52-week high the last price is', render: (r) => { const o = offHigh(r); return o === undefined ? '—' : <span className={o > -0.001 ? 'pos' : ''}>{sPct(o)}</span>; }, sort: (r) => offHigh(r) ?? -9 },
    { key: 'vol', label: 'Volume', num: true, render: (r) => (r.q?.volume ? compact(r.q.volume) : '—'), sort: (r) => r.q?.volume ?? 0 },
    { key: 'val', label: 'Your value', num: true, render: (r) => (r.value ? usd(r.value, 0) : ''), sort: (r) => r.value ?? 0 },
    { key: 'pl', label: 'Your day / unrealized', num: true, render: (r) => (r.kinds.has('held') ? <span className="small"><span className={cls(r.day)}>{sUsd(r.day, 0)}</span> / <span className={cls(r.unreal)}>{sUsd(r.unreal, 0)}</span></span> : ''), sort: (r) => r.unreal ?? 0 },
    { key: 'x', label: '', render: (r) => (wl.includes(r.symbol) ? <button className="btn ghost sm" title="Stop watching" aria-label={`Remove ${r.symbol}`} onClick={() => saveWl(wl.filter((x) => x !== r.symbol))}>✕</button> : null) },
  ];

  const count = (k: Kind) => rows.filter((r) => r.kinds.has(k)).length;
  return (
    <Card
      title={`Watchlist · ${rows.length}`}
      sub="Everything you hold plus what you watch. Click a symbol to chart it."
      actions={
        <div className="row" style={{ gap: 6 }}>
          <Seg value={filter} onChange={setFilter} options={[['all', 'All'], ['held', `Holdings ${count('held')}`], ['watch', `Watching ${count('watch')}`], ['rate', 'Rates'], ['group', `Groups ${count('group')}`]]} />
          <input placeholder="Filter…" value={text} onChange={(e) => setText(e.target.value)} style={{ width: 120 }} />
          <form className="row" style={{ gap: 4 }} onSubmit={(e) => { e.preventDefault(); const s = add.trim().toUpperCase(); if (s && !wl.includes(s)) saveWl([...wl, s]); setAdd(''); }}>
            <input placeholder="Add symbol" value={add} onChange={(e) => setAdd(e.target.value)} style={{ width: 100 }} />
            <button className="btn sm">Add</button>
          </form>
        </div>
      }
    >
      <DataTable rows={shown} cols={cols} rowKey={(r) => r.symbol} initialSort={['val', 'desc']} maxHeight={640} empty="No symbols match." />
      <div className="src" style={{ marginTop: 6 }}>Quotes refresh every {state!.settings.quoteRefreshSec ?? 30}s while this window is visible. Day range is the latest session; 52-week range from the quote source, or from daily history when the source has none. Yields are Cboe indexes via Yahoo (^IRX, ^FVX, ^TNX, ^TYX).</div>
    </Card>
  );
}

function compact(n: number) {
  return n >= 1e9 ? `${(n / 1e9).toFixed(2)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}K` : String(n);
}
