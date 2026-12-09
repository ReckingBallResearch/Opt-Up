// Chart layout, indicator settings and presets. Every field added after the first release is optional,
// so layouts saved by older versions still load unchanged.
import { SERIES } from '../format';
import type { MaType, Source } from '../../shared/analytics/indicators';

export type { MaType, Source };
export type IndicatorType =
  | 'SMA' | 'EMA' | 'WMA' | 'HMA' | 'BB' | 'VWAP' | 'DONCHIAN' | 'KELTNER' | 'RIBBON'
  | 'RSI' | 'MACD' | 'STOCH' | 'ATR' | 'VOLUME' | 'OBV' | 'HV' | 'CCI' | 'WILLR' | 'ROC';
export type LineStyleName = 'solid' | 'dotted' | 'dashed';
export type Smoothing = 'none' | MaType | 'BB';

export interface RibbonLine { period: number; color: string; hidden?: boolean }

export interface IndicatorCfg {
  id: string;
  type: IndicatorType;
  color: string;
  period?: number;
  period2?: number;
  period3?: number;
  mult?: number;
  /** Price input: close, open, high, low, hl2, hlc3, ohlc4. */
  source?: Source;
  /** Moving-average type for ribbons, band bases and signal lines. */
  maType?: MaType;
  width?: number;
  lineStyle?: LineStyleName;
  hidden?: boolean;
  /** Shift the plot forward (positive) or back (negative) by this many bars. */
  offset?: number;
  /** Second and third colors: signal / MA line, bands or histogram. */
  color2?: string;
  color3?: string;
  /** Ribbon lines. */
  lines?: RibbonLine[];
  /** Horizontal guide levels in an oscillator pane (e.g. 70/50/30). */
  levels?: number[];
  /** Smoothing line on an oscillator (RSI, CCI, ROC…). 'BB' adds Bollinger bands around it, as TradingView does. */
  smoothing?: Smoothing;
  smoothLen?: number;
  smoothMult?: number;
  /** Volume: draw inside the price pane instead of its own pane. */
  overlay?: boolean;
  /** Volume moving-average length (0 = off). */
  volMa?: number;
  paneHeight?: number;
  /** Show the latest value on the price scale. */
  showLast?: boolean;
  /** Your own name for it in the legend. */
  name?: string;
}

export interface Drawing {
  id: string;
  kind: 'hline' | 'trend';
  price?: number;
  p1?: { time: number; price: number };
  p2?: { time: number; price: number };
  color: string;
  /** Trend line extension; older drawings (undefined) extend right. */
  extend?: 'none' | 'right' | 'both';
  width?: number;
}

export interface ChartStyle {
  up: string;
  down: string;
  /** Candle bodies hollow when up. */
  hollow?: boolean;
  grid: boolean;
  priceLine: LineStyleName | 'none';
  bg?: string;
}

export interface ChartLayout {
  chartType: 'candles' | 'bars' | 'heikin' | 'line' | 'area';
  range: string;
  interval: string;
  log: boolean;
  indicators: IndicatorCfg[];
  drawings: Drawing[];
  compare: string[];
  showTrades: boolean;
  showBasis: boolean;
  style?: ChartStyle;
  legendCollapsed?: boolean;
}

export const DEFAULT_STYLE: ChartStyle = { up: '#00a888', down: '#eb6263', grid: true, priceLine: 'dotted' };

export const DEFAULT_LAYOUT: ChartLayout = {
  chartType: 'candles', range: '1y', interval: '1d', log: false, showTrades: true, showBasis: true, compare: [], drawings: [],
  indicators: [
    { id: 'i1', type: 'VOLUME', color: '#707074' },
    { id: 'i2', type: 'SMA', period: 50, color: SERIES[1] },
    { id: 'i3', type: 'SMA', period: 200, color: SERIES[6] },
  ],
};

export const OVERLAYS: IndicatorType[] = ['SMA', 'EMA', 'WMA', 'HMA', 'RIBBON', 'BB', 'KELTNER', 'DONCHIAN', 'VWAP'];
export const PANE_TYPES: IndicatorType[] = ['VOLUME', 'RSI', 'MACD', 'STOCH', 'ATR', 'OBV', 'HV', 'CCI', 'WILLR', 'ROC'];
/** Kept for older imports. */
export const PANES = PANE_TYPES;

export const isPane = (i: IndicatorCfg) => PANE_TYPES.includes(i.type) && !(i.type === 'VOLUME' && i.overlay);

export const RIBBON_COLORS = ['#f5d142', '#f0b429', '#f08c1a', '#e5533d'];

export const INDICATOR_DEFAULTS: Record<IndicatorType, Partial<IndicatorCfg>> = {
  SMA: { period: 20, source: 'close' }, EMA: { period: 21, source: 'close' }, WMA: { period: 20, source: 'close' }, HMA: { period: 21, source: 'close' },
  RIBBON: { maType: 'EMA', source: 'close', lines: [8, 20, 50, 200].map((p, i) => ({ period: p, color: RIBBON_COLORS[i] })) },
  BB: { period: 20, mult: 2, source: 'close', maType: 'SMA' }, KELTNER: { period: 20, mult: 2, period2: 10, source: 'close' }, VWAP: {}, DONCHIAN: { period: 20 },
  RSI: { period: 14, source: 'close', levels: [70, 30], smoothing: 'none', smoothLen: 14, smoothMult: 2 },
  MACD: { period: 12, period2: 26, period3: 9, source: 'close' }, STOCH: { period: 14, period2: 3, period3: 3, levels: [80, 20] },
  ATR: { period: 14 }, VOLUME: { overlay: true, volMa: 0 }, OBV: {}, HV: { period: 20 },
  CCI: { period: 20, levels: [100, -100], smoothing: 'none', smoothLen: 14 }, WILLR: { period: 14, levels: [-20, -80] }, ROC: { period: 10, source: 'close', levels: [0] },
};

