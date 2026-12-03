import type { AssetClass, Instrument, ISODate } from './types';

/**
 * Option roots treated as Section 1256 "nonequity options" (broad-based index options) by default.
 * IRS Pub. 550: "Nonequity options include ... broad-based stock index options."
 * ETF options (SPY, QQQ, IWM, ...) are equity options and are NOT on this list.
 * Users can override per instrument.
 */
export const DEFAULT_1256_ROOTS = new Set([
  'SPX', 'SPXW', 'SPXPM', 'XSP', 'NDX', 'NDXP', 'XND', 'RUT', 'RUTW', 'MRUT',
  'VIX', 'VIXW', 'OEX', 'XEO', 'DJX', 'MXEA', 'MXEF',
]);

/** Index roots that settle in cash (no shares change hands on exercise/assignment). */
export const CASH_SETTLED_ROOTS = DEFAULT_1256_ROOTS;

/** Map option root -> quote symbol for the underlying (indexes use ^ on Yahoo). */
export function underlyingQuoteSymbol(root: string): string {
  const idx: Record<string, string> = {
    SPX: '^SPX', SPXW: '^SPX', SPXPM: '^SPX', XSP: '^XSP', NDX: '^NDX', NDXP: '^NDX', XND: '^NDX',
    RUT: '^RUT', RUTW: '^RUT', MRUT: '^RUT', VIX: '^VIX', VIXW: '^VIX', OEX: '^OEX', XEO: '^OEX', DJX: '^DJI',
  };
  return idx[root] ?? root;
}

export interface ParsedOption {
  root: string;
  expiration: ISODate;
  right: 'C' | 'P';
  strike: number;
}

const OCC_RE = /^([A-Z][A-Z0-9.]{0,5})\s*(\d{2})(\d{2})(\d{2})([CP])(\d{8})$/;

/** Format a compact OCC symbol: ROOT + YYMMDD + C/P + strike*1000 (8 digits). */
export function formatOcc(o: ParsedOption): string {
  const [y, m, d] = o.expiration.split('-');
  const strike = String(Math.round(o.strike * 1000)).padStart(8, '0');
  return `${o.root.toUpperCase()}${y.slice(2)}${m}${d}${o.right}${strike}`;
}

const MONTHS: Record<string, number> = {
  JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6, JUL: 7, AUG: 8, SEP: 9, OCT: 10, NOV: 11, DEC: 12,
};

/**
 * Parse an option symbol in any of the common formats:
 *  - OCC: "AAPL  250117C00150000", "AAPL250117C00150000", "-AAPL250117C150", ".AAPL250117C150"
 *  - Broker text: "AAPL 01/17/2025 150.00 C", "AAPL 01/17/2025 150 Call", "AAPL Jan 17 2025 150 Call",
 *    "AAPL 17 JAN 25 150 C", "PUT AAPL 01/17/25 150"
 */
export function parseOptionSymbol(raw: string): ParsedOption | null {
  const s = raw.trim().toUpperCase().replace(/^[-.]/, '').replace(/\s+/g, ' ');
  let m = s.match(OCC_RE);
  if (m) {
    return {
      root: m[1].trim(),
      expiration: `20${m[2]}-${m[3]}-${m[4]}`,
      right: m[5] as 'C' | 'P',
      strike: Number(m[6]) / 1000,
    };
  }
  // Short-strike variant: AAPL250117C150 / AAPL250117C150.5
  m = s.replace(/\s/g, '').match(/^([A-Z][A-Z0-9.]{0,5}?)(\d{2})(\d{2})(\d{2})([CP])(\d+(?:\.\d+)?)$/);
  if (m) {
    return { root: m[1], expiration: `20${m[2]}-${m[3]}-${m[4]}`, right: m[5] as 'C' | 'P', strike: Number(m[6]) };
  }
  const tokens = s.split(' ');
  const rightTok = tokens.find((t) => ['C', 'P', 'CALL', 'PUT', 'CALLS', 'PUTS'].includes(t));
  if (!rightTok) return null;
  const right = rightTok.startsWith('C') ? 'C' : 'P';
  const rest = tokens.filter((t) => t !== rightTok);
  const root = rest.find((t) => /^[A-Z][A-Z0-9.]{0,5}$/.test(t) && !MONTHS[t]);
  if (!root) return null;
  let expiration: ISODate | null = null;
  let used = new Set<string>([root]);
  const dateTok = rest.find((t) => /^\d{1,2}\/\d{1,2}\/\d{2,4}$/.test(t));
  if (dateTok) {
    const [mm, dd, yy] = dateTok.split('/').map(Number);
    const y = yy < 100 ? 2000 + yy : yy;
    expiration = iso(y, mm, dd);
    used.add(dateTok);
  } else {
    const mi = rest.findIndex((t) => MONTHS[t.slice(0, 3)] !== undefined && /^[A-Z]{3,9}$/.test(t));
    if (mi >= 0) {
      const mon = MONTHS[rest[mi].slice(0, 3)];
      const nums = rest.filter((t, i) => i !== mi && /^\d{1,4}$/.test(t.replace(/,$/, ''))).map((t) => t.replace(/,$/, ''));
      // "JAN 17 2025" or "17 JAN 25"
      const before = rest[mi - 1];
      const after = rest[mi + 1]?.replace(/,$/, '');
      let day: number | undefined;
      let year: number | undefined;
      const yearTok = (x?: string) => !!x && /^\d{2,4}$/.test(x) && !(x.length === 3);
      if (before && before !== root && /^\d{1,2}$/.test(before) && yearTok(after)) {
        // "17 JAN 25"
        day = Number(before);
        year = Number(after);
        used.add(before);
        used.add(rest[mi + 1]);
      } else if (after && /^\d{1,2}$/.test(after)) {
        // "JAN 17 2025"
        day = Number(after);
        const y = rest[mi + 2]?.replace(/,$/, '');
        if (yearTok(y)) { year = Number(y); used.add(rest[mi + 2]); }
        used.add(rest[mi + 1]);
      }
      void nums;
      if (day && year) expiration = iso(year < 100 ? 2000 + year : year, mon, day);
      used.add(rest[mi]);
    }
  }
  if (!expiration) return null;
  const strikeTok = rest.filter((t) => !used.has(t)).map((t) => t.replace(/^\$/, '').replace(/,/g, '')).find((t) => /^\d+(\.\d+)?$/.test(t));
  if (!strikeTok) return null;
  return { root, expiration, right, strike: Number(strikeTok) };
}

