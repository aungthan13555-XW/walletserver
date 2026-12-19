# Backend deployment note — referral and Plan commission repair

This folder contains the updated full backend `server.js` based on the backend copy bundled in the supplied V9.6 project.

Deploy this file to the **separate Railway backend API service**, not to the `TradeWalletServer` frontend service. Back up the currently running backend code and Firebase Realtime Database before replacing it. Keep the existing backend environment variables, Firebase credentials, and database URL unchanged.

The repair adds:
- First approved/successful recharge amount and inviter UID to `GET /api/referrals/:uid`.
- A shared client/backend Plan order ID: `/wallet/:uid/deduct` persists the provided `orderId` into `orders/plan`.
- `/api/plan/commission` verifies the exact stored order, owner, and amount before crediting the inviter.
- Each qualifying investment of at least $1,000 adds $50 claimable commission once per order.
- `/api/commission/claim` uses a Firebase transaction to move commission to the main balance once.

Do not deploy this backend file as the frontend service. Keep the frontend `BACKEND_API_URL` pointed at this backend service.
