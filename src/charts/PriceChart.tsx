// TradingView-style price chart: candles/bars/Heikin-Ashi/line, overlays, oscillator panes, drawings,
// comparison symbols, your own trades as markers, and your cost basis as a price line.
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  createChart, CrosshairMode, LineStyle, PriceScaleMode, type IChartApi, type ISeriesApi, type SeriesMarker, type Time, type UTCTimestamp, type LogicalRange,
} from 'lightweight-charts';
import { api, type Candle } from '../api';
import { chartTheme } from './TimeChart';
import * as I from '../../shared/analytics/indicators';
import { SERIES } from '../format';

export type IndicatorType = 'SMA' | 'EMA' | 'WMA' | 'BB' | 'VWAP' | 'DONCHIAN' | 'RSI' | 'MACD' | 'STOCH' | 'ATR' | 'VOLUME' | 'OBV' | 'HV';
export interface IndicatorCfg { id: string; type: IndicatorType; period?: number; period2?: number; period3?: number; mult?: number; color: string }
export interface Drawing { id: string; kind: 'hline' | 'trend'; price?: number; p1?: { time: number; price: number }; p2?: { time: number; price: number }; color: string }
export interface ChartLayout { chartType: 'candles' | 'bars' | 'heikin' | 'line' | 'area'; range: string; interval: string; log: boolean; indicators: IndicatorCfg[]; drawings: Drawing[]; compare: string[]; showTrades: boolean; showBasis: boolean }

export const DEFAULT_LAYOUT: ChartLayout = {
  chartType: 'candles', range: '1y', interval: '1d', log: false, showTrades: true, showBasis: true, compare: [], drawings: [],
  indicators: [
    { id: 'i1', type: 'VOLUME', color: '#707074' },
    { id: 'i2', type: 'SMA', period: 50, color: SERIES[1] },
    { id: 'i3', type: 'SMA', period: 200, color: SERIES[6] },
  ],
};

export const OVERLAYS: IndicatorType[] = ['SMA', 'EMA', 'WMA', 'BB', 'VWAP', 'DONCHIAN'];
export const PANES: IndicatorType[] = ['VOLUME', 'RSI', 'MACD', 'STOCH', 'ATR', 'OBV', 'HV'];
export const INDICATOR_DEFAULTS: Record<IndicatorType, Partial<IndicatorCfg>> = {
  SMA: { period: 20 }, EMA: { period: 21 }, WMA: { period: 20 }, BB: { period: 20, mult: 2 }, VWAP: {}, DONCHIAN: { period: 20 },
  RSI: { period: 14 }, MACD: { period: 12, period2: 26, period3: 9 }, STOCH: { period: 14, period2: 3 }, ATR: { period: 14 }, VOLUME: {}, OBV: {}, HV: { period: 20 },
};
export const INDICATOR_NAMES: Record<IndicatorType, string> = {
  SMA: 'Simple moving average', EMA: 'Exponential moving average', WMA: 'Weighted moving average', BB: 'Bollinger Bands', VWAP: 'VWAP', DONCHIAN: 'Donchian channel',
  RSI: 'RSI', MACD: 'MACD', STOCH: 'Stochastic', ATR: 'Average true range', VOLUME: 'Volume', OBV: 'On-balance volume', HV: 'Historical volatility',
};

export interface TradeMark { date: string; side: 'buy' | 'sell'; text: string }

function label(c: IndicatorCfg) {
  const p = [c.period, c.period2, c.period3, c.mult].filter((x) => x !== undefined).join(',');
  return p ? `${c.type}(${p})` : c.type;
}

