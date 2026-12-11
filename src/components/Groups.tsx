// Your own groups of symbols ("your own ETF"): define, track over time, open on Charts as @ID.
import { useEffect, useMemo, useState } from 'react';
import { useStore } from '../store';
import { api, type Candle } from '../api';
import { navigate } from '../App';
import { Card, Modal, Alert } from './ui';
import type { Position } from '../../shared/analytics/portfolio';
import { groupSymbol, slugGroupId, type GroupMember, type SymbolGroup } from '../../shared/groups';
import { normalizeSymbol } from '../../shared/instruments';
import { usd, sPct, cls } from '../format';

const ret = (c: Candle[], from: number) => {
  const last = c[c.length - 1];
  const base = [...c].reverse().find((x) => x.time <= from);
  return last && base ? last.close / base.close - 1 : undefined;
};

function GroupRow({ g, onEdit }: { g: SymbolGroup; onEdit: () => void }) {
  const { quotes } = useStore();
  const [hist, setHist] = useState<Candle[] | null>(null);
  const [err, setErr] = useState('');
  const sym = groupSymbol(g.id);
  useEffect(() => {
    let alive = true;
    api.history(sym, '2y', '1d').then((h) => alive && setHist(h.candles), (e) => alive && setErr((e as Error).message));
    return () => { alive = false; };
  }, [sym, g]);
  const q = quotes[sym];
  const now = Date.now() / 1000;
  const ytdStart = Date.UTC(new Date().getUTCFullYear(), 0, 1) / 1000 - 1;
  const r = (from: number) => (hist ? ret(hist, from) : undefined);
  const cell = (v?: number) => <td className={`num ${cls(v)}`}>{v === undefined ? '—' : sPct(v)}</td>;
  return (
    <tr>
      <td>
        <a href={`#/charts?symbol=${encodeURIComponent(sym)}`}><b>{g.name}</b></a> <span className="faint small">{sym}</span>
        <div className="faint small" style={{ maxWidth: 360, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={g.members.map((m) => m.symbol).join(', ')}>
          {g.method === 'shares' ? 'shares' : 'weights'} · {g.members.map((m) => m.symbol).join(', ')}
        </div>
        {err && <div className="neg small">{err}</div>}
      </td>
      <td className="num">{q ? (g.method === 'shares' ? usd(q.price) : q.price.toFixed(2)) : '—'}</td>
      {cell(q?.changePct !== undefined ? q.changePct / 100 : undefined)}
      {cell(r(now - 30 * 86400))}
      {cell(r(ytdStart))}
      {cell(r(now - 365 * 86400))}
      <td className="num">
        <button className="btn ghost sm" onClick={() => navigate('charts', { symbol: sym })}>Chart</button>
        <button className="btn ghost sm" onClick={onEdit}>Edit</button>
      </td>
    </tr>
  );
}

export function Groups({ positions }: { positions: Position[] }) {
  const { state } = useStore();
  const groups = Object.values(state!.groups ?? {}) as SymbolGroup[];
  const [editing, setEditing] = useState<SymbolGroup | 'new' | null>(null);
  return (
    <Card
      title="Your groups"
      sub="Baskets of symbols tracked as one: weighted (rebalanced to your weights, 100 on the base date) or a fixed number of shares. Open one on Charts to use indicators on it."
      actions={<button className="btn sm primary" onClick={() => setEditing('new')}>+ New group</button>}
    >
      {groups.length === 0 ? <div className="empty">No groups yet. Make one from any symbols, or start from your holdings.</div> : (
        <div className="table-wrap">
          <table className="t">
            <thead><tr><th>Group</th><th className="num">Level</th><th className="num">Today</th><th className="num">1M</th><th className="num">YTD</th><th className="num">1Y</th><th /></tr></thead>
            <tbody>{groups.sort((a, b) => a.name.localeCompare(b.name)).map((g) => <GroupRow key={g.id} g={g} onEdit={() => setEditing(g)} />)}</tbody>
          </table>
        </div>
      )}
      {editing && <GroupEditor group={editing === 'new' ? null : editing} positions={positions} onClose={() => setEditing(null)} />}
    </Card>
  );
}

function GroupEditor({ group, positions, onClose }: { group: SymbolGroup | null; positions: Position[]; onClose: () => void }) {
  const { state, patch } = useStore();
  const today = new Date().toISOString().slice(0, 10);
  const [name, setName] = useState(group?.name ?? '');
  const [method, setMethod] = useState<SymbolGroup['method']>(group?.method ?? 'weights');
  const [members, setMembers] = useState<GroupMember[]>(group?.members ?? []);
  const [baseDate, setBaseDate] = useState(group?.baseDate ?? group?.createdAt.slice(0, 10) ?? today);
  const [notes, setNotes] = useState(group?.notes ?? '');
  const [paste, setPaste] = useState('');
  const [err, setErr] = useState('');

  const held = useMemo(() => {
    const m = new Map<string, { qty: number; value: number }>();
    for (const p of positions) {
      if (p.side !== 'long' || !['stock', 'etf', 'fund'].includes(p.inst.assetClass)) continue;
      const o = m.get(p.symbol) ?? { qty: 0, value: 0 };
      o.qty += p.qty;
      o.value += p.marketValue ?? 0;
      m.set(p.symbol, o);
    }
    return m;
  }, [positions]);

  const addSymbols = (list: string[]) => {
    const have = new Set(members.map((m) => m.symbol));
    const add = list.map((s) => normalizeSymbol(s)).filter((s) => s && !have.has(s) && !s.startsWith('@'));
    setMembers([...members, ...[...new Set(add)].map((symbol) => ({ symbol, amount: 1 }))]);
  };
  const total = members.reduce((a, m) => a + (m.amount > 0 ? m.amount : 0), 0);

  const save = async () => {
    const n = name.trim();
    if (!n) { setErr('Give the group a name.'); return; }
    const ms = members.filter((m) => m.symbol && m.amount > 0);
    if (!ms.length) { setErr('Add at least one symbol with a weight or share count above zero.'); return; }
    const existing = state!.groups ?? {};
    let id = group?.id ?? slugGroupId(n);
    if (!group) { const base = id; let k = 2; while (existing[id]) id = `${base}${k++}`; }
    const g: SymbolGroup = { id, name: n, method, members: ms, baseDate: method === 'weights' ? baseDate : undefined, notes: notes || undefined, createdAt: group?.createdAt ?? new Date().toISOString() };
    await api.put('groups', id, g);
    patch((s) => ({ ...s, groups: { ...(s.groups ?? {}), [id]: g } }));
    onClose();
  };
  const remove = async () => {
    if (!group || !confirm(`Delete the group ${group.name}?`)) return;
    await api.del('groups', group.id);
    patch((s) => { const n = { ...(s.groups ?? {}) }; delete n[group.id]; return { ...s, groups: n }; });
    onClose();
  };

  return (
    <Modal title={group ? `Edit ${group.name}` : 'New group'} onClose={onClose} width={720}>
      <div className="form-grid">
        <label className="small">Name<input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. AI infrastructure" style={{ width: '100%' }} /></label>
        <label className="small">Method
          <select value={method} onChange={(e) => setMethod(e.target.value as SymbolGroup['method'])} style={{ width: '100%' }}>
            <option value="weights">Weights, rebalanced (index = 100 on base date)</option>
            <option value="shares">Fixed shares (basket value in $)</option>
          </select>
        </label>
        {method === 'weights' && <label className="small">Base date (= 100)<input type="date" value={baseDate} max={today} onChange={(e) => setBaseDate(e.target.value)} style={{ width: '100%' }} /></label>}
      </div>
      <div className="row" style={{ gap: 6, margin: '10px 0', flexWrap: 'wrap' }}>
        <input placeholder="Add symbols: AAPL, MSFT NVDA…" value={paste} onChange={(e) => setPaste(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { addSymbols(paste.split(/[\s,;]+/)); setPaste(''); } }} style={{ flex: 1, minWidth: 220 }} />
        <button className="btn sm" onClick={() => { addSymbols(paste.split(/[\s,;]+/)); setPaste(''); }}>Add</button>
        {held.size > 0 && <button className="btn sm" title="Add every stock/ETF you hold" onClick={() => {
          const have = new Set(members.map((m) => m.symbol));
          const add = [...held.entries()].filter(([s]) => !have.has(s)).map(([symbol, h]) => ({ symbol, amount: method === 'shares' ? h.qty : Math.round(h.value) || 1 }));
          setMembers([...members, ...add]);
        }}>+ My holdings</button>}
        {method === 'weights' && members.length > 0 && <button className="btn sm ghost" onClick={() => setMembers(members.map((m) => ({ ...m, amount: 1 })))}>Equal weight</button>}
      </div>
      {members.length > 0 && (
        <table className="t small">
          <thead><tr><th>Symbol</th><th className="num">{method === 'shares' ? 'Shares' : 'Weight (any scale)'}</th>{method === 'weights' && <th className="num">Share of group</th>}<th /></tr></thead>
          <tbody>{members.map((m, i) => (
            <tr key={m.symbol}>
              <td><b>{m.symbol}</b></td>
              <td className="num"><input type="number" min={0} step="any" value={m.amount} onChange={(e) => setMembers(members.map((x, j) => (j === i ? { ...x, amount: Number(e.target.value) } : x)))} style={{ width: 110, textAlign: 'right' }} /></td>
              {method === 'weights' && <td className="num">{total ? `${((Math.max(0, m.amount) / total) * 100).toFixed(1)}%` : '—'}</td>}
              <td><button className="btn ghost sm" onClick={() => setMembers(members.filter((_, j) => j !== i))} aria-label={`Remove ${m.symbol}`}>✕</button></td>
            </tr>
          ))}</tbody>
        </table>
      )}
      <label className="small" style={{ display: 'block', marginTop: 10 }}>Notes<input value={notes} onChange={(e) => setNotes(e.target.value)} style={{ width: '100%' }} /></label>
      {err && <Alert level="error">{err}</Alert>}
      <div className="row" style={{ marginTop: 14 }}>
        {group && <button className="btn ghost" onClick={remove}>Delete group</button>}
        <div style={{ flex: 1 }} />
        <button className="btn ghost" onClick={onClose}>Cancel</button>
        <button className="btn primary" onClick={save}>Save</button>
      </div>
    </Modal>
  );
}
