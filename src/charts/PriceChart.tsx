// TradingView-style price chart: candles/bars/Heikin-Ashi/line, overlays (incl. volume and MA ribbons), oscillator panes,
// drawings, comparison symbols, your own trades as markers, and your cost basis as a price line.
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  createChart, CrosshairMode, LineStyle, PriceScaleMode, type IChartApi, type ISeriesApi, type SeriesMarker, type Time, type UTCTimestamp, type LogicalRange,
} from 'lightweight-charts';
import { api, type Candle } from '../api';
import { chartTheme } from './TimeChart';
import * as I from '../../shared/analytics/indicators';
import { SERIES } from '../format';
import { DEFAULT_STYLE, type ChartLayout, type IndicatorCfg, type LineStyleName } from './chartConfig';
import { computeIndicator, fmtVal, type Computed } from './compute';
import { INTERVAL_SEC, rangeStart } from '../../shared/history';

export * from './chartConfig';

export interface TradeMark { date: string; side: 'buy' | 'sell'; text: string }

const LS: Record<LineStyleName, LineStyle> = { solid: LineStyle.Solid, dotted: LineStyle.Dotted, dashed: LineStyle.Dashed };
const lw = (n: number) => Math.min(4, Math.max(1, Math.round(n))) as 1 | 2 | 3 | 4;

type Tool = 'none' | 'hline' | 'ray' | 'line' | 'segment';

const RANGE_DAYS: [string, number][] = [['1d', 1], ['5d', 5], ['1mo', 31], ['3mo', 92], ['6mo', 183], ['1y', 366], ['2y', 731], ['5y', 1827], ['10y', 3653], ['max', Infinity]];
const MAX_DAYS: Record<string, number> = { '1m': 7, '5m': 60, '15m': 60, '30m': 60, '1h': 730 };
/**
 * The range to download: the visible range plus enough earlier bars (≈300, or 1.5× the longest indicator)
 * that long averages such as EMA 200 are already running at the left edge, as on TradingView.
 */
export function fetchRangeFor(range: string, interval: string, longest: number): string {
  if (range === 'max') return range;
  const vis = range === 'ytd' ? 366 : RANGE_DAYS.find(([r]) => r === range)?.[1] ?? 366;
  const barDays = (INTERVAL_SEC[interval] ?? 86400) / 86400;
  const tradingFactor = interval === '1d' ? 7 / 5 : barDays < 1 ? 24 / 6.5 * 7 / 5 : 1;
  const need = vis + Math.max(300, longest * 1.5) * barDays * tradingFactor;
  const cap = MAX_DAYS[interval] ?? Infinity;
  const fit = RANGE_DAYS.filter(([, d]) => d <= cap);
  return (fit.find(([, d]) => d >= need) ?? fit[fit.length - 1])[0];
}
const longestPeriod = (l: ChartLayout) => Math.max(0, ...l.indicators.flatMap((i) => [i.period ?? 0, i.period2 ?? 0, ...(i.lines ?? []).map((x) => x.period)]));

