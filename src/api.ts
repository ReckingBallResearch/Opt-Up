import type { Account, Instrument, Settings, Txn } from '../shared/types';
import type { TaxProfile } from '../shared/tax/compute';

export interface Quote {
  symbol: string; price: number; prevClose?: number; change?: number; changePct?: number; bid?: number; ask?: number;
  volume?: number; open?: number; dayHigh?: number; dayLow?: number; high52?: number; low52?: number; time?: number; ageSec?: number; name?: string; source: string; freshness: string;
}
export interface Candle { time: number; open: number; high: number; low: number; close: number; volume: number }
export interface UserHistoryInfo { symbol: string; prefer: 'mine' | 'provider'; updatedAt: string; note?: string; intervals: { interval: string; count: number; from?: number; to?: number }[] }
export interface History { symbol: string; interval: string; candles: Candle[]; source: string; name?: string }
export interface ChainRow { symbol: string; expiration: string; strike: number; right: 'C' | 'P'; bid?: number; ask?: number; last?: number; volume?: number; openInterest?: number; iv?: number; delta?: number; gamma?: number; theta?: number; vega?: number }
export interface Chain { underlying: string; underlyingPrice?: number; expirations: string[]; rows: ChainRow[]; source: string; asOf: number; note?: string }

export type AppSettings = Settings & { hasKey?: { massive: boolean; finnhub: boolean; tiingo: boolean }; massiveRatePerMin?: number; quoteRefreshSec?: number };

export interface AppState {
  accounts: Account[];
  txns: Txn[];
  instruments: Record<string, Instrument>;
  settings: AppSettings;
  taxProfiles: Record<string, TaxProfile>;
  layouts: Record<string, unknown>;
  watchlists: Record<string, string[]>;
  importPresets: Record<string, unknown>;
  presets: Record<string, unknown>;
  groups: Record<string, unknown>;
}

async function req<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, { method, headers: body !== undefined ? { 'Content-Type': 'application/json' } : {}, body: body !== undefined ? JSON.stringify(body) : undefined });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((j as { error?: string }).error ?? `HTTP ${res.status}`);
  return j as T;
}

export const api = {
  state: () => req<AppState>('GET', '/api/state'),
  addTxns: (t: Partial<Txn> | Partial<Txn>[]) => req<{ added: number; txns: Txn[] }>('POST', '/api/txns', t),
  updateTxn: (t: Txn) => req<Txn>('PUT', `/api/txns/${encodeURIComponent(t.id)}`, t),
  deleteTxns: (ids: string[]) => req<{ deleted: number }>('POST', '/api/txns/delete', { ids }),
  saveAccounts: (a: Account[]) => req<Account[]>('PUT', '/api/accounts', a),
  saveInstrument: (i: Instrument) => req<Instrument>('PUT', `/api/instruments/${encodeURIComponent(i.symbol)}`, i),
  deleteInstrument: (s: string) => req('DELETE', `/api/instruments/${encodeURIComponent(s)}`),
  saveSettings: (s: Omit<Partial<AppSettings>, 'providerKeys'> & { providerKeys?: Record<string, string | null> }) => req<AppSettings>('PUT', '/api/settings', s),
  put: (coll: 'taxProfiles' | 'layouts' | 'watchlists' | 'importPresets' | 'presets' | 'groups', key: string, v: unknown) => req('PUT', `/api/${coll}/${encodeURIComponent(key)}`, v),
  del: (coll: 'taxProfiles' | 'layouts' | 'watchlists' | 'importPresets' | 'presets' | 'groups', key: string) => req('DELETE', `/api/${coll}/${encodeURIComponent(key)}`),
  importAll: (data: unknown) => req<{ ok: boolean; txns: number }>('POST', '/api/import', data),
  backups: () => req<{ name: string; size: number }[]>('GET', '/api/backups'),
  backupNow: () => req<{ name: string }>('POST', '/api/backups'),
  restore: (name: string) => req('POST', `/api/backups/restore/${encodeURIComponent(name)}`),
  quotes: (symbols: string[]) => req<Record<string, Quote | { error: string }>>('GET', `/api/quotes?symbols=${encodeURIComponent(symbols.join(','))}`),
  history: (symbol: string, range: string, interval: string) => req<History>('GET', `/api/history?symbol=${encodeURIComponent(symbol)}&range=${range}&interval=${interval}`),
  chain: (symbol: string, expiration?: string) => req<Chain>('GET', `/api/chain?symbol=${encodeURIComponent(symbol)}${expiration ? `&expiration=${expiration}` : ''}`),
  search: (q: string) => req<{ symbol: string; name: string; type: string; exchange: string; sector?: string; industry?: string }[]>('GET', `/api/search?q=${encodeURIComponent(q)}`),
  yields: () => req<{ label: string; years: number; yield: number; change?: number }[]>('GET', '/api/yields'),
  closeOn: (symbol: string, date: string) => req<{ date: string; close: number; source: string } | null>('GET', `/api/close-on?symbol=${encodeURIComponent(symbol)}&date=${date}`),
  corporateActions: (symbol: string) => req<{ dividends: { ex_dividend_date: string; pay_date: string; cash_amount: number }[]; splits: { execution_date: string; split_from: number; split_to: number }[] }>('GET', `/api/corporate-actions?symbol=${encodeURIComponent(symbol)}`),
  userHistory: () => req<UserHistoryInfo[]>('GET', '/api/userhistory'),
  putUserHistory: (symbol: string, body: { interval?: string; candles?: Candle[]; mode?: 'merge' | 'replace'; prefer?: 'mine' | 'provider'; note?: string }) => req<{ ok: boolean; symbol: string; intervals: Record<string, number> }>('PUT', `/api/userhistory/${encodeURIComponent(symbol)}`, body),
  deleteUserHistory: (symbol: string, interval?: string) => req('DELETE', `/api/userhistory/${encodeURIComponent(symbol)}${interval ? `?interval=${interval}` : ''}`),
  marketStatus: () => req<Record<string, unknown>>('GET', '/api/market/status'),
  probe: (symbol: string) => req<{ provider: string; ok: boolean; ms: number; price?: number; ageSec?: number | null; freshness?: string; error?: string }[]>('GET', `/api/market/probe?symbol=${encodeURIComponent(symbol)}`),
};

export function isQuote(q: Quote | { error: string } | undefined): q is Quote {
  return !!q && 'price' in q;
}

export function download(filename: string, content: string, type = 'text/csv') {
  const blob = new Blob([content], { type });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
