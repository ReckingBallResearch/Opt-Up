import { useEffect, useState } from 'react';
import { useStore } from './store';
import { Dashboard } from './pages/Dashboard';
import { Transactions } from './pages/Transactions';
import { Positions } from './pages/Positions';
import { Charts } from './pages/Charts';
import { Options } from './pages/Options';
import { Performance } from './pages/Performance';
import { Forecast } from './pages/Forecast';
import { Optimize } from './pages/Optimize';
import { Taxes } from './pages/Taxes';
import { SettingsPage } from './pages/Settings';
import { ago } from './format';

// The first three are the main pillars; 'sub' pages sit under the pillar before them.
const PAGES = [
  ['dashboard', 'Dashboard', '◧'],
  ['positions', 'Positions', '▤'],
  ['transactions', 'Transactions', '≡'],
  ['charts', 'Charts', '⌇'],
  ['options', 'Options', '◇'],
  ['performance', 'Performance', '↗'],
  ['forecast', 'Forecast', '⋰'],
  ['optimize', 'Optimize', '⚖'],
  ['taxes', 'Taxes (Fed + CA)', '§'],
  ['settings', 'Settings', '⚙'],
] as const;
export type PageId = (typeof PAGES)[number][0];

export function navigate(page: PageId, params?: Record<string, string>) {
  const q = params ? `?${new URLSearchParams(params)}` : '';
  location.hash = `#/${page}${q}`;
}

export function useRoute(): [PageId, URLSearchParams] {
  const parse = (): [PageId, URLSearchParams] => {
    const h = location.hash.replace(/^#\/?/, '');
    const [p, q] = h.split('?');
    // the old Bonds & yields page now lives in Positions
    if (p === 'bonds') return ['positions', new URLSearchParams('tab=bonds')];
    const page = (PAGES.find((x) => x[0] === p)?.[0] ?? 'dashboard') as PageId;
    return [page, new URLSearchParams(q ?? '')];
  };
  const [r, setR] = useState(parse);
  useEffect(() => {
    const f = () => setR(parse());
    window.addEventListener('hashchange', f);
    return () => window.removeEventListener('hashchange', f);
  }, []);
  return r;
}

export function App() {
  const { state, error, lastQuoteAt, quoteErrors } = useStore();
  const [page, params] = useRoute();
  const nErr = Object.keys(quoteErrors).length;
  return (
    <div className="app">
      <nav className="nav">
        <div className="brand">
          <svg width="22" height="22" viewBox="0 0 32 32" aria-hidden><rect width="32" height="32" rx="7" fill="#232326" /><path d="M6 22 L13 14 L18 18 L26 8" stroke="#338ced" strokeWidth="3" fill="none" strokeLinecap="round" strokeLinejoin="round" /></svg>
          <div>Opt-Up<br /><small>stocks · options · bonds · tax</small></div>
        </div>
        {PAGES.map(([id, label, icon], i) => {
          const pillar = id === 'dashboard' || id === 'positions' || id === 'charts';
          const sub = id === 'transactions';
          return (
            <span key={id} style={{ display: 'contents' }}>
              {(i === 4 || i === 8) && <div className="sep" />}
              <button className={`${page === id ? 'active' : ''}${pillar ? ' pillar' : ''}${sub ? ' sub' : ''}`} onClick={() => navigate(id)}><span style={{ width: 16, textAlign: 'center' }}>{sub ? '↳' : icon}</span>{label}</button>
            </span>
          );
        })}
        <div className="foot">
          {lastQuoteAt ? <>Quotes updated {ago(lastQuoteAt)}</> : 'Loading quotes…'}
          {nErr > 0 && <div className="neg">{nErr} symbol{nErr > 1 ? 's' : ''} without a quote</div>}
          <div>Data stays on this computer.</div>
          <div>Charts by <a href="https://www.tradingview.com/lightweight-charts/" target="_blank" rel="noreferrer">TradingView Lightweight Charts™</a></div>
        </div>
      </nav>
      <main className="main">
        {error && <div className="alert error" style={{ marginBottom: 12 }}>Cannot reach the local server: {error}. Start it with <code>npm run dev</code>.</div>}
        {!state ? <div className="empty">Loading…</div> : (
          <>
            {page === 'dashboard' && <Dashboard />}
            {page === 'transactions' && <Transactions params={params} />}
            {page === 'positions' && <Positions params={params} />}
            {page === 'charts' && <Charts params={params} />}
            {page === 'options' && <Options params={params} />}
            {page === 'performance' && <Performance />}
            {page === 'forecast' && <Forecast />}
            {page === 'optimize' && <Optimize />}
            {page === 'taxes' && <Taxes params={params} />}
            {page === 'settings' && <SettingsPage />}
          </>
        )}
      </main>
    </div>
  );
}
