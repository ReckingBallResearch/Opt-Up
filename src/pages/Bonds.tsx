import { useEffect, useMemo, useState } from 'react';
import { ResponsiveContainer, LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, BarChart, Bar } from 'recharts';
import { useStore } from '../store';
import { api } from '../api';
import { Card, DataTable, Field, NumInput, Stat, Alert, type Col } from '../components/ui';
import { axis, grid, tip, compactUsd } from '../charts/rc';
import { buildPositions, type Position } from '../../shared/analytics/portfolio';
import { accruedInterest, yieldToMaturity, durationConvexity, billYield, upcomingCoupons, priceFromYield, type BondSpec } from '../../shared/analytics/bonds';
import { caExemptInterest, fedExemptInterest, describeInstrument } from '../../shared/instruments';
import { addDays, daysBetween } from '../../shared/dates';
import { usd, pct, num, usDate, SERIES } from '../format';

const specOf = (p: Position): BondSpec | null => (p.inst.maturity ? { face: p.qty, couponRate: p.inst.couponRate ?? 0, freq: p.inst.couponRate ? p.inst.couponFreq ?? 2 : 0, maturity: p.inst.maturity } : null);

/** Bond analytics; shown as the Bonds tab of Positions. */
export function Bonds() {
  const { state, ledger, prices, asOf, reload } = useStore();
  const bonds = useMemo(() => (ledger ? buildPositions(ledger, prices, state!.instruments, asOf) : []).filter((p) => p.inst.assetClass === 'bond' && p.side === 'long'), [ledger, prices, state, asOf]);
  const rows = useMemo(() => bonds.map((p) => {
    const b = specOf(p);
    const px = p.price ?? p.avgCost;
    if (!b || daysBetween(asOf, b.maturity) <= 0) return { p, px };
    const bill = !b.couponRate;
    const ytm = bill ? billYield(px, asOf, b.maturity).bondEquivalentYield : yieldToMaturity(b, asOf, px);
    const dc = durationConvexity({ ...b, freq: b.freq || 2 }, asOf, ytm);
    const ai = accruedInterest(b, asOf);
    const ytmCost = bill ? billYield(p.avgCost, p.lots[0]?.openDate ?? asOf, b.maturity).bondEquivalentYield : undefined;
    return { p, px, ytm, dc, ai, ytmCost, currentYield: b.couponRate ? b.couponRate / px : 0, years: daysBetween(asOf, b.maturity) / 365.25 };
  }), [bonds, asOf]);
  type R = (typeof rows)[number];

  const totals = useMemo(() => {
    let face = 0, mv = 0, wDur = 0, wYtm = 0, annual = 0;
    for (const r of rows) {
      face += r.p.qty;
      const v = (r.px / 100) * r.p.qty;
      mv += v;
      if (r.dc && r.ytm !== undefined) { wDur += r.dc.modified * v; wYtm += r.ytm * v; }
      annual += (r.p.qty * (r.p.inst.couponRate ?? 0)) / 100;
    }
    return { face, mv, dur: mv ? wDur / mv : 0, ytm: mv ? wYtm / mv : 0, annual };
  }, [rows]);

  const coupons = useMemo(() => {
    const specs = rows.map((r) => specOf(r.p)).map((b, i) => (b ? { ...b, symbol: rows[i].p.symbol } : null)).filter((x): x is BondSpec & { symbol: string } => !!x);
    return upcomingCoupons(specs, asOf, addDays(asOf, 366));
  }, [rows, asOf]);
  const byMonth = useMemo(() => {
    const m = new Map<string, { k: string; coupon: number; principal: number }>();
    for (let i = 0; i < 12; i++) {
      const d = new Date(`${asOf}T12:00:00Z`);
      d.setUTCMonth(d.getUTCMonth() + i, 1);
      const k = d.toISOString().slice(0, 7);
      m.set(k, { k, coupon: 0, principal: 0 });
    }
    for (const c of coupons) {
      const o = m.get(c.date.slice(0, 7));
      if (o) o[c.kind === 'coupon' ? 'coupon' : 'principal'] += c.amount;
    }
    return [...m.values()];
  }, [coupons, asOf]);

  const [yields, setYields] = useState<{ label: string; years: number; yield: number; change?: number }[]>([]);
  useEffect(() => { api.yields().then((y) => setYields(y.filter((x) => Number.isFinite(x.yield)))).catch(() => undefined); }, []);

  // window.prompt does not exist in the desktop app, so prices are typed in place
  const setPrice = async (p: Position, v: string) => {
    const n = Number(v);
    if (!v.trim() || !isFinite(n) || n <= 0 || n === p.price) return;
    await api.saveInstrument({ ...p.inst, manualPrice: n, manualPriceDate: asOf });
    await reload();
  };

  const cols: Col<R>[] = [
    { key: 'd', label: 'Bond', render: (r) => <span>{describeInstrument(r.p.inst)} <span className="badge">{r.p.inst.bondKind ?? 'bond'}</span></span>, sort: (r) => r.p.symbol },
    { key: 'face', label: 'Face', num: true, render: (r) => usd(r.p.qty, 0), sort: (r) => r.p.qty },
    { key: 'c', label: 'Coupon', num: true, render: (r) => `${num(r.p.inst.couponRate ?? 0, 3)}%`, sort: (r) => r.p.inst.couponRate ?? 0 },
    { key: 'm', label: 'Maturity', render: (r) => (r.p.inst.maturity ? `${usDate(r.p.inst.maturity)}` : '—'), sort: (r) => r.p.inst.maturity ?? '' },
    { key: 'cost', label: 'Cost', num: true, render: (r) => num(r.p.avgCost, 3), sort: (r) => r.p.avgCost },
    { key: 'px', label: 'Price', num: true, render: (r) => <input key={`${r.p.key}|${r.px}`} type="number" step="any" defaultValue={Number(r.px.toFixed(4))} title={r.p.inst.manualPriceDate ? `Manual price from ${usDate(r.p.inst.manualPriceDate)}; type a new one and press Enter` : 'Type the broker’s price (% of par) and press Enter'} style={{ width: 90, textAlign: 'right' }} onBlur={(e) => setPrice(r.p, e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />, sort: (r) => r.px },
    { key: 'ytm', label: 'YTM', num: true, title: 'Yield to maturity at the current price (T-bills: bond-equivalent yield)', render: (r) => (r.ytm !== undefined ? pct(r.ytm, 3) : '—'), sort: (r) => r.ytm ?? 0 },
    { key: 'cy', label: 'Cur. yld', num: true, render: (r) => (r.currentYield ? pct(r.currentYield, 2) : '—') },
    { key: 'dur', label: 'Mod. dur.', num: true, render: (r) => (r.dc ? num(r.dc.modified, 2) : '—'), sort: (r) => r.dc?.modified ?? 0 },
    { key: 'dv', label: 'DV01', num: true, title: 'Dollar value change for a 1 basis-point move in yield', render: (r) => (r.dc ? usd(r.dc.dv01) : '—') },
    { key: 'ai', label: 'Accrued', num: true, render: (r) => (r.ai ? usd(r.ai) : '—') },
    { key: 'mv', label: 'Value', num: true, render: (r) => usd((r.px / 100) * r.p.qty), sort: (r) => r.px * r.p.qty },
    { key: 'tax', label: 'Taxed by', title: 'Which governments tax the interest', render: (r) => { const f = !fedExemptInterest(r.p.inst); const c = !caExemptInterest(r.p.inst); return <span className="small">{f && c ? 'Fed + CA' : f ? 'Fed only' : c ? 'CA only' : 'Neither'}</span>; } },
  ];

  return (
    <div>
      <div className="grid g4" style={{ marginBottom: 12 }}>
        <Stat label="Face value" value={usd(totals.face, 0)} sub={`${rows.length} holding(s)`} />
        <Stat label="Market value" value={usd(totals.mv, 0)} />
        <Stat label="Weighted YTM" value={totals.mv ? pct(totals.ytm, 2) : '—'} sub={`Mod. duration ${num(totals.dur, 2)}`} />
        <Stat label="Annual coupon income" value={usd(totals.annual, 0)} sub="before tax; T-bill discount not included" />
      </div>
      <Card title="Bond holdings" sub="Bonds rarely have a free live quote: type the broker’s price (% of par) in the Price column.">
        <DataTable rows={rows} cols={cols} rowKey={(r) => r.p.key} initialSort={['m', 'asc']} empty={<>No bonds yet. Add a Treasury, T-bill, municipal, corporate bond or CD from Transactions → Add transaction → Bond.</>} />
      </Card>
      <div className="grid g2" style={{ marginTop: 12 }}>
        <Card title="Cash flows · next 12 months" sub="Coupons and principal from your holdings">
          {coupons.length ? (
            <div style={{ height: 240 }}>
              <ResponsiveContainer>
                <BarChart data={byMonth} margin={{ top: 8, right: 4, left: 4, bottom: 0 }}>
                  <CartesianGrid {...grid} />
                  <XAxis dataKey="k" {...axis} />
                  <YAxis {...axis} tickFormatter={compactUsd} width={56} />
                  <Tooltip {...tip} formatter={(v, n) => [usd(Number(v)), n === 'coupon' ? 'Coupons' : 'Principal']} />
                  <Bar dataKey="coupon" stackId="a" fill={SERIES[0]} isAnimationActive={false} />
                  <Bar dataKey="principal" stackId="a" fill={SERIES[2]} radius={[3, 3, 0, 0]} isAnimationActive={false} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          ) : <div className="empty">No coupon payments in the next 12 months.</div>}
          {coupons.length > 0 && <div className="legend"><span><i style={{ background: SERIES[0] }} />Coupons</span><span><i style={{ background: SERIES[2] }} />Principal at maturity</span></div>}
        </Card>
        <Card title="Treasury yield curve" sub="Cboe indexes via Yahoo: ^IRX (13-week), ^FVX, ^TNX, ^TYX">
          {yields.length ? (
            <div style={{ height: 240 }}>
              <ResponsiveContainer>
                <LineChart data={yields} margin={{ top: 8, right: 10, left: 4, bottom: 0 }}>
                  <CartesianGrid {...grid} />
                  <XAxis dataKey="label" {...axis} />
                  <YAxis {...axis} domain={['auto', 'auto']} tickFormatter={(v) => `${Number(v).toFixed(2)}%`} width={56} />
                  <Tooltip {...tip} formatter={(v) => [`${Number(v).toFixed(3)}%`, 'Yield']} />
                  <Line dataKey="yield" stroke={SERIES[0]} strokeWidth={2} dot={{ r: 4, fill: SERIES[0] }} isAnimationActive={false} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          ) : <div className="empty">Yields unavailable right now.</div>}
        </Card>
      </div>
      <div className="grid g2" style={{ marginTop: 12 }}>
        <BondCalc asOf={asOf} />
        <BillCalc asOf={asOf} />
      </div>
      <div style={{ marginTop: 12 }}>
        <Alert level="info">
          Tax treatment used: interest on US Treasury bills, notes and bonds is federally taxable but subtracted on California Schedule CA; Fannie Mae / Ginnie Mae / Freddie Mac interest is <i>not</i> CA-exempt (the “agency” type defaults to CA-taxable; set the CA-exempt override on a bond only if the Schedule CA instructions list that issuer as exempt); municipal bond interest is federally exempt and CA-exempt only when issued in California; corporate bonds and CDs are taxable by both.
          A T-bill’s discount is interest income (not capital gain) when it matures. Sources: <a href="https://www.irs.gov/publications/p550" target="_blank" rel="noreferrer">IRS Pub. 550</a>, <a href="https://www.ftb.ca.gov/forms/2024/2024-540-ca-instructions.html" target="_blank" rel="noreferrer">FTB 2024 Instructions for Schedule CA (540), line 2</a>, <a href="https://www.ftb.ca.gov/forms/2024/2024-540nr-ca-instructions.html" target="_blank" rel="noreferrer">FTB 2024 Schedule CA (540NR) instructions (GNMA/FNMA/FHLMC)</a>.
        </Alert>
      </div>
    </div>
  );
}

function BondCalc({ asOf }: { asOf: string }) {
  const [c, setC] = useState<number | undefined>(4.25);
  const [m, setM] = useState(addDays(asOf, 365 * 10));
  const [p, setP] = useState<number | undefined>(98.5);
  const [f, setF] = useState(2);
  const r = useMemo(() => {
    if (!p || !m || daysBetween(asOf, m) <= 0) return null;
    const b = { face: 100, couponRate: c ?? 0, freq: f, maturity: m };
    const y = yieldToMaturity(b, asOf, p);
    const dc = durationConvexity(b, asOf, y);
    const up = priceFromYield(b, asOf, y + 0.01) - accruedInterest(b, asOf);
    const dn = priceFromYield(b, asOf, y - 0.01) - accruedInterest(b, asOf);
    return { y, dc, ai: accruedInterest(b, asOf), up, dn };
  }, [c, m, p, f, asOf]);
  return (
    <Card title="Bond calculator" sub="Clean price → yield, duration, convexity (actual/actual)">
      <div className="form-grid">
        <Field label="Coupon %"><NumInput value={c} onChange={setC} /></Field>
        <Field label="Payments / year"><select value={f} onChange={(e) => setF(Number(e.target.value))}><option value={1}>1</option><option value={2}>2</option><option value={4}>4</option><option value={12}>12</option></select></Field>
        <Field label="Maturity"><input type="date" value={m} onChange={(e) => setM(e.target.value)} /></Field>
        <Field label="Clean price (% of par)"><NumInput value={p} onChange={setP} /></Field>
      </div>
      {r && (
        <div className="kv" style={{ marginTop: 10 }}>
          <span>Yield to maturity</span><span>{pct(r.y, 3)}</span>
          <span>Macaulay / modified duration</span><span>{num(r.dc.macaulay, 2)} / {num(r.dc.modified, 2)}</span>
          <span>Convexity</span><span>{num(r.dc.convexity, 2)}</span>
          <span>Accrued interest per $100</span><span>{num(r.ai, 4)}</span>
          <span>Price if yields +1% / −1%</span><span>{num(r.up, 3)} / {num(r.dn, 3)}</span>
        </div>
      )}
    </Card>
  );
}

function BillCalc({ asOf }: { asOf: string }) {
  const [p, setP] = useState<number | undefined>(99);
  const [m, setM] = useState(addDays(asOf, 91));
  const r = p && daysBetween(asOf, m) > 0 ? billYield(p, asOf, m) : null;
  return (
    <Card title="T-bill calculator" sub="Price per $100 → discount and bond-equivalent yield">
      <div className="form-grid">
        <Field label="Price per $100"><NumInput value={p} onChange={setP} /></Field>
        <Field label="Maturity"><input type="date" value={m} onChange={(e) => setM(e.target.value)} /></Field>
      </div>
      {r && (
        <div className="kv" style={{ marginTop: 10 }}>
          <span>Days to maturity</span><span>{r.days}</span>
          <span>Bank discount yield</span><span>{pct(r.discountYield, 3)}</span>
          <span>Bond-equivalent yield</span><span>{pct(r.bondEquivalentYield, 3)}</span>
          <span>CA tax on the discount</span><span>None (US obligation)</span>
        </div>
      )}
      <div className="src" style={{ marginTop: 8 }}>Formulas: TreasuryDirect, “Understanding pricing and interest rates”.</div>
    </Card>
  );
}
