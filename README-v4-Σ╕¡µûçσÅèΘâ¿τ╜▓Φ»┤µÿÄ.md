# X-Wallet Railway Full v4 — targeted layout restoration

This package is based on the prior X-Wallet-Railway-Full-v3 project, the original `X-Wallet代码.zip`, and the original `广告网站.zip`. The original landing-page assets remain under `public/marketing/`; `public/index.html` remains the marketing Home page.

## v4 changes
- Adds Home to desktop and mobile wallet navigation; Home links to `/` (the original marketing landing page).
- Constrains the $25 Welcome Bonus banner to the centered wallet content width.
- Aligns the two deposit amount inputs in equal-width columns above Wallet Address, centered in a bounded form.
- Reorders Trade: Order Book first; Buy/Sell form and K-line chart side-by-side; existing market-data/holdings section remains below. On mobile, the form and chart stack vertically.
- Stabilizes Market width, category rows, table width, and responsive scrolling.
- Forces the Lucky Roulette close control above overlays and browser chrome.
- Does not intentionally change wallet balances, deposits, withdrawals, trade execution, plans, swaps, loan logic, bonus eligibility, or database records.

## Deploy
Use the same Railway `web` service and existing `BACKEND_API_URL`. Do not replace the separate Crypto-Management backend with this front-end package. Deploy the project root with the existing Railway project/service selection.

## Referral / QR status — important
The frontend reads `?ref=` and stores it as `invite_ref`, then calls `POST /api/bind-inviter` after a wallet UID is available. The v3 package contains a separate `backend-patch/server.js` implementation that atomically writes `users/{uid}.invitedBy` and repairs `referrals/{inviterId}/{uid}`. The Railway frontend service itself is only a proxy; it does not own the referral database. Therefore QR scanning alone is not proof of successful downline binding. The separate backend must actually be running the patched endpoint, the invited user and inviter must both exist in its database, and the relationship must be verified through `/api/referrals/{inviterUid}` or the admin/downline view. This package does not claim that live database verification has already occurred.
