# X-Wallet v8 follow-up fixes — 2026-12-19

Applied only the requested follow-up UI changes to the v7 home/startup/passcode base:

1. Full-viewport startup artwork with landscape artwork on desktop and portrait artwork on mobile; the former square image tile is hidden.
2. Passcode create/confirm/unlock overlay fills the viewport and is above all app chrome; wallet navigation/header are hidden while locked.
3. Desktop dashboard BTC/USDT market list and filter row are centered and width-aligned to the Featured Pools 1180px content column; mobile rules are left intact.
4. Desktop Trade Buy/Sell panel and K-line panel use an even 50/50 grid and stretch to equal height; mobile layout rules remain unchanged.

No deposit address generation, address selection, API, wallet balance, trading, or market data logic was edited.

Validation: archive integrity and JavaScript syntax checks are performed separately. A live Railway/browser acceptance test is still required.
