# QR Login & Wallet Sync Fix Notes

## Root cause (from production screenshots)

1. Mobile approved challenge `e1608210` successfully (`QR_APPROVE_SUCCESS`).
2. ~20s later the desktop created a **new** challenge `3634ce00` (`QR_CREATE_VERIFIED` / `QR_CREATED`) and kept polling **that** new id.
3. Poll returned `{"ok":true,"status":"expired"}` for a challenge that was not the approved one, while the UI countdown still showed ~179–181s left for the **visible** QR.
4. Because the desktop never received `status:approved` + `uid` + `sessionId` for the challenge it was polling, wallet sync never started — even though the phone already showed success.

Contributing gaps in the old code:
- No `browserKey` / `clientKey` binding; refreshing QR did not supersede the previous challenge as a terminal state.
- Stale pollers / generations could race with a refreshed QR.
- Approve transaction used a local-cache seed that could interact badly with concurrent state.
- Same-device session replacement was not scoped by device id (risk of over/under-revoke).
- Desktop sync only pulled balance; not full orders/transactions/profile with hard UID consistency checks.

## Fixes by requirement

1. **QR generation** — `browserKey` (localStorage, per browser) + `clientKey` (sessionStorage, per tab). Creating a new QR supersedes older pending/approving challenges for the same browser+tab. Client aborts old pollers on refresh.
2. **Mobile approval** — Rejects `superseded` / non-current index entries; only the active QR can be approved.
3. **Server transaction** — Terminal states (`superseded`, `expired`, `consumed`, `revoked`, `locked`, `approved`) cannot transition back to `approving`/`approved`. No local-cache seed; transactions use `applyLocally:false`.
4. **Desktop login** — Poll returns UID/session only after genuine `approved`/`consumed`. Pending stays `pending` (not false `expired` while TTL remains). Stale superseded polls return `superseded` without credentials.
5. **Device sessions** — New approval revokes only active sessions with the **same** `browserKey`; other devices stay active.
6. **Wallet sync** — Poll includes wallet snapshot; dashboard `syncWalletBundle` confirms mobile UID = desktop UID = business DB UID, then pulls balance, `/api/sync` orders/transactions, and profile before clearing the handoff marker.

## Tests

```bash
npm test
```

All 8 automated cases covering requirements 1–6 + multi-tab isolation must pass.

## Deploy

Redeploy this frontend Railway service (the isolated `qr-login.js` router + updated `public/wallet.html` + `public/pages/dashboard.html`).
Business backend (`BACKEND_API_URL`) already exposes `/api/users/sync`, `/wallet/:uid/balance`, and `/api/sync/:uid` used by the handoff.
