// Custom symbol groups ("your own ETF"): a basket of symbols tracked as one series.
// Two methods, both exact from the members' bars:
//  - weights: fixed target weights, rebalanced every bar (like an equal-weight index). The index is 100 at the base bar.
//  - shares: a fixed number of shares of each member; the value is what that basket is worth.
import type { Bar } from './analytics/indicators';

export interface GroupMember { symbol: string; /** Target weight (any scale; normalised) for 'weights', share count for 'shares'. */ amount: number }
export interface SymbolGroup {
  id: string;
  name: string;
  method: 'weights' | 'shares';
  members: GroupMember[];
  /** Weighted groups are 100 on this date (YYYY-MM-DD); defaults to the creation date. */
  baseDate?: string;
  notes?: string;
  createdAt: string;
}

/** Group ids are used as chart symbols with an @ prefix: @TECH. */
export const groupSymbol = (id: string) => `@${id}`;
export const isGroupSymbol = (s: string) => s.startsWith('@');
export const groupIdOf = (s: string) => s.slice(1);

export function slugGroupId(name: string): string {
  return name.toUpperCase().replace(/[^A-Z0-9]+/g, '').slice(0, 16) || 'GROUP';
}

/**
 * Combines member bars into one series. Members join when their data starts (weights are re-normalised over the
 * members present); a member with no bar at some time is carried at its last close.
 */
export function groupBars(group: Pick<SymbolGroup, 'method' | 'members'>, data: Record<string, Bar[]>, baseTime?: number): Bar[] {
  const members = group.members.filter((m) => m.amount > 0 && data[m.symbol]?.length);
  if (!members.length) return [];
  const maps = members.map((m) => new Map(data[m.symbol].map((b) => [b.time, b])));
  const times = [...new Set(members.flatMap((m) => data[m.symbol].map((b) => b.time)))].sort((a, b) => a - b);
  const last: (Bar | undefined)[] = members.map(() => undefined);
  const out: Bar[] = [];
  let level = 100;
  for (const t of times) {
    if (group.method === 'shares') {
      let o = 0, h = 0, l = 0, c = 0, v = 0;
      let complete = true;
      members.forEach((m, i) => {
        const b = maps[i].get(t);
        if (b) last[i] = b;
        const x = b ?? last[i];
        if (!x) { complete = false; return; }
        const k = m.amount;
        if (b) { o += k * b.open; h += k * b.high; l += k * b.low; v += b.volume * b.close; }
        else { o += k * x.close; h += k * x.close; l += k * x.close; }
        c += k * x.close;
      });
      // a basket's value only means something once every member has a price
      if (complete) out.push({ time: t, open: o, high: Math.max(o, h, c), low: Math.min(o, l, c), close: c, volume: v });
      continue;
    }
    let wsum = 0, ro = 0, rh = 0, rl = 0, rc = 0, v = 0;
    members.forEach((m, i) => {
      const b = maps[i].get(t);
      const prev = last[i];
      if (b && prev) {
        wsum += m.amount;
        ro += m.amount * (b.open / prev.close - 1);
        rh += m.amount * (b.high / prev.close - 1);
        rl += m.amount * (b.low / prev.close - 1);
        rc += m.amount * (b.close / prev.close - 1);
        v += b.volume * b.close;
      } else if (prev) {
        wsum += m.amount; // no bar this time: held flat
      }
      if (b) last[i] = b;
    });
    if (!out.length && !wsum) { out.push({ time: t, open: level, high: level, low: level, close: level, volume: v }); continue; }
    if (!wsum) continue;
    const prevLevel = level;
    level = prevLevel * (1 + rc / wsum);
    const o = prevLevel * (1 + ro / wsum);
    out.push({ time: t, open: o, high: Math.max(o, level, prevLevel * (1 + rh / wsum)), low: Math.min(o, level, prevLevel * (1 + rl / wsum)), close: level, volume: v });
  }
  if (group.method === 'weights' && baseTime !== undefined && out.length) {
    // rebase so the last bar at or before the base date is 100
    let k = -1;
    for (let i = 0; i < out.length && out[i].time <= baseTime + 86399; i++) k = i;
    const f = 100 / out[Math.max(0, k)].close;
    return out.map((b) => ({ ...b, open: b.open * f, high: b.high * f, low: b.low * f, close: b.close * f }));
  }
  return out;
}

/**
 * Live value of a group from member quotes. `prevLevel` is the group's close one session before the members' latest
 * session (only needed for weighted groups, whose level depends on history).
 */
export function groupQuote(group: Pick<SymbolGroup, 'method' | 'members'>, quotes: Record<string, { price: number; prevClose?: number } | undefined>, prevLevel?: number) {
  let prev = 0, now = 0, wsum = 0, r = 0, missing = 0;
  for (const m of group.members) {
    const q = quotes[m.symbol];
    if (!q || !q.prevClose) { missing++; continue; }
    if (group.method === 'shares') { now += m.amount * q.price; prev += m.amount * q.prevClose; }
    else { wsum += m.amount; r += m.amount * (q.price / q.prevClose - 1); }
  }
  if (group.method === 'shares') return { price: now, prevClose: prev, changePct: prev ? (now / prev - 1) * 100 : undefined, missing };
  const chg = wsum ? r / wsum : 0;
  const base = prevLevel ?? 100;
  return { price: base * (1 + chg), prevClose: base, changePct: chg * 100, missing };
}
