import { useMemo, useState } from 'react';
import type { Action, BondKind, Instrument, Txn } from '../../shared/types';
import { describeInstrument, formatOcc, isOptionSymbol, multiplierOf, normalizeSymbol, parseOptionSymbol, resolveInstrument } from '../../shared/instruments';
import { today } from '../../shared/dates';
import { api, isQuote } from '../api';
import { useStore } from '../store';
import { Alert, Field, Modal, NumInput } from './ui';
import { usd, usDate } from '../format';

type Kind = 'equity' | 'option' | 'bond' | 'cash';

const ACTIONS: Record<Kind, [Action, string][]> = {
  equity: [['BUY', 'Buy'], ['SELL', 'Sell'], ['SHORT', 'Sell short'], ['COVER', 'Buy to cover'], ['DIVIDEND', 'Dividend'], ['SPLIT', 'Split'], ['TRANSFER_IN', 'Transfer in (with basis)'], ['ROC', 'Return of capital']],
  option: [['BTO', 'Buy to open'], ['STO', 'Sell to open (write)'], ['BTC', 'Buy to close'], ['STC', 'Sell to close'], ['EXPIRE', 'Expired'], ['EXERCISE', 'Exercised (I exercised)'], ['ASSIGN', 'Assigned (I was assigned)']],
  bond: [['BUY', 'Buy'], ['SELL', 'Sell'], ['INTEREST', 'Coupon / interest'], ['MATURE', 'Matured / redeemed'], ['TRANSFER_IN', 'Transfer in (with basis)']],
  cash: [['DEPOSIT', 'Deposit'], ['WITHDRAW', 'Withdrawal'], ['INTEREST', 'Cash interest'], ['FEE', 'Fee'], ['DIVIDEND', 'Dividend']],
};

function kindOf(t: Partial<Txn>, inst?: Instrument): Kind {
  if (!t.symbol || t.symbol === 'CASH' || ['DEPOSIT', 'WITHDRAW'].includes(t.action ?? '')) return t.action && ['DIVIDEND'].includes(t.action) && t.symbol && t.symbol !== 'CASH' ? 'equity' : t.symbol && t.symbol !== 'CASH' ? 'equity' : 'cash';
  if (isOptionSymbol(t.symbol)) return 'option';
  if (inst?.assetClass === 'bond') return 'bond';
  return 'equity';
}

