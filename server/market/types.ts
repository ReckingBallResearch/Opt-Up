export interface Quote {
  symbol: string;
  price: number;
  prevClose?: number;
  change?: number;
  changePct?: number;
  bid?: number;
  ask?: number;
  volume?: number;
  open?: number;
  /** Latest session's high and low. */
  dayHigh?: number;
  dayLow?: number;
  /** 52-week high and low. */
  high52?: number;
  low52?: number;
  /** Epoch ms of the last trade/quote reported by the source. */
  time?: number;
  /** Seconds between `time` and when we received it. */
  ageSec?: number;
  name?: string;
  currency?: string;
  exchange?: string;
  source: string;
  /** realtime | delayed-15m | eod | unknown */
  freshness: 'realtime' | 'delayed' | 'eod' | 'unknown';
}

export interface Candle { time: number; open: number; high: number; low: number; close: number; volume: number }

export interface History {
  symbol: string;
  interval: string;
  candles: Candle[];
  source: string;
  name?: string;
}

export interface ChainRow {
  symbol: string; // compact OCC
  expiration: string;
  strike: number;
  right: 'C' | 'P';
  bid?: number;
  ask?: number;
  last?: number;
  volume?: number;
  openInterest?: number;
  iv?: number;
  delta?: number;
  gamma?: number;
  theta?: number;
  vega?: number;
}

export interface Chain {
  underlying: string;
  underlyingPrice?: number;
  expirations: string[];
  rows: ChainRow[];
  source: string;
  asOf: number;
  note?: string;
}