export function PriceChart({ symbol, layout, onLayout, trades, basis, height = 520, reloadKey = 0, onEditIndicator }: {
  symbol: string; layout: ChartLayout; onLayout: (l: ChartLayout) => void; trades: TradeMark[]; basis?: { price: number; label: string }[]; height?: number;
  reloadKey?: number; onEditIndicator?: (id: string) => void;
}) {
  const [candles, setCandles] = useState<Candle[]>([]);
  const [compareData, setCompareData] = useState<Record<string, Candle[]>>({});
  const [err, setErr] = useState<string | null>(null);
  const [src, setSrc] = useState('');
  const [tool, setTool] = useState<Tool>('none');
  const [drawColor, setDrawColor] = useState('#e24d8b');
  const [pending, setPending] = useState<{ time: number; price: number } | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const mainRef = useRef<HTMLDivElement>(null);
  const paneRefs = useRef<(HTMLDivElement | null)[]>([]);
  const viewRef = useRef<{ key: string; range: LogicalRange } | null>(null);
  const intraday = !['1d', '1wk', '1mo'].includes(layout.interval);
  const style = { ...DEFAULT_STYLE, ...(layout.style ?? {}) };
  const fetchRange = fetchRangeFor(layout.range, layout.interval, longestPeriod(layout));

  useEffect(() => {
    let alive = true;
    setErr(null);
    api.history(symbol, fetchRange, layout.interval).then((h) => { if (alive) { setCandles(h.candles); setSrc(`${h.name ?? ''} · ${h.source}`); } }, (e) => alive && (setErr((e as Error).message), setCandles([])));
    return () => { alive = false; };
  }, [symbol, fetchRange, layout.interval, reloadKey]);

  useEffect(() => {
    let alive = true;
    Promise.all(layout.compare.map((s) => api.history(s, fetchRange, layout.interval).then((h) => [s, h.candles] as const).catch(() => [s, []] as const)))
      .then((r) => alive && setCompareData(Object.fromEntries(r)));
    return () => { alive = false; };
  }, [layout.compare, fetchRange, layout.interval, reloadKey]);

  const computed = useMemo<Computed[]>(
    () => (candles.length ? layout.indicators.map((c) => computeIndicator(c, candles, intraday, style)) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [candles, layout.indicators, intraday, style.up, style.down],
  );
  const overlays = computed.filter((c) => !c.pane);
  const panes = computed.filter((c) => c.pane && !c.cfg.hidden);
  const paneH = (c: Computed) => c.cfg.paneHeight ?? (c.cfg.type === 'VOLUME' ? 100 : 120);
  const mainHeight = Math.max(260, height - panes.reduce((a, c) => a + paneH(c), 0));
  const dataKey = `${symbol}|${layout.range}|${layout.interval}|${candles.length}`;

  useEffect(() => {
    if (!mainRef.current || !candles.length) return;
    const bars = layout.chartType === 'heikin' ? I.heikinAshi(candles) : candles;
    const time = (t: number) => t as UTCTimestamp;
    const charts: IChartApi[] = [];
    const comparing = layout.compare.length > 0;
    const grid = style.grid ? chartTheme.grid : { vertLines: { visible: false }, horzLines: { visible: false } };
    const bgLayout = { ...chartTheme.layout, ...(style.bg ? { background: { ...chartTheme.layout.background, color: style.bg } } : {}) };
    const volOverlay = overlays.some((c) => c.cfg.type === 'VOLUME' && !c.cfg.hidden);
    const main = createChart(mainRef.current, {
      ...chartTheme, layout: bgLayout, grid, autoSize: true, height: mainHeight,
      timeScale: { ...chartTheme.timeScale, timeVisible: intraday, visible: panes.length === 0, rightOffset: 6 },
      rightPriceScale: { ...chartTheme.rightPriceScale, mode: comparing ? PriceScaleMode.Percentage : layout.log ? PriceScaleMode.Logarithmic : PriceScaleMode.Normal, scaleMargins: { top: 0.12, bottom: volOverlay ? 0.2 : 0.08 } },
      crosshair: { ...chartTheme.crosshair, mode: CrosshairMode.Normal },
    });
    charts.push(main);
    let priceSeries: ISeriesApi<'Candlestick'> | ISeriesApi<'Bar'> | ISeriesApi<'Line'> | ISeriesApi<'Area'>;
    const { up, down } = style;
    const pl = style.priceLine === 'none' ? { priceLineVisible: false } : { priceLineVisible: true, priceLineStyle: LS[style.priceLine] };
    if (layout.chartType === 'line') priceSeries = main.addLineSeries({ color: SERIES[0], lineWidth: 2, ...pl });
    else if (layout.chartType === 'area') priceSeries = main.addAreaSeries({ lineColor: SERIES[0], topColor: '#338ced44', bottomColor: '#338ced05', lineWidth: 2, ...pl });
    else if (layout.chartType === 'bars') priceSeries = main.addBarSeries({ upColor: up, downColor: down, ...pl });
    else priceSeries = main.addCandlestickSeries({ upColor: style.hollow ? 'rgba(0,0,0,0)' : up, downColor: down, borderUpColor: up, borderDownColor: down, wickUpColor: up, wickDownColor: down, ...pl });
    if (layout.chartType === 'line' || layout.chartType === 'area') (priceSeries as ISeriesApi<'Line'>).setData(candles.map((c) => ({ time: time(c.time), value: c.close })));
    else (priceSeries as ISeriesApi<'Candlestick'>).setData(bars.map((c) => ({ time: time(c.time), open: c.open, high: c.high, low: c.low, close: c.close })));

    layout.compare.forEach((s, k) => {
      const d = compareData[s] ?? [];
      const ser = main.addLineSeries({ color: SERIES[(k + 2) % 8], lineWidth: 2, title: s, priceLineVisible: false });
      ser.setData(d.map((c) => ({ time: time(c.time), value: c.close })));
    });

    // draw one indicator's plots on a chart
    const draw = (chart: IChartApi, ci: Computed) => {
      let first: ISeriesApi<'Line'> | ISeriesApi<'Histogram'> | null = null;
      for (const p of ci.plots) {
        if (p.hidden) continue;
        const scale = p.scale === 'vol' ? { priceScaleId: 'vol' } : {};
        if (p.kind === 'hist') {
          const s = chart.addHistogramSeries({ priceFormat: ci.cfg.type === 'VOLUME' ? { type: 'volume' } : undefined, priceLineVisible: false, lastValueVisible: !p.scale, ...scale });
          s.setData(candles.map((c, i) => ({ time: time(c.time), value: p.values[i], color: p.colors?.[i] })).filter((x) => isFinite(x.value)));
          first ??= s;
        } else {
          const lv = ci.levels.map((l) => l.value);
          const autoscale = ci.pane && lv.length ? {
            autoscaleInfoProvider: (orig: () => { priceRange: { minValue: number; maxValue: number } } | null) => {
              const r = orig();
              const lo = Math.min(...lv, r?.priceRange.minValue ?? Infinity);
              const hi = Math.max(...lv, r?.priceRange.maxValue ?? -Infinity);
              return { priceRange: { minValue: lo - (hi - lo) * 0.05, maxValue: hi + (hi - lo) * 0.05 } };
            },
          } : {};
          const s = chart.addLineSeries({ color: p.color, lineWidth: lw(p.width), lineStyle: LS[p.style], priceLineVisible: false, lastValueVisible: ci.pane ? ci.cfg.showLast !== false : !!ci.cfg.showLast, crosshairMarkerVisible: ci.pane, ...scale, ...autoscale });
          s.setData(candles.map((c, i) => ({ time: time(c.time), value: p.values[i] })).filter((x) => isFinite(x.value)));
          first ??= s;
        }
      }
      if (first) for (const l of ci.levels) first.createPriceLine({ price: l.value, color: l.color, lineStyle: LineStyle.Dashed, lineWidth: 1, axisLabelVisible: false, title: '' });
    };
    for (const ci of overlays) if (!ci.cfg.hidden) draw(main, ci);
    if (volOverlay) main.priceScale('vol').applyOptions({ scaleMargins: { top: 0.8, bottom: 0 } });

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
            tt = candles.find((c) => c.time >= ts)?.time;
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
    const t0 = candles[0].time;
    const tN = candles[candles.length - 1].time;
    for (const d of layout.drawings) {
      if (d.kind === 'hline' && d.price !== undefined) priceSeries.createPriceLine({ price: d.price, color: d.color, lineWidth: lw(d.width ?? 1), lineStyle: LineStyle.Solid, axisLabelVisible: true, title: '' });
      if (d.kind === 'trend' && d.p1 && d.p2) {
        const pts = [d.p1, d.p2].sort((a, b) => a.time - b.time);
        if (pts[0].time === pts[1].time) continue;
        const slope = (pts[1].price - pts[0].price) / (pts[1].time - pts[0].time);
        const at = (t: number) => ({ time: t, price: pts[0].price + slope * (t - pts[0].time) });
        const ext = d.extend ?? 'right';
        const all = [...(ext === 'both' && t0 < pts[0].time ? [at(t0)] : []), ...pts, ...(ext !== 'none' && tN > pts[1].time ? [at(tN)] : [])];
        const s = main.addLineSeries({ color: d.color, lineWidth: lw(d.width ?? 2), priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false, autoscaleInfoProvider: () => null });
        s.setData(all.map((p) => ({ time: time(p.time), value: p.price })));
      }
    }

    // oscillator panes
    panes.forEach((ci, k) => {
      const el = paneRefs.current[k];
      if (!el) return;
      const last = k === panes.length - 1;
      const c = createChart(el, { ...chartTheme, layout: { ...bgLayout, attributionLogo: false }, grid, autoSize: true, height: paneH(ci), timeScale: { ...chartTheme.timeScale, timeVisible: intraday, visible: last, rightOffset: 6 }, rightPriceScale: { ...chartTheme.rightPriceScale, scaleMargins: { top: 0.15, bottom: 0.08 } } });
      charts.push(c);
      draw(c, ci);
    });

    // keep panes in sync
    let syncing = false;
    const sync = (srcChart: IChartApi) => (r: LogicalRange | null) => {
      if (syncing || !r) return;
      syncing = true;
      for (const c of charts) if (c !== srcChart) c.timeScale().setVisibleLogicalRange(r);
      syncing = false;
    };
    for (const c of charts) c.timeScale().subscribeVisibleLogicalRangeChange(sync(c));
    // show the chosen range; earlier bars were loaded only to warm up the indicators and are a scroll away
    const from = rangeStart(layout.range, tN);
    const firstIdx = Math.max(0, candles.findIndex((c) => c.time >= from));
    const view = viewRef.current?.key === dataKey ? viewRef.current.range : { from: firstIdx - 0.5, to: candles.length - 1 + 6 };
    for (const c of charts) c.timeScale().setVisibleLogicalRange(view);

    const onMove = (p: { logical?: number | null }) => setHover(p.logical === undefined || p.logical === null ? null : Math.max(0, Math.min(candles.length - 1, Math.round(p.logical))));
    for (const c of charts) c.subscribeCrosshairMove(onMove);

    // drawing tools
    main.subscribeClick((p) => {
      if (tool === 'none' || !p.point || p.time === undefined) return;
      const price = priceSeries.coordinateToPrice(p.point.y);
      if (price === null) return;
      if (tool === 'hline') {
        onLayout({ ...layout, drawings: [...layout.drawings, { id: `d${Date.now()}`, kind: 'hline', price: Number(price.toFixed(2)), color: drawColor }] });
        setTool('none');
        return;
      }
      const pt = { time: p.time as number, price };
      if (!pending) setPending(pt);
      else {
        const extend = tool === 'line' ? 'both' : tool === 'ray' ? 'right' : 'none';
        onLayout({ ...layout, drawings: [...layout.drawings, { id: `d${Date.now()}`, kind: 'trend', p1: pending, p2: pt, color: drawColor, extend }] });
        setPending(null);
        setTool('none');
      }
    });

    return () => {
      const r = main.timeScale().getVisibleLogicalRange();
      if (r) viewRef.current = { key: dataKey, range: r };
      charts.forEach((c) => c.remove());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [candles, compareData, computed, layout, trades, basis, mainHeight, intraday, symbol, tool, pending, onLayout, drawColor, dataKey]);

  const idx = hover ?? candles.length - 1;
  const bar = candles[idx];
  const prev = candles[idx - 1] ?? bar;
  const toggle = (id: string) => onLayout({ ...layout, indicators: layout.indicators.map((i) => (i.id === id ? { ...i, hidden: !i.hidden } : i)) });
  const remove = (id: string) => onLayout({ ...layout, indicators: layout.indicators.filter((i) => i.id !== id) });

  const legendRow = (ci: Computed) => (
    <div key={ci.cfg.id} className={`tv-lrow${ci.cfg.hidden ? ' off' : ''}`}>
      <span className="tv-ltitle" onClick={() => onEditIndicator?.(ci.cfg.id)}>{ci.title}</span>
      {!ci.cfg.hidden && ci.plots.filter((p) => !p.hidden).map((p, k) => <span key={k} style={{ color: p.kind === 'hist' ? (p.colors?.[idx] ?? p.color) : p.color }}>{fmtVal(p.values[idx])}</span>)}
      <span className="tv-lbtns">
        <button title={ci.cfg.hidden ? 'Show' : 'Hide'} onClick={() => toggle(ci.cfg.id)}>{ci.cfg.hidden ? '◌' : '◉'}</button>
        {onEditIndicator && <button title="Settings" onClick={() => onEditIndicator(ci.cfg.id)}>⚙</button>}
        <button title="Remove" onClick={() => remove(ci.cfg.id)}>✕</button>
      </span>
    </div>
  );

  const ch = bar ? bar.close - prev.close : 0;
  return (
    <div>
      <div className="row no-print" style={{ marginBottom: 6, gap: 6, flexWrap: 'wrap' }}>
        <div className="seg">
          <button className={tool === 'hline' ? 'on' : ''} onClick={() => setTool(tool === 'hline' ? 'none' : 'hline')} title="Click the chart to place a horizontal level">─ Level</button>
          <button className={tool === 'line' ? 'on' : ''} onClick={() => { setPending(null); setTool(tool === 'line' ? 'none' : 'line'); }} title="Line through two points, extended both ways">⟋ Extended</button>
          <button className={tool === 'ray' ? 'on' : ''} onClick={() => { setPending(null); setTool(tool === 'ray' ? 'none' : 'ray'); }} title="From the first point through the second, extended right">╱ Ray</button>
          <button className={tool === 'segment' ? 'on' : ''} onClick={() => { setPending(null); setTool(tool === 'segment' ? 'none' : 'segment'); }} title="Between two points only">⁄ Segment</button>
          <button onClick={() => onLayout({ ...layout, drawings: layout.drawings.slice(0, -1) })} disabled={!layout.drawings.length}>Undo</button>
          <button onClick={() => onLayout({ ...layout, drawings: [] })} disabled={!layout.drawings.length}>Clear</button>
        </div>
        <input type="color" value={drawColor} onChange={(e) => setDrawColor(e.target.value)} title="Drawing color" aria-label="Drawing color" style={{ width: 26, height: 24, border: 'none', background: 'none' }} />
        {tool !== 'none' && <span className="badge info">{tool === 'hline' ? 'Click a price level' : pending ? 'Click the second point' : 'Click the first point'}</span>}
        <span className="src" style={{ marginLeft: 'auto' }}>{src}</span>
      </div>
      {err && <div className="alert error" style={{ marginBottom: 6 }}>{err}</div>}
      <div className="tv-chart" style={{ cursor: tool !== 'none' ? 'crosshair' : undefined }}>
        <div style={{ position: 'relative', height: mainHeight }}>
          <div className="tv-legend">
            {bar && (
              <div className="tv-lrow">
                <span className="sym">{symbol} · {layout.interval.toUpperCase()}</span>
                <span>O <b>{fmtVal(bar.open)}</b> H <b>{fmtVal(bar.high)}</b> L <b>{fmtVal(bar.low)}</b> C <b className={ch >= 0 ? 'pos' : 'neg'}>{fmtVal(bar.close)}</b></span>
                <span className={ch >= 0 ? 'pos' : 'neg'}>{ch >= 0 ? '+' : '−'}{fmtVal(Math.abs(ch))} ({ch >= 0 ? '+' : '−'}{Math.abs((ch / prev.close) * 100).toFixed(2)}%)</span>
                {hover !== null && <span className="faint">{new Date(bar.time * 1000).toISOString().slice(0, intraday ? 16 : 10).replace('T', ' ')}</span>}
              </div>
            )}
            {!layout.legendCollapsed && overlays.map(legendRow)}
            {overlays.length > 0 && (
              <button className="tv-collapse" onClick={() => onLayout({ ...layout, legendCollapsed: !layout.legendCollapsed })} title={layout.legendCollapsed ? 'Show indicator legend' : 'Hide indicator legend'}>
                {layout.legendCollapsed ? `⌄ ${overlays.length}` : '⌃'}
              </button>
            )}
          </div>
          <div ref={mainRef} style={{ position: 'absolute', inset: 0 }} />
        </div>
        {panes.map((ci, k) => (
          <div key={ci.cfg.id} style={{ position: 'relative', height: paneH(ci), borderTop: '1px solid var(--border)' }}>
            <div className="tv-legend">{legendRow(ci)}</div>
            <div ref={(el) => (paneRefs.current[k] = el)} style={{ position: 'absolute', inset: 0 }} />
          </div>
        ))}
      </div>
    </div>
  );
}

export type { IndicatorCfg };
