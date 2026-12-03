// Shared Recharts styling so every chart reads as one system (dark surface, muted axes, hover tooltip).
import type { ReactNode } from 'react';
import { ResponsiveContainer, PieChart, Pie, Cell, Tooltip } from 'recharts';
import { SERIES, usd, pct } from '../format';

export const axis = { stroke: '#323236', tick: { fill: '#9c9c9c', fontSize: 11 }, tickLine: false } as const;
export const grid = { stroke: '#2a2a2d', strokeDasharray: '0', vertical: false } as const;
export const tip = {
  contentStyle: { background: '#2a2a2d', border: '1px solid #323236', borderRadius: 6, fontSize: 12, color: '#efefef' },
  labelStyle: { color: '#9c9c9c', marginBottom: 4 },
  itemStyle: { color: '#efefef', padding: 0 },
  cursor: { fill: '#ffffff0a', stroke: '#707074' },
} as const;

export const compactUsd = (n: number) => {
  const a = Math.abs(n);
  const s = a >= 1e6 ? `$${(a / 1e6).toFixed(1)}M` : a >= 1e3 ? `$${(a / 1e3).toFixed(a >= 1e4 ? 0 : 1)}k` : `$${a.toFixed(0)}`;
  return n < 0 ? `−${s}` : s;
};

/** Donut with a legend table; groups the tail into "Other" so no more than 8 hues are used. */
export function Donut({ data, height = 220, center }: { data: { name: string; value: number }[]; height?: number; center?: ReactNode }) {
  const sorted = [...data].filter((d) => d.value > 0).sort((a, b) => b.value - a.value);
  const top = sorted.slice(0, 7);
  const rest = sorted.slice(7).reduce((s, d) => s + d.value, 0);
  const rows = rest > 0 ? [...top, { name: 'Other', value: rest }] : top;
  const total = rows.reduce((s, d) => s + d.value, 0);
  if (!total) return <div className="empty">No data</div>;
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'center' }}>
      <div style={{ position: 'relative', height, width: height, flex: `0 0 ${height}px`, margin: '0 auto' }}>
        <ResponsiveContainer>
          <PieChart>
            <Pie data={rows} dataKey="value" nameKey="name" innerRadius="62%" outerRadius="95%" stroke="#191919" strokeWidth={2} isAnimationActive={false}>
              {rows.map((d, i) => <Cell key={d.name} fill={d.name === 'Other' ? '#707074' : SERIES[i % SERIES.length]} />)}
            </Pie>
            <Tooltip {...tip} formatter={(v) => [`${usd(Number(v))} · ${pct(Number(v) / total, 1)}`, '']} />
          </PieChart>
        </ResponsiveContainer>
        {center && <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', flexDirection: 'column', pointerEvents: 'none', fontSize: 12 }}>{center}</div>}
      </div>
      <table className="t small" style={{ flex: '1 1 200px', width: 'auto' }}>
        <tbody>
          {rows.map((d, i) => (
            <tr key={d.name}>
              <td><i style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 2, marginRight: 6, background: d.name === 'Other' ? '#707074' : SERIES[i % SERIES.length] }} />{d.name}</td>
              <td className="num">{usd(d.value, 0)}</td>
              <td className="num muted">{pct(d.value / total, 1)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
