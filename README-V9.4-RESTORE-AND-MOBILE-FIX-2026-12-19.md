# X-Wallet V9.4 targeted restoration

Based on the supplied V9.3 Windows-compatible project.

Changes in this repair:
- Removed the V9.3 global splash sizing override that unintentionally changed both desktop and mobile startup artwork dimensions.
- Restored the homepage logo image fit to the V9.2 setting and applied the navy page canvas to transparent marketing iframe pages.
- Changed only the desktop startup Login Wallet button position; mobile splash artwork dimensions and button layout remain on the V9.2 rules.
- Kept live Featured Pools price data and replaced the fragile wrapping layout with a fixed two-row card header so price values remain visible on mobile and desktop.
- Added an early navy canvas style to in-app pages to prevent white flashes during iframe navigation. Existing route navigation and market default All filter are preserved.
- No backend, wallet balance, deposit, withdrawal, trade execution, database, or authentication logic was intentionally changed.

Validation: ZIP integrity/CRC and JavaScript syntax checks are run during packaging. Browser/production Railway acceptance still requires deployment testing.
