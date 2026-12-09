import { useEffect, useMemo, useState } from 'react';
import { useStore } from '../store';
import { api, download, type AppSettings } from '../api';
import { Card, Field, NumInput, Alert, Tabs } from '../components/ui';
import type { Account, AccountType, Instrument, LotMethod } from '../../shared/types';
import { describeInstrument, resolveInstrument } from '../../shared/instruments';
import { usDate, usd } from '../format';

type Tab = 'accounts' | 'tax' | 'marks' | 'data' | 'instruments' | 'backup';

export function SettingsPage() {
  const [tab, setTab] = useState<Tab>('accounts');
  return (
    <div>
      <div className="page-head"><h1>Settings</h1></div>
      <Tabs value={tab} onChange={setTab} tabs={[['accounts', 'Accounts'], ['tax', 'Tax lots & wash sales'], ['marks', 'Year-end marks (1256)'], ['data', 'Market data & API keys'], ['instruments', 'Instruments & manual prices'], ['backup', 'Backup & export']]} />
      {tab === 'accounts' && <Accounts />}
      {tab === 'tax' && <TaxSettings />}
      {tab === 'marks' && <Marks />}
      {tab === 'data' && <MarketData />}
      {tab === 'instruments' && <Instruments />}
      {tab === 'backup' && <Backup />}
    </div>
  );
}

function useSaveSettings() {
  const { reload } = useStore();
  const [msg, setMsg] = useState('');
  const save = async (s: Omit<Partial<AppSettings>, 'providerKeys'> & { providerKeys?: Record<string, string | null> }) => {
    try { await api.saveSettings(s); await reload(); setMsg('Saved'); setTimeout(() => setMsg(''), 1500); } catch (e) { setMsg(`Error: ${(e as Error).message}`); }
  };
  return { save, msg };
}

