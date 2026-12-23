'use strict';

// Isolated QR-login API for the new frontend Railway service.
// Existing wallet/admin APIs continue to proxy to BACKEND_API_URL unchanged.
const express = require('express');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const admin = require('firebase-admin');

const router = express.Router();
router.use(express.json({ limit: '32kb' }));

let db = null;
let initError = null;
try {
  if (process.env.FIREBASE_SERVICE_ACCOUNT && process.env.FIREBASE_DATABASE_URL) {
    const raw = String(process.env.FIREBASE_SERVICE_ACCOUNT).trim();
    let serviceAccount;
    try { serviceAccount = JSON.parse(raw); }
    catch (_) { serviceAccount = JSON.parse(Buffer.from(raw, 'base64').toString('utf8')); }
    const appName = 'xwallet-qr-login';
    const existing = admin.apps.find(a => a.name === appName);
    const firebaseApp = existing || admin.initializeApp({
      credential: admin.credential.cert(serviceAccount),
      databaseURL: process.env.FIREBASE_DATABASE_URL
    }, appName);
    db = firebaseApp.database();
    console.info('[QR login] isolated QR v2 service initialized', JSON.stringify({
      databaseHost: (() => { try { return new URL(process.env.FIREBASE_DATABASE_URL).host; } catch (_) { return 'unparseable'; } })(),
      databaseNode: 'qrLoginChallengesV2',
      serviceVersion: 'qr-v2-isolated'
    }));
  } else {
    initError = 'firebase-environment-missing';
  }
} catch (err) {
  initError = err.message || 'firebase-initialization-failed';
  console.error('[QR login] Firebase initialization failed:', initError);
}

