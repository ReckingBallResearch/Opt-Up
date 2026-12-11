# Opt-Up

Personal investment tracker for stocks, options and bonds, with federal and California tax prep. The owner files Single in CA and federal. Three parts:

- `shared/`: the engine, pure TypeScript used by both server and UI. `ledger.ts` handles tax lots, the options lifecycle, wash sales, Section 1256 and bonds. `tax/` computes federal and California tax; every figure in `tax/params.ts` carries its source. `analytics/` holds indicators, Black-Scholes/IV, bonds, risk, Monte Carlo and the optimizer.
- `server/`: Express API. `store.ts` keeps one JSON file with rolling backups. `market/` holds the quote providers: Yahoo, then Nasdaq, then Finnhub, then Massive, plus Cboe for option chains.
- `src/`: React UI. Pages are in `src/pages`. Charts use TradingView Lightweight Charts (`src/charts/PriceChart.tsx`, `TimeChart.tsx`) and Recharts with the shared styles in `src/charts/rc.tsx`. Price-chart layout, indicator settings and presets are typed in `src/charts/chartConfig.ts` (new fields optional so old layouts load); `compute.ts` turns them into series. Indicators and chart settings are one shared set in `layouts._global`; `layouts[SYMBOL]` holds only that symbol's drawings and comparisons. Presets live in `presets` (`default:<TYPE>` keys hold a user's per-indicator defaults).
- Groups (user baskets): `shared/groups.ts` combines member bars (rebalanced weights or fixed shares); `server/groups.ts` serves them as `@ID` symbols in `/api/history` and `/api/quotes`, stored in `groups`.
- Navigation: Dashboard, Positions and Charts are the main pillars; Transactions sits under Positions; bond analytics are the Bonds tab of Positions (`#/bonds` redirects there).
- Uploaded price history: `shared/history.ts` parses CSV/JSON and tab text from `src/charts/fileText.ts` (spreadsheets via SheetJS, PDFs via pdf.js) and resamples/merges bars; `server/userHistory.ts` keeps one file per symbol in `<data>/history` and merges it into `/api/history`.

This repo is the source of truth. Edit here, commit, and get the change onto `main`. A merge to `main` runs `.github/workflows/mac-app.yml`, which publishes ready-made Mac apps (arm64 and x64 DMGs, signed ad hoc) on the repo's Releases page; plus zips that `desktop/updater.mjs` uses: the installed app checks the latest release, downloads a newer version in the background and swaps the bundle in on quit, so the owner never downloads updates by hand. The workflow sets the version to `0.1.<run number>`; keep versions rising and keep the zip assets, or installed apps stop updating. The updater reads Releases without a token, so it needs the repo to stay public. `install.sh` (`git pull && bash install.sh`) remains the local alternative.

## Where it runs
- **Mac app (Electron).** `desktop/main.mjs` loads `desktop/server.mjs`, which `scripts/bundle-server.mjs` builds from `server/index.ts` with esbuild. The server runs on 127.0.0.1:5180, or another free port if that one is taken, and the UI opens in a window. Data lives in `~/Library/Application Support/Opt-Up/data`. `install.sh` builds the app with electron-builder (output in `release/`), copies it to /Applications and signs it ad hoc. Electron 45 needs macOS 13 or newer and runs Node 24.
- **Dev:** `npm run dev` runs Vite on 5173 and the API on 5174, with data in `./data`.
- **Demo:** `npm run demo` uses fictional data in `data-demo/` and serves on 5174.
- **Windows/Linux:** `npm install`, then `npm run dev`.

## Rules for changes
- Options and lot accounting must stay exact. A change to `shared/ledger.ts` or `shared/tax/` needs a test in `tests/`, and `npm test` must pass.
- Tax figures come only from official sources (IRS, FTB, statute or regulation), with the URL in `params.ts`. Mark anything estimated as estimated. California 2026 uses the 2025 values until FTB publishes the 2026 booklet.
- Don't break saved data. `store.ts` `load()` merges the stored file over `empty()`, so new fields need defaults there. Never rename or drop fields that existing files rely on. Backups are `{version: 1, ...}` JSON, and Settings → Backup imports them.
- The server binds to 127.0.0.1 and refuses requests with any Host header other than 127.0.0.1, localhost or [::1]. Keep both protections.
- The desktop app runs the same server inside Electron:
  - No native modules and no `window.prompt` (Electron doesn't support it).
  - Links leave the app through `setWindowOpenHandler` and `will-navigate`.
  - The UI and server libraries are devDependencies on purpose. Vite and esbuild bundle them, so electron-builder ships no `node_modules`.
- API keys (Massive, Finnhub) live only in the data file or in the `MASSIVE_API_KEY` and `FINNHUB_API_KEY` environment variables. Never commit them.
- Charts use the dark palette `SERIES` in `src/format.ts`, signed numbers, a legend when there are 2+ series, and hover tooltips.

## Check a change
- `npm run typecheck`, `npm test`, `npx vite build`
- `npm run demo`, then open http://127.0.0.1:5174 to see the app with sample data.
- `npm run desktop` rebuilds the UI and the server bundle, then runs the Electron app.
