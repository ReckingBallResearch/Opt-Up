// Core domain types shared by the server, the UI and the tests.

export type ISODate = string; // 'YYYY-MM-DD' (trade date, US/Eastern market calendar)

export type AssetClass = 'stock' | 'etf' | 'fund' | 'bond' | 'option';
export type BondKind = 'treasury' | 'municipal' | 'corporate' | 'agency' | 'cd';
export type AccountType = 'taxable' | 'ira' | 'roth' | '401k' | 'hsa';
export type LotMethod = 'FIFO' | 'LIFO' | 'HIFO' | 'LOFO' | 'SPECIFIC';
export type FilingStatus = 'single' | 'mfj' | 'mfs' | 'hoh';

export interface Account {
  id: string;
  name: string;
  broker?: string;
  type: AccountType;
  /** Does the broker's 1099-B report cost basis to the IRS? (Form 8949 Box A/D vs B/E) */
  basisReported: boolean;
  lotMethod?: LotMethod; // overrides settings.lotMethod
}

export type Action =
  // generic trades (position-aware: BUY closes shorts first, SELL closes longs first)
  | 'BUY' | 'SELL'
  // explicit stock short sales
  | 'SHORT' | 'COVER'
  // explicit option trades
  | 'BTO' | 'STC' | 'STO' | 'BTC'
  // option lifecycle
  | 'EXPIRE' | 'EXERCISE' | 'ASSIGN'
  // bonds
  | 'MATURE'
  // cash & corporate actions
  | 'DIVIDEND' | 'INTEREST' | 'FEE' | 'DEPOSIT' | 'WITHDRAW' | 'SPLIT' | 'TRANSFER_IN' | 'ROC';

export const TRADE_ACTIONS: Action[] = ['BUY', 'SELL', 'SHORT', 'COVER', 'BTO', 'STC', 'STO', 'BTC'];
export const OPTION_EVENT_ACTIONS: Action[] = ['EXPIRE', 'EXERCISE', 'ASSIGN'];
export const CASH_ACTIONS: Action[] = ['DIVIDEND', 'INTEREST', 'FEE', 'DEPOSIT', 'WITHDRAW', 'ROC'];

export interface Txn {
  id: string;
  accountId: string;
  date: ISODate;
  /** Optional ordering within a day (lower first). Falls back to entry order. */
  seq?: number;
  action: Action;
  /** Ticker, compact OCC option symbol (e.g. AAPL250117C00150000), or bond id/CUSIP. */
  symbol: string;
  /** Shares, option contracts, or bond face amount in dollars. Always positive. */
  quantity: number;
  /** Per share; option premium per share; bond price as % of par. */
  price: number;
  /** Total commissions + regulatory fees for this transaction (positive). */
  fees: number;
  /** Cash amount for DIVIDEND/INTEREST/FEE/DEPOSIT/WITHDRAW/ROC (positive). */
  amount?: number;
  /** DIVIDEND: qualified dividend (1099-DIV box 1b). */
  qualified?: boolean;
  /** DIVIDEND/INTEREST: exempt-interest dividend or other federally tax-exempt income. */
  fedExempt?: boolean;
  /** DIVIDEND/INTEREST: exempt from California tax (e.g. US Treasury interest). */
  caExempt?: boolean;
  /** Bond purchase/sale: accrued interest paid (BUY) or received (SELL). */
  accruedInterest?: number;
  /** Specific-identification lot selection. */
  lots?: { lotId: string; quantity: number }[];
  /** SPLIT: new shares per old share (2 = 2-for-1, 0.1 = 1-for-10). */
  splitRatio?: number;
  /** TRANSFER_IN: original acquisition date and total cost basis. */
  acquiredDate?: ISODate;
  costBasis?: number;
  /** Cash-settled EXERCISE/ASSIGN: settlement price of the underlying index. */
  settlementPrice?: number;
  note?: string;
  source?: string;
}

export interface Instrument {
  symbol: string;
  assetClass: AssetClass;
  name?: string;
  sector?: string;
  // options
  underlying?: string;
  right?: 'C' | 'P';
  strike?: number;
  expiration?: ISODate;
  multiplier?: number;
  /** Section 1256 contract (broad-based index / nonequity option, futures). */
  is1256?: boolean;
  cashSettled?: boolean;
  // bonds
  bondKind?: BondKind;
  couponRate?: number; // annual, percent (e.g. 4.25)
  couponFreq?: number; // payments per year
  maturity?: ISODate;
  issueDate?: ISODate;
  /** Municipal bond issuer state (CA munis are CA-exempt; out-of-state munis are CA-taxable). */
  issuerState?: string;
  /** Override: interest exempt from California tax. */
  caExempt?: boolean;
  /** Manually entered price (bonds/CDs or anything without a quote feed), same units as Txn.price. */
  manualPrice?: number;
  manualPriceDate?: ISODate;
  /** Target portfolio weight (0-1) used by the rebalancer. */
  targetWeight?: number;
}

