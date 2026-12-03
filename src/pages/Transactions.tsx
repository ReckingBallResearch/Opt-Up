import { useEffect, useMemo, useState } from 'react';
import { useStore } from '../store';
import { api, download } from '../api';
import { Card, DataTable, Alert, type Col } from '../components/ui';
import { TxnForm } from '../components/TxnForm';
import { ImportDialog } from '../components/ImportDialog';
import { describeInstrument, resolveInstrument, multiplierOf } from '../../shared/instruments';
import type { Txn } from '../../shared/types';
import { usd, usDate } from '../format';
import { yearOf } from '../../shared/dates';

const CSV_COLS = ['date', 'account', 'action', 'symbol', 'quantity', 'price', 'fees', 'amount', 'note'] as const;
const TEMPLATE = `date,account,action,symbol,quantity,price,fees,amount,note
2025-01-02,Brokerage,BUY,AAPL,10,243.85,0,,
2025-01-10,Brokerage,STO,AAPL250221C00260000,1,3.10,0.65,,covered call
2025-02-21,Brokerage,EXPIRE,AAPL250221C00260000,1,0,0,,
2025-03-14,Brokerage,DIVIDEND,AAPL,0,0,0,2.50,
`;

function cashOf(t: Txn, instruments: Record<string, import('../../shared/types').Instrument>): number | undefined {
  const i = resolveInstrument(t.symbol, instruments);
  const m = multiplierOf(i);
  const ai = t.accruedInterest ?? 0;
  switch (t.action) {
    case 'BUY': case 'COVER': case 'BTO': case 'BTC': return -(t.quantity * t.price * m + t.fees + ai);
    case 'SELL': case 'SHORT': case 'STO': case 'STC': return t.quantity * t.price * m - t.fees + ai;
    case 'MATURE': return t.quantity * m * 100 - t.fees;
    case 'EXERCISE': case 'ASSIGN': {
      if (i.assetClass !== 'option' || i.cashSettled || i.strike === undefined) return undefined;
      const buysStock = (t.action === 'EXERCISE' && i.right === 'C') || (t.action === 'ASSIGN' && i.right === 'P');
      return (buysStock ? -1 : 1) * i.strike * t.quantity * m - t.fees;
    }
    case 'DIVIDEND': case 'INTEREST': case 'DEPOSIT': case 'ROC': return t.amount;
    case 'FEE': case 'WITHDRAW': return t.amount !== undefined ? -t.amount : undefined;
    default: return undefined;
  }
}

