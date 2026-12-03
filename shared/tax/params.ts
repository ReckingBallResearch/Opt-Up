// Tax parameters by year. Every number carries a source. Users can override any value in Settings.
import type { FilingStatus } from '../types';

export interface Source { label: string; url: string; note?: string }

export interface FedParams {
  year: number;
  rates: number[]; // marginal rates, lowest first
  /** Lower bounds of brackets 2..n (bracket 1 starts at 0). */
  thresholds: Record<FilingStatus, number[]>;
  standardDeduction: Record<FilingStatus, number>;
  /** Additional standard deduction per condition (age 65+ or blind). */
  additionalStd: { married: number; unmarried: number };
  /** Maximum zero-rate and 15%-rate amounts for qualified dividends / net capital gain. */
  capGain0Max: Record<FilingStatus, number>;
  capGain15Max: Record<FilingStatus, number>;
  niitRate: number;
  niitThreshold: Record<FilingStatus, number>;
  addlMedicareRate: number;
  addlMedicareThreshold: Record<FilingStatus, number>;
  capitalLossLimit: Record<FilingStatus, number>;
  salt: { cap: number; mfsCap: number; threshold: number; mfsThreshold: number; floor: number; mfsFloor: number; phaseRate: number };
  sources: Source[];
}

export interface CaParams {
  year: number;
  /** True when FTB has not yet published this year's indexed amounts and prior-year values are used. */
  estimated: boolean;
  rates: number[];
  thresholds: Record<FilingStatus, number[]>;
  standardDeduction: Record<FilingStatus, number>;
  personalCredit: Record<FilingStatus, number>;
  dependentCredit: number;
  seniorCredit: number;
  blindCredit: number;
  /** Federal AGI above which exemption credits phase out ($6 per credit per $2,500, or $1,250 if MFS). */
  phaseoutAgi: Record<FilingStatus, number>;
  mhstThreshold: number;
  mhstRate: number;
  capitalLossLimit: Record<FilingStatus, number>;
  sources: Source[];
}

const IRS_2026: Source = { label: 'IRS Rev. Proc. 2025-32 (tax year 2026 inflation adjustments)', url: 'https://www.irs.gov/pub/irs-drop/rp-25-32.pdf' };
const IRS_2025: Source = { label: 'IRS Rev. Proc. 2024-40 (tax year 2025 inflation adjustments)', url: 'https://www.irs.gov/pub/irs-drop/rp-24-40.pdf' };
const IRS_OBBB: Source = {
  label: 'IRS IR-2025-103: 2026 adjustments incl. One Big Beautiful Bill (2025 standard deduction as amended)',
  url: 'https://www.irs.gov/newsroom/irs-releases-tax-inflation-adjustments-for-tax-year-2026-including-amendments-from-the-one-big-beautiful-bill',
};
const IRS_SCHD: Source = { label: 'IRS Instructions for Schedule D (capital loss limit, carryover worksheet)', url: 'https://www.irs.gov/instructions/i1040sd' };
const IRS_NIIT: Source = { label: 'IRS: Net Investment Income Tax (statutory thresholds, not indexed)', url: 'https://www.irs.gov/individuals/net-investment-income-tax' };
const SALT_SRC: Source = {
  label: 'SALT cap (IRC §164(b)(7) as amended by OBBBA) — secondary source; verify against IRS Schedule A instructions',
  url: 'https://kiplinger.com/taxes/salt-deduction-gets-an-update-for-2026-taxes',
};
const CA_2025: Source = {
  label: 'California 2025 rate schedules, standard deduction, exemption credits & phase-outs (Western CPE 2025 Federal–California Desk Reference, matching FTB 540/540NR booklet excerpts)',
  url: 'https://www.ftb.ca.gov/forms/2025/2025-540-tax-rate-schedules.pdf',
  note: 'FTB site blocks automated download; figures cross-checked against FTB booklet/CalFile page excerpts.',
};
const CA_CALFILE: Source = { label: 'FTB CalFile qualifications 2025 (exemption credit phase-out AGI)', url: 'https://www.ftb.ca.gov/online/calFile/Qualifications.shtml' };

const FED_RATES = [0.1, 0.12, 0.22, 0.24, 0.32, 0.35, 0.37];
const CA_RATES = [0.01, 0.02, 0.04, 0.06, 0.08, 0.093, 0.103, 0.113, 0.123];

const niitThreshold: Record<FilingStatus, number> = { single: 200_000, hoh: 200_000, mfj: 250_000, mfs: 125_000 };
const capLoss: Record<FilingStatus, number> = { single: 3000, hoh: 3000, mfj: 3000, mfs: 1500 };

