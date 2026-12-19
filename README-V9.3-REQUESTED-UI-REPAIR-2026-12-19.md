# X-Wallet V9.3 — requested UI repair (2026-12-19)

Base archive: `X-Wallet-Railway-V9.2-WINDOWS-COMPATIBLE-20261219.zip` supplied in this conversation.

## Targeted changes
1. Startup screen: centered artwork and vertically centered Create/Login controls directly below it; desktop no longer offsets the artwork and controls to the right or overlaps them.
2. Desktop Trade: retains the 50/50 Buy/Sell and chart columns; chart content is lowered within its own panel and the chart panel stretches to the left panel's grid-row height. Mobile layout rules are not intentionally changed.
3. Language: retains the existing shared `nexbit_language` / Google translation bridge for the currently supported languages (English, French, Korean, Italian), while hiding Google Translate's visible banner/toolbar and top-page offset on all app pages. The existing wallet-page native `data-i18n` dictionary remains intact.
4. Public homepage logo: uses centered `contain` sizing so the same brand asset is not cropped differently between desktop and mobile.
5. Featured Pools: price values are now rendered in each card from the existing live price update callback; card click continues to open `/wallet.html?view=market` without a coin filter, i.e. Market → All.
6. Page paint: app pages and iframe backgrounds are forced to the site's dark background to prevent white flashes while content initializes.

## Scope
No server/backend, database, deposit, balance, trade execution, order, reward, or authentication logic was intentionally changed. No unrelated features were intentionally removed.

## Validation
- ZIP integrity checked.
- Inline JavaScript syntax checked with Node.js for the modified core pages.
- Live Railway/browser acceptance testing has not been performed. Verify desktop and mobile startup, language switching, Trade panel alignment, live Featured Pools prices, and Market → All navigation after deployment.
