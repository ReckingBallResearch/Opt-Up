import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, isQuote, type AppState, type Quote } from './api';
import { runLedger } from '../shared/ledger';
import type { LedgerResult } from '../shared/types';
import { today } from '../shared/dates';
import { resolveInstrument } from '../shared/instruments';

export type PriceMap = Record<string, { price: number; prevClose?: number } | undefined>;

interface Ctx {
  state: AppState | null;
  error: string | null;
  reload: () => Promise<void>;
  /** Update loaded state locally after a successful save, without refetching everything. */
  patch: (fn: (s: AppState) => AppState) => void;
  ledger: LedgerResult | null;
  asOf: string;
  quotes: Record<string, Quote>;
  quoteErrors: Record<string, string>;
  prices: PriceMap;
  refreshQuotes: () => void;
  lastQuoteAt: number | null;
  watch: (symbols: string[]) => void;
}

const C = createContext<Ctx | null>(null);

export function StoreProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AppState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [quotes, setQuotes] = useState<Record<string, Quote>>({});
  const [quoteErrors, setQuoteErrors] = useState<Record<string, string>>({});
  const [lastQuoteAt, setLastQuoteAt] = useState<number | null>(null);
  const [extra, setExtra] = useState<string[]>([]);
  const asOf = today();

  const reload = useCallback(async () => {
    try {
      setState(await api.state());
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);
  useEffect(() => { reload(); }, [reload]);
  const patch = useCallback((fn: (s: AppState) => AppState) => setState((s) => (s ? fn(s) : s)), []);

  const ledger = useMemo(() => {
    if (!state) return null;
    return runLedger({ txns: state.txns, accounts: state.accounts, instruments: state.instruments, settings: state.settings, asOf });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state?.txns, state?.accounts, state?.instruments, state?.settings, asOf]);

  const symbols = useMemo(() => {
    const s = new Set<string>();
    if (ledger) for (const l of ledger.openLots) {
      const i = resolveInstrument(l.symbol, state?.instruments);
      if (i.assetClass !== 'bond' || i.manualPrice === undefined) s.add(l.symbol);
    }
    if (state?.settings.benchmark) s.add(state.settings.benchmark);
    extra.forEach((x) => s.add(x));
    return [...s].filter((x) => resolveInstrument(x, state?.instruments).assetClass !== 'bond' || !state?.instruments[x]?.manualPrice).sort();
  }, [ledger, state, extra]);
  const symKey = symbols.join(',');

  const inflight = useRef(false);
  const again = useRef(false);
  const refreshQuotes = useCallback(async () => {
    if (!symKey) return;
    if (inflight.current) { again.current = true; return; }
    inflight.current = true;
    try {
      const r = await api.quotes(symKey.split(','));
      const ok: Record<string, Quote> = {};
      const bad: Record<string, string> = {};
      for (const [k, v] of Object.entries(r)) {
        if (isQuote(v)) ok[k] = v;
        else bad[k] = v.error;
      }
      setQuotes((q) => ({ ...q, ...ok }));
      setQuoteErrors(bad);
      setLastQuoteAt(Date.now());
    } catch (e) {
      setQuoteErrors({ _: (e as Error).message });
    } finally {
      inflight.current = false;
      if (again.current) { again.current = false; setTimeout(() => refreshRef.current(), 0); }
    }
  }, [symKey]);
  const refreshRef = useRef(refreshQuotes);
  refreshRef.current = refreshQuotes;

  useEffect(() => {
    refreshQuotes();
    const sec = state?.settings.quoteRefreshSec ?? 30;
    const id = setInterval(() => { if (document.visibilityState === 'visible') refreshQuotes(); }, Math.max(10, sec) * 1000);
    return () => clearInterval(id);
  }, [refreshQuotes, state?.settings.quoteRefreshSec]);

  const prices = useMemo(() => {
    const p: PriceMap = {};
    for (const [k, q] of Object.entries(quotes)) p[k] = { price: q.price, prevClose: q.prevClose };
    if (state) for (const [k, i] of Object.entries(state.instruments)) if (i.manualPrice !== undefined) p[k] = { price: i.manualPrice };
    return p;
  }, [quotes, state]);

  const watch = useCallback((s: string[]) => {
    setExtra((cur) => {
      const n = [...new Set([...cur, ...s])];
      return n.length === cur.length ? cur : n;
    });
  }, []);

  return (
    <C.Provider value={{ state, error, reload, patch, ledger, asOf, quotes, quoteErrors, prices, refreshQuotes, lastQuoteAt, watch }}>
      {children}
    </C.Provider>
  );
}

export function useStore(): Ctx {
  const c = useContext(C);
  if (!c) throw new Error('StoreProvider missing');
  return c;
}

export function useAsync<T>(fn: () => Promise<T>, deps: unknown[]): { data: T | null; error: string | null; loading: boolean; reload: () => void } {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [n, setN] = useState(0);
  useEffect(() => {
    let alive = true;
    setLoading(true);
    fn().then((d) => { if (alive) { setData(d); setError(null); } }, (e) => { if (alive) setError((e as Error).message); }).finally(() => alive && setLoading(false));
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, n]);
  return { data, error, loading, reload: () => setN((x) => x + 1) };
}
