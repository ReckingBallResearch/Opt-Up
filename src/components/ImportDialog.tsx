// CSV import: map any broker's columns and action wording onto Opt-Up transactions, preview, then save.
import { useMemo, useState } from 'react';
import Papa from 'papaparse';
import { Modal, Alert, Field } from './ui';
import { useStore } from '../store';
import { api } from '../api';
import { parseDate } from '../../shared/dates';
import { normalizeSymbol, parseOptionSymbol, formatOcc } from '../../shared/instruments';
import type { Action, Txn } from '../../shared/types';
import { usDate, usd } from '../format';

const FIELDS = ['date', 'action', 'symbol', 'description', 'quantity', 'price', 'fees', 'amount', 'account'] as const;
type FieldKey = (typeof FIELDS)[number];
const FIELD_LABEL: Record<FieldKey, string> = {
  date: 'Trade date *', action: 'Action *', symbol: 'Symbol *', description: 'Description (used to read option contracts)',
  quantity: 'Quantity', price: 'Price', fees: 'Fees / commission', amount: 'Amount (cash)', account: 'Account name',
};
const ALL_ACTIONS: Action[] = ['BUY', 'SELL', 'SHORT', 'COVER', 'BTO', 'STC', 'STO', 'BTC', 'EXPIRE', 'EXERCISE', 'ASSIGN', 'MATURE', 'DIVIDEND', 'INTEREST', 'FEE', 'DEPOSIT', 'WITHDRAW', 'SPLIT', 'TRANSFER_IN', 'ROC'];

interface Preset { mapping: Partial<Record<FieldKey, string>>; actionMap: Record<string, Action | 'SKIP'> }

/** Best guess of our action from a broker's wording. Returns undefined when unsure (user must choose). */
export function guessAction(raw: string): Action | 'SKIP' | undefined {
  const s = raw.toLowerCase().replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!s) return undefined;
  if (/buy to open|bought to open|\bbto\b/.test(s)) return 'BTO';
  if (/sell to close|sold to close|\bstc\b/.test(s)) return 'STC';
  if (/sell to open|sold to open|\bsto\b|sell short|short sale/.test(s)) return /option|open/.test(s) || /\bsto\b/.test(s) ? 'STO' : 'SHORT';
  if (/buy to close|bought to close|\bbtc\b/.test(s)) return 'BTC';
  if (/buy to cover|cover/.test(s)) return 'COVER';
  if (/expir/.test(s)) return 'EXPIRE';
  if (/assign/.test(s)) return 'ASSIGN';
  if (/exercis/.test(s)) return 'EXERCISE';
  if (/matur|redemption|redeemed/.test(s)) return 'MATURE';
  if (/return of capital|\broc\b|nondividend/.test(s)) return 'ROC';
  if (/reinvest/.test(s) && /div/.test(s)) return 'BUY';
  if (/div/.test(s)) return 'DIVIDEND';
  if (/interest|\bint\b/.test(s)) return 'INTEREST';
  if (/split/.test(s)) return 'SPLIT';
  if (/fee|commission|adr|margin/.test(s)) return 'FEE';
  if (/transfer in|acats|shares received|security received/.test(s)) return 'TRANSFER_IN';
  if (/deposit|contribution|wire in|ach in|moneylink transfer|funds received/.test(s)) return 'DEPOSIT';
  if (/withdraw|wire out|ach out|disbursement/.test(s)) return 'WITHDRAW';
  if (/^buy|bought|purchase/.test(s)) return 'BUY';
  if (/^sell|sold|sale/.test(s)) return 'SELL';
  if (/tax|journal|memo|sweep/.test(s)) return 'SKIP';
  return undefined;
}

const num = (v: string | undefined) => {
  if (v === undefined) return undefined;
  const t = v.replace(/[$,\s]/g, '').replace(/^\((.*)\)$/, '-$1');
  if (t === '' || t === '-') return undefined;
  const n = Number(t);
  return isFinite(n) ? n : undefined;
};

