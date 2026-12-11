# Opt-Up

A personal investment tracker that runs on your own computer: enter or import trades in stocks, ETFs, options, Treasuries, munis, corporate bonds and CDs. It keeps exact tax lots, shows charts and analytics, runs forecasts and allocation optimization, and prepares federal and California tax numbers (Form 8949, Schedule D, Form 6781, 1040 and 540 estimates).

All data stays in `data/opt-up.json` on your machine. Nothing is uploaded except quote requests to the market-data providers.

![Dashboard](docs/screenshots/dashboard.png)

## Mac app

Opt-Up installs like any other app in /Applications. It needs macOS 13 (Ventura) or newer.

**Without Terminal (recommended):** open this repository's **Releases** page on GitHub and download the newest `.dmg`: `arm64` for Apple silicon (M1 or later), `x64` for Intel. Open it and drag Opt-Up into Applications. The first time, macOS blocks it because it isn't from a registered developer: open it once, then click **Open Anyway** in System Settings → Privacy & Security. Every merge to `main` publishes a new build there, and the installed app updates itself: it checks Releases at start and every few hours, downloads a newer build in the background, and installs it when you quit (or right away if you click its notification). Your data is kept.

**Or build it yourself in Terminal:**

```bash
git clone https://github.com/ReckingBallResearch/Opt-Up.git
```

```bash
cd Opt-Up
```

```bash
bash install.sh
```

The installer sets up Node.js if you don't have it (it asks for your Mac password), builds the app, puts it in /Applications and opens it. The first build takes a few minutes. The app is signed on your own Mac, so macOS doesn't show the "unidentified developer" warning.