function iso(y: number, m: number, d: number): ISODate {
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

export function isOptionSymbol(symbol: string): boolean {
  return OCC_RE.test(symbol);
}

/** Normalize a user/broker symbol: options -> compact OCC, equities -> upper-case ticker. */
export function normalizeSymbol(raw: string): string {
  const t = raw.trim().toUpperCase();
  if (OCC_RE.test(t.replace(/\s+/g, ''))) return t.replace(/\s+/g, '');
  if (/\s|\//.test(t) || /\d{6}[CP]/.test(t)) {
    const p = parseOptionSymbol(t);
    if (p) return formatOcc(p);
  }
  return t.replace(/\s+/g, '');
}

/** Resolve full instrument metadata from a symbol plus user overrides. */
export function resolveInstrument(symbol: string, overrides: Record<string, Instrument> = {}): Instrument {
  const o = overrides[symbol];
  const p = OCC_RE.test(symbol) ? parseOptionSymbol(symbol) : null;
  if (p) {
    const root = p.root.replace(/\d+$/, '');
    const base: Instrument = {
      symbol,
      assetClass: 'option',
      underlying: root,
      right: p.right,
      strike: p.strike,
      expiration: p.expiration,
      multiplier: 100,
      is1256: DEFAULT_1256_ROOTS.has(root),
      cashSettled: CASH_SETTLED_ROOTS.has(root),
    };
    return { ...base, ...(o ?? {}), symbol };
  }
  if (o) return { multiplier: o.assetClass === 'bond' ? 0.01 : 1, ...o, symbol };
  return { symbol, assetClass: 'stock', multiplier: 1 };
}

export function multiplierOf(inst: Instrument): number {
  if (inst.multiplier !== undefined) return inst.multiplier;
  if (inst.assetClass === 'option') return 100;
  if (inst.assetClass === 'bond') return 0.01; // quantity = face $, price = % of par
  return 1;
}

/** Number of underlying shares represented by one unit (for wash-sale replacement counting). */
export function shareEquivalent(inst: Instrument): number {
  return inst.assetClass === 'option' ? multiplierOf(inst) : 1;
}

export function underlyingOf(inst: Instrument): string {
  return inst.underlying ?? inst.symbol;
}

export function describeInstrument(inst: Instrument): string {
  if (inst.assetClass === 'option') {
    const [y, m, d] = (inst.expiration ?? '').split('-');
    return `${inst.underlying} ${m}/${d}/${y} ${fmtStrike(inst.strike ?? 0)} ${inst.right === 'C' ? 'Call' : 'Put'}`;
  }
  if (inst.assetClass === 'bond') {
    if (inst.name) return inst.name;
    const c = inst.couponRate !== undefined ? `${inst.couponRate}% ` : '';
    return `${inst.symbol} ${c}${inst.maturity ? 'due ' + inst.maturity : ''}`.trim();
  }
  return inst.name ? `${inst.symbol} (${inst.name})` : inst.symbol;
}

function fmtStrike(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/0$/, '');
}

export function describeQty(inst: Instrument, qty: number): string {
  if (inst.assetClass === 'option') return `${round(qty)} ${describeInstrument(inst)}`;
  if (inst.assetClass === 'bond') return `$${round(qty).toLocaleString()} face ${describeInstrument(inst)}`;
  return `${round(qty)} sh ${inst.symbol}`;
}

function round(n: number): number {
  return Math.round(n * 1e6) / 1e6;
}

export function isEquityLike(c: AssetClass): boolean {
  return c === 'stock' || c === 'etf' || c === 'fund';
}

/** Is California-exempt interest for this instrument? (US Treasuries; CA munis.) */
export function caExemptInterest(inst: Instrument): boolean {
  if (inst.caExempt !== undefined) return inst.caExempt;
  if (inst.bondKind === 'treasury') return true;
  if (inst.bondKind === 'municipal') return (inst.issuerState ?? '').toUpperCase() === 'CA';
  return false;
}

export function fedExemptInterest(inst: Instrument): boolean {
  return inst.bondKind === 'municipal';
}