export function PriceChart({ symbol, layout, onLayout, trades, basis, height = 520 }: {
  symbol: string; layout: ChartLayout; onLayout: (l: ChartLayout) => void; trades: TradeMark[]; basis?: { price: number; label: string }[]; height?: number;
}) {
  const [candles, setCandles] = useState<Candle[]>([]);
  const [compareData, setCompareData] = useState<Record<string, Candle[]>>({});
  const [err, setErr] = useState<string | null>(null);
  const [src, setSrc] = useState('');
  const [tool, setTool] = useState<'none' | 'hline' | 'trend'>('none');
  const [pending, setPending] = useState<{ time: number; price: number } | null>(null);
  const mainRef = useRef<HTMLDivElement>(null);
  const legendRef = useRef<HTMLDivElement>(null);
  const paneRefs = useRef<(HTMLDivElement | null)[]>([]);
  const intraday = !['1d', '1wk', '1mo'].includes(layout.interval);

  useEffect(() => {
    let alive = true;
    setErr(null);
    api.history(symbol, layout.range, layout.interval).then((h) => { if (alive) { setCandles(h.candles); setSrc(`${h.name ?? ''} · ${h.source}`); } }, (e) => alive && (setErr((e as Error).message), setCandles([])));
    return () => { alive = false; };
  }, [symbol, layout.range, layout.interval]);

  useEffect(() => {
    let alive = true;
    Promise.all(layout.compare.map((s) => api.history(s, layout.range, layout.interval).then((h) => [s, h.candles] as const).catch(() => [s, []] as const)))
      .then((r) => alive && setCompareData(Object.fromEntries(r)));
    return () => { alive = false; };
  }, [layout.compare, layout.range, layout.interval]);

  const panes = useMemo(() => layout.indicators.filter((i) => PANES.includes(i.type)), [layout.indicators]);
  const paneHeight = 110;
  const mainHeight = Math.max(260, height - panes.length * paneHeight);

  useEffect(() => {
    if (!mainRef.current || !candles.length) return;
    const bars = layout.chartType === 'heikin' ? I.heikinAshi(candles) : candles;
    const time = (t: number) => t as UTCTimestamp;
    const closes = candles.map((c) => c.close);
    const charts: IChartApi[] = [];
    const comparing = layout.compare.length > 0;
    const main = createChart(mainRef.current, {
      ...chartTheme, autoSize: true, height: mainHeight,
      timeScale: { ...chartTheme.timeScale, timeVisible: intraday, visible: panes.length === 0 },
      rightPriceScale: { ...chartTheme.rightPriceScale, mode: comparing ? PriceScaleMode.Percentage : layout.log ? PriceScaleMode.Logarithmic : PriceScaleMode.Normal },
      crosshair: { ...chartTheme.crosshair, mode: CrosshairMode.Normal },
    });
    charts.push(main);
    let priceSeries: ISeriesApi<'Candlestick'> | ISeriesApi<'Bar'> | ISeriesApi<'Line'> | ISeriesApi<'Area'>;
    const up = '#00a888', down = '#eb6263';
    if (layout.chartType === 'line') priceSeries = main.addLineSeries({ color: SERIES[0], lineWidth: 2 });
    else if (layout.chartType === 'area') priceSeries = main.addAreaSeries({ lineColor: SERIES[0], topColor: '#338ced44', bottomColor: '#338ced05', lineWidth: 2 });
    else if (layout.chartType === 'bars') priceSeries = main.addBarSeries({ upColor: up, downColor: down });
    else priceSeries = main.addCandlestickSeries({ upColor: up, downColor: down, borderUpColor: up, borderDownColor: down, wickUpColor: up, wickDownColor: down });
    if (layout.chartType === 'line' || layout.chartType === 'area') (priceSeries as ISeriesApi<'Line'>).setData(candles.map((c) => ({ time: time(c.time), value: c.close })));
    else (priceSeries as ISeriesApi<'Candlestick'>).setData(bars.map((c) => ({ time: time(c.time), open: c.open, high: c.high, low: c.low, close: c.close })));

    // comparison symbols (percentage scale)
    layout.compare.forEach((s, k) => {
      const d = compareData[s] ?? [];
      const ser = main.addLineSeries({ color: SERIES[(k + 2) % 8], lineWidth: 2, title: s, priceLineVisible: false });
      ser.setData(d.map((c) => ({ time: time(c.time), value: c.close })));
    });

    // overlays
    const overlayApis: { cfg: IndicatorCfg; s: ISeriesApi<'Line'>[] }[] = [];
    for (const ind of layout.indicators.filter((i) => OVERLAYS.includes(i.type))) {
      const line = (vals: number[], color: string, dashed = false) => {
        const s = main.addLineSeries({ color, lineWidth: 1, priceLineVisible: false, lastValueVisible: false, lineStyle: dashed ? LineStyle.Dashed : LineStyle.Solid, crosshairMarkerVisible: false });
        s.setData(candles.map((c, i) => ({ time: time(c.time), value: vals[i] })).filter((x) => isFinite(x.value)));
        return s;
      };
      if (ind.type === 'SMA') overlayApis.push({ cfg: ind, s: [line(I.sma(closes, ind.period ?? 20), ind.color)] });
      if (ind.type === 'EMA') overlayApis.push({ cfg: ind, s: [line(I.ema(closes, ind.period ?? 21), ind.color)] });
      if (ind.type === 'WMA') overlayApis.push({ cfg: ind, s: [line(I.wma(closes, ind.period ?? 20), ind.color)] });
      if (ind.type === 'VWAP') overlayApis.push({ cfg: ind, s: [line(I.vwap(candles, intraday), ind.color)] });
      if (ind.type === 'BB') {
        const b = I.bollinger(closes, ind.period ?? 20, ind.mult ?? 2);
        overlayApis.push({ cfg: ind, s: [line(b.upper, ind.color, true), line(b.mid, ind.color), line(b.lower, ind.color, true)] });
      }
      if (ind.type === 'DONCHIAN') {
        const d = I.donchian(candles, ind.period ?? 20);
        overlayApis.push({ cfg: ind, s: [line(d.upper, ind.color, true), line(d.lower, ind.color, true)] });
      }
    }

    // your trades
    if (layout.showTrades && trades.length) {
      const byDate = new Map<string, number>();
      for (const c of candles) {
        const d = new Date(c.time * 1000).toISOString().slice(0, 10);
        if (!byDate.has(d)) byDate.set(d, c.time);
      }
      const first = candles[0].time;
      const markers: SeriesMarker<Time>[] = trades
        .map((t) => {
          let tt = byDate.get(t.date);
          if (tt === undefined) {
            const ts = Date.parse(t.date) / 1000;
            if (ts < first) return null;
            const after = candles.find((c) => c.time >= ts);
            tt = after?.time;
          }
          if (tt === undefined) return null;
          return { time: time(tt), position: t.side === 'buy' ? 'belowBar' : 'aboveBar', color: t.side === 'buy' ? '#338ced' : '#e76624', shape: t.side === 'buy' ? 'arrowUp' : 'arrowDown', text: t.text } as SeriesMarker<Time>;
        })
        .filter((x): x is SeriesMarker<Time> => !!x)
        .sort((a, b) => (a.time as number) - (b.time as number));
      priceSeries.setMarkers(markers);
    }
    if (layout.showBasis && basis) for (const b of basis) priceSeries.createPriceLine({ price: b.price, color: '#d28e05', lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: true, title: b.label });

    // drawings
    for (const d of layout.drawings) {
      if (d.kind === 'hline' && d.price !== undefined) priceSeries.createPriceLine({ price: d.price, color: d.color, lineWidth: 1, lineStyle: LineStyle.Solid, axisLabelVisible: true, title: '' });
      if (d.kind === 'trend' && d.p1 && d.p2) {
        const s = main.addLineSeries({ color: d.color, lineWidth: 2, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
        const pts = [d.p1, d.p2].sort((a, b) => a.time - b.time);
        if (pts[0].time !== pts[1].time) {
          // extend to the right edge
          const slope = (pts[1].price - pts[0].price) / (pts[1].time - pts[0].time);
          const lastT = candles[candles.length - 1].time;
          const ext = lastT > pts[1].time ? [{ time: lastT, price: pts[0].price + slope * (lastT - pts[0].time) }] : [];
          s.setData([...pts, ...ext].map((p) => ({ time: time(p.time), value: p.price })));
        }
      }
    }

    // oscillator panes
    const paneSeries: { chart: IChartApi; s: ISeriesApi<'Line' | 'Histogram'>; cfg: IndicatorCfg }[] = [];
    panes.forEach((ind, k) => {
      const el = paneRefs.current[k];
      if (!el) return;
      const last = k === panes.length - 1;
      const c = createChart(el, { ...chartTheme, layout: { ...chartTheme.layout, attributionLogo: false }, autoSize: true, height: paneHeight, timeScale: { ...chartTheme.timeScale, timeVisible: intraday, visible: last } });
      charts.push(c);
      const L = (vals: number[], color: string) => {
        const s = c.addLineSeries({ color, lineWidth: 1, priceLineVisible: false, lastValueVisible: true });
        s.setData(candles.map((x, i) => ({ time: time(x.time), value: vals[i] })).filter((x) => isFinite(x.value)));
        paneSeries.push({ chart: c, s, cfg: ind });
        return s;
      };
      if (ind.type === 'VOLUME') {
        const s = c.addHistogramSeries({ priceFormat: { type: 'volume' }, priceLineVisible: false });
        s.setData(candles.map((x) => ({ time: time(x.time), value: x.volume, color: x.close >= x.open ? '#00a88880' : '#eb626380' })));
        paneSeries.push({ chart: c, s, cfg: ind });
      }
      if (ind.type === 'RSI') {
        const s = L(I.rsi(closes, ind.period ?? 14), ind.color);
        s.createPriceLine({ price: 70, color: '#707074', lineStyle: LineStyle.Dashed, lineWidth: 1, axisLabelVisible: false, title: '' });
        s.createPriceLine({ price: 30, color: '#707074', lineStyle: LineStyle.Dashed, lineWidth: 1, axisLabelVisible: false, title: '' });
      }
      if (ind.type === 'MACD') {
        const m = I.macd(closes, ind.period ?? 12, ind.period2 ?? 26, ind.period3 ?? 9);
        const h = c.addHistogramSeries({ priceLineVisible: false });
        h.setData(candles.map((x, i) => ({ time: time(x.time), value: m.hist[i], color: m.hist[i] >= 0 ? '#00a88899' : '#eb626399' })).filter((x) => isFinite(x.value)));
        L(m.line, ind.color);
        L(m.signal, SERIES[1]);
      }
      if (ind.type === 'STOCH') {
        const st = I.stochastic(candles, ind.period ?? 14, ind.period2 ?? 3);
        L(st.k, ind.color);
        L(st.d, SERIES[1]);
      }
      if (ind.type === 'ATR') L(I.atr(candles, ind.period ?? 14), ind.color);
      if (ind.type === 'OBV') L(I.obv(candles), ind.color);
      if (ind.type === 'HV') L(I.histVol(closes, ind.period ?? 20).map((x) => x * 100), ind.color);
    });

    // keep panes in sync
    let syncing = false;
    const sync = (src: IChartApi) => (r: LogicalRange | null) => {
      if (syncing || !r) return;
      syncing = true;
      for (const c of charts) if (c !== src) c.timeScale().setVisibleLogicalRange(r);
      syncing = false;
    };
    for (const c of charts) c.timeScale().subscribeVisibleLogicalRangeChange(sync(c));
    main.timeScale().fitContent();

    // legend (OHLC + indicator values under the crosshair)
    const fmt = (n?: number) => (n === undefined || !isFinite(n) ? '—' : n >= 1000 ? n.toFixed(2) : n.toFixed(n < 1 ? 4 : 2));
    const renderLegend = (idx: number) => {
      const el = legendRef.current;
      if (!el) return;
      const c = candles[idx] ?? candles[candles.length - 1];
      const prev = candles[idx - 1] ?? c;
      const ch = c.close - prev.close;
      const ov = layout.indicators.filter((i) => OVERLAYS.includes(i.type)).map((i) => `<span style="color:${i.color}">${label(i)}</span>`).join(' ');
      el.innerHTML = `<div class="sym">${symbol} <span class="faint" style="font-weight:400">${layout.interval}</span></div>
        <div>O <b>${fmt(c.open)}</b> H <b>${fmt(c.high)}</b> L <b>${fmt(c.low)}</b> C <b>${fmt(c.close)}</b>
        <span class="${ch >= 0 ? 'pos' : 'neg'}">${ch >= 0 ? '+' : '−'}${fmt(Math.abs(ch))} (${ch >= 0 ? '+' : '−'}${Math.abs((ch / prev.close) * 100).toFixed(2)}%)</span></div>
        <div>${ov}</div>`;
    };
    renderLegend(candles.length - 1);
    main.subscribeCrosshairMove((p) => {
      if (p.logical === undefined || p.logical === null) { renderLegend(candles.length - 1); return; }
      renderLegend(Math.max(0, Math.min(candles.length - 1, Math.round(p.logical))));
    });

    // drawing tools
    main.subscribeClick((p) => {
      if (tool === 'none' || !p.point || p.time === undefined) return;
      const price = priceSeries.coordinateToPrice(p.point.y);
      if (price === null) return;
      const color = '#9887ef';
      if (tool === 'hline') {
        onLayout({ ...layout, drawings: [...layout.drawings, { id: `d${Date.now()}`, kind: 'hline', price: Number(price.toFixed(2)), color }] });
        setTool('none');
      } else if (tool === 'trend') {
        const pt = { time: p.time as number, price };
        if (!pending) setPending(pt);
        else {
          onLayout({ ...layout, drawings: [...layout.drawings, { id: `d${Date.now()}`, kind: 'trend', p1: pending, p2: pt, color }] });
          setPending(null);
          setTool('none');
        }
      }
    });

    return () => { charts.forEach((c) => c.remove()); };
  }, [candles, compareData, layout, trades, basis, panes, mainHeight, intraday, symbol, tool, pending, onLayout]);

  return (
    <div>
      <div className="row no-print" style={{ marginBottom: 6 }}>
        <div className="seg">
          <button className={tool === 'hline' ? 'on' : ''} onClick={() => setTool(tool === 'hline' ? 'none' : 'hline')} title="Click the chart to place a horizontal level">─ Level</button>
          <button className={tool === 'trend' ? 'on' : ''} onClick={() => { setPending(null); setTool(tool === 'trend' ? 'none' : 'trend'); }} title="Click two points">╱ Trend line</button>
          <button onClick={() => onLayout({ ...layout, drawings: layout.drawings.slice(0, -1) })} disabled={!layout.drawings.length}>Undo</button>
          <button onClick={() => onLayout({ ...layout, drawings: [] })} disabled={!layout.drawings.length}>Clear</button>
        </div>
        {tool !== 'none' && <span className="badge info">{tool === 'hline' ? 'Click a price level' : pending ? 'Click the second point' : 'Click the first point'}</span>}
        <span className="src" style={{ marginLeft: 'auto' }}>{src}</span>
      </div>
      {err && <div className="alert error" style={{ marginBottom: 6 }}>{err}</div>}
      <div className="tv-chart" style={{ cursor: tool !== 'none' ? 'crosshair' : undefined }}>
        <div style={{ position: 'relative', height: mainHeight }}>
          <div ref={legendRef} className="tv-legend" />
          <div ref={mainRef} style={{ position: 'absolute', inset: 0 }} />
        </div>
        {panes.map((p, k) => (
          <div key={p.id} style={{ position: 'relative', height: paneHeight, borderTop: '1px solid var(--border)' }}>
            <div className="tv-legend"><span style={{ color: p.color }}>{label(p)}</span></div>
            <div ref={(el) => (paneRefs.current[k] = el)} style={{ position: 'absolute', inset: 0 }} />
          </div>
        ))}
      </div>
    </div>
  );
}
