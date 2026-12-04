export const usd = (n: number | undefined, digits = 2) =>
  n === undefined || !isFinite(n) ? '—' : n.toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: digits, maximumFractionDigits: digits });

export const usd0 = (n: number | undefined) => usd(n, 0);

/** Signed currency: "+$1,234.00" / "−$56.00" so sign never depends on color. */
export const sUsd = (n: number | undefined, digits = 2) =>
  n === undefined || !isFinite(n) ? '—' : `${n > 0 ? '+' : n < 0 ? '−' : ''}${usd(Math.abs(n), digits)}`;

export const pct = (n: number | undefined, digits = 2) => (n === undefined || !isFinite(n) ? '—' : `${(n * 100).toFixed(digits)}%`);
export const sPct = (n: number | undefined, digits = 2) => (n === undefined || !isFinite(n) ? '—' : `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(n * 100).toFixed(digits)}%`);
export const num = (n: number | undefined, digits = 2) => (n === undefined || !isFinite(n) ? '—' : n.toLocaleString('en-US', { maximumFractionDigits: digits }));
export const cls = (n: number | undefined) => (n === undefined || !isFinite(n) || Math.abs(n) < 0.005 ? '' : n > 0 ? 'pos' : 'neg');
export const compact = (n: number) => Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(n);
export const usDate = (d: string) => { if (!d) return ''; const [y, m, dd] = d.split('-'); return `${m}/${dd}/${y}`; };
export const ago = (ms: number) => {
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
};
export const SERIES = ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23', '#9887ef', '#eb6263'];

/** How old a quote is, e.g. "45s", "12m", "17h", "2d". */
export const ageText = (s?: number | null) =>
  s === undefined || s === null || !Number.isFinite(s) ? '' : s < 90 ? `${Math.max(0, Math.round(s))}s` : s < 5400 ? `${Math.round(s / 60)}m` : s < 172800 ? `${Math.round(s / 3600)}h` : `${Math.round(s / 86400)}d`;

/** Freshness label for a quote: the provider's flag, or the price's age when the provider doesn't say. */
export const freshText = (q: { freshness: string; ageSec?: number }) =>
  q.freshness === 'unknown' ? (q.ageSec !== undefined ? `${ageText(q.ageSec)} old` : '') : q.freshness;
