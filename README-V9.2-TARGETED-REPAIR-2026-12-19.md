# X-Wallet V9.2 targeted repair

Base: the user-uploaded `X-Wallet-Railway-Full-v9-LOGO-CENTER-CLICK-UNLOCK-FIX-20261219(2).zip`.

Changes limited to requested UI/navigation areas:
1. Startup uses the supplied desktop and mobile splash artwork; buttons are horizontal under the artwork and synchronously hide Create New Wallet when a passcode already exists.
2. Account nickname/VIP header is hidden while splash or passcode lock is active.
3. Shared language setting is bridged to all app iframe pages using the same stored language (Google Translate element is loaded only for French/Korean/Italian; it requires network access and browser acceptance testing).
4. Welcome bonus modal uses the site's deep navy-blue palette.
5. Desktop Trade uses equal 50/50 columns; mobile layout rules are unchanged.
6. Passcode background no longer uses the external candlestick image; it uses #080f20.
7. Wallet app brand mark uses the supplied silver X-wallet mark with matching navy harmonization.
8. Home hero X-wallet image uses the supplied silver wallet artwork.
9. Featured Pool cards navigate to Market and pass the selected symbol; supported symbols are pre-filtered on the Market page.

No server, database, deposit-address, wallet balance, or trade execution logic was intentionally changed.

Validation still required on Railway: live passcode creation/login, language switch across pages, desktop/mobile layout, and Featured Pools deep links.