function autoMap(headers: string[]): Partial<Record<FieldKey, string>> {
  const find = (...re: RegExp[]) => headers.find((h) => re.some((r) => r.test(h.toLowerCase())));
  return {
    date: find(/^trade date$/, /^date$/, /run date/, /activity date/, /transaction date/, /date/),
    action: find(/^action$/, /^type$/, /transaction type/, /activity/, /trans code/, /description/),
    symbol: find(/^symbol$/, /ticker/, /instrument/, /security id/),
    description: find(/^description$/, /security description/, /^name$/),
    quantity: find(/^quantity$/, /^qty$/, /shares/, /quantity/),
    price: find(/^price$/, /price \(\$\)/, /price/),
    fees: find(/fees? ?(&|and)? ?comm/, /commission/, /^fees?$/),
    amount: find(/^amount$/, /amount \(\$\)/, /net amount/, /amount/),
    account: find(/^account$/, /account name/),
  };
}

export function ImportDialog({ onClose }: { onClose: () => void }) {
  const { state, reload } = useStore();
  const [rows, setRows] = useState<Record<string, string>[]>([]);
  const [headers, setHeaders] = useState<string[]>([]);
  const [mapping, setMapping] = useState<Partial<Record<FieldKey, string>>>({});
  const [actionMap, setActionMap] = useState<Record<string, Action | 'SKIP'>>({});
  const [accountId, setAccountId] = useState(state!.accounts[0]?.id ?? 'main');
  const [fileName, setFileName] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [presetName, setPresetName] = useState('');
  const presets = (state?.importPresets ?? {}) as Record<string, Preset>;

  const onFile = (f: File) => {
    setFileName(f.name);
    f.text().then((text) => {
      // Brokers often prepend title lines; start at the first line that looks like a header.
      const lines = text.split(/\r?\n/);
      const start = Math.max(0, lines.findIndex((l) => /date/i.test(l) && /(symbol|action|description|type)/i.test(l)));
      const res = Papa.parse<Record<string, string>>(lines.slice(start).join('\n'), { header: true, skipEmptyLines: true, transformHeader: (h) => h.trim() });
      const hs = (res.meta.fields ?? []).filter(Boolean);
      setHeaders(hs);
      setRows(res.data.filter((r) => Object.values(r).some((v) => v && String(v).trim())));
      setMapping(autoMap(hs));
      setActionMap({});
      setMsg(null);
    });
  };

  const rawActions = useMemo(() => {
    const col = mapping.action;
    if (!col) return [];
    return [...new Set(rows.map((r) => (r[col] ?? '').trim()))].filter(Boolean).sort();
  }, [rows, mapping.action]);

  const resolvedActionMap = useMemo(() => {
    const m: Record<string, Action | 'SKIP' | undefined> = {};
    for (const a of rawActions) m[a] = actionMap[a] ?? guessAction(a);
    return m;
  }, [rawActions, actionMap]);

  const accountByName = useMemo(() => new Map(state!.accounts.map((a) => [a.name.toLowerCase(), a.id])), [state]);

  const parsed = useMemo(() => {
    const out: { txn?: Partial<Txn>; error?: string; raw: Record<string, string>; skip?: boolean }[] = [];
    if (!mapping.date || !mapping.action) return out;
    for (const raw of rows) {
      const g = (k: FieldKey) => (mapping[k] ? raw[mapping[k]!]?.trim() : undefined);
      const date = parseDate(g('date') ?? '');
      const ra = g('action') ?? '';
      const action = resolvedActionMap[ra];
      if (action === 'SKIP') { out.push({ raw, skip: true }); continue; }
      if (!date) { out.push({ raw, error: `Unreadable date "${g('date')}"` }); continue; }
      if (!action) { out.push({ raw, error: `Choose an action for "${ra}"` }); continue; }
      let symbol = g('symbol') ?? '';
      const desc = g('description') ?? '';
      const optFromDesc = !/\d{6}[CP]/.test(symbol.replace(/\s/g, '')) && ['BTO', 'STC', 'STO', 'BTC', 'EXPIRE', 'EXERCISE', 'ASSIGN'].includes(action) ? parseOptionSymbol(`${symbol} ${desc}`.trim()) ?? parseOptionSymbol(desc) : null;
      if (optFromDesc) symbol = formatOcc(optFromDesc);
      symbol = symbol ? normalizeSymbol(symbol) : '';
      const qty = num(g('quantity'));
      const price = num(g('price'));
      const amount = num(g('amount'));
      const acct = g('account');
      const t: Partial<Txn> = {
        date, action, symbol: symbol || (['DEPOSIT', 'WITHDRAW', 'FEE', 'INTEREST'].includes(action) ? 'CASH' : ''),
        quantity: qty !== undefined ? Math.abs(qty) : undefined,
        price: price !== undefined ? Math.abs(price) : 0,
        fees: Math.abs(num(g('fees')) ?? 0),
        accountId: (acct && accountByName.get(acct.toLowerCase())) || accountId,
        source: `import:${fileName}`,
        note: desc || undefined,
      };
      if (['DIVIDEND', 'INTEREST', 'FEE', 'DEPOSIT', 'WITHDRAW', 'ROC'].includes(action)) {
        const a = amount ?? (qty !== undefined && price !== undefined ? Math.abs(qty * price) : undefined);
        if (a === undefined) { out.push({ raw, error: 'Cash row without an amount' }); continue; }
        t.amount = Math.abs(a);
        if (action === 'DIVIDEND') t.qualified = true;
        t.quantity = t.quantity ?? 0;
      } else if (action === 'SPLIT') {
        out.push({ raw, error: 'Splits need a ratio: add them with "Add transaction" instead' });
        continue;
      } else {
        if (!t.symbol) { out.push({ raw, error: 'Missing symbol' }); continue; }
        if (!t.quantity) { out.push({ raw, error: 'Missing quantity' }); continue; }
        if (['BUY', 'SELL', 'SHORT', 'COVER', 'BTO', 'STC', 'STO', 'BTC', 'TRANSFER_IN'].includes(action) && !price && amount) {
          // Derive per-unit price from the cash amount when the broker leaves price blank.
          const mult = /\d{6}[CP]\d{8}$/.test(t.symbol) ? 100 : 1;
          t.price = Math.max(0, (Math.abs(amount) - (t.fees ?? 0) * (['SELL', 'SHORT', 'STC', 'STO'].includes(action) ? -1 : 1)) / (t.quantity * mult));
        }
      }
      out.push({ txn: t, raw });
    }
    return out;
  }, [rows, mapping, resolvedActionMap, accountId, accountByName, fileName]);

  const good = parsed.filter((p) => p.txn);
  const bad = parsed.filter((p) => p.error);
  const skipped = parsed.filter((p) => p.skip).length;

  // Duplicate detection against existing transactions (same date/account/action/symbol/qty/price).
  const existingKeys = useMemo(() => new Set(state!.txns.map((t) => `${t.date}|${t.accountId}|${t.action}|${t.symbol}|${t.quantity}|${t.price}`)), [state]);
  const dupes = good.filter((p) => existingKeys.has(`${p.txn!.date}|${p.txn!.accountId}|${p.txn!.action}|${p.txn!.symbol}|${p.txn!.quantity}|${p.txn!.price}`));
  const [skipDupes, setSkipDupes] = useState(true);

  const doImport = async () => {
    setBusy(true);
    try {
      const list = good.filter((p) => !skipDupes || !dupes.includes(p)).map((p) => p.txn!);
      const r = await api.addTxns(list);
      await reload();
      setMsg(`Imported ${r.added} transactions.`);
      setTimeout(onClose, 900);
    } catch (e) {
      setMsg(`Import failed: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  const savePreset = async () => {
    if (!presetName.trim()) return;
    const am: Record<string, Action | 'SKIP'> = {};
    for (const [k, v] of Object.entries(resolvedActionMap)) if (v) am[k] = v;
    await api.put('importPresets', presetName.trim(), { mapping, actionMap: am } satisfies Preset);
    await reload();
  };
  const loadPreset = (name: string) => {
    const p = presets[name];
    if (!p) return;
    setMapping(p.mapping);
    setActionMap(p.actionMap);
    setPresetName(name);
  };

  return (
    <Modal title="Import transactions from CSV" onClose={onClose} width={1100}>
      <div className="col">
        <div className="row">
          <input type="file" accept=".csv,text/csv" onChange={(e) => e.target.files?.[0] && onFile(e.target.files[0])} />
          <Field label="Default account">
            <select value={accountId} onChange={(e) => setAccountId(e.target.value)}>
              {state!.accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
          </Field>
          {Object.keys(presets).length > 0 && (
            <Field label="Saved mapping">
              <select value="" onChange={(e) => loadPreset(e.target.value)}>
                <option value="">Load…</option>
                {Object.keys(presets).map((n) => <option key={n}>{n}</option>)}
              </select>
            </Field>
          )}
        </div>
        <div className="small muted">
          Export your broker's transaction history as CSV (Schwab, Fidelity, E*TRADE, IBKR, Robinhood, Vanguard, …). Map the columns once and save the mapping for next time.
          Option rows are recognised from OCC symbols (e.g. <code>AAPL250117C00150000</code>) or from text like <code>AAPL 01/17/2025 150.00 C</code> in the symbol or description.
        </div>
        {headers.length > 0 && (
          <>
            <h3>Columns</h3>
            <div className="form-grid">
              {FIELDS.map((f) => (
                <Field key={f} label={FIELD_LABEL[f]}>
                  <select value={mapping[f] ?? ''} onChange={(e) => setMapping({ ...mapping, [f]: e.target.value || undefined })}>
                    <option value="">—</option>
                    {headers.map((h) => <option key={h}>{h}</option>)}
                  </select>
                </Field>
              ))}
            </div>
            {rawActions.length > 0 && (
              <>
                <h3>Actions <span className="faint" style={{ textTransform: 'none' }}>— how each broker wording maps to a transaction type</span></h3>
                <div className="form-grid" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))' }}>
                  {rawActions.map((a) => (
                    <Field key={a} label={<span title={a} style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{a}</span>}>
                      <select value={resolvedActionMap[a] ?? ''} onChange={(e) => setActionMap({ ...actionMap, [a]: e.target.value as Action | 'SKIP' })}
                        style={!resolvedActionMap[a] ? { borderColor: 'var(--warning)' } : undefined}>
                        <option value="">Choose…</option>
                        <option value="SKIP">Skip these rows</option>
                        {ALL_ACTIONS.map((x) => <option key={x}>{x}</option>)}
                      </select>
                    </Field>
                  ))}
                </div>
              </>
            )}
            <div className="row">
              <input placeholder="Mapping name (e.g. Schwab)" value={presetName} onChange={(e) => setPresetName(e.target.value)} />
              <button className="btn sm" onClick={savePreset} disabled={!presetName.trim()}>Save mapping</button>
            </div>
            <h3>Preview</h3>
            <div className="row small">
              <span className="badge good">{good.length} ready</span>
              {bad.length > 0 && <span className="badge bad">{bad.length} need attention</span>}
              {skipped > 0 && <span className="badge">{skipped} skipped</span>}
              {dupes.length > 0 && <label className="check"><input type="checkbox" checked={skipDupes} onChange={(e) => setSkipDupes(e.target.checked)} />Skip {dupes.length} rows already in your ledger</label>}
            </div>
            <div className="table-wrap" style={{ maxHeight: 300 }}>
              <table className="t">
                <thead><tr><th>Date</th><th>Action</th><th>Symbol</th><th className="num">Qty</th><th className="num">Price</th><th className="num">Fees</th><th className="num">Amount</th><th>Status</th></tr></thead>
                <tbody>
                  {parsed.slice(0, 300).map((p, i) => (
                    <tr key={i} style={p.skip ? { opacity: 0.45 } : undefined}>
                      <td>{p.txn?.date ? usDate(p.txn.date) : mapping.date ? p.raw[mapping.date] : ''}</td>
                      <td>{p.txn?.action ?? (mapping.action ? p.raw[mapping.action] : '')}</td>
                      <td className="mono">{p.txn?.symbol ?? (mapping.symbol ? p.raw[mapping.symbol] : '')}</td>
                      <td className="num">{p.txn?.quantity ?? ''}</td>
                      <td className="num">{p.txn?.price ? p.txn.price : ''}</td>
                      <td className="num">{p.txn?.fees ? usd(p.txn.fees) : ''}</td>
                      <td className="num">{p.txn?.amount !== undefined ? usd(p.txn.amount) : ''}</td>
                      <td className="small">{p.error ? <span className="neg">{p.error}</span> : p.skip ? 'skipped' : dupes.includes(p) ? <span className="badge warn">duplicate</span> : <span className="pos">ok</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {bad.length > 0 && <Alert>Rows that need attention are not imported. Fix the column/action mapping above, or add those transactions by hand.</Alert>}
            <Alert level="info">Check option rows carefully after import: expirations, assignments and exercises must be recorded as their own rows (EXPIRE / ASSIGN / EXERCISE) so premiums roll into the stock basis or proceeds correctly.</Alert>
          </>
        )}
        {msg && <Alert level={msg.startsWith('Import failed') ? 'error' : 'info'}>{msg}</Alert>}
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={busy || !good.length} onClick={doImport}>Import {good.filter((p) => !skipDupes || !dupes.includes(p)).length} transactions</button>
        </div>
      </div>
    </Modal>
  );
}