function Accounts() {
  const { state, reload } = useStore();
  const [list, setList] = useState<Account[]>(state!.accounts);
  const [msg, setMsg] = useState('');
  const used = useMemo(() => new Set(state!.txns.map((t) => t.accountId)), [state]);
  const upd = (i: number, p: Partial<Account>) => setList(list.map((a, k) => (k === i ? { ...a, ...p } : a)));
  const save = async () => {
    try { await api.saveAccounts(list); await reload(); setMsg('Saved'); setTimeout(() => setMsg(''), 1500); } catch (e) { setMsg(`Error: ${(e as Error).message}`); }
  };
  return (
    <Card title="Accounts" sub="Retirement accounts (IRA, Roth, 401(k), HSA) are tracked for performance but their trades are not taxable. A purchase in an IRA can still trigger a wash sale on a loss in a taxable account.">
      <table className="t">
        <thead><tr><th>Name</th><th>Broker</th><th>Type</th><th title="Your 1099-B says whether each lot’s basis was reported to the IRS (covered) or not (noncovered)">Basis reported on 1099-B</th><th>Lot method</th><th /></tr></thead>
        <tbody>
          {list.map((a, i) => (
            <tr key={a.id}>
              <td><input value={a.name} onChange={(e) => upd(i, { name: e.target.value })} /></td>
              <td><input value={a.broker ?? ''} onChange={(e) => upd(i, { broker: e.target.value })} placeholder="Schwab, Fidelity…" /></td>
              <td>
                <select value={a.type} onChange={(e) => upd(i, { type: e.target.value as AccountType })}>
                  <option value="taxable">Taxable brokerage</option><option value="ira">Traditional IRA</option><option value="roth">Roth IRA</option><option value="401k">401(k) / 403(b)</option><option value="hsa">HSA</option>
                </select>
              </td>
              <td><label className="check"><input type="checkbox" checked={a.basisReported} onChange={(e) => upd(i, { basisReported: e.target.checked })} />{a.basisReported ? 'Yes (8949 box A/D)' : 'No (box B/E)'}</label></td>
              <td>
                <select value={a.lotMethod ?? ''} onChange={(e) => upd(i, { lotMethod: (e.target.value || undefined) as LotMethod | undefined })}>
                  <option value="">Default ({state!.settings.lotMethod})</option><option value="FIFO">FIFO</option><option value="LIFO">LIFO</option><option value="HIFO">Highest cost</option><option value="LOFO">Lowest cost</option>
                </select>
              </td>
              <td>{!used.has(a.id) && list.length > 1 ? <button className="btn ghost sm" onClick={() => setList(list.filter((_, k) => k !== i))}>Remove</button> : <span className="faint small">{used.has(a.id) ? 'has transactions' : ''}</span>}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="row" style={{ marginTop: 10 }}>
        <button className="btn" onClick={() => setList([...list, { id: `acct${Date.now().toString(36)}`, name: `Account ${list.length + 1}`, type: 'taxable', basisReported: true }])}>+ Add account</button>
        <span style={{ flex: 1 }} />
        {msg && <span className="small muted">{msg}</span>}
        <button className="btn primary" onClick={save}>Save accounts</button>
      </div>
    </Card>
  );
}

function TaxSettings() {
  const { state } = useStore();
  const s = state!.settings;
  const { save, msg } = useSaveSettings();
  return (
    <div className="col">
      <Card title="Tax-lot accounting">
        <div className="form-grid">
          <Field label="Default lot method" hint="Used when a sale has no specific lots chosen. Match your broker’s setting so your numbers tie to the 1099-B.">
            <select value={s.lotMethod} onChange={(e) => save({ lotMethod: e.target.value as LotMethod })}>
              <option value="FIFO">FIFO — first in, first out (IRS default)</option><option value="LIFO">LIFO</option><option value="HIFO">Highest cost first</option><option value="LOFO">Lowest cost first</option>
            </select>
          </Field>
          <Field label="Default filing status">
            <select value={s.defaultFilingStatus} onChange={(e) => save({ defaultFilingStatus: e.target.value as AppSettings['defaultFilingStatus'] })}>
              <option value="single">Single</option><option value="mfj">Married filing jointly</option><option value="mfs">Married filing separately</option><option value="hoh">Head of household</option>
            </select>
          </Field>
        </div>
      </Card>
      <Card title="Wash sales">
        <div className="col">
          <label className="check"><input type="radio" checked={s.washSaleMode === 'irs'} onChange={() => save({ washSaleMode: 'irs' })} /><b>IRS rule (recommended for filing)</b> — any of your accounts, including IRAs; substantially identical replacements</label>
          <label className="check"><input type="radio" checked={s.washSaleMode === 'broker'} onChange={() => save({ washSaleMode: 'broker' })} /><b>Broker view</b> — same account and same symbol only (what most 1099-Bs show)</label>
          <label className="check"><input type="radio" checked={s.washSaleMode === 'off'} onChange={() => save({ washSaleMode: 'off' })} />Off (for analysis only)</label>
          <div className="hr" />
          <label className="check"><input type="checkbox" checked={s.washSaleOptionsAsReplacement} onChange={(e) => save({ washSaleOptionsAsReplacement: e.target.checked })} />Buying a call option (a contract to acquire the stock) counts as a replacement for a stock sold at a loss</label>
          <label className="check"><input type="checkbox" checked={s.washSale1256} onChange={(e) => save({ washSale1256: e.target.checked })} />Apply wash-sale rules to Section 1256 contracts (off by default: year-end mark-to-market makes this rarely matter; see README)</label>
          <div className="src">Source: <a href="https://www.irs.gov/publications/p550" target="_blank" rel="noreferrer">IRS Publication 550, “Wash Sales”</a>. Rev. Rul. 2008-5 (IRA purchases) is summarized there.</div>
        </div>
      </Card>
      <Card title="Analytics">
        <div className="form-grid">
          <Field label="Benchmark symbol"><input defaultValue={s.benchmark} onBlur={(e) => e.target.value && save({ benchmark: e.target.value.toUpperCase() })} /></Field>
          <Field label="Risk-free rate %" hint="Used for Sharpe ratio and option pricing"><NumInput value={Math.round(s.riskFreeRate * 10000) / 100} onChange={(v) => v !== undefined && save({ riskFreeRate: v / 100 })} /></Field>
        </div>
      </Card>
      {msg && <div className="small muted">{msg}</div>}
    </div>
  );
}

function Marks() {
  const { state, ledger } = useStore();
  const { save, msg } = useSaveSettings();
  const marks = state!.settings.marks ?? {};
  const missing = useMemo(() => {
    const out: { year: string; symbol: string }[] = [];
    for (const w of ledger?.warnings ?? []) {
      const m = w.message.match(/^Section 1256 contract (\S+) open at (\d{4}) year-end/);
      if (m) out.push({ symbol: m[1], year: m[2] });
    }
    return out;
  }, [ledger]);
  const [y, setY] = useState(String(new Date().getFullYear()));
  const [sym, setSym] = useState('');
  const [px, setPx] = useState<number | undefined>();
  const [busy, setBusy] = useState('');
  const setMark = (year: string, symbol: string, price: number | undefined) => {
    const next = { ...marks, [year]: { ...(marks[year] ?? {}) } };
    if (price === undefined) delete next[year][symbol];
    else next[year][symbol] = price;
    return save({ marks: next });
  };
  const fetchMark = async (year: string, symbol: string) => {
    setBusy(symbol);
    try {
      const r = await api.closeOn(symbol, `${year}-12-31`);
      if (r) await setMark(year, symbol, r.close);
      else alert('No closing price found. Use your broker’s year-end statement.');
    } catch (e) { alert((e as Error).message); } finally { setBusy(''); }
  };
  return (
    <div className="col">
      <Alert level="info">Section 1256 contracts still open on the last business day of the year are treated as sold at fair market value that day (Form 6781). Enter the settlement / closing price per share of each open contract; your broker’s December statement shows it. “Fetch” tries Massive (needs your key; options use their EOD close) then Yahoo.</Alert>
      {missing.length > 0 && (
        <Card title="Marks needed">
          <table className="t">
            <thead><tr><th>Year</th><th>Contract</th><th className="num">Price per share</th><th /></tr></thead>
            <tbody>
              {missing.map((m) => (
                <tr key={m.year + m.symbol}>
                  <td>{m.year}</td><td>{describeInstrument(resolveInstrument(m.symbol, state!.instruments))}</td>
                  <td className="num"><NumInput value={undefined} onChange={(v) => v !== undefined && setMark(m.year, m.symbol, v)} placeholder="enter" /></td>
                  <td><button className="btn sm" disabled={busy === m.symbol} onClick={() => fetchMark(m.year, m.symbol)}>{busy === m.symbol ? '…' : 'Fetch'}</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
      <Card title="Saved marks">
        <table className="t">
          <thead><tr><th>Year</th><th>Contract</th><th className="num">Price per share</th><th /></tr></thead>
          <tbody>
            {Object.entries(marks).flatMap(([yr, m]) => Object.entries(m).map(([s, p]) => (
              <tr key={yr + s}><td>{yr}</td><td>{describeInstrument(resolveInstrument(s, state!.instruments))}</td><td className="num">{p}</td><td><button className="btn ghost sm" onClick={() => setMark(yr, s, undefined)}>Remove</button></td></tr>
            )))}
          </tbody>
        </table>
        <div className="row" style={{ marginTop: 10 }}>
          <input value={y} onChange={(e) => setY(e.target.value)} style={{ width: 70 }} aria-label="Year" />
          <input value={sym} onChange={(e) => setSym(e.target.value.toUpperCase())} placeholder="Contract (OCC symbol)" style={{ width: 220 }} />
          <NumInput value={px} onChange={setPx} placeholder="price" />
          <button className="btn" disabled={!sym || px === undefined} onClick={() => { setMark(y, sym, px); setSym(''); setPx(undefined); }}>Add mark</button>
        </div>
      </Card>
      {msg && <div className="small muted">{msg}</div>}
    </div>
  );
}

function MarketData() {
  const { state } = useStore();
  const s = state!.settings;
  const { save, msg } = useSaveSettings();
  const [massive, setMassive] = useState('');
  const [finnhub, setFinnhub] = useState('');
  const [probeSym, setProbeSym] = useState('AAPL');
  const [probe, setProbe] = useState<Awaited<ReturnType<typeof api.probe>> | null>(null);
  const [probing, setProbing] = useState(false);
  const [status, setStatus] = useState<Record<string, unknown> | null>(null);
  useEffect(() => { api.marketStatus().then(setStatus).catch(() => undefined); }, []);
  const run = async () => { setProbing(true); try { setProbe(await api.probe(probeSym)); } catch (e) { alert((e as Error).message); } finally { setProbing(false); } };
  return (
    <div className="col">
      <Card title="Quote sources" sub="Tried in order; the first that answers wins. All are free.">
        <table className="t small">
          <thead><tr><th>Provider</th><th>Used for</th><th>Freshness</th><th>Key</th></tr></thead>
          <tbody>
            <tr><td>Yahoo Finance chart data</td><td>Quotes, price history, search, Treasury yields</td><td>Near real-time for US stocks/ETFs; indexes ~15 min delayed</td><td>none (unofficial endpoint)</td></tr>
            <tr><td>Nasdaq.com data</td><td>Quote fallback with bid/ask; option chains</td><td>Real-time last sale (Nasdaq Last Sale)</td><td>none (unofficial endpoint)</td></tr>
            <tr><td>Massive (formerly Polygon.io)</td><td>End-of-day / previous close, daily history, option contract list & EOD, dividends, splits, market status</td><td>Free plan: end-of-day data, 5 requests/min</td><td>{s.hasKey?.massive ? <span className="badge good">saved</span> : <span className="badge">not set</span>}</td></tr>
            <tr><td>Finnhub (optional)</td><td>Quote fallback</td><td>Depends on your Finnhub plan</td><td>{s.hasKey?.finnhub ? <span className="badge good">saved</span> : <span className="badge">not set</span>}</td></tr>
          </tbody>
        </table>
      </Card>
      <Card title="API keys" sub="Stored only in data/opt-up.json on this computer (never sent anywhere except to that provider). You can also set MASSIVE_API_KEY / FINNHUB_API_KEY environment variables.">
        <div className="form-grid" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))' }}>
          <Field label={<>Massive API key {s.hasKey?.massive && <span className="badge good">saved</span>}</>}>
            <div className="row"><input type="password" value={massive} onChange={(e) => setMassive(e.target.value)} placeholder={s.hasKey?.massive ? '•••••••• (leave blank to keep)' : 'paste key'} style={{ flex: 1 }} autoComplete="off" />
              <button className="btn sm" disabled={!massive} onClick={() => { save({ providerKeys: { massive } }); setMassive(''); }}>Save</button>
              {s.hasKey?.massive && <button className="btn ghost sm" onClick={() => save({ providerKeys: { massive: null } })}>Remove</button>}</div>
          </Field>
          <Field label="Massive requests per minute" hint="Free plan allows 5; raise this if you upgrade"><NumInput value={s.massiveRatePerMin ?? 5} onChange={(v) => v && save({ massiveRatePerMin: v })} /></Field>
          <Field label={<>Finnhub API key {s.hasKey?.finnhub && <span className="badge good">saved</span>}</>}>
            <div className="row"><input type="password" value={finnhub} onChange={(e) => setFinnhub(e.target.value)} placeholder={s.hasKey?.finnhub ? '•••••••• (leave blank to keep)' : 'optional'} style={{ flex: 1 }} autoComplete="off" />
              <button className="btn sm" disabled={!finnhub} onClick={() => { save({ providerKeys: { finnhub } }); setFinnhub(''); }}>Save</button>
              {s.hasKey?.finnhub && <button className="btn ghost sm" onClick={() => save({ providerKeys: { finnhub: null } })}>Remove</button>}</div>
          </Field>
          <Field label="Quote refresh (seconds)" hint="Only while the app tab is visible"><NumInput value={s.quoteRefreshSec ?? 30} onChange={(v) => v && save({ quoteRefreshSec: Math.max(10, v) })} /></Field>
        </div>
        {msg && <div className="small muted" style={{ marginTop: 6 }}>{msg}</div>}
      </Card>
      <Card title="Test quote speed and freshness" sub="Calls every provider once for a symbol and shows latency and how old the price is">
        <div className="row">
          <input value={probeSym} onChange={(e) => setProbeSym(e.target.value.toUpperCase())} style={{ width: 100 }} aria-label="Symbol to test" />
          <button className="btn" onClick={run} disabled={probing}>{probing ? 'Testing…' : 'Run test'}</button>
          {status && <span className="small muted">Market status (Massive): {String((status as { market?: string }).market ?? JSON.stringify(status).slice(0, 80))}</span>}
        </div>
        {probe && (
          <table className="t small" style={{ marginTop: 10 }}>
            <thead><tr><th>Provider</th><th>Result</th><th className="num">Latency</th><th className="num">Price</th><th className="num">Data age</th><th>Freshness</th></tr></thead>
            <tbody>{probe.map((p) => <tr key={p.provider}><td>{p.provider}</td><td>{p.ok ? <span className="pos">ok</span> : <span className="neg">{p.error}</span>}</td><td className="num">{p.ms} ms</td><td className="num">{p.price !== undefined ? usd(p.price) : ''}</td><td className="num">{p.ageSec !== undefined && p.ageSec !== null ? (p.ageSec < 120 ? `${Math.round(p.ageSec)} s` : p.ageSec < 7200 ? `${Math.round(p.ageSec / 60)} min` : `${Math.round(p.ageSec / 3600)} h`) : ''}</td><td>{p.freshness}</td></tr>)}</tbody>
          </table>
        )}
      </Card>
    </div>
  );
}

function Instruments() {
  const { state, reload } = useStore();
  const symbols = useMemo(() => [...new Set([...state!.txns.map((t) => t.symbol), ...Object.keys(state!.instruments)])].filter((s) => s !== 'CASH').sort(), [state]);
  const [edit, setEdit] = useState<Instrument | null>(null);
  const save = async () => { if (!edit) return; await api.saveInstrument(edit); await reload(); setEdit(null); };
  return (
    <div className="col">
      <Card title="Instruments" sub="Override names, sectors, prices for things without a quote feed (bonds, CDs, private funds), rebalancing targets, and tax flags.">
        <div className="table-wrap" style={{ maxHeight: 520 }}>
          <table className="t small">
            <thead><tr><th>Symbol</th><th>Description</th><th>Class</th><th>Sector</th><th className="num">Manual price</th><th className="num">Target</th><th>Flags</th><th /></tr></thead>
            <tbody>
              {symbols.map((s) => {
                const i = resolveInstrument(s, state!.instruments);
                const o = state!.instruments[s];
                return (
                  <tr key={s}>
                    <td className="mono">{s}</td><td>{describeInstrument(i)}</td><td>{i.assetClass}</td><td>{i.sector ?? ''}</td>
                    <td className="num">{i.manualPrice !== undefined ? `${i.manualPrice}${i.manualPriceDate ? ` (${usDate(i.manualPriceDate)})` : ''}` : ''}</td>
                    <td className="num">{i.targetWeight !== undefined ? `${(i.targetWeight * 100).toFixed(1)}%` : ''}</td>
                    <td>{i.is1256 && <span className="badge info">1256</span>} {i.caExempt !== undefined && <span className="badge">{i.caExempt ? 'CA-exempt' : 'CA-taxable'}</span>} {o && <span className="badge">custom</span>}</td>
                    <td><button className="btn ghost sm" onClick={() => setEdit({ ...i, ...(o ?? {}) })}>Edit</button>{o && <button className="btn ghost sm" onClick={async () => { await api.deleteInstrument(s); await reload(); }}>Reset</button>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>
      {edit && (
        <Card title={`Edit ${edit.symbol}`}>
          <div className="form-grid">
            <Field label="Name"><input value={edit.name ?? ''} onChange={(e) => setEdit({ ...edit, name: e.target.value || undefined })} /></Field>
            <Field label="Asset class">
              <select value={edit.assetClass} onChange={(e) => setEdit({ ...edit, assetClass: e.target.value as Instrument['assetClass'] })}>
                <option value="stock">Stock</option><option value="etf">ETF</option><option value="fund">Mutual fund</option><option value="bond">Bond / CD</option><option value="option">Option</option>
              </select>
            </Field>
            <Field label="Sector"><input value={edit.sector ?? ''} onChange={(e) => setEdit({ ...edit, sector: e.target.value || undefined })} /></Field>
            <Field label="Manual price" hint="Per share; bonds in % of par"><NumInput value={edit.manualPrice} onChange={(v) => setEdit({ ...edit, manualPrice: v, manualPriceDate: v !== undefined ? new Date().toISOString().slice(0, 10) : undefined })} /></Field>
            <Field label="Target weight %"><NumInput value={edit.targetWeight !== undefined ? edit.targetWeight * 100 : undefined} onChange={(v) => setEdit({ ...edit, targetWeight: v !== undefined ? v / 100 : undefined })} /></Field>
            <Field label="Interest/dividends exempt from CA">
              <select value={edit.caExempt === undefined ? '' : edit.caExempt ? 'y' : 'n'} onChange={(e) => setEdit({ ...edit, caExempt: e.target.value === '' ? undefined : e.target.value === 'y' })}>
                <option value="">Automatic</option><option value="y">Yes</option><option value="n">No</option>
              </select>
            </Field>
            {edit.assetClass === 'option' && <Field label="Section 1256 contract"><select value={edit.is1256 === undefined ? '' : edit.is1256 ? 'y' : 'n'} onChange={(e) => setEdit({ ...edit, is1256: e.target.value === '' ? undefined : e.target.value === 'y' })}><option value="">Automatic (by root symbol)</option><option value="y">Yes</option><option value="n">No</option></select></Field>}
          </div>
          <div className="row" style={{ marginTop: 10, justifyContent: 'flex-end' }}>
            <button className="btn ghost" onClick={() => setEdit(null)}>Cancel</button>
            <button className="btn primary" onClick={save}>Save</button>
          </div>
        </Card>
      )}
    </div>
  );
}

function Backup() {
  const { reload, state } = useStore();
  const [list, setList] = useState<{ name: string; size: number }[]>([]);
  const [msg, setMsg] = useState('');
  const load = () => api.backups().then(setList).catch(() => undefined);
  useEffect(() => { load(); }, []);
  return (
    <div className="col">
      <Card title="Export / import everything" sub="One JSON file with accounts, transactions, instruments, settings (without API keys), tax profiles, chart layouts and presets, and uploaded price history. (Automatic backups below cover everything except uploaded history, which lives in data/history.)">
        <div className="row">
          <button className="btn" onClick={async () => { const r = await fetch('/api/export'); download(`opt-up-${new Date().toISOString().slice(0, 10)}.json`, await r.text(), 'application/json'); }}>Download JSON</button>
          <label className="btn">Import JSON…<input type="file" accept="application/json" style={{ display: 'none' }} onChange={async (e) => {
            const f = e.target.files?.[0];
            if (!f) return;
            if (!confirm('Replace ALL current data with this file? A backup of the current data is made first.')) return;
            try { const r = await api.importAll(JSON.parse(await f.text())); await reload(); setMsg(`Imported ${r.txns} transactions.`); load(); } catch (x) { setMsg(`Import failed: ${(x as Error).message}`); }
          }} /></label>
          <span className="small muted">{state!.txns.length} transactions now</span>
        </div>
      </Card>
      <Card title="Automatic backups" sub="Kept in data/backups (last 40). A backup is taken at most every 10 minutes while you edit, and before any import or restore." actions={<button className="btn sm" onClick={async () => { await api.backupNow(); load(); }}>Back up now</button>}>
        <table className="t small">
          <thead><tr><th>File</th><th className="num">Size</th><th /></tr></thead>
          <tbody>{list.map((b) => <tr key={b.name}><td className="mono">{b.name}</td><td className="num">{(b.size / 1024).toFixed(1)} KB</td><td><button className="btn ghost sm" onClick={async () => { if (confirm(`Restore ${b.name}? Current data is backed up first.`)) { await api.restore(b.name); await reload(); setMsg(`Restored ${b.name}`); load(); } }}>Restore</button></td></tr>)}</tbody>
        </table>
      </Card>
      {msg && <Alert level="info">{msg}</Alert>}
    </div>
  );
}
