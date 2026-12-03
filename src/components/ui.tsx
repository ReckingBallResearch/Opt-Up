import { useMemo, useState, type ReactNode } from 'react';
import { cls, sUsd } from '../format';

export function Card({ title, children, actions, className = '', sub }: { title?: ReactNode; children: ReactNode; actions?: ReactNode; className?: string; sub?: ReactNode }) {
  return (
    <section className={`card ${className}`}>
      {(title || actions) && (
        <div className="card-head">
          <div>
            {title && <h2>{title}</h2>}
            {sub && <div className="small muted" style={{ marginTop: 2 }}>{sub}</div>}
          </div>
          <div className="spacer" />
          {actions}
        </div>
      )}
      {children}
    </section>
  );
}

export function Stat({ label, value, sub, tone }: { label: string; value: ReactNode; sub?: ReactNode; tone?: number }) {
  return (
    <div className="card stat">
      <div className="label">{label}</div>
      <div className={`value ${tone !== undefined ? cls(tone) : ''}`}>{value}</div>
      {sub && <div className="sub">{sub}</div>}
    </div>
  );
}

export function Money({ v, digits = 2 }: { v: number | undefined; digits?: number }) {
  return <span className={cls(v)}>{sUsd(v, digits)}</span>;
}

export function Seg<T extends string>({ value, options, onChange }: { value: T; options: (T | [T, string])[]; onChange: (v: T) => void }) {
  return (
    <div className="seg" role="group">
      {options.map((o) => {
        const [v, l] = Array.isArray(o) ? o : [o, o];
        return <button key={v} className={v === value ? 'on' : ''} onClick={() => onChange(v)}>{l}</button>;
      })}
    </div>
  );
}

export function Tabs<T extends string>({ value, tabs, onChange }: { value: T; tabs: [T, string][]; onChange: (v: T) => void }) {
  return (
    <div className="tabs">
      {tabs.map(([v, l]) => <button key={v} className={v === value ? 'on' : ''} onClick={() => onChange(v)}>{l}</button>)}
    </div>
  );
}

export function Modal({ title, onClose, children, width }: { title: ReactNode; onClose: () => void; children: ReactNode; width?: number }) {
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" style={width ? { width: `min(${width}px, 100%)` } : undefined} role="dialog" aria-modal>
        <div className="modal-head">
          <h1>{title}</h1>
          <div className="spacer" />
          <button className="btn ghost sm" onClick={onClose} aria-label="Close">✕</button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function Alert({ level = 'warn', children }: { level?: 'warn' | 'error' | 'info'; children: ReactNode }) {
  const icon = level === 'error' ? '⨯' : level === 'info' ? 'i' : '!';
  return <div className={`alert ${level === 'warn' ? '' : level}`}><span className="icon">{icon}</span><div>{children}</div></div>;
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty">{children}</div>;
}

export interface Col<T> {
  key: string;
  label: ReactNode;
  render: (r: T) => ReactNode;
  sort?: (r: T) => number | string;
  num?: boolean;
  foot?: ReactNode;
  title?: string;
}

export function DataTable<T>({ rows, cols, initialSort, maxHeight, rowKey, onRowClick, empty }: {
  rows: T[]; cols: Col<T>[]; initialSort?: [string, 'asc' | 'desc']; maxHeight?: number; rowKey: (r: T) => string; onRowClick?: (r: T) => void; empty?: ReactNode;
}) {
  const [sort, setSort] = useState<[string, 'asc' | 'desc'] | undefined>(initialSort);
  const sorted = useMemo(() => {
    if (!sort) return rows;
    const c = cols.find((x) => x.key === sort[0]);
    if (!c?.sort) return rows;
    const f = c.sort;
    return [...rows].sort((a, b) => {
      const x = f(a), y = f(b);
      const r = x < y ? -1 : x > y ? 1 : 0;
      return sort[1] === 'asc' ? r : -r;
    });
  }, [rows, cols, sort]);
  const hasFoot = cols.some((c) => c.foot !== undefined);
  if (!rows.length) return <Empty>{empty ?? 'Nothing here yet.'}</Empty>;
  return (
    <div className="table-wrap" style={maxHeight ? { maxHeight } : undefined}>
      <table className="t">
        <thead>
          <tr>
            {cols.map((c) => (
              <th key={c.key} title={c.title} className={`${c.num ? 'num' : ''} ${c.sort ? 'sortable' : ''}`}
                onClick={() => c.sort && setSort(sort?.[0] === c.key ? [c.key, sort[1] === 'asc' ? 'desc' : 'asc'] : [c.key, 'desc'])}>
                {c.label}{sort?.[0] === c.key ? (sort[1] === 'asc' ? ' ▲' : ' ▼') : ''}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {sorted.map((r) => (
            <tr key={rowKey(r)} onClick={onRowClick ? () => onRowClick(r) : undefined} style={onRowClick ? { cursor: 'pointer' } : undefined}>
              {cols.map((c) => <td key={c.key} className={c.num ? 'num' : ''}>{c.render(r)}</td>)}
            </tr>
          ))}
        </tbody>
        {hasFoot && (
          <tfoot>
            <tr>{cols.map((c) => <td key={c.key} className={c.num ? 'num' : ''}>{c.foot ?? ''}</td>)}</tr>
          </tfoot>
        )}
      </table>
    </div>
  );
}

export function Field({ label, children, hint }: { label: ReactNode; children: ReactNode; hint?: ReactNode }) {
  return <label className="field">{label}{children}{hint && <span className="faint small">{hint}</span>}</label>;
}

export function NumInput({ value, onChange, step = 'any', placeholder, min }: { value: number | undefined; onChange: (n: number | undefined) => void; step?: string; placeholder?: string; min?: number }) {
  return (
    <input type="number" step={step} min={min} placeholder={placeholder} value={value ?? ''}
      onChange={(e) => onChange(e.target.value === '' ? undefined : Number(e.target.value))} />
  );
}

export function Legend({ items }: { items: { label: string; color: string; dash?: boolean }[] }) {
  return (
    <div className="legend">
      {items.map((i) => (
        <span key={i.label}><i style={{ background: i.dash ? 'transparent' : i.color, border: i.dash ? `2px dashed ${i.color}` : undefined }} />{i.label}</span>
      ))}
    </div>
  );
}

export function Source({ children }: { children: ReactNode }) {
  return <div className="src">{children}</div>;
}
