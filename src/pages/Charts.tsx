import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '../store';
import { api } from '../api';
import { navigate } from '../App';
import { PriceChart, type TradeMark } from '../charts/PriceChart';
import { DEFAULT_LAYOUT, DEFAULT_STYLE, OVERLAYS, PANE_TYPES, INDICATOR_DEFAULTS, INDICATOR_NAMES, indicatorTitle, newIndId, stripIds, type ChartLayout, type ChartPreset, type IndicatorType, type IndicatorCfg } from '../charts/chartConfig';
import { IndicatorDialog } from '../charts/IndicatorDialog';
import { PresetMenu } from '../charts/PresetMenu';
import { HistoryUpload } from '../charts/HistoryUpload';
import { resolveInstrument, multiplierOf, underlyingOf, describeInstrument } from '../../shared/instruments';
import { SERIES, usd, sPct, cls, usDate, freshText } from '../format';

const RANGES: [string, string, string][] = [
  // [range, label, default interval]
  ['1d', '1D', '5m'], ['5d', '5D', '15m'], ['1mo', '1M', '1h'], ['3mo', '3M', '1d'], ['6mo', '6M', '1d'], ['ytd', 'YTD', '1d'],
  ['1y', '1Y', '1d'], ['2y', '2Y', '1d'], ['5y', '5Y', '1wk'], ['10y', '10Y', '1wk'], ['max', 'All', '1mo'],
];
const INTERVALS: [string, string][] = [['1m', '1 min'], ['5m', '5 min'], ['15m', '15 min'], ['30m', '30 min'], ['1h', '1 hour'], ['1d', 'Daily'], ['1wk', 'Weekly'], ['1mo', 'Monthly']];
// Yahoo limits: 1m data covers ~7 days, other intraday intervals ~60 days, 1h ~730 days.
const allowed = (range: string, interval: string) => {
  const days: Record<string, number> = { '1d': 1, '5d': 5, '1mo': 31, '3mo': 92, '6mo': 183, ytd: 366, '1y': 366, '2y': 731, '5y': 1827, '10y': 3653, max: 99999 };
  const d = days[range] ?? 366;
  if (interval === '1m') return d <= 7;
  if (['5m', '15m', '30m'].includes(interval)) return d <= 60;
  if (interval === '1h') return d <= 730;
  return true;
};

