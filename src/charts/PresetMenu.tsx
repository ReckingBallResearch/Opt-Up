// Presets: built-in and saved indicator groups and chart templates. Apply replaces or adds; save captures the current chart.
import { useState } from 'react';
import { BUILT_IN_PRESETS, instantiate, stripIds, type ChartLayout, type ChartPreset } from './chartConfig';

export function PresetMenu({ layout, userPresets, onApply, onSave, onDelete, onClose }: {
  layout: ChartLayout;
  userPresets: ChartPreset[];
  onApply: (l: ChartLayout) => void;
  onSave: (p: ChartPreset) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onClose: () => void;
}) {
  const [name, setName] = useState('');
  const [kind, setKind] = useState<'indicators' | 'template'>('indicators');
  const [msg, setMsg] = useState('');
  const all = [...userPresets.filter((p) => p.kind !== 'default'), ...BUILT_IN_PRESETS];

  const apply = (p: ChartPreset, mode: 'replace' | 'add') => {
    const inds = instantiate(p.indicators);
    const indicators = mode === 'replace' ? inds : [...layout.indicators, ...inds];
    onApply({ ...layout, ...(p.kind === 'template' && mode === 'replace' ? p.layout ?? {} : {}), indicators });
    onClose();
  };

  const save = async () => {
    const n = name.trim();
    if (!n) { setMsg('Give the preset a name.'); return; }
    const existing = userPresets.find((p) => p.name.toLowerCase() === n.toLowerCase() && p.kind === kind);
    const p: ChartPreset = {
      id: existing?.id ?? `p${Date.now().toString(36)}`, name: n, kind, indicators: stripIds(layout.indicators), createdAt: new Date().toISOString(),
      ...(kind === 'template' ? { layout: { chartType: layout.chartType, range: layout.range, interval: layout.interval, log: layout.log, showTrades: layout.showTrades, showBasis: layout.showBasis, style: layout.style } } : {}),
    };
    await onSave(p);
    setName('');
    setMsg(existing ? `Updated "${n}".` : `Saved "${n}".`);
  };

  const group = (k: 'indicators' | 'template', title: string) => {
    const list = all.filter((p) => p.kind === k);
    return (
      <>
        <div className="faint small" style={{ margin: '6px 0 2px' }}>{title}</div>
        {list.map((p) => (
          <div key={p.id} className="preset-item" title={p.indicators.map((i) => i.type).join(', ')}>
            <span className="name">{p.name}{p.builtIn ? <span className="faint"> · built-in</span> : ''}</span>
            <button className="btn sm" onClick={() => apply(p, 'replace')} title={k === 'template' ? 'Replace indicators and chart settings' : 'Replace current indicators'}>Apply</button>
            <button className="btn sm ghost" onClick={() => apply(p, 'add')} title="Add to current indicators">+ Add</button>
            {!p.builtIn && <button className="btn sm ghost" onClick={() => onDelete(p.id)} aria-label={`Delete ${p.name}`}>✕</button>}
          </div>
        ))}
      </>
    );
  };

  return (
    <div className="popover" style={{ left: 0, width: 440 }} onMouseDown={(e) => e.stopPropagation()}>
      <div className="row" style={{ marginBottom: 4 }}><b>Presets</b><span style={{ flex: 1 }} /><button className="btn ghost sm" onClick={onClose} aria-label="Close">✕</button></div>
      <div className="preset-list">
        {group('indicators', 'Indicator groups')}
        {group('template', 'Chart templates (indicators + chart type, interval, colors)')}
      </div>
      <div style={{ borderTop: '1px solid var(--border)', marginTop: 8, paddingTop: 8 }}>
        <div className="small muted" style={{ marginBottom: 4 }}>Save this chart's {layout.indicators.length} indicators as</div>
        <form className="row" style={{ gap: 6 }} onSubmit={(e) => { e.preventDefault(); save(); }}>
          <select value={kind} onChange={(e) => setKind(e.target.value as 'indicators' | 'template')}><option value="indicators">Indicator group</option><option value="template">Chart template</option></select>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Preset name" style={{ flex: 1 }} />
          <button className="btn sm primary" type="submit">Save</button>
        </form>
        {msg && <div className="small muted" style={{ marginTop: 4 }}>{msg}</div>}
      </div>
    </div>
  );
}
