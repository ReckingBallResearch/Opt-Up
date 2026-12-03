// Measures how fast and how fresh each quote source is from this machine.
// Usage: npm run quote-bench -- [SYMBOLS...]   (reads MASSIVE_API_KEY / FINNHUB_API_KEY from the environment)
import * as P from '../server/market/providers';

const symbols = process.argv.slice(2).length ? process.argv.slice(2) : ['AAPL', 'MSFT', 'SPY', 'TSLA', 'QQQ', '^SPX'];
const massive = process.env.MASSIVE_API_KEY;
const finnhub = process.env.FINNHUB_API_KEY;
const ROUNDS = 3;

type Src = { name: string; fn: (s: string) => Promise<{ price: number; time?: number; freshness: string; bid?: number; ask?: number }> };
const sources: Src[] = [
  { name: 'yahoo', fn: (s) => P.yahooQuote(s) },
  { name: 'nasdaq', fn: (s) => P.nasdaqQuote(s) },
];
if (finnhub) sources.push({ name: 'finnhub', fn: (s) => P.finnhubQuote(finnhub, s) });
if (massive) sources.push({ name: 'massive-eod', fn: (s) => P.massivePrevClose(massive, s) });

const median = (a: number[]) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const now = new Date();
console.log(`Quote benchmark ${now.toISOString()}  (${ROUNDS} rounds per source/symbol)\n`);
console.log('symbol'.padEnd(8), 'source'.padEnd(12), 'median ms'.padStart(9), 'price'.padStart(11), 'data age'.padStart(10), ' freshness', ' bid/ask');
for (const s of symbols) {
  const prices: Record<string, number> = {};
  for (const src of sources) {
    if (src.name === 'nasdaq' && s.startsWith('^')) continue;
    const lat: number[] = [];
    let last: Awaited<ReturnType<Src['fn']>> | null = null;
    let err = '';
    for (let i = 0; i < (src.name === 'massive-eod' ? 1 : ROUNDS); i++) {
      const t0 = performance.now();
      try { last = await src.fn(s); lat.push(performance.now() - t0); } catch (e) { err = (e as Error).message.slice(0, 60); }
    }
    if (!last) { console.log(s.padEnd(8), src.name.padEnd(12), 'ERR'.padStart(9), '', err); continue; }
    prices[src.name] = last.price;
    const age = last.time ? (Date.now() - last.time) / 1000 : NaN;
    const ageStr = isNaN(age) ? 'n/a' : age < 120 ? `${age.toFixed(0)}s` : age < 7200 ? `${(age / 60).toFixed(0)}m` : `${(age / 3600).toFixed(1)}h`;
    console.log(s.padEnd(8), src.name.padEnd(12), median(lat).toFixed(0).padStart(9), last.price.toFixed(2).padStart(11), ageStr.padStart(10), ' ' + last.freshness, last.bid ? ` ${last.bid}/${last.ask}` : '');
  }
  const live = Object.entries(prices).filter(([k]) => !k.includes('eod')).map(([, v]) => v);
  if (live.length > 1) console.log(''.padEnd(8), `spread between live sources: ${(((Math.max(...live) - Math.min(...live)) / Math.min(...live)) * 10000).toFixed(1)} bp`);
}
const t0 = performance.now();
try {
  const c = await P.nasdaqChain('AAPL');
  console.log(`\nnasdaq option chain AAPL (near-the-money, all expirations): ${c.rows.length} contracts, ${c.expirations.length} expirations in ${(performance.now() - t0).toFixed(0)} ms`);
} catch (e) { console.log('\nnasdaq chain error:', (e as Error).message); }
