# X-Wallet V9.2 — Requested Targeted Fixes (2026-12-19)

## Source baseline

This package was rebuilt from the user-uploaded archive:
`X-Wallet-Railway-V9.2-TARGETED-REPAIR-20261219(1).zip`

No V9.3, V9.4, V10, or V9 full backup was used as the source baseline.

## Targeted changes only

1. `public/pages/trade.html`
   - Desktop Buy/Sell and chart panels use an equal 50/50 grid.
   - Both panels stretch to equal height and width, with the chart/canvas clipped inside its own frame.
   - Mobile layout rules remain unchanged.

2. `public/pages/market.html`
   - Adds a fast Binance REST ticker snapshot in parallel with the existing CoinGecko fallback and WebSocket connection.
   - Market prices can render as soon as the REST snapshot returns; CoinGecko remains available for market-cap metadata/fallback.

3. `public/pages/dashboard.html`
   - Displays cached market data immediately, then requests Binance.US first with a 3.5-second timeout before CoinGecko fallback.
   - Featured Pools cards now open Market in the All view rather than navigating to a coin-specific view or Deposit.

4. `public/wallet.html`
   - Sets the app iframe's initial paint/background to the existing dark navy theme to avoid white blank-frame flashes.
   - Ensures a selected account-menu item closes the dropdown after its existing action handler runs.
   - Moves the Daily Check-in navigation row below the fixed mobile account header so the back arrow and title remain visible.
   - Raises the desktop startup artwork slightly without changing mobile splash artwork.

5. `public/pages/withdraw.html`
   - Reuses the persisted wallet UID so Withdraw checks the same account as Plan, Trade, and Deposit.
   - Adds a branded dark-blue Plan A requirement modal and a read-only eligibility preflight before submission.
   - Keeps the Withdraw button's normal blue gradient while temporarily preventing repeat clicks.

6. `backend-patch/server.js`
   - Adds a server-side Plan A gate before any withdrawal balance deduction.
   - After an approved withdrawal, the next withdrawal requires an A PLAN order for at least 500 USDT, created after that approved withdrawal and completed after its one-day duration.
   - Adds `GET /api/withdraw/eligibility?userId=...` for the front-end preflight.
   - The POST endpoint remains authoritative, so bypassing the browser check does not bypass the rule.

## Deployment note

The root `server.js` is the frontend proxy. The Plan A enforcement and eligibility endpoint live in `backend-patch/server.js`, which must be deployed to the API/backend Railway service (`crypto-management-production-5e04`) as part of the backend update. Deploying only the frontend will not activate server-side Plan A enforcement.

## Validation

- Source ZIP integrity verified before editing.
- Node syntax check passed for root `server.js` and `backend-patch/server.js`.
- 47 inline JavaScript blocks across the affected pages checked with `node --check`; zero syntax errors.
- Full archive integrity checked after packaging.
- Live Railway/browser testing has not been performed in this environment.

No database records or live user balances were modified during this code change.