export const FED: Record<number, FedParams> = {
  2025: {
    year: 2025,
    rates: FED_RATES,
    thresholds: {
      single: [11_925, 48_475, 103_350, 197_300, 250_525, 626_350],
      mfj: [23_850, 96_950, 206_700, 394_600, 501_050, 751_600],
      mfs: [11_925, 48_475, 103_350, 197_300, 250_525, 375_800],
      hoh: [17_000, 64_850, 103_350, 197_300, 250_500, 626_350],
    },
    standardDeduction: { single: 15_750, mfs: 15_750, mfj: 31_500, hoh: 23_625 },
    additionalStd: { married: 1_600, unmarried: 2_000 },
    capGain0Max: { single: 48_350, mfs: 48_350, mfj: 96_700, hoh: 64_750 },
    capGain15Max: { single: 533_400, mfs: 300_000, mfj: 600_050, hoh: 566_700 },
    niitRate: 0.038,
    niitThreshold,
    addlMedicareRate: 0.009,
    addlMedicareThreshold: niitThreshold,
    capitalLossLimit: capLoss,
    salt: { cap: 40_000, mfsCap: 20_000, threshold: 500_000, mfsThreshold: 250_000, floor: 10_000, mfsFloor: 5_000, phaseRate: 0.3 },
    sources: [IRS_2025, IRS_OBBB, IRS_SCHD, IRS_NIIT, SALT_SRC],
  },
  2026: {
    year: 2026,
    rates: FED_RATES,
    thresholds: {
      single: [12_400, 50_400, 105_700, 201_775, 256_225, 640_600],
      mfj: [24_800, 100_800, 211_400, 403_550, 512_450, 768_700],
      mfs: [12_400, 50_400, 105_700, 201_775, 256_225, 384_350],
      hoh: [17_700, 67_450, 105_700, 201_750, 256_200, 640_600],
    },
    standardDeduction: { single: 16_100, mfs: 16_100, mfj: 32_200, hoh: 24_150 },
    additionalStd: { married: 1_650, unmarried: 2_050 },
    capGain0Max: { single: 49_450, mfs: 49_450, mfj: 98_900, hoh: 66_200 },
    capGain15Max: { single: 545_500, mfs: 306_850, mfj: 613_700, hoh: 579_600 },
    niitRate: 0.038,
    niitThreshold,
    addlMedicareRate: 0.009,
    addlMedicareThreshold: niitThreshold,
    capitalLossLimit: capLoss,
    salt: { cap: 40_400, mfsCap: 20_200, threshold: 505_000, mfsThreshold: 252_500, floor: 10_000, mfsFloor: 5_000, phaseRate: 0.3 },
    sources: [IRS_2026, IRS_OBBB, IRS_SCHD, IRS_NIIT, SALT_SRC],
  },
};

const CA2025: CaParams = {
  year: 2025,
  estimated: false,
  rates: CA_RATES,
  thresholds: {
    single: [11_079, 26_264, 41_452, 57_542, 72_724, 371_479, 445_771, 742_953],
    mfs: [11_079, 26_264, 41_452, 57_542, 72_724, 371_479, 445_771, 742_953],
    mfj: [22_158, 52_528, 82_904, 115_084, 145_448, 742_958, 891_542, 1_485_906],
    hoh: [22_173, 52_530, 67_716, 83_805, 98_990, 505_208, 606_251, 1_010_417],
  },
  standardDeduction: { single: 5_706, mfs: 5_706, mfj: 11_412, hoh: 11_412 },
  personalCredit: { single: 153, mfs: 153, hoh: 153, mfj: 306 },
  dependentCredit: 475,
  seniorCredit: 153,
  blindCredit: 153,
  phaseoutAgi: { single: 252_203, mfs: 252_203, hoh: 378_310, mfj: 504_411 },
  mhstThreshold: 1_000_000,
  mhstRate: 0.01,
  capitalLossLimit: capLoss,
  sources: [CA_2025, CA_CALFILE],
};

export const CA: Record<number, CaParams> = {
  2025: CA2025,
  // FTB had not published 2026 indexed amounts when this was built: 2025 values used and flagged as estimates.
  2026: { ...CA2025, year: 2026, estimated: true },
};

export const SUPPORTED_YEARS = Object.keys(FED).map(Number).sort();

/** Get params for a year; falls back to the nearest available year (flagged as estimated). */
export function fedParams(year: number, overrides?: Partial<FedParams>): FedParams & { fallback: boolean } {
  const y = nearest(year, Object.keys(FED).map(Number));
  return { ...FED[y], ...(overrides ?? {}), year, fallback: y !== year };
}

export function caParams(year: number, overrides?: Partial<CaParams>): CaParams & { fallback: boolean } {
  const y = nearest(year, Object.keys(CA).map(Number));
  const p = CA[y];
  return { ...p, ...(overrides ?? {}), year, estimated: p.estimated || y !== year, fallback: y !== year };
}

function nearest(y: number, ys: number[]): number {
  if (ys.includes(y)) return y;
  return ys.reduce((a, b) => (Math.abs(b - y) < Math.abs(a - y) ? b : a));
}
