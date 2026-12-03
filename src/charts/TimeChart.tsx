// Generic time-series chart (lines/areas/histograms) on TradingView Lightweight Charts with a crosshair tooltip.
import { useEffect, useRef } from 'react';
import { createChart, ColorType, CrosshairMode, LineStyle, type IChartApi, type UTCTimestamp, type SeriesMarker, type Time } from 'lightweight-charts';

export interface TSeries {
  id: string;
  label: string;
  color: string;
  kind?: 'line' | 'area' | 'histogram' | 'baseline';
  data: { time: number | string; value: number; color?: string }[];
  dashed?: boolean;
  priceFormat?: 'price' | 'percent' | 'volume';
  scale?: 'right' | 'left';
  lineWidth?: number;
  markers?: SeriesMarker<Time>[];
  baseValue?: number;
}

export const chartTheme = {
  layout: { background: { type: ColorType.Solid, color: '#191919' }, textColor: '#9c9c9c', fontSize: 11, fontFamily: 'Inter, system-ui, sans-serif' },
  grid: { vertLines: { color: '#232326' }, horzLines: { color: '#232326' } },
  rightPriceScale: { borderColor: '#323236' },
  leftPriceScale: { borderColor: '#323236' },
  timeScale: { borderColor: '#323236', timeVisible: false },
  crosshair: { mode: CrosshairMode.Normal, vertLine: { color: '#707074', labelBackgroundColor: '#2a2a2d' }, horzLine: { color: '#707074', labelBackgroundColor: '#2a2a2d' } },
};

export function toTime(t: number | string): Time {
  if (typeof t === 'number') return t as UTCTimestamp;
  return t as Time;
}

export function TimeChart({ series, height = 280, valueFormat, percent }: { series: TSeries[]; height?: number; valueFormat?: (n: number) => string; percent?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);

  useEffect(() => {
    if (!ref.current) return;
    const chart = createChart(ref.current, { ...chartTheme, layout: { ...chartTheme.layout, attributionLogo: false }, height, autoSize: true, rightPriceScale: { ...chartTheme.rightPriceScale, mode: percent ? 2 : 0 } });
    chartRef.current = chart;
    const apis = series.map((s) => {
      const opts = { color: s.color, lineWidth: (s.lineWidth ?? 2) as 1 | 2 | 3 | 4, lineStyle: s.dashed ? LineStyle.Dashed : LineStyle.Solid, priceScaleId: s.scale ?? 'right', priceLineVisible: false, lastValueVisible: true, title: '' };
      const api =
        s.kind === 'area' ? chart.addAreaSeries({ ...opts, lineColor: s.color, topColor: `${s.color}55`, bottomColor: `${s.color}05` })
        : s.kind === 'histogram' ? chart.addHistogramSeries({ color: s.color, priceScaleId: s.scale ?? 'right', priceLineVisible: false })
        : s.kind === 'baseline' ? chart.addBaselineSeries({ baseValue: { type: 'price', price: s.baseValue ?? 0 }, topLineColor: '#0aac23', bottomLineColor: '#eb6263', topFillColor1: '#0aac2333', topFillColor2: '#0aac2305', bottomFillColor1: '#eb626305', bottomFillColor2: '#eb626333', lineWidth: 2, priceScaleId: s.scale ?? 'right', priceLineVisible: false })
        : chart.addLineSeries(opts);
      api.setData(s.data.filter((d) => isFinite(d.value)).map((d) => ({ time: toTime(d.time), value: d.value, ...(d.color ? { color: d.color } : {}) })) as never);
      if (s.markers?.length) api.setMarkers(s.markers);
      if (valueFormat) api.applyOptions({ priceFormat: { type: 'custom', formatter: valueFormat } });
      return api;
    });
    if (series.some((s) => s.scale === 'left')) chart.applyOptions({ leftPriceScale: { visible: true } });
    chart.timeScale().fitContent();
    chart.subscribeCrosshairMove((p) => {
      const tip = tipRef.current;
      if (!tip) return;
      if (!p.time || !p.point || p.point.x < 0) { tip.style.display = 'none'; return; }
      const rows = series.map((s, i) => {
        const d = p.seriesData.get(apis[i]) as { value?: number } | undefined;
        return d?.value !== undefined ? `<div><span style="display:inline-block;width:8px;height:8px;border-radius:2px;background:${s.color};margin-right:6px"></span>${s.label}: <b>${valueFormat ? valueFormat(d.value) : d.value.toFixed(2)}</b></div>` : '';
      }).join('');
      const t = typeof p.time === 'number' ? new Date(p.time * 1000).toISOString().slice(0, 10) : typeof p.time === 'string' ? p.time : `${(p.time as { year: number }).year}`;
      tip.innerHTML = `<div class="tl">${t}</div>${rows}`;
      tip.style.display = 'block';
      const w = ref.current!.clientWidth;
      tip.style.left = `${Math.min(p.point.x + 14, w - 200)}px`;
      tip.style.top = `${Math.max(4, p.point.y - 30)}px`;
    });
    return () => { chart.remove(); chartRef.current = null; };
  }, [series, height, valueFormat, percent]);

  return (
    <div className="chart-box" style={{ height }}>
      <div ref={ref} style={{ position: 'absolute', inset: 0 }} />
      <div ref={tipRef} className="tooltip" style={{ position: 'absolute', display: 'none', pointerEvents: 'none', zIndex: 5, minWidth: 160 }} />
    </div>
  );
}
