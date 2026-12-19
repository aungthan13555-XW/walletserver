# X-Wallet V9.5 — Unified app and requested corrections

Base: user re-uploaded X-Wallet V9.4 archive. Architecture reference: user re-uploaded SEX-CHAT V21.2 archive.

## App architecture
X-Wallet is packaged and served as one Railway Express application (one `server.js`, one `package.json`, one deployable project), matching the supplied SEX-CHAT serving model. HTML page modules remain under `public/pages/` as internal app modules; this is intentional and avoids destructive concatenation of unrelated page logic into one giant HTML file. `/app` and `/app/*` resolve to the same wallet shell.

## Changes
1. Removed Google Translate loader code from all app pages. Language changes now use a local in-app dictionary bridge (English/French/Korean/Italian) and broadcast from the shell to the active same-origin page. The included phrase dictionary covers common navigation, market, and trading controls across all module pages, supports switching repeatedly among English/French/Korean/Italian without leaving old-language text behind, and applies to newly rendered matching labels. It is not yet a complete translation of every dynamic sentence or every long-form content block; those require additional page-specific dictionary entries.
2. Removed the blue outline/background/shadow around the Wallet 1 + VIP header trigger, including its menu-open state. Avatar, nickname, arrow, VIP text, and dropdown remain.
3. Added a tab-scoped passcode gate for all wallet shell routes. The shell does not load dashboard modules until a passcode has been created or unlocked. Direct module URLs redirect to the wallet shell. Existing passcode creation/unlock and wrong-attempt handling are retained.
4. Reduced Lucky Roulette wheel display size on desktop and mobile and pinned the close control to the upper-right safe area.
5. Fixed desktop Featured Pools to a horizontal, fixed-width carousel; card containers render immediately while live price data hydrates independently.

## Scope
No database schema, balance, deposit, withdrawal, commission, trade execution, provider API, or business calculation was intentionally changed.

## Important security note
The existing passcode is stored client-side by the original app. This patch enforces the requested user-interface gate for normal navigation, but it is not server-side authentication and cannot protect private financial APIs by itself. A real security boundary requires backend-issued sessions and server-side authorization.

## Validation
Archive integrity, HTML route guard presence, Google Translate loader removal, and JavaScript syntax are checked locally. Live Railway/browser/device acceptance is not included.
