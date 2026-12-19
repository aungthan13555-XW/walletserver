# X-Wallet V9.4 — Targeted root-cause fixes

Based on the supplied V9.3 project. Changes are limited to the issues reported in the 2026-12-19 follow-up.

1. Marketing iframe backgrounds are explicitly fixed to #080f20 in the parent and each marketing document, preventing transparent iframe canvases from falling back to white during first paint/reflow.
2. Google Translate banner elements are continuously hidden and page top offsets reset, while the existing translation engine and app language selector remain enabled.
3. Referral Rewards, Invite Friends, and Commission Wallet modal backgrounds are explicitly styled. The Invite Friends panel uses the actual `.referral-main-box` class.
4. Lucky Roulette close control is pinned to the upper-right with safe-area offsets and a high stacking layer on desktop and mobile. Existing close event is retained.
5. Featured Pools displays a USD price row, hydrates from the last successful market cache immediately, then replaces it with live REST/WebSocket prices. Sparkline placeholders are painted immediately and replaced by fetched chart data. No prices are fabricated.

No database, balance, deposit, withdrawal, commission, trading execution, or authentication logic was intentionally changed.

Validation: HTML/script source checks are performed locally; a live Railway browser test is not included.
