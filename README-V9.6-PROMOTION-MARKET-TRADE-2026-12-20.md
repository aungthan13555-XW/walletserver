# X-Wallet V9.6 — Promotion Center and Responsive UI Update

Base: user-provided `X-Wallet-Railway-V9.5-UNIFIED-APP-REPAIR-20261219(1).zip`.

## Included changes
- Added an English Promotion entry beside the Welcome Bonus banner.
- Added a Promotion Center with dedicated detail views for VIP Levels & Rewards, Invite Friends, Daily Check-in, Lucky Roulette, and Special Events.
- Added the user-provided promotional posters as local static assets under `public/assets/promotions/` so they ship with the app and remain available after redeploys.
- Added the full English campaign copy supplied by the user, including the VIP 1–10 deposit/reward/rebate schedule, referral eligibility, seven-day check-in schedule, roulette rules, and Special Events copy.
- Connected activity buttons to the existing wallet VIP, Invite Friends/Referral, Daily Check-in, and Lucky Roulette panels rather than creating replacement reward logic.
- Removed only the Price Alerts and Connect Wallet items from the top-right account dropdown.
- Compactened the mobile Market table to fit its existing columns within the viewport without horizontal blank space; desktop styles remain unchanged.
- Standardized Order Book column alignment using the same three-column grid on desktop and mobile, and normalized the mobile Order Book width.
- Updated wallet splash button visibility to recognize both existing local passcode keys and the initialized-wallet marker; server-synced passcodes also update the splash buttons.

## Preserved
- Existing Express single-app deployment model, `package.json`, Railway start command, backend proxy, database, and existing environment variable names.
- Existing balance, deposit, withdrawal, trade execution, commission, and check-in reward handlers; no financial calculations or reward-credit endpoints were intentionally changed.

## Important limitations / acceptance checks
- The current project stores some passcode state client-side and includes existing server synchronization. This UI change does not replace that legacy security architecture with server-issued authenticated sessions.
- VIP reward eligibility and crediting continue to use the existing wallet VIP implementation. The new Promotion page displays the campaign schedule and links to that existing panel; it does not silently change the backend definition of qualifying deposits.
- The app should be tested on Railway with existing user accounts before public release, especially passcode restoration, mobile Market columns, Order Book sizing, and the four linked activity panels.
