// Upload price history (CSV or JSON) for a symbol. Stored in data/history and merged with provider data on charts.
import { useEffect, useState } from 'react';
import { Modal, Alert } from '../components/ui';
import { api, type UserHistoryInfo } from '../api';
import { parseHistory, INTERVALS, type ParsedHistory } from '../../shared/history';
import { normalizeSymbol } from '../../shared/instruments';
import { fileToText, HISTORY_ACCEPT } from './fileText';

const d = (t?: number, intraday = false) => (t === undefined ? '—' : new Date(t * 1000).toISOString().slice(0, intraday ? 16 : 10).replace('T', ' '));

export function HistoryUpload({ symbol, initialFile, onClose, onSaved }: { symbol: string; initialFile?: File; onClose: () => void; onSaved: (symbol: string) => void }) {
  const [sym, setSym] = useState(symbol);
  const [tz, setTz] = useState('America/New_York');
  const [text, setText] = useState('');
  const [fileName, setFileName] = useState('');
  const [parsed, setParsed] = useState<ParsedHistory | null>(null);
  const [interval, setIntervalSel] = useState('1d');
  const [mode, setMode] = useState<'merge' | 'replace'>('merge');
  const [prefer, setPrefer] = useState<'mine' | 'provider'>('mine');
  const [list, setList] = useState<UserHistoryInfo[]>([]);
  const [msg, setMsg] = useState<{ level: 'info' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const loadList = () => api.userHistory().then(setList).catch(() => undefined);
  useEffect(() => { loadList(); }, []);
  const readFile = async (f: File) => {
    setFileName(f.name);
    const m = /^([A-Z0-9.^=-]{1,12})[ _-]/.exec(f.name);
    if (m && !/^(data|export|history|chart|prices|statement)$/i.test(m[1])) setSym(m[1].toUpperCase());
    try {
      const r = await fileToText(f);
      setText(r.text);
      setMsg(r.note ? { level: 'info', text: r.note } : null);
    } catch (x) { setMsg({ level: 'error', text: `Could not read ${f.name}: ${(x as Error).message}` }); }
  };
  useEffect(() => { if (initialFile) readFile(initialFile); }, [initialFile]);
  useEffect(() => {
    if (!text) { setParsed(null); return; }
    const p = parseHistory(text, tz);
    setParsed(p);
    setIntervalSel(p.interval);
  }, [text, tz]);

  const save = async () => {
    if (!parsed?.candles.length) return;
    const s = normalizeSymbol(sym);
    if (!s) { setMsg({ level: 'error', text: 'Enter a symbol.' }); return; }
    setBusy(true);
    try {
      const r = await api.putUserHistory(s, { interval, candles: parsed.candles, mode, prefer, note: fileName || undefined });
      setMsg({ level: 'info', text: `Saved ${parsed.candles.length.toLocaleString()} ${interval} bars for ${r.symbol}.` });
      setText('');
      setFileName('');
      loadList();
      onSaved(r.symbol);
    } catch (e) { setMsg({ level: 'error', text: (e as Error).message }); }
    setBusy(false);
  };

  const intraday = !['1d', '1wk', '1mo'].includes(interval);
  const c = parsed?.candles ?? [];
  return (
    <Modal title="Upload price history" onClose={onClose} width={760}>
      <p className="small muted" style={{ marginTop: 0 }}>
        A spreadsheet (Excel, Numbers, Google Sheets export, ODS), CSV, PDF statement or JSON with a date/time column and close (open, high, low and volume if you have them). Yahoo, TradingView, Nasdaq, Stooq and most broker exports work; in PDFs and sheets, title rows above the table are skipped.
        Uploaded bars are kept on this machine and combined with live data on the chart; weekly and monthly views are built from daily uploads, and coarser intraday views from finer uploads.
      </p>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap', marginBottom: 8 }}>
        <label className="small">Symbol <input value={sym} onChange={(e) => setSym(e.target.value.toUpperCase())} style={{ width: 110, fontWeight: 600 }} /></label>
        <label className="btn">Choose file…<input type="file" accept={HISTORY_ACCEPT} style={{ display: 'none' }} onChange={async (e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) readFile(f);
        }} /></label>
        <label className="small" title="Used only for date-times without a time zone. Date-only rows are daily bars.">Times are in <select value={tz} onChange={(e) => setTz(e.target.value)}>
          <option value="America/New_York">New York (US exchanges)</option><option value="America/Chicago">Chicago</option><option value="America/Los_Angeles">Los Angeles</option><option value="UTC">UTC</option><option value="Europe/London">London</option>
        </select></label>
      </div>
      <textarea value={text} onChange={(e) => { setText(e.target.value); setFileName(''); }} placeholder={'…or paste here, e.g.\nDate,Open,High,Low,Close,Volume\n2024-01-02,402.3,403.1,396.3,398.6,46000000'} rows={5} style={{ width: '100%', fontFamily: 'monospace', fontSize: 12 }} />
      {parsed && parsed.errors.length > 0 && <Alert level="error">{parsed.errors.join(' ')}{parsed.columns.length ? ` Columns seen: ${parsed.columns.join(', ')}` : ''}</Alert>}
      {c.length > 0 && (
        <div className="card" style={{ marginTop: 8 }}>
          <div className="row" style={{ gap: 16, flexWrap: 'wrap' }}>
            <span><b>{c.length.toLocaleString()}</b> bars</span>
            <span>{d(c[0].time, intraday)} → {d(c[c.length - 1].time, intraday)}</span>
            {parsed!.skipped > 0 && <span className="neg">{parsed!.skipped} rows skipped</span>}
            <span className="faint small">columns: {parsed!.columns.join(', ')}</span>
          </div>
          <div className="row" style={{ gap: 10, marginTop: 8, flexWrap: 'wrap' }}>
            <label className="small">Interval <select value={interval} onChange={(e) => setIntervalSel(e.target.value)}>{INTERVALS.map((i) => <option key={i} value={i}>{i}{i === parsed!.interval ? ' (detected)' : ''}</option>)}</select></label>
            <label className="small">Existing {interval} uploads <select value={mode} onChange={(e) => setMode(e.target.value as 'merge' | 'replace')}><option value="merge">Merge (new rows win)</option><option value="replace">Replace</option></select></label>
            <label className="small">Where both have a bar <select value={prefer} onChange={(e) => setPrefer(e.target.value as 'mine' | 'provider')}><option value="mine">Use my data</option><option value="provider">Use live data</option></select></label>
            <div style={{ flex: 1 }} />
            <button className="btn primary" disabled={busy} onClick={save}>Save to {normalizeSymbol(sym) || '…'}</button>
          </div>
          <table className="t small" style={{ marginTop: 8 }}>
            <thead><tr><th>Time</th><th className="num">Open</th><th className="num">High</th><th className="num">Low</th><th className="num">Close</th><th className="num">Volume</th></tr></thead>
            <tbody>{[...c.slice(0, 3), ...c.slice(-3)].map((b, i) => <tr key={`${b.time}-${i}`}><td>{d(b.time, intraday)}</td><td className="num">{b.open}</td><td className="num">{b.high}</td><td className="num">{b.low}</td><td className="num">{b.close}</td><td className="num">{b.volume.toLocaleString()}</td></tr>)}</tbody>
          </table>
        </div>
      )}
      {msg && <Alert level={msg.level}>{msg.text}</Alert>}
      <h3 style={{ margin: '14px 0 6px' }}>Uploaded history</h3>
      {list.length === 0 ? <div className="small muted">None yet.</div> : (
        <table className="t small">
          <thead><tr><th>Symbol</th><th>Interval</th><th className="num">Bars</th><th>From</th><th>To</th><th>Overlap</th><th /></tr></thead>
          <tbody>{list.flatMap((h) => h.intervals.map((iv) => (
            <tr key={h.symbol + iv.interval}>
              <td><b>{h.symbol}</b></td><td>{iv.interval}</td><td className="num">{iv.count.toLocaleString()}</td><td>{d(iv.from)}</td><td>{d(iv.to)}</td>
              <td>
                <select value={h.prefer} onChange={async (e) => { await api.putUserHistory(h.symbol, { prefer: e.target.value as 'mine' | 'provider' }); loadList(); onSaved(h.symbol); }}>
                  <option value="mine">my data wins</option><option value="provider">live data wins</option>
                </select>
              </td>
              <td><button className="btn ghost sm" onClick={async () => { if (confirm(`Delete uploaded ${iv.interval} history for ${h.symbol}?`)) { await api.deleteUserHistory(h.symbol, iv.interval); loadList(); onSaved(h.symbol); } }}>Delete</button></td>
            </tr>
          )))}</tbody>
        </table>
      )}
    </Modal>
  );
}