export const INDICATOR_NAMES: Record<IndicatorType, string> = {
  SMA: 'Simple moving average', EMA: 'Exponential moving average', WMA: 'Weighted moving average', HMA: 'Hull moving average',
  RIBBON: 'Moving average ribbon', BB: 'Bollinger Bands', KELTNER: 'Keltner channel', VWAP: 'VWAP', DONCHIAN: 'Donchian channel',
  RSI: 'RSI', MACD: 'MACD', STOCH: 'Stochastic', ATR: 'Average true range', VOLUME: 'Volume', OBV: 'On-balance volume', HV: 'Historical volatility',
  CCI: 'Commodity channel index', WILLR: 'Williams %R', ROC: 'Rate of change',
};

/** TradingView-style legend title, e.g. "RSI 21 close" or "MA Ribbon EMA 8 EMA 20 EMA 50 EMA 200". */
export function indicatorTitle(c: IndicatorCfg): string {
  if (c.name) return c.name;
  const src = c.source && c.source !== 'close' ? ` ${c.source}` : '';
  switch (c.type) {
    case 'RIBBON': return `MA Ribbon ${(c.lines ?? []).map((l) => `${c.maType ?? 'EMA'} ${l.period}`).join(' ')}`;
    case 'VOLUME': return 'Vol';
    case 'VWAP': return 'VWAP';
    case 'OBV': return 'OBV';
    case 'BB': return `BB ${c.period} ${c.mult}${src}`;
    case 'KELTNER': return `KC ${c.period} ${c.mult} ${c.period2}`;
    case 'MACD': return `MACD ${c.period} ${c.period2} ${c.period3} ${c.source ?? 'close'}`;
    case 'STOCH': return `Stoch ${c.period} ${c.period2} ${c.period3 ?? 3}`;
    case 'RSI': case 'ROC': return `${c.type} ${c.period} ${c.source ?? 'close'}`;
    case 'WILLR': return `%R ${c.period}`;
    default: return `${c.type} ${c.period ?? ''}${src}`.trim();
  }
}

// ---------------------------------------------------------------- presets

export interface ChartPreset {
  id: string;
  name: string;
  /** indicators: a group of indicators. template: indicators + chart type, interval, style. default: one indicator's starting settings. */
  kind: 'indicators' | 'template' | 'default';
  builtIn?: boolean;
  indicators: Omit<IndicatorCfg, 'id'>[];
  layout?: Partial<Pick<ChartLayout, 'chartType' | 'range' | 'interval' | 'log' | 'showTrades' | 'showBasis' | 'style'>>;
  createdAt?: string;
}

const RSI_TV: Omit<IndicatorCfg, 'id'> = { type: 'RSI', period: 21, source: 'close', color: '#9887ef', color2: '#eb6263', color3: '#0aac23', levels: [70, 50, 30], smoothing: 'BB', smoothLen: 14, smoothMult: 2, paneHeight: 150 };
const RIBBON: Omit<IndicatorCfg, 'id'> = { type: 'RIBBON', color: RIBBON_COLORS[0], maType: 'EMA', source: 'close', lines: [8, 20, 50, 200].map((p, i) => ({ period: p, color: RIBBON_COLORS[i] })) };

export const BUILT_IN_PRESETS: ChartPreset[] = [
  {
    id: 'bi-tv-mobile', name: 'Ribbon + Vol + RSI 21 (screenshot setup)', kind: 'template', builtIn: true,
    indicators: [{ type: 'VOLUME', color: '#707074', overlay: true }, RIBBON, RSI_TV],
    layout: { chartType: 'candles', range: '3mo', interval: '1d', log: false, style: { ...DEFAULT_STYLE, grid: true, priceLine: 'dotted' } },
  },
  { id: 'bi-ribbon', name: 'MA Ribbon EMA 8/20/50/200', kind: 'indicators', builtIn: true, indicators: [RIBBON] },
  { id: 'bi-rsi21', name: 'RSI 21 with Bollinger smoothing', kind: 'indicators', builtIn: true, indicators: [RSI_TV] },
  { id: 'bi-trend', name: 'Trend: SMA 50 / 200', kind: 'indicators', builtIn: true, indicators: [{ type: 'SMA', period: 50, source: 'close', color: SERIES[1] }, { type: 'SMA', period: 200, source: 'close', color: SERIES[6] }] },
  { id: 'bi-momentum', name: 'Momentum: RSI 14 + MACD', kind: 'indicators', builtIn: true, indicators: [{ type: 'RSI', period: 14, source: 'close', color: SERIES[6], levels: [70, 30] }, { type: 'MACD', period: 12, period2: 26, period3: 9, source: 'close', color: SERIES[0] }] },
  { id: 'bi-vol', name: 'Volatility: BB 20 + ATR + HV', kind: 'indicators', builtIn: true, indicators: [{ type: 'BB', period: 20, mult: 2, source: 'close', color: SERIES[0] }, { type: 'ATR', period: 14, color: SERIES[3] }, { type: 'HV', period: 20, color: SERIES[4] }] },
];

let n = 0;
export const newIndId = () => `i${Date.now().toString(36)}${(n++).toString(36)}`;

/** Fresh copies with new ids, so two charts never share an indicator object. */
export function instantiate(list: Omit<IndicatorCfg, 'id'>[]): IndicatorCfg[] {
  return list.map((i) => ({ ...structuredClone(i), id: newIndId() }) as IndicatorCfg);
}

export function stripIds(list: IndicatorCfg[]): Omit<IndicatorCfg, 'id'>[] {
  return list.map(({ id: _id, ...rest }) => structuredClone(rest));
}