export function TxnForm({ initial, onClose }: { initial?: Partial<Txn>; onClose: () => void }) {
  const { state, ledger, reload } = useStore();
  const editing = !!initial?.id;
  const [t, setT] = useState<Partial<Txn>>(() => ({ date: today(), action: 'BUY', quantity: undefined, price: undefined, fees: 0, accountId: state!.accounts[0]?.id, ...initial }));
  const existingInst = t.symbol ? state!.instruments[t.symbol] : undefined;
  const [kind, setKind] = useState<Kind>(() => kindOf(t, existingInst));
  const opt0 = t.symbol && isOptionSymbol(t.symbol) ? parseOptionSymbol(t.symbol) : null;
  const [opt, setOpt] = useState({ root: opt0?.root ?? '', expiration: opt0?.expiration ?? '', right: (opt0?.right ?? 'C') as 'C' | 'P', strike: opt0?.strike });
  const [paste, setPaste] = useState('');
  const [bond, setBond] = useState<Partial<Instrument>>(existingInst?.assetClass === 'bond' ? existingInst : { bondKind: 'treasury', couponRate: 0, couponFreq: 2 });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [quoteNote, setQuoteNote] = useState('');
  const set = (p: Partial<Txn>) => setT((x) => ({ ...x, ...p }));

  const symbol = kind === 'option' ? (opt.root && opt.expiration && opt.strike ? formatOcc({ root: opt.root.toUpperCase(), expiration: opt.expiration, right: opt.right, strike: opt.strike }) : '') : kind === 'cash' ? (t.symbol && t.symbol !== 'CASH' ? t.symbol : 'CASH') : (t.symbol ?? '').toUpperCase().trim();
  const inst = symbol ? resolveInstrument(symbol, kind === 'bond' ? { [symbol]: { ...bond, symbol, assetClass: 'bond' } as Instrument } : state!.instruments) : undefined;
  const action = t.action as Action;
  const isCash = ['DIVIDEND', 'INTEREST', 'FEE', 'DEPOSIT', 'WITHDRAW', 'ROC'].includes(action);
  const isTrade = ['BUY', 'SELL', 'SHORT', 'COVER', 'BTO', 'STO', 'BTC', 'STC'].includes(action);
  const closing = ['SELL', 'STC', 'BTC', 'COVER'].includes(action);

  const openLots = useMemo(() => (ledger?.openLots ?? []).filter((l) => l.symbol === symbol && l.accountId === t.accountId), [ledger, symbol, t.accountId]);
  const [specific, setSpecific] = useState<Record<string, number>>(() => Object.fromEntries((initial?.lots ?? []).map((l) => [l.lotId, l.quantity])));

  const preview = useMemo(() => {
    if (!inst || !symbol) return null;
    const m = multiplierOf(inst);
    const q = t.quantity ?? 0;
    const px = t.price ?? 0;
    const fees = t.fees ?? 0;
    if (isTrade && q && px !== undefined) {
      const gross = q * px * m;
      const buy = ['BUY', 'BTO', 'BTC', 'COVER'].includes(action);
      return `${buy ? 'Cost' : 'Proceeds'}: ${usd(gross)} ${buy ? '+' : '−'} ${usd(fees)} fees = ${usd(buy ? gross + fees : gross - fees)}${inst.assetClass === 'option' ? ` (${q} × ${m} × ${usd(px)})` : ''}`;
    }
    if (inst.assetClass === 'option' && (action === 'EXERCISE' || action === 'ASSIGN')) {
      const shares = q * m;
      if (inst.cashSettled) return `Cash-settled: closes ${q} contract(s) at intrinsic value — enter the settlement index level below.`;
      const buys = (action === 'EXERCISE' && inst.right === 'C') || (action === 'ASSIGN' && inst.right === 'P');
      const prem = action === 'EXERCISE' ? 'premium paid' : 'premium received';
      const effect = action === 'EXERCISE' ? (inst.right === 'C' ? 'is added to your share cost basis' : 'reduces your sale proceeds') : inst.right === 'C' ? 'is added to your sale proceeds' : 'reduces your share cost basis';
      return `You ${buys ? 'buy' : 'sell'} ${shares} shares of ${inst.underlying} at ${usd(inst.strike)} (${usd((inst.strike ?? 0) * shares)}). The ${prem} ${effect}. No separate gain/loss is reported for the option.`;
    }
    if (action === 'EXPIRE') return 'Closes the position at $0: a long option realizes a loss of the premium paid; a written option realizes a short-term gain of the premium received.';
    return null;
  }, [inst, symbol, t.quantity, t.price, t.fees, action, isTrade]);

  async function fillQuote() {
    if (!symbol) return;
    setQuoteNote('…');
    try {
      const r = await api.quotes([symbol]);
      const q = r[symbol];
      if (isQuote(q)) { set({ price: Number(q.price.toFixed(4)) }); setQuoteNote(`${q.source}${q.time ? ' @ ' + new Date(q.time).toLocaleTimeString() : ''}`); }
      else setQuoteNote(q?.error ?? 'no quote');
    } catch (e) { setQuoteNote((e as Error).message); }
  }

  function applyPaste(s: string) {
    setPaste(s);
    const p = parseOptionSymbol(s);
    if (p) setOpt({ root: p.root, expiration: p.expiration, right: p.right, strike: p.strike });
  }

  async function save(addAnother: boolean) {
    setErr(null);
    if (!symbol && kind !== 'cash') return setErr('Enter a symbol.');
    if (isTrade && !(t.quantity && t.quantity > 0)) return setErr('Quantity must be greater than 0.');
    if (isTrade && (t.price === undefined || t.price < 0)) return setErr('Enter a price.');
    if (isCash && !(t.amount && t.amount > 0)) return setErr('Enter an amount.');
    if (action === 'SPLIT' && !(t.splitRatio && t.splitRatio > 0)) return setErr('Enter the split ratio (new shares per old share).');
    setBusy(true);
    try {
      if (kind === 'bond') await api.saveInstrument({ ...bond, symbol, assetClass: 'bond' } as Instrument);
      const lots = Object.entries(specific).filter(([, q]) => q > 0).map(([lotId, quantity]) => ({ lotId, quantity }));
      const body: Partial<Txn> = { ...t, symbol: symbol || 'CASH', lots: lots.length ? lots : undefined, quantity: t.quantity ?? (['EXPIRE', 'MATURE'].includes(action) ? 0 : t.quantity), price: t.price ?? 0, fees: t.fees ?? 0 };
      if (editing) await api.updateTxn(body as Txn);
      else await api.addTxns(body);
      await reload();
      if (addAnother) setT((x) => ({ ...x, id: undefined, quantity: undefined, price: undefined, amount: undefined, note: undefined }));
      else onClose();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={editing ? 'Edit transaction' : 'New transaction'} onClose={onClose}>
      <div className="col" style={{ gap: 12 }}>
        <div className="row">
          <div className="seg">
            {(['equity', 'option', 'bond', 'cash'] as Kind[]).map((k) => (
              <button key={k} className={kind === k ? 'on' : ''} onClick={() => { setKind(k); set({ action: ACTIONS[k][0][0] }); }}>
                {k === 'equity' ? 'Stock / ETF / fund' : k === 'option' ? 'Option' : k === 'bond' ? 'Bond / T-bill / CD' : 'Cash'}
              </button>
            ))}
          </div>
        </div>
        <div className="form-grid">
          <Field label="Account">
            <select value={t.accountId} onChange={(e) => set({ accountId: e.target.value })}>
              {state!.accounts.map((a) => <option key={a.id} value={a.id}>{a.name}{a.type !== 'taxable' ? ` (${a.type.toUpperCase()})` : ''}</option>)}
            </select>
          </Field>
          <Field label="Trade date"><input type="date" value={t.date} onChange={(e) => set({ date: e.target.value })} /></Field>
          <Field label="Action">
            <select value={action} onChange={(e) => set({ action: e.target.value as Action })}>
              {ACTIONS[kind].map(([a, l]) => <option key={a} value={a}>{l}</option>)}
            </select>
          </Field>
          {kind === 'equity' && <Field label="Symbol"><input value={t.symbol ?? ''} placeholder="AAPL" onChange={(e) => set({ symbol: e.target.value.toUpperCase() })} /></Field>}
          {kind === 'cash' && action === 'DIVIDEND' && <Field label="Symbol"><input value={t.symbol === 'CASH' ? '' : t.symbol ?? ''} onChange={(e) => set({ symbol: e.target.value.toUpperCase() })} /></Field>}
          {kind === 'bond' && <Field label="Bond id (CUSIP or name)"><input value={t.symbol ?? ''} placeholder="912797LB1" onChange={(e) => set({ symbol: e.target.value.toUpperCase() })} /></Field>}
        </div>

        {kind === 'option' && (
          <div className="card" style={{ background: 'var(--surface-2)' }}>
            <div className="form-grid">
              <Field label="Paste symbol (any format)" hint="e.g. AAPL 01/17/2025 150 C or AAPL250117C00150000">
                <input value={paste} onChange={(e) => applyPaste(e.target.value)} placeholder="optional" />
              </Field>
              <Field label="Underlying"><input value={opt.root} onChange={(e) => setOpt({ ...opt, root: e.target.value.toUpperCase() })} placeholder="AAPL / SPXW" /></Field>
              <Field label="Expiration"><input type="date" value={opt.expiration} onChange={(e) => setOpt({ ...opt, expiration: e.target.value })} /></Field>
              <Field label="Call / Put">
                <select value={opt.right} onChange={(e) => setOpt({ ...opt, right: e.target.value as 'C' | 'P' })}><option value="C">Call</option><option value="P">Put</option></select>
              </Field>
              <Field label="Strike"><NumInput value={opt.strike} onChange={(v) => setOpt({ ...opt, strike: v })} /></Field>
            </div>
            {symbol && inst && (
              <div className="small muted" style={{ marginTop: 8 }}>
                <span className="mono">{symbol}</span> · {describeInstrument(inst)} · multiplier {multiplierOf(inst)}
                {inst.is1256 && <span className="badge info" style={{ marginLeft: 6 }}>Section 1256 (60/40)</span>}
                {inst.cashSettled && <span className="badge" style={{ marginLeft: 6 }}>cash-settled</span>}
              </div>
            )}
          </div>
        )}

        {kind === 'bond' && (
          <div className="card" style={{ background: 'var(--surface-2)' }}>
            <div className="form-grid">
              <Field label="Type">
                <select value={bond.bondKind} onChange={(e) => setBond({ ...bond, bondKind: e.target.value as BondKind })}>
                  <option value="treasury">US Treasury (bill/note/bond)</option><option value="municipal">Municipal</option><option value="corporate">Corporate</option><option value="agency">Agency</option><option value="cd">CD</option>
                </select>
              </Field>
              <Field label="Name"><input value={bond.name ?? ''} onChange={(e) => setBond({ ...bond, name: e.target.value })} placeholder="T-Bill 26-Jun-2026" /></Field>
              <Field label="Coupon % (0 for bills)"><NumInput value={bond.couponRate} onChange={(v) => setBond({ ...bond, couponRate: v })} /></Field>
              <Field label="Payments / year"><NumInput value={bond.couponFreq} onChange={(v) => setBond({ ...bond, couponFreq: v })} /></Field>
              <Field label="Maturity"><input type="date" value={bond.maturity ?? ''} onChange={(e) => setBond({ ...bond, maturity: e.target.value })} /></Field>
              {bond.bondKind === 'municipal' && <Field label="Issuer state"><input value={bond.issuerState ?? ''} maxLength={2} onChange={(e) => setBond({ ...bond, issuerState: e.target.value.toUpperCase() })} placeholder="CA" /></Field>}
            </div>
            <div className="small muted" style={{ marginTop: 8 }}>Quantity = face amount in dollars (e.g. 10000). Price = % of par (e.g. 98.75). Treasury interest is exempt from California tax; CA municipal interest is exempt from both; other states' munis are taxable in California.</div>
          </div>
        )}

        <div className="form-grid">
          {(isTrade || ['EXPIRE', 'EXERCISE', 'ASSIGN', 'MATURE', 'TRANSFER_IN'].includes(action)) && (
            <Field label={kind === 'option' ? 'Contracts' : kind === 'bond' ? 'Face amount ($)' : 'Shares'}><NumInput value={t.quantity} onChange={(v) => set({ quantity: v })} min={0} /></Field>
          )}
          {(isTrade || action === 'TRANSFER_IN') && (
            <Field label={<span>{kind === 'option' ? 'Premium per share' : kind === 'bond' ? 'Price (% of par)' : 'Price per share'} <a href="#" onClick={(e) => { e.preventDefault(); fillQuote(); }} style={{ float: 'right' }}>use quote</a></span>} hint={quoteNote}>
              <NumInput value={t.price} onChange={(v) => set({ price: v })} min={0} />
            </Field>
          )}
          {(isTrade || ['EXPIRE', 'EXERCISE', 'ASSIGN', 'MATURE', 'DIVIDEND', 'INTEREST'].includes(action)) && (
            <Field label="Commissions + fees ($)"><NumInput value={t.fees} onChange={(v) => set({ fees: v ?? 0 })} min={0} /></Field>
          )}
          {isCash && <Field label="Amount ($)"><NumInput value={t.amount} onChange={(v) => set({ amount: v })} min={0} /></Field>}
          {kind === 'bond' && isTrade && <Field label="Accrued interest ($)" hint="paid on buy / received on sale"><NumInput value={t.accruedInterest} onChange={(v) => set({ accruedInterest: v })} /></Field>}
          {action === 'SPLIT' && <Field label="New shares per old share" hint="2 = 2-for-1; 0.1 = 1-for-10 reverse"><NumInput value={t.splitRatio} onChange={(v) => set({ splitRatio: v })} /></Field>}
          {action === 'TRANSFER_IN' && <>
            <Field label="Original acquisition date"><input type="date" value={t.acquiredDate ?? ''} onChange={(e) => set({ acquiredDate: e.target.value })} /></Field>
            <Field label="Total cost basis ($)"><NumInput value={t.costBasis} onChange={(v) => set({ costBasis: v })} /></Field>
          </>}
          {inst?.cashSettled && (action === 'EXERCISE' || action === 'ASSIGN') && (
            <Field label="Settlement index level" hint="or enter intrinsic value per share as price"><NumInput value={t.settlementPrice} onChange={(v) => set({ settlementPrice: v })} /></Field>
          )}
        </div>
        {action === 'DIVIDEND' && (
          <div className="row">
            <label className="check"><input type="checkbox" checked={!!t.qualified} onChange={(e) => set({ qualified: e.target.checked })} />Qualified (1099-DIV box 1b)</label>
            <label className="check"><input type="checkbox" checked={!!t.fedExempt} onChange={(e) => set({ fedExempt: e.target.checked })} />Exempt-interest dividend (muni fund)</label>
            <label className="check"><input type="checkbox" checked={!!t.caExempt} onChange={(e) => set({ caExempt: e.target.checked })} />Exempt from California tax</label>
          </div>
        )}
        {action === 'INTEREST' && kind === 'cash' && (
          <div className="row">
            <label className="check"><input type="checkbox" checked={!!t.caExempt} onChange={(e) => set({ caExempt: e.target.checked })} />US Treasury / exempt from California tax</label>
            <label className="check"><input type="checkbox" checked={!!t.fedExempt} onChange={(e) => set({ fedExempt: e.target.checked })} />Federally tax-exempt</label>
          </div>
        )}

        {closing && openLots.length > 1 && (
          <details>
            <summary className="small muted" style={{ cursor: 'pointer' }}>Choose specific lots (otherwise {state!.accounts.find((a) => a.id === t.accountId)?.lotMethod ?? state!.settings.lotMethod})</summary>
            <table className="t" style={{ marginTop: 6 }}>
              <thead><tr><th>Lot</th><th>Opened</th><th className="num">Qty</th><th className="num">Unit basis</th><th className="num">Sell qty</th></tr></thead>
              <tbody>
                {openLots.map((l) => (
                  <tr key={l.id}>
                    <td className="mono small">{l.id}</td><td>{usDate(l.openDate)}</td><td className="num">{l.qty}</td>
                    <td className="num">{usd(l.basis / l.qty / (inst ? multiplierOf(inst) : 1))}</td>
                    <td className="num" style={{ width: 100 }}><NumInput value={specific[l.id]} onChange={(v) => setSpecific({ ...specific, [l.id]: v ?? 0 })} min={0} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        )}
        <Field label="Note"><input value={t.note ?? ''} onChange={(e) => set({ note: e.target.value })} /></Field>
        {preview && <Alert level="info">{preview}</Alert>}
        {err && <Alert level="error">{err}</Alert>}
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          {editing && <button className="btn danger" style={{ marginRight: 'auto' }} disabled={busy} onClick={async () => { if (confirm('Delete this transaction? A backup is kept automatically.')) { await api.deleteTxns([initial!.id!]); await reload(); onClose(); } }}>Delete</button>}
          <button className="btn ghost" onClick={onClose}>Cancel</button>
          {!editing && <button className="btn" disabled={busy} onClick={() => save(true)}>Save & add another</button>}
          <button className="btn primary" disabled={busy} onClick={() => save(false)}>{editing ? 'Save changes' : 'Save'}</button>
        </div>
      </div>
    </Modal>
  );
}

export { normalizeSymbol };
