import { useMemo, useState } from 'react';
import { useStore } from '../store';
import { navigate } from '../App';
import { Card, DataTable, Tabs, Money, Stat, Alert, type Col } from '../components/ui';
import { buildPositions, type Position } from '../../shared/analytics/portfolio';
import { describeInstrument, multiplierOf, resolveInstrument } from '../../shared/instruments';
import { isLongTerm, longTermDate, daysBetween, yearOf } from '../../shared/dates';
import type { Lot, Realized, WashEvent } from '../../shared/types';
import { usd, sUsd, sPct, pct, usDate, cls } from '../format';
import { Bonds } from './Bonds';

type Tab = 'positions' | 'lots' | 'closed' | 'wash' | 'bonds';

export function Positions({ params }: { params?: URLSearchParams }) {
  const { state, ledger, prices, asOf } = useStore();
  const [tab, setTab] = useState<Tab>(() => (params?.get('tab') as Tab | null) ?? 'positions');
  const [acct, setAcct] = useState('');
  const [year, setYear] = useState(String(yearOf(asOf)));
  const [expanded, setExpanded] = useState<string | null>(null);
  const acctName = useMemo(() => Object.fromEntries(state!.accounts.map((a) => [a.id, a.name])), [state]);
  const inst = (s: string) => resolveInstrument(s, state!.instruments);

  const positions = useMemo(() => (ledger ? buildPositions(ledger, prices, state!.instruments, asOf) : []).filter((p) => !acct || p.accountId === acct), [ledger, prices, state, asOf, acct]);
  const lots = useMemo(() => (ledger?.openLots ?? []).filter((l) => !acct || l.accountId === acct), [ledger, acct]);
  const realized = useMemo(() => (ledger?.realized ?? []).filter((r) => (!acct || r.accountId === acct) && (!year || yearOf(r.dateSold) === Number(year))), [ledger, acct, year]);
  const wash = useMemo(() => (ledger?.washEvents ?? []).filter((w) => !year || yearOf(w.date) === Number(year)), [ledger, year]);
  const years = useMemo(() => [...new Set((ledger?.realized ?? []).map((r) => yearOf(r.dateSold)))].sort().reverse(), [ledger]);

  const lotUnreal = (l: Lot) => {
    const q = prices[l.symbol];
    if (!q) return undefined;
    const m = multiplierOf(inst(l.symbol));
    return l.side === 'long' ? q.price * l.qty * m - l.basis : l.basis - q.price * l.qty * m;
  };

  const posCols: Col<Position>[] = [
    { key: 'x', label: '', render: (p) => <span className="faint">{expanded === p.key ? '▾' : '▸'}</span> },
    { key: 'sym', label: 'Position', render: (p) => <span>{describeInstrument(p.inst)} {p.inst.is1256 && <span className="badge info" title="Section 1256: 60% long-term / 40% short-term, marked to market at year end">1256</span>}</span>, sort: (p) => p.symbol },
    { key: 'acct', label: 'Account', render: (p) => acctName[p.accountId], sort: (p) => acctName[p.accountId] ?? '' },
    { key: 'side', label: 'Side', render: (p) => <span className={`badge ${p.side === 'short' ? 'warn' : ''}`}>{p.side}</span> },
    { key: 'qty', label: 'Qty', num: true, render: (p) => p.qty.toLocaleString(), sort: (p) => p.qty },
    { key: 'avg', label: 'Avg cost', num: true, title: 'Per share (options: per share of the contract; bonds: % of par). Includes fees and wash-sale adjustments.', render: (p) => p.avgCost.toLocaleString('en-US', { maximumFractionDigits: 4 }), sort: (p) => p.avgCost },
    { key: 'px', label: 'Price', num: true, render: (p) => (p.price !== undefined ? p.price.toLocaleString('en-US', { maximumFractionDigits: 4 }) : <span className="faint" title="No quote — set a manual price in Settings → Instruments">—</span>), sort: (p) => p.price ?? 0 },
    { key: 'basis', label: 'Basis', num: true, render: (p) => usd(p.basis), sort: (p) => p.basis },
    { key: 'mv', label: 'Value', num: true, render: (p) => usd(p.marketValue), sort: (p) => p.marketValue ?? 0 },
    { key: 'u', label: 'Unrealized', num: true, render: (p) => <Money v={p.unrealized} />, sort: (p) => p.unrealized ?? 0 },
    { key: 'up', label: '%', num: true, render: (p) => (p.unrealized !== undefined && p.basis ? <span className={cls(p.unrealized)}>{pct(p.unrealized / p.basis, 1)}</span> : '—'), sort: (p) => (p.unrealized ?? 0) / (p.basis || 1) },
    { key: 'st', label: 'ST / LT', num: true, render: (p) => (p.unrealized !== undefined ? <span className="small"><span className={cls(p.unrealizedST)}>{sUsd(p.unrealizedST, 0)}</span> / <span className={cls(p.unrealizedLT)}>{sUsd(p.unrealizedLT, 0)}</span></span> : '—') },
    { key: 'ltd', label: 'Next LT date', render: (p) => (p.nextLongTermDate ? `${usDate(p.nextLongTermDate)} (${daysBetween(asOf, p.nextLongTermDate)}d)` : ''), sort: (p) => p.nextLongTermDate ?? '9999' },
    { key: 'go', label: '', render: (p) => <button className="btn ghost sm" onClick={(e) => { e.stopPropagation(); navigate('charts', { symbol: p.inst.assetClass === 'option' ? p.inst.underlying ?? p.symbol : p.symbol }); }}>Chart</button> },
  ];

  const lotCols: Col<Lot>[] = [
    { key: 'sym', label: 'Instrument', render: (l) => describeInstrument(inst(l.symbol)), sort: (l) => l.symbol },
    { key: 'acct', label: 'Account', render: (l) => acctName[l.accountId], sort: (l) => acctName[l.accountId] ?? '' },
    { key: 'side', label: 'Side', render: (l) => l.side },
    { key: 'open', label: 'Acquired', render: (l) => usDate(l.openDate), sort: (l) => l.openDate },
    { key: 'hp', label: 'Holding from', title: 'Holding period start — earlier than acquisition when a wash-sale loss lot’s holding period was tacked on', render: (l) => (l.hpStart !== l.openDate ? <span className="badge warn" title="Holding period tacked from wash sale">{usDate(l.hpStart)}</span> : usDate(l.hpStart)), sort: (l) => l.hpStart },
    { key: 'qty', label: 'Qty', num: true, render: (l) => l.qty.toLocaleString(), sort: (l) => l.qty },
    { key: 'basis', label: 'Basis', num: true, render: (l) => usd(l.basis), sort: (l) => l.basis },
    { key: 'unit', label: 'Per unit', num: true, render: (l) => (l.basis / (l.qty * multiplierOf(inst(l.symbol)))).toLocaleString('en-US', { maximumFractionDigits: 4 }) },
    { key: 'wash', label: 'Wash adj.', num: true, render: (l) => (l.washAdj ? <span title={l.washAdjOffBroker ? `${usd(l.washAdjOffBroker)} of this will not be on your broker's 1099-B` : ''}>{usd(l.washAdj)}{l.washAdjOffBroker ? ' *' : ''}</span> : ''), sort: (l) => l.washAdj },
    { key: 'u', label: 'Unrealized', num: true, render: (l) => <Money v={lotUnreal(l)} />, sort: (l) => lotUnreal(l) ?? 0 },
    { key: 'term', label: 'Term now', render: (l) => (l.is1256 ? <span className="badge info">60/40</span> : l.side === 'short' ? <span className="badge" title="Short sales: term is set by the holding period of the property used to close">short</span> : isLongTerm(l.hpStart, asOf) ? <span className="badge good">LT</span> : <span className="badge">ST → {usDate(longTermDate(l.hpStart))}</span>) },
    { key: 'notes', label: 'Notes', render: (l) => <span className="small muted">{l.notes.join('; ')}</span> },
  ];

  const relCols: Col<Realized>[] = [
    { key: 'sold', label: 'Closed', render: (r) => usDate(r.dateSold), sort: (r) => r.dateSold },
    { key: 'desc', label: 'Description', render: (r) => r.description, sort: (r) => r.symbol },
    { key: 'acct', label: 'Account', render: (r) => <>{acctName[r.accountId]}{!r.taxable && <span className="badge" style={{ marginLeft: 4 }}>tax-deferred</span>}</> },
    { key: 'acq', label: 'Acquired', render: (r) => usDate(r.dateAcquired), sort: (r) => r.dateAcquired },
    { key: 'how', label: 'How', render: (r) => <span className="badge">{r.closeType}</span>, sort: (r) => r.closeType },
    { key: 'proc', label: 'Proceeds', num: true, render: (r) => usd(r.proceeds), sort: (r) => r.proceeds },
    { key: 'cost', label: 'Cost', num: true, render: (r) => usd(r.costBasis), sort: (r) => r.costBasis },
    { key: 'w', label: 'Wash (W)', num: true, render: (r) => (r.washDisallowed ? <span title={r.washPermanent ? 'Permanently disallowed: replacement bought in an IRA' : r.washNotOnBroker1099 ? 'Part of this is not on the broker 1099-B (cross-account or option replacement)' : ''}>{usd(r.washDisallowed)}{r.washPermanent ? ' (perm.)' : r.washNotOnBroker1099 ? ' *' : ''}</span> : ''), sort: (r) => r.washDisallowed },
    { key: 'gain', label: 'Gain', num: true, render: (r) => <Money v={r.gain} />, sort: (r) => r.gain },
    { key: 'ord', label: 'Ordinary', num: true, title: 'Ordinary-income part (T-bill discount, market discount) — reported as interest, not capital gain', render: (r) => (r.ordinaryIncome ? usd(r.ordinaryIncome) : ''), sort: (r) => r.ordinaryIncome },
    { key: 'term', label: 'Term', render: (r) => <span className={`badge ${r.term === 'LT' ? 'good' : r.term === '1256' ? 'info' : ''}`}>{r.term}</span>, sort: (r) => r.term },
    { key: 'notes', label: 'Notes', render: (r) => <span className="small muted" title={r.notes.join('\n')}>{r.notes.join('; ').slice(0, 80)}</span> },
  ];

  const washCols: Col<WashEvent>[] = [
    { key: 'd', label: 'Loss sale', render: (w) => usDate(w.date), sort: (w) => w.date },
    { key: 's', label: 'Sold', render: (w) => describeInstrument(inst(w.symbol)) },
    { key: 'r', label: 'Replacement', render: (w) => <>{describeInstrument(inst(w.replacementSymbol))} <span className="faint">{usDate(w.replacementDate)} · {acctName[w.replacementAccountId]}</span></> },
    { key: 'n', label: 'Shares matched', num: true, render: (w) => w.sharesMatched.toLocaleString() },
    { key: 'dis', label: 'Disallowed', num: true, render: (w) => usd(w.disallowed), sort: (w) => w.disallowed },
    { key: 'b', label: 'On broker 1099-B?', render: (w) => (w.permanent ? <span className="badge bad">permanent (IRA)</span> : w.brokerReportable ? <span className="badge good">yes</span> : <span className="badge warn">no — you adjust (code B)</span>) },
  ];

  const sum = useMemo(() => {
    let mv = 0, day = 0, unreal = 0, basis = 0;
    for (const p of positions) {
      if (p.marketValue === undefined) continue;
      mv += p.marketValue; day += p.dayChange ?? 0; unreal += p.unrealized ?? 0; basis += p.side === 'long' ? p.basis : -p.basis;
    }
    return { mv, day, unreal, basis };
  }, [positions]);
  const hasBonds = positions.some((p) => p.inst.assetClass === 'bond');

  const tot = realized.filter((r) => r.taxable).reduce((a, r) => ({ st: a.st + (r.term === 'ST' ? r.gain : 0), lt: a.lt + (r.term === 'LT' ? r.gain : 0), s: a.s + (r.term === '1256' ? r.gain : 0), w: a.w + r.washDisallowed }), { st: 0, lt: 0, s: 0, w: 0 });

  return (
    <div>
      <div className="page-head">
        <h1>Positions</h1>
        <div className="spacer" />
        <button className="btn primary" onClick={() => navigate('transactions', { add: '1' })}>+ Add transaction</button>
        <button className="btn" onClick={() => navigate('transactions')}>Transactions</button>
        <select value={acct} onChange={(e) => setAcct(e.target.value)}>
          <option value="">All accounts</option>
          {state!.accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
        {(tab === 'closed' || tab === 'wash') && (
          <select value={year} onChange={(e) => setYear(e.target.value)}>
            <option value="">All years</option>
            {[...new Set([String(yearOf(asOf)), ...years.map(String)])].map((y) => <option key={y}>{y}</option>)}
          </select>
        )}
      </div>
      <div className="grid g4" style={{ marginBottom: 12 }}>
        <Stat label="Market value" value={usd(sum.mv, 0)} sub={`${positions.length} position${positions.length === 1 ? '' : 's'}`} />
        <Stat label="Today" value={sUsd(sum.day, 0)} tone={sum.day} sub={sum.mv ? sPct(sum.day / (sum.mv - sum.day)) : undefined} />
        <Stat label="Unrealized P&L" value={sUsd(sum.unreal, 0)} tone={sum.unreal} sub={sum.basis ? sPct(sum.unreal / sum.basis) : undefined} />
        <Stat label="Cost basis" value={usd(sum.basis, 0)} />
      </div>
      <Tabs value={tab} onChange={setTab} tabs={[['positions', `Open positions (${positions.length})`], ['lots', `Open lots (${lots.length})`], ['closed', `Closed lots (${realized.length})`], ['wash', `Wash sales (${wash.length})`], ...((hasBonds || tab === 'bonds') ? [['bonds', 'Bonds'] as [Tab, string]] : [])]} />

      {tab === 'positions' && (
        <Card>
          <DataTable rows={positions} cols={posCols} rowKey={(p) => p.key} initialSort={['mv', 'desc']} maxHeight={700} onRowClick={(p) => setExpanded(expanded === p.key ? null : p.key)} empty="No open positions." />
          {expanded && (() => {
            const p = positions.find((x) => x.key === expanded);
            return p ? <div style={{ marginTop: 12 }}><h3 style={{ marginBottom: 6 }}>Lots in {describeInstrument(p.inst)}</h3><DataTable rows={p.lots} cols={lotCols} rowKey={(l) => l.id} initialSort={['open', 'asc']} /></div> : null;
          })()}
        </Card>
      )}
      {tab === 'bonds' && <Bonds />}
      {tab === 'lots' && <Card><DataTable rows={lots} cols={lotCols} rowKey={(l) => l.id} initialSort={['open', 'asc']} maxHeight={700} /></Card>}
      {tab === 'closed' && (
        <>
          <div className="grid g4" style={{ marginBottom: 12 }}>
            <Stat label="Short-term (taxable)" value={sUsd(tot.st)} tone={tot.st} />
            <Stat label="Long-term (taxable)" value={sUsd(tot.lt)} tone={tot.lt} />
            <Stat label="Section 1256 (before 60/40)" value={sUsd(tot.s)} tone={tot.s} />
            <Stat label="Wash-sale disallowed" value={usd(tot.w)} sub="Already added back in Gain" />
          </div>
          <Card><DataTable rows={realized} cols={relCols} rowKey={(r) => r.id} initialSort={['sold', 'desc']} maxHeight={700} /></Card>
        </>
      )}
      {tab === 'wash' && (
        <Card>
          <div style={{ marginBottom: 10 }}>
            <Alert level="info">A loss is disallowed when substantially identical stock or securities (including options to buy them) are bought within 30 days before or after the sale — in <i>any</i> of your accounts, including IRAs (Rev. Rul. 2008-5: an IRA replacement disallows the loss permanently). Brokers only track the same symbol in the same account, so rows marked “no” need a code B adjustment on Form 8949 — the Taxes page does this for you. Source: <a href="https://www.irs.gov/publications/p550" target="_blank" rel="noreferrer">IRS Publication 550, Wash Sales</a>.</Alert>
          </div>
          <DataTable rows={wash} cols={washCols} rowKey={(w) => `${w.lossRealizedId}|${w.replacementSymbol}|${w.replacementDate}`} initialSort={['d', 'desc']} empty="No wash sales in this period." />
        </Card>
      )}
    </div>
  );
}

