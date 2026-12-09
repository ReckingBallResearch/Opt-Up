// Settings for one indicator: inputs, style and visibility, plus "save as my default" for its type.
import { useState } from 'react';
import { Modal } from '../components/ui';
import { INDICATOR_DEFAULTS, INDICATOR_NAMES, RIBBON_COLORS, type IndicatorCfg, type MaType, type Smoothing, type Source, type LineStyleName } from './chartConfig';

const SOURCES: Source[] = ['close', 'open', 'high', 'low', 'hl2', 'hlc3', 'ohlc4'];
const MAS: MaType[] = ['SMA', 'EMA', 'WMA', 'RMA', 'HMA', 'VWMA'];
const STYLES: LineStyleName[] = ['solid', 'dotted', 'dashed'];

const PERIOD_LABELS: Partial<Record<IndicatorCfg['type'], [string, string?, string?, string?]>> = {
  MACD: ['Fast length', 'Slow length', 'Signal length'],
  STOCH: ['%K length', '%D smoothing', '%K smoothing'],
  KELTNER: ['Length', 'ATR length', undefined, 'Multiplier'],
  BB: ['Length', undefined, undefined, 'Std dev'],
};

export function IndicatorDialog({ cfg, onChange, onClose, onSaveDefault, onResetDefault, hasUserDefault }: {
  cfg: IndicatorCfg; onChange: (c: IndicatorCfg) => void; onClose: () => void;
  onSaveDefault: (c: IndicatorCfg) => void; onResetDefault: () => void; hasUserDefault: boolean;
}) {
  const [tab, setTab] = useState<'inputs' | 'style'>('inputs');
  const set = (p: Partial<IndicatorCfg>) => onChange({ ...cfg, ...p });
  const t = cfg.type;
  const labels = PERIOD_LABELS[t] ?? ['Length'];
  const numIn = (v: number | undefined, f: (n: number) => void, step = 1, min = 1) => (
    <input type="number" value={v ?? ''} step={step} min={min} onChange={(e) => { const n = Number(e.target.value); if (e.target.value !== '' && isFinite(n)) f(n); }} style={{ width: 90 }} />
  );
  const hasSource = ['SMA', 'EMA', 'WMA', 'HMA', 'RIBBON', 'BB', 'KELTNER', 'RSI', 'MACD', 'ROC'].includes(t);
  const hasSmoothing = ['RSI', 'CCI', 'ROC', 'OBV'].includes(t);
  const hasLevels = ['RSI', 'STOCH', 'CCI', 'WILLR', 'ROC', 'MACD'].includes(t);
  const hasColor2 = ['BB', 'KELTNER', 'DONCHIAN', 'MACD', 'STOCH', 'RSI', 'CCI', 'ROC', 'OBV', 'VOLUME'].includes(t);
  const hasColor3 = ['RSI', 'CCI', 'ROC', 'OBV', 'VOLUME'].includes(t);
  const color2Label = t === 'VOLUME' ? 'Up bars' : ['MACD', 'STOCH'].includes(t) ? 'Signal / %D' : ['BB', 'KELTNER', 'DONCHIAN'].includes(t) ? 'Basis' : 'Smoothing MA';
  const color3Label = t === 'VOLUME' ? 'Down bars' : 'Smoothing bands';
  const isPaneType = !['SMA', 'EMA', 'WMA', 'HMA', 'RIBBON', 'BB', 'KELTNER', 'DONCHIAN', 'VWAP'].includes(t) && !(t === 'VOLUME' && cfg.overlay);
  const [levelsText, setLevelsText] = useState((cfg.levels ?? []).join(', '));

  return (
    <Modal title={`${INDICATOR_NAMES[t]} settings`} onClose={onClose} width={560}>
      <div className="seg" style={{ marginBottom: 12 }}>
        <button className={tab === 'inputs' ? 'on' : ''} onClick={() => setTab('inputs')}>Inputs</button>
        <button className={tab === 'style' ? 'on' : ''} onClick={() => setTab('style')}>Style</button>
      </div>
      {tab === 'inputs' && (
        <div className="ind-grid">
          {t === 'RIBBON' ? (
            <>
              <label>MA type</label>
              <select value={cfg.maType ?? 'EMA'} onChange={(e) => set({ maType: e.target.value as MaType })}>{MAS.map((m) => <option key={m}>{m}</option>)}</select>
              {(cfg.lines ?? []).map((l, k) => (
                <div key={k} style={{ display: 'contents' }}>
                  <label>Line {k + 1}</label>
                  <span className="row" style={{ gap: 6 }}>
                    {numIn(l.period, (n) => set({ lines: cfg.lines!.map((x, j) => (j === k ? { ...x, period: Math.max(1, Math.round(n)) } : x)) }))}
                    <input type="color" value={l.color} onChange={(e) => set({ lines: cfg.lines!.map((x, j) => (j === k ? { ...x, color: e.target.value } : x)) })} />
                    <label className="check"><input type="checkbox" checked={!l.hidden} onChange={(e) => set({ lines: cfg.lines!.map((x, j) => (j === k ? { ...x, hidden: !e.target.checked } : x)) })} />show</label>
                    <button className="btn ghost sm" onClick={() => set({ lines: cfg.lines!.filter((_, j) => j !== k) })} disabled={(cfg.lines ?? []).length <= 1}>✕</button>
                  </span>
                </div>
              ))}
              <span />
              <span><button className="btn sm" onClick={() => { const ls = cfg.lines ?? []; set({ lines: [...ls, { period: (ls[ls.length - 1]?.period ?? 10) * 2, color: RIBBON_COLORS[ls.length % RIBBON_COLORS.length] }] }); }}>+ Add line</button></span>
            </>
          ) : (
            <>
              {cfg.period !== undefined && <><label>{labels[0]}</label>{numIn(cfg.period, (n) => set({ period: Math.max(1, Math.round(n)) }))}</>}
              {(cfg.period2 !== undefined || t === 'KELTNER') && labels[1] && <><label>{labels[1]}</label>{numIn(cfg.period2, (n) => set({ period2: Math.max(1, Math.round(n)) }))}</>}
              {(cfg.period3 !== undefined || t === 'STOCH') && labels[2] && <><label>{labels[2]}</label>{numIn(cfg.period3 ?? 1, (n) => set({ period3: Math.max(1, Math.round(n)) }))}</>}
              {cfg.mult !== undefined && <><label>{labels[3] ?? 'Multiplier'}</label>{numIn(cfg.mult, (n) => set({ mult: n }), 0.1, 0.1)}</>}
              {t === 'BB' && <><label>Basis MA type</label><select value={cfg.maType ?? 'SMA'} onChange={(e) => set({ maType: e.target.value as MaType })}>{MAS.map((m) => <option key={m}>{m}</option>)}</select></>}
            </>
          )}
          {hasSource && <><label>Source</label><select value={cfg.source ?? 'close'} onChange={(e) => set({ source: e.target.value as Source })}>{SOURCES.map((s) => <option key={s}>{s}</option>)}</select></>}
          {!isPaneType && t !== 'VOLUME' && <><label>Offset (bars)</label>{numIn(cfg.offset ?? 0, (n) => set({ offset: Math.round(n) }), 1, -500)}</>}
          {hasSmoothing && (
            <>
              <label>Smoothing</label>
              <select value={cfg.smoothing ?? 'none'} onChange={(e) => set({ smoothing: e.target.value as Smoothing, smoothLen: cfg.smoothLen ?? 14, smoothMult: cfg.smoothMult ?? 2 })}>
                <option value="none">None</option>{MAS.map((m) => <option key={m} value={m}>{m}</option>)}<option value="BB">SMA + Bollinger Bands</option>
              </select>
              {cfg.smoothing && cfg.smoothing !== 'none' && <><label>Smoothing length</label>{numIn(cfg.smoothLen ?? 14, (n) => set({ smoothLen: Math.max(1, Math.round(n)) }))}</>}
              {cfg.smoothing === 'BB' && <><label>BB std dev</label>{numIn(cfg.smoothMult ?? 2, (n) => set({ smoothMult: n }), 0.1, 0.1)}</>}
            </>
          )}
          {t === 'VOLUME' && (
            <>
              <label>Placement</label>
              <select value={cfg.overlay ? 'overlay' : 'pane'} onChange={(e) => set({ overlay: e.target.value === 'overlay' })}><option value="overlay">Under the candles</option><option value="pane">Own pane</option></select>
              <label>Volume MA length</label>{numIn(cfg.volMa ?? 0, (n) => set({ volMa: Math.max(0, Math.round(n)) }), 1, 0)}
            </>
          )}
          {hasLevels && (
            <>
              <label>Levels</label>
              <input value={levelsText} placeholder="e.g. 70, 50, 30" onChange={(e) => { setLevelsText(e.target.value); set({ levels: e.target.value.split(/[,\s]+/).filter(Boolean).map(Number).filter((x) => isFinite(x)) }); }} />
            </>
          )}
        </div>
      )}
      {tab === 'style' && (
        <div className="ind-grid">
          <label>Name in legend</label>
          <input value={cfg.name ?? ''} placeholder="automatic" onChange={(e) => set({ name: e.target.value || undefined })} />
          {t !== 'RIBBON' && <><label>{t === 'VOLUME' ? 'Volume MA color' : 'Main color'}</label><input type="color" value={cfg.color} onChange={(e) => set({ color: e.target.value })} /></>}
          {hasColor2 && <><label>{color2Label}</label><input type="color" value={cfg.color2 ?? (t === 'VOLUME' ? '#00a888' : '#e76624')} onChange={(e) => set({ color2: e.target.value })} /></>}
          {hasColor3 && <><label>{color3Label}</label><input type="color" value={cfg.color3 ?? (t === 'VOLUME' ? '#eb6263' : '#0aac23')} onChange={(e) => set({ color3: e.target.value })} /></>}
          {t !== 'VOLUME' && (
            <>
              <label>Line width</label>
              <select value={cfg.width ?? 1} onChange={(e) => set({ width: Number(e.target.value) })}>{[1, 2, 3, 4].map((w) => <option key={w} value={w}>{w}px</option>)}</select>
              <label>Line style</label>
              <select value={cfg.lineStyle ?? 'solid'} onChange={(e) => set({ lineStyle: e.target.value as LineStyleName })}>{STYLES.map((s) => <option key={s}>{s}</option>)}</select>
            </>
          )}
          {isPaneType && <><label>Pane height</label>{numIn(cfg.paneHeight ?? (t === 'VOLUME' ? 100 : 120), (n) => set({ paneHeight: Math.min(600, Math.max(60, Math.round(n))) }), 10, 60)}</>}
          <label>Last value on scale</label>
          <input type="checkbox" checked={cfg.showLast ?? isPaneType} onChange={(e) => set({ showLast: e.target.checked })} style={{ justifySelf: 'start' }} />
          <label>Visible</label>
          <input type="checkbox" checked={!cfg.hidden} onChange={(e) => set({ hidden: !e.target.checked })} style={{ justifySelf: 'start' }} />
        </div>
      )}
      <div className="row" style={{ marginTop: 16, gap: 6 }}>
        <button className="btn sm ghost" title={`New ${t} indicators start with these settings`} onClick={() => onSaveDefault(cfg)}>Save as my default</button>
        {hasUserDefault && <button className="btn sm ghost" onClick={onResetDefault}>Forget my default</button>}
        <button className="btn sm ghost" onClick={() => onChange({ id: cfg.id, type: t, color: cfg.color, ...structuredClone(INDICATOR_DEFAULTS[t]) } as IndicatorCfg)}>Factory settings</button>
        <div style={{ flex: 1 }} />
        <button className="btn primary" onClick={onClose}>Done</button>
      </div>
    </Modal>
  );
}