export function Charts({ params }: { params: URLSearchParams }) {
  const { state, ledger, quotes, watch, reload, patch } = useStore();
  const symbol = (params.get('symbol') ?? state!.settings.benchmark ?? 'SPY').toUpperCase();
  const [layout, setLayout] = useState<ChartLayout>(() => layoutFor(state!.layouts, symbol));
  const [input, setInput] = useState(symbol);
  const [suggest, setSuggest] = useState<{ symbol: string; name: string; type: string; exchange: string }[]>([]);
  const [cmp, setCmp] = useState('');
  const [dirty, setDirty] = useState(false);
  const [height, setHeight] = useState(() => Number(localStorage.getItem('optup.chartHeight')) || 640);
  const [editing, setEditing] = useState<string | null>(null);
  const [presetsOpen, setPresetsOpen] = useState(false);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [dropFile, setDropFile] = useState<File | null>(null);
  const [dragging, setDragging] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const pendingSave = useRef<(() => void) | null>(null);
  const presets = Object.values(state!.presets ?? {}) as ChartPreset[];
  const userDefault = (t: IndicatorType) => (state!.presets?.[`default:${t}`] as ChartPreset | undefined)?.indicators[0];

  useEffect(() => () => { pendingSave.current?.(); }, [symbol]);

  useEffect(() => {
    setInput(symbol);
    setLayout(layoutFor(state!.layouts, symbol));
    setDirty(false);
    watch([symbol]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [symbol]);

  // Indicators, chart type, interval and style are one shared set ("_global") applied to every symbol; only drawings
  // and comparison symbols belong to a symbol. Kept in local state at once, written to the data file shortly after.
  const onLayout = useCallback((l: ChartLayout) => {
    setLayout(l);
    setDirty(true);
    const { drawings, compare, ...shared } = l;
    let symPart: Record<string, unknown> = {};
    patch((s) => {
      symPart = { ...((s.layouts[symbol] as Record<string, unknown> | undefined) ?? {}), drawings, compare };
      return { ...s, layouts: { ...s.layouts, _global: shared, [symbol]: symPart } };
    });
    clearTimeout(timer.current);
    const run = () => {
      pendingSave.current = null;
      Promise.all([api.put('layouts', '_global', shared), api.put('layouts', symbol, symPart)]).then(() => setDirty(false)).catch(() => undefined);
    };
    pendingSave.current = () => { clearTimeout(timer.current); run(); };
    timer.current = setTimeout(run, 600);
  }, [symbol, patch]);

  // First visit after this change: fix the shared set so it no longer follows whichever symbol is open.
  useEffect(() => {
    if (!state!.layouts._global) { const { drawings: _d, compare: _c, ...shared } = layoutFor(state!.layouts, symbol); api.put('layouts', '_global', shared).catch(() => undefined); patch((s) => ({ ...s, layouts: { ...s.layouts, _global: shared } })); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const savePreset = async (p: ChartPreset) => {
    await api.put('presets', p.id, p);
    patch((s) => ({ ...s, presets: { ...(s.presets ?? {}), [p.id]: p } }));
  };
  const deletePreset = async (id: string) => {
    await api.del('presets', id);
    patch((s) => { const n = { ...(s.presets ?? {}) }; delete n[id]; return { ...s, presets: n }; });
  };

  useEffect(() => {
    const q = input.trim();
    if (!q || q.toUpperCase() === symbol) { setSuggest([]); return; }
    const t = setTimeout(() => { api.search(q).then((r) => setSuggest(r.slice(0, 8))).catch(() => setSuggest([])); }, 250);
    return () => clearTimeout(t);
  }, [input, symbol]);

  const go = (s: string) => { setSuggest([]); navigate('charts', { symbol: s.toUpperCase() }); };

  // Your trades on this symbol (and options on it) as chart markers; exercise/assignment stock legs included.
  const trades = useMemo<TradeMark[]>(() => {
    const out: TradeMark[] = [];
    for (const t of state!.txns) {
      const i = resolveInstrument(t.symbol, state!.instruments);
      const und = underlyingOf(i);
      if (t.symbol !== symbol && und !== symbol) continue;
      const isOpt = i.assetClass === 'option';
      const buy = ['BUY', 'COVER', 'BTO', 'BTC', 'TRANSFER_IN'].includes(t.action);
      const sell = ['SELL', 'SHORT', 'STO', 'STC'].includes(t.action);
      if (!buy && !sell) continue;
      out.push({ date: t.date, side: buy ? 'buy' : 'sell', text: isOpt ? `${t.action} ${t.quantity} ${i.strike}${i.right}` : `${buy ? 'B' : 'S'} ${t.quantity}@${t.price}` });
    }
    for (const d of ledger?.derived ?? []) if (d.symbol === symbol) out.push({ date: d.date, side: d.side, text: d.description });
    return out;
  }, [state, ledger, symbol]);

  const basis = useMemo(() => {
    const byAcct = new Map<string, { qty: number; basis: number }>();
    for (const l of ledger?.openLots ?? []) {
      if (l.symbol !== symbol || l.side !== 'long') continue;
      const o = byAcct.get(l.accountId) ?? { qty: 0, basis: 0 };
      o.qty += l.qty;
      o.basis += l.basis;
      byAcct.set(l.accountId, o);
    }
    const m = multiplierOf(resolveInstrument(symbol, state!.instruments));
    const names = Object.fromEntries(state!.accounts.map((a) => [a.id, a.name]));
    return [...byAcct.entries()].map(([a, o]) => ({ price: o.basis / (o.qty * m), label: `Basis ${byAcct.size > 1 ? names[a] : ''}`.trim() }));
  }, [ledger, symbol, state]);

  const addIndicator = (type: IndicatorType) => {
    const used = new Set(layout.indicators.map((i) => i.color));
    const color = type === 'VOLUME' ? '#707074' : SERIES.find((c) => !used.has(c)) ?? SERIES[layout.indicators.length % SERIES.length];
    const mine = userDefault(type);
    const cfg = { ...(mine ? structuredClone(mine) : { color, ...structuredClone(INDICATOR_DEFAULTS[type]) }), type, id: newIndId() } as IndicatorCfg;
    onLayout({ ...layout, indicators: [...layout.indicators, cfg] });
    if (!mine && type !== 'VOLUME') setEditing(cfg.id);
  };
  const editingCfg = layout.indicators.find((i) => i.id === editing);
  const updInd = (id: string, p: Partial<IndicatorCfg>) => onLayout({ ...layout, indicators: layout.indicators.map((i) => (i.id === id ? { ...i, ...p } : i)) });
  const q = quotes[symbol];
  const inst = resolveInstrument(symbol, state!.instruments);
  const held = (ledger?.openLots ?? []).filter((l) => l.symbol === symbol || underlyingOf(resolveInstrument(l.symbol, state!.instruments)) === symbol);
  const wl = state!.watchlists.Default ?? [];

  return (
    <div>
      <div className="page-head">
        <div style={{ position: 'relative' }}>
          <form onSubmit={(e) => { e.preventDefault(); if (input.trim()) go(input.trim()); }}>
            <input value={input} onChange={(e) => setInput(e.target.value)} placeholder="Symbol or company" style={{ width: 220, fontWeight: 600 }} aria-label="Symbol" />
          </form>
          {suggest.length > 0 && (
            <div className="tooltip" style={{ position: 'absolute', top: 34, left: 0, zIndex: 20, width: 380, padding: 4 }}>
              {suggest.map((s) => (
                <div key={s.symbol} className="row" style={{ padding: '5px 6px', cursor: 'pointer', borderRadius: 4 }} onMouseDown={() => go(s.symbol)}>
                  <b style={{ width: 80 }}>{s.symbol}</b><span className="muted" style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.name}</span><span className="faint small">{s.type} · {s.exchange}</span>
                </div>
              ))}
            </div>
          )}
        </div>
        <h1>{describeInstrument(inst) !== symbol ? describeInstrument(inst) : q?.name ?? symbol}</h1>
        {q && <span style={{ fontSize: 18, fontWeight: 600 }}>{usd(q.price)}</span>}
        {q?.changePct !== undefined && <span className={cls(q.changePct)}>{q.change !== undefined ? `${q.change >= 0 ? '+' : '−'}${Math.abs(q.change).toFixed(2)} ` : ''}({sPct(q.changePct / 100)})</span>}
        {q && <span className="badge" title={`Source: ${q.source}${q.ageSec !== undefined ? `, data ${Math.round(q.ageSec)}s old` : ''}`}>{q.source}{freshText(q) ? ` · ${freshText(q)}` : ''}</span>}
        <div className="spacer" />
        {!wl.includes(symbol) ? <button className="btn sm" onClick={async () => { await api.put('watchlists', 'Default', [...wl, symbol]); await reload(); }}>☆ Watch</button> : <span className="badge">★ watching</span>}
        <button className="btn sm" onClick={() => navigate('options', { symbol })}>Option chain</button>
        <button className="btn sm" onClick={() => navigate('transactions', { add: '1', symbol })}>+ Trade</button>
      </div>

      <div className="tv-toolbar">
        <div className="seg">
          {RANGES.map(([r, l, iv]) => <button key={r} className={layout.range === r ? 'on' : ''} onClick={() => onLayout({ ...layout, range: r, interval: allowed(r, layout.interval) && !(['1d', '5d'].includes(r) && ['1d', '1wk', '1mo'].includes(layout.interval)) ? layout.interval : iv })}>{l}</button>)}
        </div>
        <select value={layout.interval} onChange={(e) => onLayout({ ...layout, interval: e.target.value })} aria-label="Interval">
          {INTERVALS.map(([v, l]) => <option key={v} value={v} disabled={!allowed(layout.range, v)}>{l}</option>)}
        </select>
        <span className="div" />
        <select value={layout.chartType} onChange={(e) => onLayout({ ...layout, chartType: e.target.value as ChartLayout['chartType'] })} aria-label="Chart type">
          <option value="candles">Candles</option><option value="bars">OHLC bars</option><option value="heikin">Heikin-Ashi</option><option value="line">Line</option><option value="area">Area</option>
        </select>
        <label className="check"><input type="checkbox" checked={layout.log} onChange={(e) => onLayout({ ...layout, log: e.target.checked })} />Log</label>
        <span className="row" style={{ gap: 2 }} title="Up / down candle colors">
          <input type="color" value={layout.style?.up ?? DEFAULT_STYLE.up} onChange={(e) => onLayout({ ...layout, style: { ...DEFAULT_STYLE, ...layout.style, up: e.target.value } })} aria-label="Up color" style={{ width: 20, height: 20, border: 'none', background: 'none' }} />
          <input type="color" value={layout.style?.down ?? DEFAULT_STYLE.down} onChange={(e) => onLayout({ ...layout, style: { ...DEFAULT_STYLE, ...layout.style, down: e.target.value } })} aria-label="Down color" style={{ width: 20, height: 20, border: 'none', background: 'none' }} />
        </span>
        <label className="check" title="Hollow up candles"><input type="checkbox" checked={!!layout.style?.hollow} onChange={(e) => onLayout({ ...layout, style: { ...DEFAULT_STYLE, ...layout.style, hollow: e.target.checked } })} />Hollow</label>
        <label className="check"><input type="checkbox" checked={layout.style?.grid ?? true} onChange={(e) => onLayout({ ...layout, style: { ...DEFAULT_STYLE, ...layout.style, grid: e.target.checked } })} />Grid</label>
        <select value={layout.style?.priceLine ?? 'dotted'} onChange={(e) => onLayout({ ...layout, style: { ...DEFAULT_STYLE, ...layout.style, priceLine: e.target.value as 'dotted' } })} aria-label="Last price line" title="Last price line">
          <option value="dotted">Price line ┈</option><option value="dashed">Price line ╌</option><option value="solid">Price line ─</option><option value="none">No price line</option>
        </select>
        <span className="div" />
        <select value="" onChange={(e) => e.target.value && addIndicator(e.target.value as IndicatorType)} aria-label="Add indicator">
          <option value="">+ Indicator</option>
          <optgroup label="On price">{OVERLAYS.map((t) => <option key={t} value={t}>{INDICATOR_NAMES[t]}</option>)}</optgroup>
          <optgroup label="Lower pane">{PANE_TYPES.map((t) => <option key={t} value={t}>{INDICATOR_NAMES[t]}</option>)}</optgroup>
        </select>
        <div style={{ position: 'relative' }}>
          <button className={`btn sm${presetsOpen ? ' primary' : ''}`} onClick={() => setPresetsOpen(!presetsOpen)} title="Indicator groups and chart templates">★ Presets</button>
          {presetsOpen && <PresetMenu layout={layout} userPresets={presets} onApply={onLayout} onSave={savePreset} onDelete={deletePreset} onClose={() => setPresetsOpen(false)} />}
        </div>
        <form className="row" style={{ gap: 4 }} onSubmit={(e) => { e.preventDefault(); const s = cmp.trim().toUpperCase(); if (s && !layout.compare.includes(s) && s !== symbol) onLayout({ ...layout, compare: [...layout.compare, s] }); setCmp(''); }}>
          <input value={cmp} onChange={(e) => setCmp(e.target.value)} placeholder="Compare…" style={{ width: 90 }} aria-label="Compare symbol" />
        </form>
        <span className="div" />
        <label className="check"><input type="checkbox" checked={layout.showTrades} onChange={(e) => onLayout({ ...layout, showTrades: e.target.checked })} />My trades</label>
        <label className="check"><input type="checkbox" checked={layout.showBasis} onChange={(e) => onLayout({ ...layout, showBasis: e.target.checked })} />Cost basis</label>
        <span style={{ flex: 1 }} />
        <button className="btn sm" onClick={() => setUploadOpen(true)} title="Load price history from a spreadsheet, PDF, CSV or JSON (or drop the file on the chart)">⇪ Load history</button>
        <select value={height} onChange={(e) => { setHeight(Number(e.target.value)); localStorage.setItem('optup.chartHeight', e.target.value); }} aria-label="Chart height"><option value={420}>Compact</option><option value={560}>Normal</option><option value={640}>Large</option><option value={760}>Tall</option><option value={960}>Very tall</option></select>
        <button className="btn sm ghost" title="Put the indicators and chart settings back to the starting set (drawings are kept)" onClick={() => { if (confirm('Replace your indicators and chart settings (for all symbols) with the starting set? Saved presets are kept.')) onLayout({ ...DEFAULT_LAYOUT, drawings: layout.drawings, compare: layout.compare }); }}>Reset</button>
        <span className="faint small" title="Indicators and chart settings apply to every symbol; drawings are saved per symbol">{dirty ? 'saving…' : 'saved · indicators apply to all symbols'}</span>
      </div>
      {(layout.indicators.length > 0 || layout.compare.length > 0) && (
        <div className="chips" style={{ padding: '6px', background: 'var(--surface-1)', borderLeft: '1px solid var(--border)', borderRight: '1px solid var(--border)' }}>
          {layout.indicators.map((i) => (
            <span key={i.id} className="chip" style={{ opacity: i.hidden ? 0.5 : 1 }}>
              <span style={{ width: 10, height: 10, borderRadius: 5, background: i.type === 'RIBBON' ? `linear-gradient(90deg, ${(i.lines ?? []).map((l) => l.color).join(',')})` : i.color, display: 'inline-block' }} />
              <b style={{ cursor: 'pointer' }} onClick={() => setEditing(i.id)} title="Settings">{indicatorTitle(i)}</b>
              <button onClick={() => updInd(i.id, { hidden: !i.hidden })} title={i.hidden ? 'Show' : 'Hide'}>{i.hidden ? '◌' : '◉'}</button>
              <button onClick={() => setEditing(i.id)} title="Settings">⚙</button>
              <button onClick={() => onLayout({ ...layout, indicators: layout.indicators.filter((x) => x.id !== i.id) })} aria-label={`Remove ${i.type}`}>✕</button>
            </span>
          ))}
          {layout.compare.map((c, k) => (
            <span key={c} className="chip" style={{ borderColor: SERIES[(k + 2) % SERIES.length] }}>vs <b>{c}</b> <span className="faint">% change</span><button onClick={() => onLayout({ ...layout, compare: layout.compare.filter((x) => x !== c) })} aria-label={`Remove ${c}`}>✕</button></span>
          ))}
        </div>
      )}
      <div
        style={{ position: 'relative' }}
        onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDragging(true); } }}
        onDragLeave={(e) => { if (e.currentTarget === e.target) setDragging(false); }}
        onDrop={(e) => { e.preventDefault(); setDragging(false); const f = e.dataTransfer.files?.[0]; if (f) setDropFile(f); }}
      >
      {dragging && <div className="drop-hint" onDragLeave={() => setDragging(false)}>Drop to load price history for {symbol}</div>}
      <PriceChart symbol={symbol} layout={layout} onLayout={onLayout} trades={layout.showTrades ? trades : NO_TRADES} basis={layout.showBasis ? basis : undefined} height={height} reloadKey={reloadKey} onEditIndicator={setEditing} />
      </div>
      {editingCfg && (
        <IndicatorDialog
          key={editingCfg.id}
          cfg={editingCfg}
          onChange={(c) => onLayout({ ...layout, indicators: layout.indicators.map((i) => (i.id === c.id ? c : i)) })}
          onClose={() => setEditing(null)}
          hasUserDefault={!!userDefault(editingCfg.type)}
          onSaveDefault={(c) => savePreset({ id: `default:${c.type}`, name: `My ${INDICATOR_NAMES[c.type]}`, kind: 'default', indicators: stripIds([c]).map(({ hidden: _h, ...r }) => r) })}
          onResetDefault={() => deletePreset(`default:${editingCfg.type}`)}
        />
      )}
      {(uploadOpen || dropFile) && <HistoryUpload symbol={symbol} initialFile={dropFile ?? undefined} onClose={() => { setUploadOpen(false); setDropFile(null); }} onSaved={(s) => { if (s === symbol) setReloadKey((k) => k + 1); }} />}

      {held.length > 0 && (
        <div className="card" style={{ marginTop: 12 }}>
          <h3 style={{ marginBottom: 6 }}>Your open lots on {symbol}</h3>
          <table className="t small">
            <thead><tr><th>Instrument</th><th>Side</th><th className="num">Qty</th><th>Acquired</th><th className="num">Basis</th></tr></thead>
            <tbody>{held.map((l) => <tr key={l.id}><td>{describeInstrument(resolveInstrument(l.symbol, state!.instruments))}</td><td>{l.side}</td><td className="num">{l.qty}</td><td>{usDate(l.openDate)}</td><td className="num">{usd(l.basis)}</td></tr>)}</tbody>
          </table>
        </div>
      )}
      <div className="src" style={{ marginTop: 8 }}>Charts: TradingView Lightweight Charts™ (Apache-2.0). Price history from Yahoo Finance chart data (unofficial) with Massive daily bars as fallback, plus any history you upload; provider history is cached for 12 hours. Indicators and chart settings are one set used for every symbol; drawings are saved per symbol.</div>
    </div>
  );
}

const NO_TRADES: TradeMark[] = [];

/** Shared indicator set + this symbol's drawings. Before the shared set existed, the symbol's own layout (or the old default) seeds it. */
function layoutFor(layouts: Record<string, unknown>, symbol: string): ChartLayout {
  const own = (layouts[symbol] as Partial<ChartLayout> | undefined) ?? {};
  const shared = (layouts._global as Partial<ChartLayout> | undefined)
    ?? (own.indicators?.length ? own : undefined)
    ?? (layouts._default as Partial<ChartLayout> | undefined)
    ?? {};
  const { drawings: _d, compare: _c, ...rest } = shared;
  return { ...DEFAULT_LAYOUT, ...rest, drawings: own.drawings ?? [], compare: own.compare ?? [] };
}