If this repository is private, the first `git clone` asks for your GitHub username and a password. For the password, paste a [personal access token](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens), not your GitHub password. A fine-grained token with read-only **Contents** access to this repository is enough. Git can save it in your macOS Keychain so you only enter it once ([GitHub: caching your credentials](https://docs.github.com/en/get-started/git-basics/caching-your-github-credentials-in-git)).

**To update:** run `git pull`, then `bash install.sh` again, in the `Opt-Up` folder. Your data is kept.

**Your data** is in `~/Library/Application Support/Opt-Up/data`. To move it from another computer, use **Settings → Backup & export → Download JSON** there, then **Import JSON…** in the Mac app. If you ran `npm run dev` in the same folder before installing, the installer copies that data into the app the first time.

## Run from source (Windows, Linux or Mac)

You need [Node.js](https://nodejs.org) 20 or newer.

```bash
npm install
```

```bash
npm run dev
```

Open http://127.0.0.1:5173. The API server runs on 127.0.0.1:5174 and only listens on your own machine.

To try the app with a sample portfolio first, without touching your real data:

```bash
npm run demo
```

Then open http://127.0.0.1:5174. The demo data lives in `data-demo/`. Run `npm run demo -- --reset` to re-seed it.

For a production-style run (one process, built UI):

```bash
npm run build
```

```bash
npm start
```

### Massive API key (optional)

Quotes, charts and option chains work without any key. A Massive key (formerly Polygon.io) adds end-of-day closes, a history fallback, option-contract lists, dividends/splits and Dec 31 closes for Section 1256 marks.

Add it in **Settings → Market data & API keys**, or set it as an environment variable before starting:

```bash
export MASSIVE_API_KEY=your_key_here
```

The key is stored only in `data/opt-up.json` (which git ignores). The free plan is limited to 5 requests a minute and the app queues requests to respect that. Raise the limit in Settings if you upgrade. Plan details: [massive.com/pricing](https://massive.com/pricing).

## What it does

| Area | Features |
|---|---|
| **Transactions** | Stocks, ETFs, funds, options (any OCC or broker format), Treasuries, T-bills, munis, corporates, CDs, dividends, interest, fees, deposits, splits, transfers in, return of capital. CSV import with column and action mapping (saved per broker), duplicate detection, CSV template and export. |
| **Tax lots** | FIFO, LIFO, HIFO, LOFO or specific-lot per sale. Option expiration, exercise and assignment roll premiums into stock basis or proceeds. Short sales, cash-settled index options, bond maturities (T-bill discount as interest, market discount, de minimis rule, muni premium), accrued interest. |
| **Wash sales** | IRS mode works across all your accounts, including IRAs (a loss replaced in an IRA is permanently disallowed). Purchased calls count as replacements. The holding period is tacked onto the replacement. Partial matches are supported. Broker mode shows what the 1099-B will show. |
| **Section 1256** | SPX, XSP, NDX, RUT, VIX and similar are treated as 60/40 and marked to market at year end (marks entered or fetched in Settings). |
| **Charts** | TradingView Lightweight Charts with candles, bars, Heikin-Ashi, line and area, plus a log scale. Indicators: SMA, EMA, WMA, Bollinger, VWAP, Donchian, RSI, MACD, Stochastic, ATR, OBV, volume and historical volatility, each with editable periods and colors. Drawing tools are a horizontal level and a trend line. You can compare symbols, show your own trades as markers and your cost basis as a line. Layouts save per symbol. |
| **Options** | Chain with locally computed IV and delta. Strategy builder with 11 templates or your own positions: payoff at expiration and at any date, IV shift, breakevens, max profit and loss, probability of profit, Greeks. Also your options track record. |
| **Bonds** | YTM, duration, convexity, DV01, accrued interest, 12-month cash-flow calendar, Treasury yield curve, bond and T-bill calculators. |
| **Performance** | Time-weighted return vs a benchmark, value vs money invested, drawdown, monthly-returns grid, Sharpe, Sortino, beta, alpha, VaR, realized P&L by year/term/symbol, and income. |
| **Forecast** | Portfolio Monte Carlo (lognormal or bootstrapped) with contributions, inflation and fee drag. For single symbols: lognormal cone, log-linear trend and Holt smoothing. |
| **Optimize** | Efficient frontier with per-holding caps and return shrinkage, max-Sharpe and min-variance portfolios, correlation matrix, rebalancing with estimated tax cost, tax-loss harvesting with a wash-sale guard and tax saved, lots about to turn long-term. |
| **Taxes** | Federal and California for 2025 and 2026 (Single by default; MFJ, MFS and HOH supported): W-2 inputs, deductions, NIIT, Additional Medicare tax, SALT cap, QDCG worksheet, Schedule D with carryovers, Form 8949 boxes A–F with codes W and B, Form 6781, reconciliation against each 1099-B, CA Schedule CA adjustments, CA exemption-credit phase-out and 1% tax over $1M, estimated payments and safe harbors, what-if, marginal rates, printable packet, CSV exports. |

![Taxes](docs/screenshots/taxes.png)
![Charts](docs/screenshots/charts.png)

## Quote speed and freshness (measured)

Measured from this project's benchmark (`npm run quote-bench`) on Dec 3, 2026 during US market hours. Run it yourself, because results depend on your network.

| Source | Key | Request time | Age of the price | Notes |
|---|---|---|---|---|
| Yahoo Finance chart endpoint | none | ~105–140 ms | 2–3 s for AAPL, MSFT, SPY, TSLA, QQQ | Indexes such as ^SPX are 15 min delayed. Unofficial endpoint. It returned HTTP 429 from a shared cloud IP, but works from a normal home connection. |
| Nasdaq.com API | none | ~2.0–4.3 s | 8–55 s | Flagged real-time, includes bid/ask. Unofficial endpoint. Option chains: AAPL returned 790 contracts across 25 expirations in ~1.5–2.5 s. |
| Massive free plan | yes | ~430–460 ms | end of day (previous close, ~35 h old at the time) | Index data and option Greeks/IV were not included on the free plan, so the app computes IV and Greeks itself from bid/ask. |

The two free live sources agreed within 0–1.2 basis points. The app tries Yahoo, then Nasdaq, then Finnhub (if you add a key), then Massive, and shows the source and freshness next to every quote. **Bottom line: free sources give near-real-time stock and ETF quotes (seconds old) and delayed index quotes. That is good enough to value a portfolio and plan trades, but not to time executions. Check prices in your broker before you trade.**

## How the tax numbers are built

- **Federal:** brackets, standard deduction and capital-gain breakpoints for 2025 and 2026 come from [Rev. Proc. 2024-40](https://www.irs.gov/pub/irs-drop/rp-24-40.pdf), [Rev. Proc. 2025-32](https://www.irs.gov/pub/irs-drop/rp-25-32.pdf) and [IR-2025-103](https://www.irs.gov/newsroom/irs-releases-tax-inflation-adjustments-for-tax-year-2026-including-amendments-from-the-one-big-beautiful-bill). The Tax Table midpoint rule applies under $100,000. NIIT follows [the IRS NIIT page](https://www.irs.gov/individuals/net-investment-income-tax), and Schedule D netting, the $3,000 limit and carryovers follow the [Schedule D instructions](https://www.irs.gov/instructions/i1040sd).
- **Lots, options, wash sales, 1256, T-bills:** [IRS Publication 550](https://www.irs.gov/publications/p550), the [Form 8949 instructions](https://www.irs.gov/instructions/i8949) and [Form 6781](https://www.irs.gov/forms-pubs/about-form-6781).
- **California:** capital gains are taxed as ordinary income ([FTB: Capital gains and losses](https://www.ftb.ca.gov/file/personal/income-types/capital-gains-and-losses.html)). US Treasury interest is subtracted and GNMA/FNMA/FHLMC interest is not ([Schedule CA (540) instructions](https://www.ftb.ca.gov/forms/2024/2024-540-ca-instructions.html), [540NR instructions](https://www.ftb.ca.gov/forms/2024/2024-540nr-ca-instructions.html)). The HSA deduction is added back ([FTB Pub. 1001](https://www.ftb.ca.gov/forms/2025/2025-1001-publication.pdf)). The wash-sale rule applies through R&TC §18031 ([code text](https://law.justia.com/codes/california/2005/rtc/18031-18044.html); [OTA, Appeal of L. Coleman](https://ota.ca.gov/wp-content/uploads/sites/54/2026/04/L.-Coleman.pdf)). Estimated payments are 30/40/0/30 ([2026 Form 540-ES instructions](https://www.ftb.ca.gov/forms/2026/2026-540-es-instructions.html)).
- Every bracket and amount, with its source, is in `shared/tax/params.ts` and on the app's **Taxes → Sources & method** tab.

## Caveats (read before filing)

1. **These are estimates for planning and for checking your tax software or preparer. They are not tax advice.** You file from your W-2, 1099-B, 1099-DIV and 1099-INT. Use the 8949 reconciliation table to explain every difference from your broker's figures.
2. **California 2026** rates, brackets and credits are not yet published by the FTB, so 2025 values are used and flagged "estimated" in the app. Update `shared/tax/params.ts` when the 2026 540 booklet is out. The CA 2025 figures came from a CPA desk reference that matches FTB booklet excerpts, because the FTB site blocks automated downloads. The CA joint personal credit is $306; one secondary source shows $307.
3. **SALT cap** amounts (2025–2026, as amended in 2025) come from a secondary source. Check them against the IRS Schedule A instructions.
4. **Wash sales on Section 1256 contracts** are off by default. Pub. 550 does not settle the question, and year-end marking makes it rarely matter. You can turn it on in Settings.
5. A design choice: when you buy several lots, the shares you still hold from the **same purchase** are not treated as a replacement for shares of that purchase you sold at a loss. This matches common broker practice.
6. Yahoo and Nasdaq endpoints are **unofficial** and can change or rate-limit without notice. Massive is the stable, documented fallback.
7. Forecasts and optimizer outputs are statistical models of past data, not predictions.
8. **AMT, the QBI deduction, self-employment tax, education/child credits and state credits beyond CA exemption credits are not calculated.** Enter them as credits or adjustments if they apply to you.

## Project layout

```
shared/        engine shared by server and UI (pure TypeScript, unit-tested)
  ledger.ts      tax-lot engine: lots, options lifecycle, wash sales, 1256, bonds
  tax/           federal + CA computation, sourced parameters, 8949/6781 builders
  analytics/     indicators, Black-Scholes/IV, bonds, portfolio/risk, Monte Carlo, optimizer
server/        Express API, local JSON store with rolling backups, market-data providers
src/           React UI (pages, charts, forms)
tests/         vitest suites (71 tests)
scripts/       quote benchmark, demo seeding, server bundling for the desktop app
desktop/       Electron entry point for the Mac app (install.sh builds it)
```

```bash
npm test
```

```bash
npm run typecheck
```

Backups: the app writes a backup to `data/backups/` at most every 10 minutes while you edit, and before every import or restore (it keeps the last 40). Settings → Backup & export can restore any backup, and also downloads or imports everything as one JSON file.
