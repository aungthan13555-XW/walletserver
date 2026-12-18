# X-WALLET v7 — Home / Startup / Passcode / Chart Dropdown Fix

Base project: `X-Wallet-Railway-Full-v7-WALLET-TRADE-UI-FIX(1).zip`

## Only the requested changes were made

1. Desktop Home: hide the scrolling notice strip above Total Balance. Mobile rules are unchanged.
2. Desktop Home: align the `$25 Welcome Bonus` banner width to the Featured Pools container (1180px maximum, matching desktop container gutters). Mobile rules are unchanged.
3. Desktop Home: align the Featured Pools carousel to the first complete card and calculate a whole-card viewport width so cards are not visibly cropped at the left/right edges. Mobile rules are unchanged.
4. Startup: use the supplied `Gemini_Generated_Image_h9c8c0h9c8c0h9c8(1).png` artwork as the X-Wallet startup screen. On the app Home route (`/wallet.html?view=wallet`), the startup artwork fades out and the existing passcode UI opens.
5. Passcode: remove the automatic `123456` local passcode seed. A new browser profile with no saved passcode is required to create and confirm one before entering the app. Existing non-default saved passcodes remain in place and are requested for unlock. The legacy auto-seeded `123456` placeholder is treated as unconfigured and replaced by a new user-created passcode.
6. Trade chart: default the K-line symbol selector to BTC/USDT, list BTC/USDT first, and retain other Binance.US USDT pairs plus XAU/USD as selectable options. If the exchange-info request fails, BTC/USDT remains available.

## Files changed

- `public/wallet.html`
- `public/pages/dashboard.html`
- `public/pages/trade.html`
- `public/assets/xwallet-startup.png` (new supplied artwork)

No deposit address generation, receive-address API, deposit address display, or mobile dashboard/trade layout code was intentionally changed.

## Validation

- ZIP integrity checked after packaging.
- Inline JavaScript syntax checked with Node.js: 34 scripts, 0 syntax errors.
- Confirmed the new startup asset is referenced and included in the archive.
- Railway deployment and live browser acceptance tests have not been performed in this environment.
