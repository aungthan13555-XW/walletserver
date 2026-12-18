# X-Wallet V9.3 Targeted Hotfix — 2026-12-19

Based on the previously supplied V9.2 targeted repair package. Only the follow-up items requested on 2026-12-19 were changed.

1. Desktop startup: move Create/Login buttons below the centered splash artwork; mobile splash positioning is not changed.
2. Mobile Featured Pools: route card taps through the parent wallet router to `/pages/market.html?asset=SYMBOL`, preserving the selected asset.
3. Referral Rewards / Invite Friends / Price Alerts modal surfaces: restore the X-Wallet deep navy/blue palette.
4. Account header: remove the blue open/focus outline around the Wallet/VIP trigger while retaining the menu and its actions.
5. Routed iframe pages: set the initial page canvas and iframe background to the site's navy color to prevent white flashes during navigation.

No backend, database, wallet accounting, deposit/withdraw execution, trading logic, or unrelated features were intentionally changed.

Validation performed: ZIP contents and key patch markers checked; inline script syntax scan performed. Live Railway/browser interaction testing has not been performed.