export function Transactions({ params }: { params: URLSearchParams }) {
  const { state, ledger, reload } = useStore();
  const [edit, setEdit] = useState<Partial<Txn> | null>(null);
  const [importing, setImporting] = useState(false);
  const [q, setQ] = useState(params.get('symbol') ?? '');
  const [acct, setAcct] = useState('');
  const [year, setYear] = useState('');
  const [kind, setKind] = useState('');
  const [sel, setSel] = useState<Set<string>>(new Set());

  useEffect(() => {
    if (params.get('add')) setEdit({ symbol: params.get('symbol') ?? undefined, action: (params.get('action') as Txn['action']) ?? undefined });
  }, [params]);

  const txns = state!.txns;
  const years = useMemo(() => [...new Set(txns.map((t) => yearOf(t.date)))].sort().reverse(), [txns]);
  const acctName = useMemo(() => Object.fromEntries(state!.accounts.map((a) => [a.id, a.name])), [state]);
  const warnByTxn = useMemo(() => {
    const m = new Map<string, string[]>();
    for (const w of ledger?.warnings ?? []) if (w.txnId && w.level !== 'info') m.set(w.txnId, [...(m.get(w.txnId) ?? []), w.message]);
    return m;
  }, [ledger]);

  const rows = useMemo(() => {
    const needle = q.trim().toUpperCase();
    return txns.filter((t) => {
      if (acct && t.accountId !== acct) return false;
      if (year && yearOf(t.date) !== Number(year)) return false;
      if (kind === 'options' && !/\d{6}[CP]\d{8}$/.test(t.symbol)) return false;
      if (kind === 'stocks' && (/\d{6}[CP]\d{8}$/.test(t.symbol) || ['DIVIDEND', 'INTEREST', 'FEE', 'DEPOSIT', 'WITHDRAW'].includes(t.action))) return false;
      if (kind === 'cash' && !['DIVIDEND', 'INTEREST', 'FEE', 'DEPOSIT', 'WITHDRAW', 'ROC'].includes(t.action)) return false;
      if (kind === 'problems' && !warnByTxn.has(t.id)) return false;
      if (needle && !t.symbol.includes(needle) && !(t.note ?? '').toUpperCase().includes(needle) && !t.action.includes(needle)) return false;
      return true;
    });
  }, [txns, q, acct, year, kind, warnByTxn]);

  const del = async (ids: string[]) => {
    if (!confirm(`Delete ${ids.length} transaction${ids.length > 1 ? 's' : ''}? A backup is kept automatically.`)) return;
    await api.deleteTxns(ids);
    setSel(new Set());
    await reload();
  };

  const exportCsv = () => {
    const esc = (s: unknown) => { const v = s === undefined || s === null ? '' : String(s); return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v; };
    const lines = [CSV_COLS.join(',')];
    for (const t of [...rows].sort((a, b) => a.date.localeCompare(b.date))) {
      lines.push([t.date, acctName[t.accountId] ?? t.accountId, t.action, t.symbol, t.quantity, t.price, t.fees, t.amount ?? '', t.note ?? ''].map(esc).join(','));
    }
    download(`opt-up-transactions-${new Date().toISOString().slice(0, 10)}.csv`, lines.join('\n'));
  };

  const allSel = rows.length > 0 && rows.every((r) => sel.has(r.id));
  const cols: Col<Txn>[] = [
    { key: 'sel', label: <input type="checkbox" checked={allSel} onChange={() => setSel(allSel ? new Set() : new Set(rows.map((r) => r.id)))} />, render: (t) => <input type="checkbox" checked={sel.has(t.id)} onClick={(e) => e.stopPropagation()} onChange={() => { const n = new Set(sel); n.has(t.id) ? n.delete(t.id) : n.add(t.id); setSel(n); }} /> },
    { key: 'date', label: 'Date', render: (t) => usDate(t.date), sort: (t) => `${t.date}${String(t.seq ?? 0).padStart(4, '0')}` },
    { key: 'account', label: 'Account', render: (t) => acctName[t.accountId] ?? t.accountId, sort: (t) => acctName[t.accountId] ?? '' },
    { key: 'action', label: 'Action', render: (t) => <span className="badge">{t.action}</span>, sort: (t) => t.action },
    { key: 'symbol', label: 'Instrument', render: (t) => (<span title={t.symbol}>{t.symbol === 'CASH' ? '—' : describeInstrument(resolveInstrument(t.symbol, state!.instruments))}</span>), sort: (t) => t.symbol },
    { key: 'qty', label: 'Qty', num: true, render: (t) => (t.quantity ? t.quantity.toLocaleString() : ''), sort: (t) => t.quantity },
    { key: 'price', label: 'Price', num: true, render: (t) => (t.price ? t.price.toLocaleString('en-US', { maximumFractionDigits: 4 }) : ''), sort: (t) => t.price },
    { key: 'fees', label: 'Fees', num: true, render: (t) => (t.fees ? usd(t.fees) : ''), sort: (t) => t.fees },
    { key: 'cash', label: 'Cash', num: true, title: 'Cash effect of the transaction (negative = money out). Exercise/assignment shows the stock leg at the strike.', render: (t) => { const c = cashOf(t, state!.instruments); return c === undefined ? '' : <span className={c >= 0 ? 'pos' : 'neg'}>{c >= 0 ? '+' : '−'}{usd(Math.abs(c))}</span>; }, sort: (t) => cashOf(t, state!.instruments) ?? 0 },
    { key: 'note', label: 'Note', render: (t) => <span className="small muted" style={{ maxWidth: 220, display: 'inline-block', overflow: 'hidden', textOverflow: 'ellipsis', verticalAlign: 'bottom' }}>{t.note}{t.lots?.length ? ' · specific lots' : ''}</span> },
    { key: 'flag', label: '', render: (t) => (warnByTxn.has(t.id) ? <span className="badge bad" title={warnByTxn.get(t.id)!.join('\n')}>!</span> : null) },
    { key: 'act', label: '', render: (t) => (
      <span className="row" style={{ flexWrap: 'nowrap', gap: 4 }}>
        <button className="btn ghost sm" title="Duplicate" onClick={(e) => { e.stopPropagation(); const { id: _id, ...rest } = t; setEdit(rest); }}>⧉</button>
      </span>
    ) },
  ];

  const errors = (ledger?.warnings ?? []).filter((w) => w.level === 'error');
  const warns = (ledger?.warnings ?? []).filter((w) => w.level === 'warn');

  return (
    <div>
      <div className="page-head">
        <h1>Transactions</h1>
        <span className="faint">{txns.length} total</span>
        <div className="spacer" />
        <button className="btn" onClick={() => download('opt-up-template.csv', TEMPLATE)}>CSV template</button>
        <button className="btn" onClick={exportCsv} disabled={!rows.length}>Export CSV</button>
        <button className="btn" onClick={() => setImporting(true)}>Import CSV</button>
        <button className="btn primary" onClick={() => setEdit({})}>+ Add transaction</button>
      </div>

      {errors.length > 0 && (
        <div style={{ marginBottom: 12 }}>
          <Alert level="error">
            <b>{errors.length} problem{errors.length > 1 ? 's' : ''} affect your tax numbers:</b>
            <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>{errors.slice(0, 8).map((w, i) => <li key={i}>{w.date ? `${usDate(w.date)} ` : ''}{w.symbol ? `${w.symbol}: ` : ''}{w.message}</li>)}</ul>
          </Alert>
        </div>
      )}
      {warns.length > 0 && (
        <details style={{ marginBottom: 12 }}>
          <summary className="small muted" style={{ cursor: 'pointer' }}>{warns.length} notice{warns.length > 1 ? 's' : ''} from the lot engine</summary>
          <ul className="small muted">{warns.map((w, i) => <li key={i}>{w.date ? `${usDate(w.date)} ` : ''}{w.symbol ? `${w.symbol}: ` : ''}{w.message}</li>)}</ul>
        </details>
      )}

      <Card>
        <div className="row" style={{ marginBottom: 10 }}>
          <input placeholder="Search symbol, action or note" value={q} onChange={(e) => setQ(e.target.value)} style={{ width: 240 }} />
          <select value={acct} onChange={(e) => setAcct(e.target.value)}>
            <option value="">All accounts</option>
            {state!.accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
          <select value={year} onChange={(e) => setYear(e.target.value)}>
            <option value="">All years</option>
            {years.map((y) => <option key={y}>{y}</option>)}
          </select>
          <select value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="">All types</option>
            <option value="stocks">Stocks / ETFs / bonds</option>
            <option value="options">Options</option>
            <option value="cash">Cash & income</option>
            <option value="problems">With problems</option>
          </select>
          <div className="spacer" style={{ flex: 1 }} />
          {sel.size > 0 && <button className="btn danger sm" onClick={() => del([...sel])}>Delete {sel.size}</button>}
        </div>
        <DataTable rows={rows} cols={cols} rowKey={(t) => t.id} initialSort={['date', 'desc']} maxHeight={640} onRowClick={(t) => setEdit(t)}
          empty={<>No transactions yet. Add one, or import your broker's CSV export.</>} />
      </Card>

      {edit && <TxnForm initial={edit} onClose={() => setEdit(null)} />}
      {importing && <ImportDialog onClose={() => setImporting(false)} />}
    </div>
  );
}
