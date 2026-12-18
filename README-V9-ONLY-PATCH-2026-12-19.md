# X-Wallet V9 targeted patch

Base: uploaded X-Wallet V9 backup only.

Changes are limited to: wallet-entry passcode-first rendering and centered splash; landing-page X-Wallet logo artwork; shared language propagation to embedded pages; navy bonus modal palette; desktop-only 50/50 Trade split; Featured Pools navigation to Market with selected symbol context.

No database schema, server routes, deposit address retrieval, or wallet transaction logic was intentionally modified. Mobile Trade layout rules were left intact.

Deploy as a full project replacement only after backing up the current Railway deployment and preserving its existing environment variables and PostgreSQL database.
