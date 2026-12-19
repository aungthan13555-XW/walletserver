# X-Wallet V9.5 — Requested targeted fixes

Based on the supplied V9.4 project. Changes are limited to the latest three requests.

1. Google Translate has been removed, not merely hidden: the page-level loader/bridge that downloaded translate.google.com is removed from all HTML pages. The native X-Wallet language selector and its existing in-app I18N dictionary remain. The existing dictionary covers English, French, Korean and Italian on the wallet shell; child-page text only changes where those pages already have native translations. No external Google translation is used.
2. Featured Pools desktop layout now uses a deterministic full-width horizontal scroller like mobile. Removed the delayed desktop width-measurement script that could calculate a collapsed width before card sizing settled. Cards are rendered synchronously; live USD prices replace a neutral dash when cache/REST/WebSocket data arrives. No made-up prices are displayed.
3. Removed the blue border/focus ring from the Wallet 1/VIP account trigger while preserving its click and dropdown functionality.
4. Added a navy-only transition cover during iframe page changes, with no logo/splash, and avoided reloading the iframe when the user selects the page already open. This prevents a white blank frame from showing while a destination page loads.

No database, balance, deposit, withdrawal, commission, authentication, or trade execution logic was intentionally modified.

Validation: archive integrity, changed-file checks, and inline JavaScript syntax checks are performed locally. Live Railway/device browser verification is not included.