export interface Settings {
  lotMethod: LotMethod;
  /** 'irs': across all accounts incl. IRAs + options to buy as replacement; 'broker': same account, identical symbol only. */
  washSaleMode: 'irs' | 'broker' | 'off';
  /** Treat purchased calls on the same underlying as replacement shares for a stock loss (IRS mode only). */
  washSaleOptionsAsReplacement: boolean;
  /** Apply wash-sale rules to Section 1256 contracts (default off; see README). */
  washSale1256: boolean;
  /** Year-end fair-market-value marks for open 1256 contracts: marks[year][symbol] = price per share. */
  marks: Record<string, Record<string, number>>;
  defaultFilingStatus: FilingStatus;
  providerKeys: { finnhub?: string; tiingo?: string };
  benchmark: string;
  riskFreeRate: number; // decimal, used in Sharpe/Black-Scholes
}

export const DEFAULT_SETTINGS: Settings = {
  lotMethod: 'FIFO',
  washSaleMode: 'irs',
  washSaleOptionsAsReplacement: true,
  washSale1256: false,
  marks: {},
  defaultFilingStatus: 'single',
  providerKeys: {},
  benchmark: 'SPY',
  riskFreeRate: 0.04,
};

export interface Lot {
  id: string;
  accountId: string;
  symbol: string;
  side: 'long' | 'short';
  openTxnId: string;
  /** Actual acquisition (or short-sale) date. */
  openDate: ISODate;
  /** Holding-period start (openDate adjusted for wash-sale tacking). */
  hpStart: ISODate;
  qty: number;
  /** Long: total cost basis (incl. fees & adjustments). Short: total net proceeds received. */
  basis: number;
  /** Total wash-sale adjustment included in basis (long) or subtracted from proceeds (short). */
  washAdj: number;
  /** Part of washAdj a broker would not have applied (cross-account or option replacement). */
  washAdjOffBroker: number;
  /** Lot has already absorbed a wash-sale loss (can't be a replacement again). */
  isReplacement: boolean;
  /** Share-equivalents of this lot already used as wash-sale replacement (cross-instrument). */
  washCapacityUsed: number;
  is1256: boolean;
  notes: string[];
}

export type CloseType = 'sale' | 'cover' | 'expire' | 'exercise' | 'assign' | 'cash-settle' | 'mature' | 'mtm';
export type Term = 'ST' | 'LT' | '1256';

/** One closed tax lot = one Form 8949 / 6781 row. */
export interface Realized {
  id: string;
  accountId: string;
  accountType: AccountType;
  symbol: string;
  underlying: string;
  assetClass: AssetClass;
  description: string;
  side: 'long' | 'short';
  qty: number;
  openDate: ISODate;
  /** Form 8949 column (b). */
  dateAcquired: ISODate;
  /** Form 8949 column (c). */
  dateSold: ISODate;
  proceeds: number;
  costBasis: number;
  /** Disallowed wash-sale loss (Form 8949 column (g), code W). Positive. */
  washDisallowed: number;
  /** Wash-sale disallowance that brokers would not report (cross-account / options replacement). */
  washNotOnBroker1099: number;
  /** Basis (or short proceeds) adjustment from wash sales a broker would not report (Form 8949 code B). */
  basisAdjOffBroker: number;
  /** Loss permanently disallowed because the replacement was bought in an IRA. */
  washPermanent: boolean;
  /** Reportable gain/loss = proceeds - costBasis + washDisallowed. */
  gain: number;
  /** Ordinary-income portion (e.g. T-bill accrued discount, market discount). Not included in gain. */
  ordinaryIncome: number;
  term: Term;
  closeType: CloseType;
  is1256: boolean;
  basisReported: boolean;
  taxable: boolean;
  txnId: string;
  lotId: string;
  notes: string[];
}

export interface IncomeEvent {
  id: string;
  accountId: string;
  date: ISODate;
  symbol: string;
  kind: 'dividend' | 'interest' | 'accrued-interest-paid' | 'oid' | 'roc' | 'fee';
  amount: number; // signed: negative reduces income (accrued interest paid)
  qualified: boolean;
  fedExempt: boolean;
  caExempt: boolean;
  taxable: boolean; // false inside IRAs
}

export interface Warning {
  txnId?: string;
  date?: ISODate;
  symbol?: string;
  level: 'info' | 'warn' | 'error';
  message: string;
}

export interface WashEvent {
  lossRealizedId: string;
  symbol: string;
  date: ISODate;
  replacementSymbol: string;
  replacementDate: ISODate;
  replacementAccountId: string;
  sharesMatched: number;
  disallowed: number;
  permanent: boolean;
  brokerReportable: boolean;
}

export interface DerivedTrade {
  fromTxnId: string;
  date: ISODate;
  accountId: string;
  symbol: string;
  side: 'buy' | 'sell';
  quantity: number;
  price: number;
  description: string;
}

export interface LedgerResult {
  openLots: Lot[];
  realized: Realized[];
  income: IncomeEvent[];
  warnings: Warning[];
  washEvents: WashEvent[];
  derived: DerivedTrade[];
  /** Cash balance per account (deposits - withdrawals - buys + sells + income - fees). */
  cash: Record<string, number>;
}
