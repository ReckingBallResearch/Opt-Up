// Turns indicator settings into plottable series. Pure: no chart library calls, so the legend can read the same values.
import * as I from '../../shared/analytics/indicators';
import type { Bar } from '../../shared/analytics/indicators';
import { type IndicatorCfg, type LineStyleName, indicatorTitle, isPane } from './chartConfig';
import { SERIES } from '../format';

export interface Plot {
  label: string;
  values: number[];
  color: string;
  width: number;
  style: LineStyleName;
  kind: 'line' | 'hist';
  /** Per-bar colors for histograms. */
  colors?: string[];
  /** Price scale: 'vol' puts volume under the candles in the price pane. */
  scale?: 'vol';
  hidden?: boolean;
}

export interface Computed {
  cfg: IndicatorCfg;
  title: string;
  pane: boolean;
  plots: Plot[];
  levels: { value: number; color: string }[];
}

export function computeIndicator(cfg: IndicatorCfg, bars: Bar[], intraday: boolean, style: { up: string; down: string }): Computed {
  const w = cfg.width ?? 1;
  const ls = cfg.lineStyle ?? 'solid';
  const src = I.sourceOf(bars, cfg.source ?? 'close');
  const vol = bars.map((b) => b.volume);
  const off = cfg.offset ?? 0;
  const line = (label: string, values: number[], color: string, opts: Partial<Plot> = {}): Plot => ({ label, values: I.shift(values, off), color, width: w, style: ls, kind: 'line', ...opts });
  const plots: Plot[] = [];
  let levels: number[] = cfg.levels ?? [];
  const p = cfg.period ?? 14;
  const c2 = cfg.color2 ?? SERIES[1];
  const c3 = cfg.color3 ?? SERIES[5];

  /** Optional MA (and Bollinger bands) on an oscillator line, as TradingView's "Smoothing" input. */
  const smooth = (v: number[]) => {
    const s = cfg.smoothing ?? 'none';
    if (s === 'none') return;
    const n = cfg.smoothLen ?? 14;
    const ma = I.maOf(s === 'BB' ? 'SMA' : s, v, n, vol);
    plots.push(line(s === 'BB' ? 'MA' : `${s} ${n}`, ma, c2));
    if (s === 'BB') {
      const sd = I.stdevOf(v, n);
      const k = cfg.smoothMult ?? 2;
      plots.push(line('Upper', ma.map((m, i) => m + k * sd[i]), c3, { width: 1 }));
      plots.push(line('Lower', ma.map((m, i) => m - k * sd[i]), c3, { width: 1 }));
    }
  };

  switch (cfg.type) {
    case 'SMA': case 'EMA': case 'WMA': case 'HMA':
      plots.push(line(cfg.type, I.maOf(cfg.type, src, p, vol), cfg.color));
      break;
    case 'RIBBON':
      for (const l of cfg.lines ?? []) plots.push(line(`${cfg.maType ?? 'EMA'} ${l.period}`, I.maOf(cfg.maType ?? 'EMA', src, l.period, vol), l.color, { hidden: l.hidden }));
      break;
    case 'VWAP':
      plots.push(line('VWAP', I.vwap(bars, intraday), cfg.color));
      break;
    case 'BB': {
      const mid = I.maOf(cfg.maType ?? 'SMA', src, p, vol);
      const sd = I.stdev(src, p);
      const k = cfg.mult ?? 2;
      plots.push(line('Basis', mid, cfg.color2 ?? cfg.color));
      plots.push(line('Upper', mid.map((m, i) => m + k * sd[i]), cfg.color, { style: cfg.lineStyle ?? 'dashed' }));
      plots.push(line('Lower', mid.map((m, i) => m - k * sd[i]), cfg.color, { style: cfg.lineStyle ?? 'dashed' }));
      break;
    }
    case 'KELTNER': {
      const k = I.keltner(bars, p, cfg.mult ?? 2, cfg.period2 ?? 10, cfg.source ?? 'close');
      plots.push(line('Basis', k.mid, cfg.color2 ?? cfg.color));
      plots.push(line('Upper', k.upper, cfg.color, { style: cfg.lineStyle ?? 'dashed' }));
      plots.push(line('Lower', k.lower, cfg.color, { style: cfg.lineStyle ?? 'dashed' }));
      break;
    }
    case 'DONCHIAN': {
      const d = I.donchian(bars, cfg.period ?? 20);
      plots.push(line('Upper', d.upper, cfg.color, { style: cfg.lineStyle ?? 'dashed' }));
      plots.push(line('Basis', d.mid, cfg.color2 ?? cfg.color, { hidden: !cfg.color2 }));
      plots.push(line('Lower', d.lower, cfg.color, { style: cfg.lineStyle ?? 'dashed' }));
      break;
    }
    case 'VOLUME': {
      const up = `${cfg.color2 ?? style.up}80`;
      const dn = `${cfg.color3 ?? style.down}80`;
      plots.push({ label: 'Vol', values: vol, color: cfg.color, width: 1, style: 'solid', kind: 'hist', colors: bars.map((b) => (b.close >= b.open ? up : dn)), scale: cfg.overlay ? 'vol' : undefined });
      if (cfg.volMa) plots.push({ ...line(`MA ${cfg.volMa}`, I.sma(vol, cfg.volMa), cfg.color === '#707074' ? SERIES[0] : cfg.color), scale: cfg.overlay ? 'vol' : undefined });
      break;
    }
    case 'RSI': {
      const r = I.rsi(src, p);
      plots.push(line('RSI', r, cfg.color));
      smooth(r);
      break;
    }
    case 'MACD': {
      const m = I.macd(src, p, cfg.period2 ?? 26, cfg.period3 ?? 9);
      plots.push({ label: 'Hist', values: m.hist, color: '#707074', width: 1, style: 'solid', kind: 'hist', colors: m.hist.map((h, i) => {
        const rising = i > 0 && h >= m.hist[i - 1];
        return h >= 0 ? (rising ? `${style.up}cc` : `${style.up}66`) : (rising ? `${style.down}66` : `${style.down}cc`);
      }) });
      plots.push(line('MACD', m.line, cfg.color));
      plots.push(line('Signal', m.signal, c2));
      break;
    }
    case 'STOCH': {
      const st = I.stochastic(bars, p, cfg.period2 ?? 3);
      const k = (cfg.period3 ?? 1) > 1 ? I.maOf('SMA', st.k, cfg.period3!) : st.k;
      const d = I.maOf('SMA', k, cfg.period2 ?? 3);
      plots.push(line('%K', k, cfg.color));
      plots.push(line('%D', d, c2));
      break;
    }
    case 'ATR': plots.push(line('ATR', I.atr(bars, p), cfg.color)); break;
    case 'OBV': plots.push(line('OBV', I.obv(bars), cfg.color)); smooth(I.obv(bars)); break;
    case 'HV': plots.push(line('HV %', I.histVol(bars.map((b) => b.close), cfg.period ?? 20, intraday ? 252 * 6.5 : 252).map((x) => x * 100), cfg.color)); break;
    case 'CCI': { const v = I.cci(bars, cfg.period ?? 20); plots.push(line('CCI', v, cfg.color)); smooth(v); break; }
    case 'WILLR': plots.push(line('%R', I.williamsR(bars, p), cfg.color)); break;
    case 'ROC': { const v = I.roc(src, cfg.period ?? 10); plots.push(line('ROC', v, cfg.color)); smooth(v); break; }
  }
  if (!PANE_LEVEL_TYPES.has(cfg.type)) levels = [];
  return { cfg, title: indicatorTitle(cfg), pane: isPane(cfg), plots, levels: levels.map((v) => ({ value: v, color: '#707074' })) };
}

const PANE_LEVEL_TYPES = new Set(['RSI', 'STOCH', 'CCI', 'WILLR', 'ROC', 'MACD']);

export const fmtVal = (n?: number) => {
  if (n === undefined || !isFinite(n)) return '—';
  const a = Math.abs(n);
  if (a >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
  if (a >= 1e4) return `${(n / 1e3).toFixed(1)}K`;
  return n.toFixed(a < 1 ? 4 : 2);
};