const TTL_MS = 180 * 1000;
const MAX_ATTEMPTS = 5;
const APPROVING_RECOVERY_MS = 15000;
const hash = value => crypto.createHash('sha256').update(String(value || '')).digest('hex');
const randomHex = (bytes = 32) => crypto.randomBytes(bytes).toString('hex');
function safeEqualHex(a, b) {
  try {
    const aa = Buffer.from(String(a || ''), 'hex');
    const bb = Buffer.from(String(b || ''), 'hex');
    return aa.length > 0 && aa.length === bb.length && crypto.timingSafeEqual(aa, bb);
  } catch (_) { return false; }
}
function safeUid(uid) {
  return typeof uid === 'string' && uid.length >= 2 && uid.length <= 512 && !/[.#$\[\]]/.test(uid) && !uid.includes('{{') && !uid.includes('}}');
}
async function verifyPassword(user, password) {
  // The wallet's current login password is stored at settings.loginPassword.
  // Use this single source of truth for QR approval and device management;
  // do not fall back to passwordHash, which may be stale after legacy updates.
  const currentLoginPassword = user && user.settings
    ? user.settings.loginPassword
    : null;
  if (currentLoginPassword === undefined || currentLoginPassword === null || currentLoginPassword === '') {
    return false;
  }
  const supplied = Buffer.from(String(password));
  const stored = Buffer.from(String(currentLoginPassword));
  return supplied.length > 0 &&
    supplied.length === stored.length &&
    crypto.timingSafeEqual(supplied, stored);
}
function qrLog(event, details = {}) {
  // Never log QR secrets, poll secrets, session tokens, passwords, or full UIDs.
  console.info('[QR login]', event, JSON.stringify(details));
}
function requireDb(res) {
  if (db) return true;
  res.status(503).json({ ok: false, error: 'qr-database-unavailable' });
  return false;
}


function validKey(value) { return /^[a-f0-9]{32,64}$/i.test(String(value || '')); }
function browserTabRef(browserKey, clientKey) {
  return db.ref(`qrLoginDesktopBrowsers/${browserKey}/tabs/${clientKey}`);
}
function browserCurrentRef(browserKey, clientKey) {
  return db.ref(`qrLoginDesktopBrowsers/${browserKey}/currentChallenges/${clientKey}`);
}
async function revokeSession(uid, sessionId, reason) {
  if (!uid || !sessionId) return;
  await db.ref(`users/${uid}/deviceSessions/${sessionId}`).transaction(current => {
    if (!current || current.status !== 'active') return;
    current.status = 'revoked';
    current.revokedAt = Date.now();
    current.revokeReason = reason || 'qr-challenge-invalidated';
    return current;
  }).catch(() => {});
}
async function supersedeChallenge(challengeId, reason) {
  const ref = db.ref(`qrLoginChallengesV2/${challengeId}`);
  const snap = await ref.once('value');
  const before = snap.val() || {};
  if (!before.status) return false;
  if (before.status === 'superseded') {
    if (before.uid && before.sessionId) await revokeSession(before.uid, before.sessionId, 'qr-challenge-superseded');
    if (validKey(before.browserKey) && validKey(before.clientKey)) {
      await browserTabRef(before.browserKey, before.clientKey).transaction(current => current && current.challengeId === challengeId ? null : current);
      await browserCurrentRef(before.browserKey, before.clientKey).transaction(current => current && current.challengeId === challengeId ? null : current);
    }
    return false;
  }
  if (['consumed', 'expired', 'locked'].includes(before.status)) {
    await ref.transaction(current => {
      if (!current || current.status !== before.status) return;
      delete current.scanTokenHash;
      delete current.pollTokenHash;
      current.invalidatedAt = current.invalidatedAt || Date.now();
      return current;
    });
    if (validKey(before.browserKey) && validKey(before.clientKey)) {
      await browserTabRef(before.browserKey, before.clientKey).transaction(current => {
        if (current && current.challengeId === challengeId) return null;
        return current;
      });
      await browserCurrentRef(before.browserKey, before.clientKey).transaction(current => {
        if (current && current.challengeId === challengeId) return null;
        return current;
      });
    }
    return false;
  }
  const tx = await ref.transaction(current => {
    if (!current || current.status === 'consumed' || current.status === 'superseded') return;
    if (!['pending', 'approving', 'approved'].includes(current.status)) return;
    current.status = 'superseded';
    current.supersededAt = Date.now();
    current.supersededReason = reason || 'replaced';
    delete current.scanTokenHash;
    delete current.pollTokenHash;
    return current;
  });
  const after = (tx.snapshot && tx.snapshot.val()) || {};
  if (after.status === 'superseded') {
    qrLog('QR_CHALLENGE_SUPERSEDED', {
      challengeId: String(challengeId).slice(0, 8),
      browserTag: validKey(after.browserKey) ? hash(after.browserKey).slice(0, 8) : '',
      clientTag: validKey(after.clientKey) ? hash(after.clientKey).slice(0, 8) : '',
      reason: String(after.supersededReason || reason || 'replaced').slice(0, 100)
    });
    if (after.uid && after.sessionId) await revokeSession(after.uid, after.sessionId, 'qr-challenge-superseded');
    if (validKey(after.browserKey) && validKey(after.clientKey)) {
      await browserTabRef(after.browserKey, after.clientKey).transaction(current => {
        if (current && current.challengeId === challengeId) return null;
        return current;
      });
      await browserCurrentRef(after.browserKey, after.clientKey).transaction(current => {
        if (current && current.challengeId === challengeId) return null;
        return current;
      });
    }
  }
  return after.status === 'superseded';
}
async function activateBrowserSession(browserKey, clientKey, uid, sessionId, challengeId) {
  const activeRef = db.ref(`qrLoginDesktopBrowsers/${browserKey}/activeSessions/${clientKey}`);
  let previous = null;
  const tx = await activeRef.transaction(current => {
    previous = current && typeof current === 'object' ? current : null;
    return { uid, sessionId, challengeId, updatedAt: Date.now() };
  });
  if (!tx.committed) return false;
  if (previous && previous.sessionId &&
      (previous.sessionId !== sessionId || previous.uid !== uid)) {
    await revokeSession(previous.uid, previous.sessionId, 'replaced-by-new-session-on-same-browser');
    if (previous.challengeId) await supersedeChallenge(previous.challengeId, 'newer-login-on-same-browser');
  }
  const verify = await activeRef.once('value');
  const active = verify.val() || {};
  if (active.uid !== uid || active.sessionId !== sessionId) {
    await revokeSession(uid, sessionId, 'superseded-by-newer-session-on-same-browser');
    return false;
  }
  return true;
}
async function isActiveBrowserSession(browserKey, clientKey, uid, sessionId) {
  const activeRef = db.ref(`qrLoginDesktopBrowsers/${browserKey}/activeSessions/${clientKey}`);
  const snap = await activeRef.once('value');
  const active = snap.val() || {};
  if (active.uid === uid && active.sessionId === sessionId) return true;

  // Backward compatibility for device sessions created before active-session
  // pointers became tab-scoped. A valid session token is still required by
  // /session-check; migrate only when the legacy pointer matches this exact
  // UID/session pair and does not name a different tab.
  const legacySnap = await db.ref(`qrLoginDesktopBrowsers/${browserKey}/activeSession`).once('value');
  const legacy = legacySnap.val() || {};
  if (legacy.uid !== uid || legacy.sessionId !== sessionId ||
      (legacy.clientKey && legacy.clientKey !== clientKey)) return false;
  const migrated = await activeRef.transaction(current => {
    if (current && (current.uid !== uid || current.sessionId !== sessionId)) return;
    return { uid, sessionId, challengeId: legacy.challengeId || '', updatedAt: Date.now(),
      migratedFromLegacy: true };
  });
  const verified = (migrated.snapshot && migrated.snapshot.val()) || {};
  return migrated.committed && verified.uid === uid && verified.sessionId === sessionId;
}
async function ensureActiveBrowserSession(browserKey, clientKey, uid, sessionId, challengeId) {
  const snap = await db.ref(`qrLoginDesktopBrowsers/${browserKey}/activeSessions/${clientKey}`).once('value');
  const active = snap.val() || {};
  if (active.uid === uid && active.sessionId === sessionId) return true;
  if (active.uid || active.sessionId) return false;
  return activateBrowserSession(browserKey, clientKey, uid, sessionId, challengeId);
}
async function revokeOtherSessionsForBrowser(uid, browserKey, clientKey, keepSessionId) {
  const ref = db.ref(`users/${uid}/deviceSessions`);
  const snap = await ref.once('value');
  const sessions = snap.val() || {};
  const updates = {};
  for (const [id, session] of Object.entries(sessions)) {
    if (id !== keepSessionId && session && session.status === 'active' &&
        session.browserKey === browserKey && session.clientKey === clientKey) {
      updates[`${id}/status`] = 'revoked';
      updates[`${id}/revokedAt`] = Date.now();
      updates[`${id}/revokeReason`] = 'replaced-by-new-qr-login-on-same-browser';
    }
  }
  if (Object.keys(updates).length) await ref.update(updates);
}
async function currentPointerMatches(challengeId, browserKey, clientKey) {
  const [tabSnap, browserSnap] = await Promise.all([
    browserTabRef(browserKey, clientKey).once('value'),
    browserCurrentRef(browserKey, clientKey).once('value')
  ]);
  const tabPointer = tabSnap.val() || {};
  const browserPointer = browserSnap.val() || {};
  const matches = tabPointer.challengeId === challengeId && tabPointer.clientKey === clientKey &&
    browserPointer.challengeId === challengeId && browserPointer.clientKey === clientKey;
  if (!matches) {
    qrLog('QR_DESKTOP_POINTER_MISMATCH', {
      challengeId: String(challengeId).slice(0, 8),
      browserTag: hash(browserKey).slice(0, 8),
      clientTag: hash(clientKey).slice(0, 8),
      tabChallengeTag: hash(tabPointer.challengeId || '').slice(0, 8),
      browserChallengeTag: hash(browserPointer.challengeId || '').slice(0, 8),
      tabClientMatches: tabPointer.clientKey === clientKey,
      browserClientMatches: browserPointer.clientKey === clientKey
    });
  }
  return matches;
}
async function clearPointerIfCurrent(challengeId, browserKey, clientKey) {
  if (!validKey(browserKey) || !validKey(clientKey)) return;
  await Promise.all([
    browserTabRef(browserKey, clientKey).transaction(current => {
      if (current && current.challengeId === challengeId) return null;
      return current;
    }),
    browserCurrentRef(browserKey, clientKey).transaction(current => {
      if (current && current.challengeId === challengeId) return null;
      return current;
    })
  ]);
}

router.get('/health', (_req, res) => res.json({ ok: true, service: 'xwallet-qr-login', database: !!db }));

router.post('/create', async (req, res) => {
  if (!requireDb(res)) return;
  try {
    const { browserKey, clientKey } = req.body || {};
    if (!validKey(browserKey) || !validKey(clientKey)) {
      return res.status(400).json({ ok: false, error: 'invalid-desktop-identity' });
    }
    const id = randomHex(16);
    const scanSecret = randomHex(32);
    const pollSecret = randomHex(32);
    const createdAt = Date.now();
    const expiresAt = createdAt + TTL_MS;
    const challengeRef = db.ref(`qrLoginChallengesV2/${id}`);
    await challengeRef.set({
      status: 'pending', scanTokenHash: hash(scanSecret), pollTokenHash: hash(pollSecret),
      browserKey, clientKey, challengeId: id, createdAt, expiresAt, attempts: 0
    });
    const verifySnap = await challengeRef.once('value');
    const verify = verifySnap.val() || {};
    if (verify.status !== 'pending' || verify.browserKey !== browserKey || verify.clientKey !== clientKey ||
        !safeEqualHex(verify.scanTokenHash, hash(scanSecret)) ||
        !safeEqualHex(verify.pollTokenHash, hash(pollSecret))) {
      await challengeRef.remove().catch(() => {});
      return res.status(503).json({ ok: false, error: 'qr-challenge-write-not-confirmed' });
    }

    const tabRef = browserTabRef(browserKey, clientKey);
    const browserRef = browserCurrentRef(browserKey, clientKey);
    let displacedBrowserChallengeId = '';
    const browserTx = await browserRef.transaction(current => {
      displacedBrowserChallengeId = current && current.challengeId && current.challengeId !== id
        ? String(current.challengeId) : '';
      return { challengeId: id, clientKey, updatedAt: createdAt, expiresAt };
    });
    if (!browserTx.committed || !browserTx.snapshot || browserTx.snapshot.val().challengeId !== id) {
      await supersedeChallenge(id, 'browser-current-challenge-conflict');
      return res.status(409).json({ ok: false, error: 'qr-desktop-browser-conflict' });
    }
    let displacedTabChallengeId = '';
    const tabTx = await tabRef.transaction(current => {
      displacedTabChallengeId = current && current.challengeId && current.challengeId !== id
        ? String(current.challengeId) : '';
      return { challengeId: id, updatedAt: createdAt, lastSeenAt: createdAt, expiresAt, browserKey, clientKey };
    });
    if (!tabTx.committed || !tabTx.snapshot || tabTx.snapshot.val().challengeId !== id) {
      await supersedeChallenge(id, 'desktop-tab-pointer-conflict');
      return res.status(409).json({ ok: false, error: 'qr-desktop-tab-conflict' });
    }
    const displaced = new Set([displacedTabChallengeId, displacedBrowserChallengeId].filter(x => x && x !== id));
    for (const oldId of displaced) await supersedeChallenge(oldId, 'new-qr-created-on-same-browser');
    if (!(await currentPointerMatches(id, browserKey, clientKey))) {
      await supersedeChallenge(id, 'newer-qr-won-browser-pointer-race');
      return res.status(409).json({ ok: false, error: 'qr-desktop-browser-conflict' });
    }

    res.set('Cache-Control', 'no-store');
    qrLog('QR_CREATED', { challengeId: id.slice(0, 8), browserTag: hash(browserKey).slice(0, 8),
      clientTag: hash(clientKey).slice(0, 8), replacedPrevious: displaced.size > 0, expiresAt, ttl: TTL_MS });
    return res.json({ ok: true, challengeId: id, qrPayload: `xwqr:${id}:${scanSecret}`,
      pollSecret, expiresAt, ttl: TTL_MS, browserKey, clientKey });
  } catch (e) {
    console.error('[QR login] create failed:', e.message);
    return res.status(500).json({ ok: false, error: 'qr-create-failed' });
  }
});

router.post('/retire', async (req, res) => {
  if (!requireDb(res)) return;
  try {
    const { challengeId, pollSecret, browserKey, clientKey } = req.body || {};
    if (!/^[a-f0-9]{32}$/i.test(String(challengeId || '')) || !/^[a-f0-9]{64}$/i.test(String(pollSecret || '')) ||
        !validKey(browserKey) || !validKey(clientKey)) {
      return res.status(400).json({ ok: false, error: 'invalid-request' });
    }
    const ref = db.ref(`qrLoginChallengesV2/${challengeId}`);
    const snap = await ref.once('value');
    const challenge = snap.val() || {};
    if (challenge.browserKey !== browserKey || challenge.clientKey !== clientKey ||
        !safeEqualHex(hash(pollSecret), challenge.pollTokenHash)) {
      return res.json({ ok: true, retired: false });
    }
    const pointerRef = browserTabRef(browserKey, clientKey);
    await pointerRef.transaction(current => {
      if (current && current.challengeId === challengeId) return null;
      return current;
    });
    const retired = await supersedeChallenge(challengeId, 'desktop-tab-closed-or-qr-modal-closed');
    return res.json({ ok: true, retired });
  } catch (e) {
    console.error('[QR login] retire failed:', e.message);
    return res.status(500).json({ ok: false, error: 'qr-retire-failed' });
  }
});

router.post('/approve', async (req, res) => {
  if (!requireDb(res)) return;
  try {
    const { qrPayload, uid, deviceLabel, walletName, avatarUrl } = req.body || {};
    const match = /^xwqr:([a-f0-9]{32}):([a-f0-9]{64})$/i.exec(String(qrPayload || ''));
    if (!match || !safeUid(String(uid || ''))) {
      return res.status(400).json({ ok: false, error: 'invalid-approval-request' });
    }
    const challengeId = match[1];
    const scanSecret = match[2];
    const uidValue = String(uid);
    const uidTag = hash(uidValue).slice(0, 10);
    const challengeRef = db.ref(`qrLoginChallengesV2/${challengeId}`);
    qrLog('QR_APPROVE_REQUEST', {
      challengeId: challengeId.slice(0, 8), uidTag,
      browserTag: 'pending-read', clientTag: 'pending-read'
    });
    const existingSnap = await challengeRef.once('value');
    const existing = existingSnap.val() || {};
    qrLog('QR_APPROVE_CHALLENGE_READ', {
      challengeId: challengeId.slice(0, 8), uidTag,
      status: existing.status || 'missing',
      hasScanHash: !!existing.scanTokenHash,
      browserKeyValid: validKey(existing.browserKey),
      clientKeyValid: validKey(existing.clientKey),
      expiresAt: Number(existing.expiresAt || 0)
    });

    if (existing.status === 'superseded') {
      qrLog('QR_APPROVE_REJECTED', { challengeId: challengeId.slice(0, 8), uidTag, reason: 'qr-superseded' });
      await supersedeChallenge(challengeId, 'superseded-qr-reuse-attempt');
      return res.status(409).json({ ok: false, error: 'qr-superseded' });
    }
    if (!validKey(existing.browserKey) || !validKey(existing.clientKey) ||
        !(await currentPointerMatches(challengeId, existing.browserKey, existing.clientKey))) {
      qrLog('QR_APPROVE_REJECTED', { challengeId: challengeId.slice(0, 8), uidTag, reason: 'desktop-pointer-mismatch' });
      await supersedeChallenge(challengeId, 'not-current-desktop-browser-challenge');
      return res.status(409).json({ ok: false, error: 'qr-superseded' });
    }
    if (!safeEqualHex(hash(scanSecret), existing.scanTokenHash)) {
      qrLog('QR_APPROVE_REJECTED', { challengeId: challengeId.slice(0, 8), uidTag, reason: 'invalid-qr-token' });
      return res.status(401).json({ ok: false, error: 'invalid-qr-token' });
    }
    const phoneUserSnap = await db.ref(`users/${uidValue}`).once('value');
    if (!phoneUserSnap.exists()) {
      qrLog('QR_APPROVE_REJECTED', { challengeId: challengeId.slice(0, 8), uidTag, reason: 'qr-phone-user-not-found' });
      return res.status(404).json({ ok: false, error: 'qr-phone-user-not-found' });
    }
    qrLog('QR_APPROVE_PHONE_UID_CONFIRMED', { challengeId: challengeId.slice(0, 8), uidTag });
    if (existing.status !== 'pending') {
      const reason = existing.status === 'approving' ? 'qr-authorization-processing'
        : (existing.status === 'approved' || existing.status === 'consumed') ? 'qr-already-approved'
        : existing.status === 'expired' || Number(existing.expiresAt || 0) <= Date.now() ? 'qr-expired'
        : existing.status === 'locked' ? 'too-many-attempts' : 'qr-state-conflict';
      return res.status(409).json({ ok: false, error: reason });
    }
    if (Number(existing.expiresAt || 0) <= Date.now()) {
      await challengeRef.transaction(current => {
        if (current && current.status === 'pending') { current.status = 'expired'; current.expiredAt = Date.now(); return current; }
      });
      await clearPointerIfCurrent(challengeId, existing.browserKey, existing.clientKey);
      return res.status(409).json({ ok: false, error: 'qr-expired' });
    }

    const sessionId = randomHex(16);
    const sessionToken = hash(`xwqr-device-session:${scanSecret}:${uidValue}`);
    const approvedAt = Date.now();
    qrLog('QR_APPROVE_PRE_TRANSACTION', {
      challengeId: challengeId.slice(0, 8), uidTag, status: existing.status,
      browserTag: hash(existing.browserKey).slice(0, 8),
      clientTag: hash(existing.clientKey).slice(0, 8)
    });
    // Firebase Admin RTDB may invoke the transaction updater once with a null
    // local cache even though the preceding server read returned this challenge.
    // Seed only that first local callback from the verified snapshot. Firebase
    // still performs its server-side compare and retries with the authoritative
    // value if another request changed the record in the meantime.
    let seededReservationFromVerifiedRead = false;
    const tx = await challengeRef.transaction(current => {
      if (current == null && !seededReservationFromVerifiedRead) {
        seededReservationFromVerifiedRead = true;
        current = JSON.parse(JSON.stringify(existing));
        qrLog('QR_APPROVE_TX_LOCAL_CACHE_SEEDED', {
          challengeId: challengeId.slice(0, 8), phase: 'reservation'
        });
      }
      if (!current || current.status !== 'pending' || current.browserKey !== existing.browserKey ||
          current.clientKey !== existing.clientKey || Number(current.expiresAt || 0) <= Date.now() ||
          !safeEqualHex(hash(scanSecret), current.scanTokenHash)) return;
      current.status = 'approving';
      current.uid = uidValue;
      current.sessionId = sessionId;
      current.sessionTokenHash = hash(sessionToken);
      current.approvedAt = approvedAt;
      return current;
    });
    const reservationSnapshot = (tx.snapshot && tx.snapshot.val()) || {};
    qrLog('QR_APPROVE_RESERVATION_RESULT', {
      challengeId: challengeId.slice(0, 8), uidTag,
      committed: !!tx.committed, status: reservationSnapshot.status || 'missing',
      hasSessionId: !!reservationSnapshot.sessionId,
      uidMatches: reservationSnapshot.uid === uidValue
    });
    if (!tx.committed) {
      const latest = reservationSnapshot;
      const error = latest.status === 'superseded' ? 'qr-superseded'
        : latest.status === 'approving' ? 'qr-authorization-processing'
        : latest.status === 'approved' || latest.status === 'consumed' ? 'qr-already-approved'
        : latest.status === 'expired' || Number(latest.expiresAt || 0) <= Date.now() ? 'qr-expired'
        : latest.status === 'locked' ? 'too-many-attempts'
        : latest.status === 'pending' ? 'qr-transaction-not-committed'
        : 'qr-state-conflict';
      return res.status(409).json({ ok: false, error });
    }

    if (!(await currentPointerMatches(challengeId, existing.browserKey, existing.clientKey))) {
      await supersedeChallenge(challengeId, 'desktop-tab-changed-during-approval');
      return res.status(409).json({ ok: false, error: 'qr-superseded' });
    }

    const device = {
      status: 'active', tokenHash: hash(sessionToken), createdAt: approvedAt,
      label: String(deviceLabel || 'Desktop browser').slice(0, 100),
      userAgent: String(req.headers['user-agent'] || '').slice(0, 240),
      browserKey: existing.browserKey, clientKey: existing.clientKey, challengeId
    };
    try {
      await db.ref(`users/${uidValue}/deviceSessions/${sessionId}`).set(device);
      await db.ref(`users/${uidValue}/walletClientProfile`).update({
        walletName: String(walletName || 'Wallet 1').slice(0, 48),
        avatarUrl: String(avatarUrl || '').slice(0, 2048),
        updatedAt: approvedAt
      });

      if (!(await currentPointerMatches(challengeId, existing.browserKey, existing.clientKey))) {
        await revokeSession(uidValue, sessionId, 'qr-replaced-during-approval');
        await supersedeChallenge(challengeId, 'desktop-tab-changed-before-approval-commit');
        return res.status(409).json({ ok: false, error: 'qr-superseded' });
      }

      const commitReadSnap = await challengeRef.once('value');
      const commitRead = commitReadSnap.val() || {};
      qrLog('QR_APPROVE_PRE_COMMIT', {
        challengeId: challengeId.slice(0, 8), uidTag,
        status: commitRead.status || 'missing',
        sessionMatches: commitRead.sessionId === sessionId
      });
      let seededCommitFromVerifiedRead = false;
      const commitTx = await challengeRef.transaction(current => {
        if (current == null && !seededCommitFromVerifiedRead) {
          seededCommitFromVerifiedRead = true;
          current = JSON.parse(JSON.stringify(commitRead));
          qrLog('QR_APPROVE_TX_LOCAL_CACHE_SEEDED', {
            challengeId: challengeId.slice(0, 8), phase: 'final-commit'
          });
        }
        if (!current || current.status !== 'approving' || current.uid !== uidValue ||
            current.sessionId !== sessionId || current.browserKey !== existing.browserKey ||
            current.clientKey !== existing.clientKey || Number(current.expiresAt || 0) <= Date.now()) return;
        current.status = 'approved';
        current.approvedCommittedAt = Date.now();
        return current;
      });
      const committed = (commitTx.snapshot && commitTx.snapshot.val()) || {};
      qrLog('QR_APPROVE_COMMIT_RESULT', {
        challengeId: challengeId.slice(0, 8), uidTag,
        committed: !!commitTx.committed, status: committed.status || 'missing',
        sessionMatches: committed.sessionId === sessionId
      });
      if (!commitTx.committed || committed.status !== 'approved' || committed.sessionId !== sessionId) {
        await revokeSession(uidValue, sessionId, 'qr-approval-commit-failed');
        await supersedeChallenge(challengeId, 'approval-commit-conflict');
        const commitError = committed.status === 'superseded' ? 'qr-superseded'
          : committed.status === 'approving' ? 'qr-final-commit-not-confirmed' : 'qr-state-conflict';
        qrLog('QR_APPROVE_REJECTED', {
          challengeId: challengeId.slice(0, 8), uidTag, reason: commitError,
          status: committed.status || 'missing'
        });
        return res.status(409).json({ ok: false, error: commitError });
      }
      if (!(await currentPointerMatches(challengeId, existing.browserKey, existing.clientKey))) {
        await revokeSession(uidValue, sessionId, 'qr-replaced-after-approval');
        await supersedeChallenge(challengeId, 'desktop-tab-changed-after-approval');
        return res.status(409).json({ ok: false, error: 'qr-superseded' });
      }
      const browserSessionActivated = await activateBrowserSession(existing.browserKey, existing.clientKey, uidValue, sessionId, challengeId);
      if (!browserSessionActivated) {
        await supersedeChallenge(challengeId, 'newer-session-won-same-browser');
        return res.status(409).json({ ok: false, error: 'qr-session-replaced-by-newer-login' });
      }
      await revokeOtherSessionsForBrowser(uidValue, existing.browserKey, existing.clientKey, sessionId);
      qrLog('QR_APPROVE_SUCCESS', { challengeId: challengeId.slice(0, 8), uidTag,
        browserTag: hash(existing.browserKey).slice(0, 8), clientTag: hash(existing.clientKey).slice(0, 8),
        sessionId: sessionId.slice(0, 8) });
    } catch (writeError) {
      await revokeSession(uidValue, sessionId, 'qr-approval-write-failed');
      await challengeRef.transaction(current => {
        if (!current || current.status !== 'approving' || current.sessionId !== sessionId) return;
        current.status = Number(current.expiresAt || 0) > Date.now() ? 'pending' : 'expired';
        delete current.uid; delete current.sessionId; delete current.sessionTokenHash; delete current.approvedAt;
        return current;
      }).catch(() => {});
      throw writeError;
    }

    res.set('Cache-Control', 'no-store');
    return res.json({ ok: true, approved: true, pending: false, message: 'desktop-authorized' });
  } catch (e) {
    console.error('[QR login] approve failed:', e.message);
    qrLog('QR_APPROVE_EXCEPTION', {
      message: String(e && e.message || 'unknown').slice(0, 180)
    });
    return res.status(500).json({ ok: false, error: 'qr-approval-failed' });
  }
});

router.post('/poll', async (req, res) => {
  if (!requireDb(res)) return;
  try {
    const { challengeId, pollSecret, browserKey, clientKey } = req.body || {};
    if (!/^[a-f0-9]{32}$/i.test(String(challengeId || '')) || !/^[a-f0-9]{64}$/i.test(String(pollSecret || '')) ||
        !validKey(browserKey) || !validKey(clientKey)) {
      return res.status(400).json({ ok: false, error: 'invalid-request' });
    }
    const ref = db.ref(`qrLoginChallengesV2/${challengeId}`);
    const snap = await ref.once('value');
    let challenge = snap.val() || {};
    if (challenge.browserKey !== browserKey || challenge.clientKey !== clientKey) {
      return res.status(403).json({ ok: false, error: 'qr-desktop-identity-mismatch' });
    }
    if (challenge.status === 'superseded') {
      await supersedeChallenge(challengeId, 'superseded-qr-poll-cleanup');
      return res.json({ ok: true, status: 'superseded' });
    }
    if (!(await currentPointerMatches(challengeId, browserKey, clientKey))) {
      await supersedeChallenge(challengeId, 'poll-no-longer-current');
      return res.json({ ok: true, status: 'superseded' });
    }
    if (!safeEqualHex(hash(pollSecret), challenge.pollTokenHash)) {
      return res.status(401).json({ ok: false, error: 'invalid-poll-token' });
    }

    if (challenge.status === 'pending' && Number(challenge.expiresAt || 0) <= Date.now()) {
      await ref.transaction(current => {
        if (current && current.status === 'pending' && Number(current.expiresAt || 0) <= Date.now()) {
          current.status = 'expired'; current.expiredAt = Date.now(); return current;
        }
      });
      const latest = await ref.once('value');
      challenge = latest.val() || {};
      if (challenge.status === 'expired') await clearPointerIfCurrent(challengeId, browserKey, clientKey);
    }

    // A stale "approving" record can only be completed when its exact session
    // exists and the same tab still owns the challenge. Expired/superseded states
    // are terminal and are never resurrected.
    if (challenge.status === 'approving' &&
        Date.now() - Number(challenge.approvedAt || 0) >= APPROVING_RECOVERY_MS) {
      const sessionRef = challenge.uid && challenge.sessionId
        ? db.ref(`users/${challenge.uid}/deviceSessions/${challenge.sessionId}`) : null;
      const sessionSnap = sessionRef ? await sessionRef.once('value') : null;
      const session = sessionSnap ? (sessionSnap.val() || {}) : {};
      const pointerCurrent = await currentPointerMatches(challengeId, browserKey, clientKey);
      if (pointerCurrent && session.status === 'active' &&
          safeEqualHex(session.tokenHash, challenge.sessionTokenHash)) {
        await ref.transaction(current => {
          if (current && current.status === 'approving' && current.sessionId === challenge.sessionId &&
              current.browserKey === browserKey && current.clientKey === clientKey &&
              Number(current.expiresAt || 0) > Date.now()) {
            current.status = 'approved'; current.approvedCommittedAt = Date.now(); return current;
          }
        });
      } else {
        await revokeSession(challenge.uid, challenge.sessionId, 'incomplete-qr-approval');
        await ref.transaction(current => {
          if (!current || current.status !== 'approving' || current.sessionId !== challenge.sessionId) return;
          current.status = Number(current.expiresAt || 0) > Date.now() ? 'pending' : 'expired';
          delete current.uid; delete current.sessionId; delete current.sessionTokenHash; delete current.approvedAt;
          return current;
        });
      }
      const refreshed = await ref.once('value');
      challenge = refreshed.val() || {};
    }

    if (challenge.status !== 'approved' && challenge.status !== 'consumed') {
      return res.json({ ok: true, status: challenge.status || 'missing' });
    }
    if (!(await currentPointerMatches(challengeId, browserKey, clientKey))) {
      await supersedeChallenge(challengeId, 'poll-final-current-pointer-check-failed');
      return res.json({ ok: true, status: 'superseded' });
    }
    if (!challenge.uid || !challenge.sessionId) {
      return res.status(409).json({ ok: false, error: 'qr-session-incomplete' });
    }
    const sessionRef = db.ref(`users/${challenge.uid}/deviceSessions/${challenge.sessionId}`);
    const sessionSnap = await sessionRef.once('value');
    const session = sessionSnap.val() || {};
    if (session.status !== 'active' || !safeEqualHex(session.tokenHash, challenge.sessionTokenHash) ||
        session.browserKey !== browserKey || session.clientKey !== clientKey ||
        !(await ensureActiveBrowserSession(browserKey, clientKey, challenge.uid, challenge.sessionId, challengeId))) {
      return res.status(409).json({ ok: false, error: 'qr-session-not-active' });
    }
    const userSnap = await db.ref(`users/${challenge.uid}`).once('value');
    if (!userSnap.exists()) {
      return res.status(409).json({ ok: false, error: 'qr-approved-user-not-found' });
    }
    const user = userSnap.val() || {};
    const profile = user.walletClientProfile || {};

    if (challenge.status === 'approved') {
      // The same Admin SDK cold-cache behavior can occur on the one-time
      // approved -> consumed transaction. Seed only the first null local
      // callback from a fresh, verified read; the server-side compare still
      // protects against a concurrent replacement or poll.
      const consumeReadSnap = await ref.once('value');
      const consumeRead = consumeReadSnap.val() || {};
      if (consumeRead.status !== 'approved' || consumeRead.uid !== challenge.uid ||
          consumeRead.sessionId !== challenge.sessionId ||
          !safeEqualHex(hash(pollSecret), consumeRead.pollTokenHash) ||
          consumeRead.browserKey !== browserKey || consumeRead.clientKey !== clientKey) {
        qrLog('QR_POLL_CONSUME_PRECHECK_FAILED', {
          challengeId: String(challengeId).slice(0, 8),
          status: consumeRead.status || 'missing',
          sessionMatches: consumeRead.sessionId === challenge.sessionId
        });
        return res.json({ ok: true, status: consumeRead.status || 'superseded' });
      }
      let seededConsumeFromVerifiedRead = false;
      const tx = await ref.transaction(current => {
        if (current == null && !seededConsumeFromVerifiedRead) {
          seededConsumeFromVerifiedRead = true;
          current = JSON.parse(JSON.stringify(consumeRead));
          qrLog('QR_POLL_TX_LOCAL_CACHE_SEEDED', {
            challengeId: String(challengeId).slice(0, 8), phase: 'consume'
          });
        }
        if (!current || current.status !== 'approved' || current.uid !== challenge.uid ||
            current.sessionId !== challenge.sessionId || !safeEqualHex(hash(pollSecret), current.pollTokenHash) ||
            current.browserKey !== browserKey || current.clientKey !== clientKey) return;
        current.status = 'consumed';
        current.consumedAt = Date.now();
        return current;
      });
      const latest = (tx.snapshot && tx.snapshot.val()) || {};
      qrLog('QR_POLL_CONSUME_RESULT', {
        challengeId: String(challengeId).slice(0, 8),
        committed: !!tx.committed, status: latest.status || 'missing',
        sessionMatches: latest.sessionId === challenge.sessionId
      });
      if (!tx.committed && !(latest.status === 'consumed' && latest.sessionId === challenge.sessionId)) {
        return res.json({ ok: true, status: latest.status || 'superseded' });
      }
      challenge = latest;
    }
    if (!(await currentPointerMatches(challengeId, browserKey, clientKey))) {
      await supersedeChallenge(challengeId, 'poll-pointer-changed-before-response');
      return res.json({ ok: true, status: 'superseded' });
    }
    await revokeOtherSessionsForBrowser(challenge.uid, browserKey, clientKey, challenge.sessionId);
    res.set('Cache-Control', 'no-store');
    qrLog('QR_POLL_RESULT', { challengeId: String(challengeId).slice(0, 8), status: 'approved',
      uidTag: hash(challenge.uid).slice(0, 10), sessionId: String(challenge.sessionId).slice(0, 8) });
    return res.json({
      ok: true, status: 'approved', uid: challenge.uid, sessionId: challenge.sessionId,
      profile: { wallet: user.wallet || '', name: profile.walletName || user.walletName || user.name || 'Wallet 1',
        avatarUrl: profile.avatarUrl || '' }
    });
  } catch (e) {
    console.error('[QR login] poll failed:', e.message);
    return res.status(500).json({ ok: false, error: 'qr-poll-failed' });
  }
});

router.post('/session-check', async (req, res) => {
  if (!requireDb(res)) return;
  try {
    const { uid, sessionId, sessionToken } = req.body || {};
    if (!safeUid(String(uid || '')) || !/^[a-f0-9]{32}$/i.test(String(sessionId || '')) || !/^[a-f0-9]{64}$/i.test(String(sessionToken || ''))) return res.status(400).json({ ok: false, valid: false });
    const ref = db.ref(`users/${uid}/deviceSessions/${sessionId}`);
    const snap = await ref.once('value');
    const session = snap.val() || {};
    let valid = session.status === 'active' && safeEqualHex(hash(sessionToken), session.tokenHash);
    if (valid && session.browserKey) {
      valid = await isActiveBrowserSession(session.browserKey, session.clientKey, String(uid), String(sessionId));
      if (!valid) await revokeSession(String(uid), String(sessionId), 'browser-session-pointer-mismatch');
    }
    if (valid) await ref.child('lastSeenAt').set(Date.now());
    return res.json({ ok: true, valid });
  } catch (e) { return res.status(500).json({ ok: false, valid: false }); }
});

router.post('/devices', async (req, res) => {
  if (!requireDb(res)) return;
  try {
    const { uid, password } = req.body || {};
    if (!safeUid(String(uid || '')) || !password) return res.status(400).json({ ok: false, error: 'invalid-request' });
    const snap = await db.ref(`users/${uid}`).once('value');
    const user = snap.val() || {};
    if (!await verifyPassword(user, password)) return res.status(401).json({ ok: false, error: 'incorrect-password' });
    const sessions = user.deviceSessions && typeof user.deviceSessions === 'object' ? user.deviceSessions : {};
    const devices = Object.entries(sessions).map(([id, value]) => ({ id, label: value.label || 'Device', createdAt: value.createdAt || 0, lastSeenAt: value.lastSeenAt || 0, status: value.status || 'revoked' }));
    return res.json({ ok: true, devices });
  } catch (e) { return res.status(500).json({ ok: false }); }
});

router.post('/revoke-device', async (req, res) => {
  if (!requireDb(res)) return;
  try {
    const { uid, password, sessionId } = req.body || {};
    if (!safeUid(String(uid || '')) || !/^[a-f0-9]{32}$/i.test(String(sessionId || '')) || !password) return res.status(400).json({ ok: false, error: 'invalid-request' });
    const userRef = db.ref(`users/${uid}`);
    const snap = await userRef.once('value');
    const user = snap.val() || {};
    if (!await verifyPassword(user, password)) return res.status(401).json({ ok: false, error: 'incorrect-password' });
    await userRef.child(`deviceSessions/${sessionId}`).update({ status: 'revoked', revokedAt: Date.now() });
    return res.json({ ok: true });
  } catch (e) { return res.status(500).json({ ok: false }); }
});

module.exports = router;
