// `npm run demo`: builds the app, seeds a SAMPLE portfolio into ./data-demo (your real ./data is untouched)
// and serves it at http://127.0.0.1:5174. All trades below are fictional examples.
import fs from 'node:fs';
import path from 'node:path';
import { formatOcc } from '../shared/instruments';
import type { Txn, Instrument } from '../shared/types';
import { defaultProfile } from '../shared/tax/compute';

const dir = path.resolve(process.cwd(), 'data-demo');
const file = path.join(dir, 'opt-up.json');
const reset = process.argv.includes('--reset');
const seedOnly = process.argv.includes('--seed-only');

let n = 0;
const t = (date: string, action: Txn['action'], symbol: string, quantity: number, price: number, extra: Partial<Txn> = {}): Txn =>
  ({ id: `demo${++n}`, accountId: 'main', date, action, symbol, quantity, price, fees: 0, source: 'demo', ...extra });
const occ = (root: string, exp: string, right: 'C' | 'P', strike: number) => formatOcc({ root, expiration: exp, right, strike });

const AAPL_CC = occ('AAPL', '2025-02-21', 'C', 260);
const NVDA_CC = occ('NVDA', '2025-07-18', 'C', 150);
const SPX_P = occ('SPX', '2025-12-19', 'P', 6400);
const XSP_C = occ('XSP', '2026-01-16', 'C', 690);
const BILL = 'TBILL-20250805';
const NOTE = 'UST-4.25-2035';

const instruments: Record<string, Instrument> = {
  [BILL]: { symbol: BILL, assetClass: 'bond', bondKind: 'treasury', couponRate: 0, couponFreq: 0, maturity: '2025-08-05', name: 'US Treasury bill 08/05/2025' },
  [NOTE]: { symbol: NOTE, assetClass: 'bond', bondKind: 'treasury', couponRate: 4.25, couponFreq: 2, maturity: '2035-05-15', name: 'US Treasury note 4.25% 05/15/2035', manualPrice: 99.1, manualPriceDate: '2026-11-28' },
};

const txns: Txn[] = [
  t('2024-03-01', 'DEPOSIT', 'CASH', 0, 0, { amount: 150000 }),
  t('2024-03-04', 'BUY', 'AAPL', 100, 175.1, { fees: 0 }),
  t('2024-03-04', 'BUY', 'MSFT', 50, 414.9),
  t('2024-03-04', 'BUY', 'VOO', 60, 471.3),
  t('2024-07-01', 'BUY', 'NVDA', 100, 124.3),
  t('2025-01-10', 'STO', AAPL_CC, 1, 3.1, { fees: 0.65, note: 'covered call' }),
  t('2025-02-21', 'EXPIRE', AAPL_CC, 1, 0),
  t('2025-02-03', 'BUY', BILL, 10000, 97.95),
  t('2025-08-05', 'MATURE', BILL, 10000, 100),
  t('2025-03-03', 'BUY', 'TSLA', 20, 284.7),
  t('2025-04-07', 'SELL', 'TSLA', 20, 233.3, { note: 'loss sale' }),
  t('2025-04-10', 'BUY', 'TSLA', 5, 252.4, { accountId: 'roth', note: 'Roth buy inside 30 days → permanent wash sale' }),
  t('2025-04-21', 'BUY', 'TSLA', 10, 237.0, { note: 'rebuy inside 30 days → wash sale' }),
  t('2025-03-13', 'DIVIDEND', 'AAPL', 0, 0, { amount: 25, qualified: true }),
  t('2025-06-12', 'DIVIDEND', 'MSFT', 0, 0, { amount: 41.5, qualified: true }),
  t('2025-06-02', 'STO', NVDA_CC, 1, 3.5, { fees: 0.65, note: 'covered call' }),
  t('2025-07-18', 'ASSIGN', NVDA_CC, 1, 0, { note: 'called away at $150' }),
  t('2025-06-10', 'BUY', NOTE, 20000, 98.6, { accruedInterest: 60.05 }),
  t('2025-11-17', 'INTEREST', NOTE, 0, 0, { amount: 425 }),
  t('2026-05-15', 'INTEREST', NOTE, 0, 0, { amount: 425 }),
  t('2025-09-15', 'BTO', SPX_P, 1, 45.2, { fees: 1.1, note: 'hedge' }),
  t('2025-11-20', 'STC', SPX_P, 1, 30.4, { fees: 1.1 }),
  t('2025-12-01', 'BTO', XSP_C, 2, 6.5, { fees: 1.3 }),
  t('2026-01-09', 'STC', XSP_C, 2, 9.1, { fees: 1.3 }),
  t('2025-12-15', 'DIVIDEND', 'VOO', 0, 0, { amount: 99.6, qualified: true }),
  t('2026-03-02', 'SELL', 'MSFT', 20, 398.2),
  t('2026-03-12', 'DIVIDEND', 'AAPL', 0, 0, { amount: 26, qualified: true }),
  t('2026-04-15', 'BUY', 'QQQ', 30, 470.5),
  t('2026-06-11', 'DIVIDEND', 'MSFT', 0, 0, { amount: 27.3, qualified: true }),
  t('2026-02-02', 'BUY', 'SCHD', 200, 27.4, { accountId: 'roth' }),
];

const p25 = { ...defaultProfile(2025, 'single'), wages: 145000, medicareWages: 152000, caWages: 149150, fedWithholding: 23800, caWithholding: 9900 };
const p26 = { ...defaultProfile(2026, 'single'), wages: 152000, medicareWages: 159500, caWages: 156400, fedWithholding: 25100, caWithholding: 10400, fedEstimatedPayments: 1000 };

const db = {
  version: 1,
  accounts: [
    { id: 'main', name: 'Brokerage (demo)', broker: 'Demo Broker', type: 'taxable', basisReported: true },
    { id: 'roth', name: 'Roth IRA (demo)', broker: 'Demo Broker', type: 'roth', basisReported: true },
  ],
  txns,
  instruments,
  settings: {
    lotMethod: 'FIFO', washSaleMode: 'irs', washSaleOptionsAsReplacement: true, washSale1256: false,
    marks: { 2025: { [XSP_C]: 8.2 } }, defaultFilingStatus: 'single', providerKeys: {}, benchmark: 'SPY', riskFreeRate: 0.04,
  },
  taxProfiles: { 2025: p25, 2026: p26 },
  layouts: {},
  watchlists: { Default: ['SPY', 'QQQ', 'AAPL', 'MSFT', 'NVDA', 'TLT'] },
  importPresets: {},
};

if (reset || !fs.existsSync(file)) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(db, null, 2));
  console.log(`Seeded demo portfolio into ${file}`);
} else {
  console.log(`Using existing ${file} (run with --reset to re-seed)`);
}

if (!seedOnly) {
  process.env.OPTUP_DATA_DIR = dir;
  process.env.NODE_ENV = 'production';
  await import('../server/index');
}
