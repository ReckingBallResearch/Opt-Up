// Timezone-free calendar-date helpers. All dates are ISO 'YYYY-MM-DD' strings.
import type { ISODate } from './types';

const DAY = 86_400_000;

export function toDays(d: ISODate): number {
  const [y, m, dd] = d.split('-').map(Number);
  return Math.round(Date.UTC(y, m - 1, dd) / DAY);
}

export function fromDays(n: number): ISODate {
  return new Date(n * DAY).toISOString().slice(0, 10);
}

export function addDays(d: ISODate, n: number): ISODate {
  return fromDays(toDays(d) + n);
}

export function daysBetween(a: ISODate, b: ISODate): number {
  return toDays(b) - toDays(a);
}

/** Same month/day n years later; Feb 29 maps to Feb 28 in non-leap years. */
export function addYears(d: ISODate, n: number): ISODate {
  const [y, m, dd] = d.split('-').map(Number);
  const ty = y + n;
  const leap = (ty % 4 === 0 && ty % 100 !== 0) || ty % 400 === 0;
  const day = m === 2 && dd === 29 && !leap ? 28 : dd;
  return `${ty}-${String(m).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/**
 * Long-term if held MORE than one year. The holding period starts the day after acquisition
 * and includes the disposal date (IRS Pub. 550, "Holding Period"), so a sale on the one-year
 * anniversary is still short-term; the day after is long-term.
 */
export function isLongTerm(hpStart: ISODate, sold: ISODate): boolean {
  return sold > addYears(hpStart, 1);
}

/** First date on which a sale would be long-term. */
export function longTermDate(hpStart: ISODate): ISODate {
  return addDays(addYears(hpStart, 1), 1);
}

export function yearOf(d: ISODate): number {
  return Number(d.slice(0, 4));
}

export function today(): ISODate {
  // Use the local calendar date of the machine running the app.
  const t = new Date();
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
}

export function isValidDate(d: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
  return fromDays(toDays(d)) === d;
}

/** Parse common date formats (YYYY-MM-DD, MM/DD/YYYY, M/D/YY) to ISO. */
export function parseDate(s: string): ISODate | null {
  const t = s.trim();
  let m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return norm(+m[1], +m[2], +m[3]);
  m = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
  if (m) {
    let y = +m[3];
    if (y < 100) y += 2000;
    return norm(y, +m[1], +m[2]);
  }
  const d = new Date(t);
  if (!isNaN(d.getTime())) return norm(d.getFullYear(), d.getMonth() + 1, d.getDate());
  return null;
}

function norm(y: number, m: number, d: number): ISODate | null {
  const iso = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  return isValidDate(iso) ? iso : null;
}
