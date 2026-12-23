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

async function isChallengeCurrent(challengeId, challenge) {
  if (!challenge || !challenge.clientKey || !challenge.browserKey) return false;
  const [tabSnap, browserSnap] = await Promise.all([
    db.ref(`qrLoginDesktopClients/${challenge.clientKey}`).once('value'),
    db.ref(`qrLoginDesktopBrowsers/${challenge.browserKey}`).once('value')
  ]);
  const tab = tabSnap.val() || {};
  const browser = browserSnap.val() || {};
  const matches = pointer => pointer.challengeId === challengeId &&
    Number(pointer.clientSeq || 0) === Number(challenge.clientSeq || 0) &&
    (!pointer.clientKey || pointer.clientKey === challenge.clientKey) &&
    (!pointer.browserCreatedAt || Number(pointer.browserCreatedAt) === Number(challenge.browserCreatedAt || 0));
  return matches(tab) && matches(browser);
}

async function markChallengeSuperseded(challengeId, reason = 'replaced') {
  const ref = db.ref(`qrLoginChallengesV2/${challengeId}`);
  const tx = await ref.transaction(current => {
    if (!current || current.status === 'consumed' || current.status === 'superseded') return;
    if (['pending', 'approving', 'approved'].includes(current.status)) {
      current.status = 'superseded';
      current.supersededAt = Date.now();
      current.supersededReason = reason;
      return current;
    }
  });
  const latest = (tx.snapshot && tx.snapshot.val()) || {};
  if (latest.status === 'superseded' && latest.uid && latest.sessionId) {
    await db.ref(`users/${latest.uid}/deviceSessions/${latest.sessionId}`).update({
      status: 'revoked', revokedAt: Date.now(), revokeReason: 'qr-challenge-superseded'
    }).catch(() => {});
  }
  return latest;
}

async function revokeOtherSessionsForBrowser(uid, browserKeyHash, keepSessionId) {
  if (!browserKeyHash) return;
  const sessionsRef = db.ref(`users/${uid}/deviceSessions`);
  const snap = await sessionsRef.once('value');
  const sessions = snap.val() || {};
  const updates = {};
  const now = Date.now();
  for (const [id, session] of Object.entries(sessions)) {
    if (id !== keepSessionId && session && session.status === 'active' &&
        session.browserKeyHash === browserKeyHash) {
      updates[`${id}/status`] = 'revoked';
      updates[`${id}/revokedAt`] = now;
      updates[`${id}/revokeReason`] = 'replaced-by-new-qr-session';
    }
  }
  if (Object.keys(updates).length) await sessionsRef.update(updates);
}

router.get('/health', (_req, res) => res.json({ ok: true, service: 'xwallet-qr-login', database: !!db }));

router.post('/create', async (req, res) => {
  if (!requireDb(res)) return;
  try {
    const clientKey = String((req.body || {}).clientKey || '');
    const browserKey = String((req.body || {}).browserKey || '');
    const browserCreatedAt = Number((req.body || {}).browserCreatedAt || 0);
    const clientSeq = Number((req.body || {}).clientSeq || 0);
    if (!/^[a-f0-9]{32}$/i.test(clientKey) || !/^[a-f0-9]{32}$/i.test(browserKey) || !Number.isSafeInteger(browserCreatedAt) || browserCreatedAt < 1 || !Number.isSafeInteger(clientSeq) || clientSeq < 1) {
      return res.status(400).json({ ok: false, error: 'invalid-desktop-client' });
    }
    // Do not globally delete challenge records during QR creation: cleanup can
    // race with an approval in another browser tab. Expiry is enforced per challenge.

    const id = randomHex(16);
    const scanSecret = randomHex(32);
    const pollSecret = randomHex(32);
    const createdAt = Date.now();
    const expiresAt = createdAt + TTL_MS;
    const challengeRef = db.ref(`qrLoginChallengesV2/${id}`);
    await challengeRef.set({
      status: 'pending', scanTokenHash: hash(scanSecret), pollTokenHash: hash(pollSecret),
      clientKey, browserKey, browserCreatedAt, clientSeq, createdAt, expiresAt, attempts: 0
    });
    const verifySnap = await challengeRef.once('value');
    const verify = verifySnap.val() || {};
    if (verify.status !== 'pending' ||
        !safeEqualHex(verify.scanTokenHash, hash(scanSecret)) ||
        !safeEqualHex(verify.pollTokenHash, hash(pollSecret))) {
      console.error('[QR login] create verification failed:', JSON.stringify({
        challengeId: id.slice(0, 8), status: verify.status || 'missing',
        hasScanHash: !!verify.scanTokenHash, hasPollHash: !!verify.pollTokenHash
      }));
      await challengeRef.remove().catch(() => {});
      return res.status(503).json({ ok: false, error: 'qr-challenge-write-not-confirmed' });
    }
    // Tab pointer prevents stale requests from replacing a newer QR in the
    // same tab. Browser pointer makes tabs and close/reopen share one active QR.
    const activeRef = db.ref(`qrLoginDesktopClients/${clientKey}`);
    let previousTabChallengeId = '';
    const activeTx = await activeRef.transaction(current => {
      const previousSeq = Number(current && current.clientSeq || 0);
      if (previousSeq >= clientSeq) return;
      previousTabChallengeId = String(current && current.challengeId || '');
      return { challengeId: id, clientKey, clientSeq, updatedAt: Date.now() };
    });
    const activeValue = (activeTx.snapshot && activeTx.snapshot.val()) || {};
    if (!activeTx.committed || activeValue.challengeId !== id) {
      await challengeRef.update({ status: 'superseded', supersededAt: Date.now(), supersededReason: 'stale-tab-create' }).catch(() => {});
      return res.status(409).json({ ok: false, error: 'qr-create-superseded' });
    }
    const browserRef = db.ref(`qrLoginDesktopBrowsers/${browserKey}`);
    const previousBrowserSnap = await browserRef.once('value');
    const previousBrowser = previousBrowserSnap.val() || {};
    const browserTx = await browserRef.transaction(current => {
      if (current && Number(current.browserCreatedAt || 0) > browserCreatedAt) return;
      return { challengeId: id, clientKey, clientSeq, browserCreatedAt, updatedAt: Date.now() };
    });
    const browserValue = (browserTx.snapshot && browserTx.snapshot.val()) || {};
    if (!browserTx.committed || browserValue.challengeId !== id || browserValue.clientKey !== clientKey) {
      await markChallengeSuperseded(id, 'browser-pointer-create-conflict').catch(() => {});
      return res.status(409).json({ ok: false, error: 'qr-create-superseded' });
    }
    const previousIds = new Set([previousTabChallengeId, String(previousBrowser.challengeId || '')].filter(Boolean));
    // The browser pointer invalidates old tabs immediately; update their challenge
    // records too so old approving/approved requests cannot be recovered.
    for (const previousId of previousIds) {
      if (previousId !== id) await markChallengeSuperseded(previousId, 'newer-qr-created').catch(() => {});
    }
    qrLog('QR_CREATE_VERIFIED', { challengeId: id.slice(0, 8), status: verify.status });
    res.set('Cache-Control', 'no-store');
    qrLog('QR_CREATED', { challengeId: id.slice(0, 8), expiresAt, ttl: TTL_MS });
    res.set('Cache-Control', 'no-store');
    return res.json({ ok: true, challengeId: id, qrPayload: `xwqr:${id}:${scanSecret}`, pollSecret, expiresAt, ttl: TTL_MS, clientKey, browserKey, clientSeq });
  } catch (e) {
    console.error('[QR login] create failed:', e.message);
    return res.status(500).json({ ok: false, error: 'qr-create-failed' });
  }
});

router.post('/approve', async (req, res) => {
  if (!requireDb(res)) return;
  try {
    const { qrPayload, uid, deviceLabel, walletName, avatarUrl } = req.body || {};
    const match = /^xwqr:([a-f0-9]{32}):([a-f0-9]{64})$/i.exec(String(qrPayload || ''));
    // Possession of the short-lived, one-time QR secret from the already-open
    // wallet scanner is the approval. No second button or password is needed.
    if (!match || !safeUid(String(uid || ''))) {
      return res.status(400).json({ ok: false, error: 'invalid-approval-request' });
    }
    const challengeId = match[1];
    const scanSecret = match[2];
    const uidTag = hash(String(uid)).slice(0, 10);
    qrLog('QR_APPROVE_REQUEST', { challengeId: challengeId.slice(0, 8), uidTag });
    const challengeRef = db.ref(`qrLoginChallengesV2/${challengeId}`);
    const existingSnap = await challengeRef.once('value');
    const existing = existingSnap.val() || {};
    if (existing.clientKey) {
      const activeSnap = await db.ref(`qrLoginDesktopClients/${existing.clientKey}`).once('value');
      const active = activeSnap.val() || {};
      if (active.challengeId !== challengeId || Number(active.clientSeq || 0) !== Number(existing.clientSeq || 0)) {
        qrLog('QR_APPROVE_REJECTED', { challengeId: challengeId.slice(0, 8), uidTag, reason: 'qr-superseded' });
        return res.status(409).json({ ok: false, error: 'qr-superseded' });
      }
    }
    if (!safeEqualHex(hash(scanSecret), existing.scanTokenHash)) {
      qrLog('QR_APPROVE_REJECTED', {
        challengeId: challengeId.slice(0, 8), reason: existing.status ? 'scan-secret-mismatch' : 'challenge-record-or-secret-missing'
      });
      return res.status(401).json({ ok: false, error: 'invalid-qr-token' });
    }
    if (!await isChallengeCurrent(challengeId, existing)) {
      await markChallengeSuperseded(challengeId, 'approval-for-non-current-qr').catch(() => {});
      qrLog('QR_APPROVE_REJECTED', { challengeId: challengeId.slice(0, 8), uidTag, reason: 'qr-superseded' });
      return res.status(409).json({ ok: false, error: 'qr-superseded' });
    }

    // Recover a legacy/incomplete challenge whose token hashes and TTL are valid
    // but whose status field is absent. The scan secret must match before repair.
    if (!existing.status && Number(existing.expiresAt || 0) > Date.now()) {
      const normalized = await challengeRef.transaction(current => {
        if (!current || current.status ||
            !safeEqualHex(hash(scanSecret), current.scanTokenHash) ||
            Number(current.expiresAt || 0) <= Date.now()) return;
        current.status = 'pending';
        current.attempts = Number(current.attempts || 0);
        current.statusRecoveredAt = Date.now();
        return current;
      });
      const recovered = (normalized.snapshot && normalized.snapshot.val()) || {};
      if (normalized.committed && recovered.status === 'pending') {
        Object.assign(existing, recovered);
        qrLog('QR_STATUS_RECOVERED', { challengeId: challengeId.slice(0, 8), recovery: 'missing-status' });
      } else {
        qrLog('QR_STATUS_RECOVERY_FAILED', { challengeId: challengeId.slice(0, 8), status: recovered.status || 'missing' });
      }
    }

    // Make retries safe: the same phone UID may retry after a lost mobile response.
    if ((existing.status === 'approved' || existing.status === 'consumed') && existing.uid === String(uid)) {
      // The QR secret is one-time. Desktop polling remains retry-safe, but a
      // second phone scan must never report another successful authorization.
      qrLog('QR_APPROVE_DUPLICATE_REJECTED', { challengeId: challengeId.slice(0, 8), uidTag, status: existing.status });
      res.set('Cache-Control', 'no-store');
      return res.status(409).json({ ok: false, error: 'qr-already-approved' });
    }
    if (existing.status === 'approving' && existing.uid === String(uid)) {
      // Never recover an in-flight approval unless both browser and tab pointers
      // still identify this exact challenge.
      if (!await isChallengeCurrent(challengeId, existing)) {
        await markChallengeSuperseded(challengeId, 'approving-recovery-non-current').catch(() => {});
        return res.status(409).json({ ok: false, error: 'qr-superseded' });
      }
      // Recover a crash between reserving the challenge and finishing the device write.
      const sessionId = String(existing.sessionId || '');
      const sessionSnap = sessionId ? await db.ref(`users/${uid}/deviceSessions/${sessionId}`).once('value') : null;
      const session = sessionSnap ? (sessionSnap.val() || {}) : {};
      if (session.status === 'active' && session.tokenHash === existing.sessionTokenHash) {
        if (!await isChallengeCurrent(challengeId, existing)) {
          await markChallengeSuperseded(challengeId, 'approving-recovery-raced-with-new-qr').catch(() => {});
          await db.ref(`users/${uid}/deviceSessions/${sessionId}`).update({ status: 'revoked', revokedAt: Date.now(), revokeReason: 'qr-superseded' }).catch(() => {});
          return res.status(409).json({ ok: false, error: 'qr-superseded' });
        }
        const recoveredTx = await challengeRef.transaction(current => {
          if (!current || current.status !== 'approving' || current.uid !== String(uid) || current.sessionId !== sessionId) return;
          current.status = 'approved';
          current.approvedAt = current.approvedAt || Date.now();
          return current;
        });
        const recoveredValue = (recoveredTx.snapshot && recoveredTx.snapshot.val()) || {};
        if (recoveredValue.status !== 'approved' || !await isChallengeCurrent(challengeId, recoveredValue)) {
          await markChallengeSuperseded(challengeId, 'approving-recovery-final-check').catch(() => {});
          await db.ref(`users/${uid}/deviceSessions/${sessionId}`).update({ status: 'revoked', revokedAt: Date.now(), revokeReason: 'qr-superseded' }).catch(() => {});
          return res.status(409).json({ ok: false, error: 'qr-superseded' });
        }
        await revokeOtherSessionsForBrowser(uid, hash(existing.browserKey), sessionId);
        qrLog('QR_APPROVE_RECOVERED', { challengeId: challengeId.slice(0, 8), uidTag, recovery: 'active-session' });
        res.set('Cache-Control', 'no-store');
        return res.status(409).json({ ok: false, error: 'qr-already-approved' });
      }
      const age = Date.now() - Number(existing.approvedAt || existing.createdAt || Date.now());
      if (age >= APPROVING_RECOVERY_MS) {
        const reset = await challengeRef.transaction(current => {
          if (!current || current.status !== 'approving' || current.uid !== String(uid) || current.sessionId !== sessionId) return;
          if (Number(current.expiresAt || 0) <= Date.now()) { current.status = 'expired'; return current; }
          current.status = 'pending';
          delete current.uid; delete current.sessionId; delete current.sessionTokenHash; delete current.approvedAt;
          return current;
        });
        const latest = (reset.snapshot && reset.snapshot.val()) || {};
        if (latest.status === 'pending') {
          Object.assign(existing, latest);
          if (!await isChallengeCurrent(challengeId, existing)) {
            await markChallengeSuperseded(challengeId, 'stale-approving-reset-non-current').catch(() => {});
            return res.status(409).json({ ok: false, error: 'qr-superseded' });
          }
          qrLog('QR_APPROVE_RECOVERED', { challengeId: challengeId.slice(0, 8), uidTag, recovery: 'stale-approving-reset' });
        } else if (latest.status === 'expired') {
          qrLog('QR_APPROVE_REJECTED', { challengeId: challengeId.slice(0, 8), uidTag, reason: 'expired-during-recovery' });
          return res.status(409).json({ ok: false, error: 'qr-expired' });
        } else {
          qrLog('QR_APPROVE_DUPLICATE_REJECTED', { challengeId: challengeId.slice(0, 8), uidTag, status: latest.status || 'missing' });
          return res.status(409).json({ ok: false, error: latest.status === 'superseded' ? 'qr-superseded' : 'qr-approval-in-progress' });
        }
      } else {
        qrLog('QR_APPROVE_DUPLICATE_REJECTED', { challengeId: challengeId.slice(0, 8), uidTag, status: 'approving' });
        res.set('Cache-Control', 'no-store');
        return res.status(409).json({ ok: false, error: 'qr-approval-in-progress' });
      }
    }
    if (existing.status !== 'pending') {
      const reason = Number(existing.expiresAt || 0) <= Date.now() || existing.status === 'expired'
        ? 'qr-expired' : !existing.status ? 'qr-status-missing' : existing.status === 'locked' ? 'too-many-attempts'
        : (existing.status === 'approved' || existing.status === 'consumed') ? 'qr-already-approved'
        : 'qr-state-conflict';
      qrLog('QR_APPROVE_REJECTED', { challengeId: challengeId.slice(0, 8), uidTag, status: existing.status || 'missing', reason });
      return res.status(409).json({ ok: false, error: reason });
    }
    if (Number(existing.expiresAt || 0) <= Date.now()) {
      await challengeRef.update({ status: 'expired' });
      qrLog('QR_APPROVE_REJECTED', { challengeId: challengeId.slice(0, 8), uidTag, reason: 'qr-expired' });
      return res.status(409).json({ ok: false, error: 'qr-expired' });
    }

    qrLog('QR_APPROVE_PRE_TRANSACTION', {
      challengeId: challengeId.slice(0, 8),
      status: existing.status || 'missing',
      hasScanHash: !!existing.scanTokenHash,
      expiresAt: Number(existing.expiresAt || 0),
      databaseNode: 'qrLoginChallengesV2'
    });
    if (!await isChallengeCurrent(challengeId, existing)) {
      await markChallengeSuperseded(challengeId, 'approval-pre-reservation-non-current').catch(() => {});
      return res.status(409).json({ ok: false, error: 'qr-superseded' });
    }
    const sessionId = randomHex(16);
    const sessionToken = hash(`xwqr-device-session:${scanSecret}:${uid}`);
    const approvedAt = Date.now();
    // Firebase Realtime Database transactions can invoke the update callback
    // first with a null local cache even after a successful once('value') read.
    // Returning undefined in that first callback aborts the transaction locally;
    // the server never gets a chance to provide the current database value. Seed
    // only that first null callback from the just-verified snapshot. If Firebase
    // retries the callback after its server-side compare, the real server value
    // is used and all normal state/expiry/secret checks run again.
    let usedVerifiedReadSeed = false;
    const tx = await challengeRef.transaction(current => {
      if (current == null && !usedVerifiedReadSeed) {
        usedVerifiedReadSeed = true;
        current = JSON.parse(JSON.stringify(existing));
        qrLog('QR_APPROVE_TX_LOCAL_CACHE_SEEDED', {
          challengeId: challengeId.slice(0, 8),
          source: 'verified-pre-transaction-read'
        });
      }
      if (!current || current.status !== 'pending' || Number(current.expiresAt || 0) <= Date.now()) return;
      if (!safeEqualHex(hash(scanSecret), current.scanTokenHash)) {
        current.attempts = Number(current.attempts || 0) + 1;
        if (current.attempts >= MAX_ATTEMPTS) current.status = 'locked';
        return current;
      }
      current.status = 'approving';
      current.uid = String(uid);
      current.sessionId = sessionId;
      current.sessionTokenHash = hash(sessionToken);
      current.approvedAt = approvedAt;
      return current;
    });

    if (!tx.committed) {
      const latest = (tx.snapshot && tx.snapshot.val()) || {};
      if ((latest.status === 'approved' || latest.status === 'consumed' || latest.status === 'approving') && latest.uid === String(uid) && await isChallengeCurrent(challengeId, latest)) {
        res.set('Cache-Control', 'no-store');
        return res.json({ ok: true, approved: latest.status !== 'approving', pending: latest.status === 'approving', message: 'desktop-authorization-processing' });
      }
      const error = latest.status === 'locked' ? 'too-many-attempts'
        : !latest.status ? 'qr-record-disappeared-during-approval'
        : Number(latest.expiresAt || 0) <= Date.now() ? 'qr-expired'
        : latest.status === 'pending' ? 'invalid-qr-token'
        : (latest.status === 'approved' || latest.status === 'consumed') ? 'qr-already-approved'
        : 'qr-state-conflict';
      qrLog('QR_APPROVE_REJECTED', { challengeId: challengeId.slice(0, 8), uidTag, status: latest.status || 'missing', reason: error });
      return res.status(error === 'invalid-qr-token' ? 401 : 409).json({ ok: false, error });
    }
    const reserved = tx.snapshot.val() || {};
    if (reserved.status !== 'approving' || reserved.uid !== String(uid) || reserved.sessionId !== sessionId) {
      qrLog('QR_APPROVE_REJECTED', { challengeId: challengeId.slice(0, 8), uidTag, status: reserved.status || 'missing', reason: 'reservation-conflict' });
      return res.status(409).json({ ok: false, error: reserved.status === 'superseded' ? 'qr-superseded' : 'qr-state-conflict' });
    }
    // Close races against both a newer tab QR and a newer browser-tab QR.
    if (!await isChallengeCurrent(challengeId, reserved)) {
      await markChallengeSuperseded(challengeId, 'approval-reservation-non-current').catch(() => {});
      return res.status(409).json({ ok: false, error: 'qr-superseded' });
    }
    if (reserved.clientKey) {
      const latestActiveSnap = await db.ref(`qrLoginDesktopClients/${reserved.clientKey}`).once('value');
      const latestActive = latestActiveSnap.val() || {};
      if (latestActive.challengeId !== challengeId || Number(latestActive.clientSeq || 0) !== Number(reserved.clientSeq || 0)) {
        await challengeRef.transaction(current => {
          if (current && current.status === 'approving' && current.sessionId === sessionId) {
            current.status = 'superseded'; current.supersededAt = Date.now(); return current;
          }
        });
        qrLog('QR_APPROVE_REJECTED', { challengeId: challengeId.slice(0, 8), uidTag, reason: 'qr-superseded-before-session-write' });
        return res.status(409).json({ ok: false, error: 'qr-superseded' });
      }
    }

    const device = {
      status: 'active', tokenHash: hash(sessionToken), createdAt: approvedAt,
      browserKeyHash: hash(reserved.browserKey),
      label: String(deviceLabel || 'Desktop browser').slice(0, 100),
      userAgent: String(req.headers['user-agent'] || '').slice(0, 240)
    };
    try {
      await db.ref(`users/${uid}/deviceSessions/${sessionId}`).set(device);
      await db.ref(`users/${uid}/walletClientProfile`).update({
        walletName: String(walletName || 'Wallet 1').slice(0, 48),
        avatarUrl: String(avatarUrl || '').slice(0, 2048),
        updatedAt: approvedAt
      });
      await revokeOtherSessionsForBrowser(uid, hash(reserved.browserKey), sessionId);
      if (!await isChallengeCurrent(challengeId, reserved)) {
        await challengeRef.transaction(current => {
          if (current && current.status === 'approving' && current.sessionId === sessionId) {
            current.status = 'superseded'; current.supersededAt = Date.now(); current.supersededReason = 'newer-qr-before-finalize'; return current;
          }
        });
        await db.ref(`users/${uid}/deviceSessions/${sessionId}`).update({ status: 'revoked', revokedAt: Date.now(), revokeReason: 'qr-superseded' }).catch(() => {});
        return res.status(409).json({ ok: false, error: 'qr-superseded' });
      }
      const finalizeTx = await challengeRef.transaction(current => {
        if (!current || current.status !== 'approving' || current.sessionId !== sessionId || current.uid !== String(uid)) return;
        current.status = 'approved';
        current.approvedAt = Date.now();
        return current;
      });
      const finalized = (finalizeTx.snapshot && finalizeTx.snapshot.val()) || {};
      if (!finalizeTx.committed || finalized.status !== 'approved' || !await isChallengeCurrent(challengeId, finalized)) {
        await markChallengeSuperseded(challengeId, 'approval-finalize-non-current').catch(() => {});
        await db.ref(`users/${uid}/deviceSessions/${sessionId}`).update({ status: 'revoked', revokedAt: Date.now(), revokeReason: 'qr-superseded' }).catch(() => {});
        const reason = finalized.status === 'superseded' ? 'qr-superseded' : 'qr-state-conflict';
        qrLog('QR_APPROVE_REJECTED', { challengeId: challengeId.slice(0, 8), uidTag, reason: 'finalize-'+reason });
        return res.status(409).json({ ok: false, error: reason });
      }
      qrLog('QR_APPROVE_SUCCESS', { challengeId: challengeId.slice(0, 8), uidTag, sessionId: sessionId.slice(0, 8) });
    } catch (writeError) {
      await db.ref(`users/${uid}/deviceSessions/${sessionId}`).remove().catch(() => {});
      await challengeRef.transaction(current => {
        if (!current || current.status !== 'approving' || current.sessionId !== sessionId) return;
        current.status = Number(current.expiresAt || 0) > Date.now() ? 'pending' : 'expired';
        delete current.uid; delete current.sessionId; delete current.sessionTokenHash; delete current.approvedAt;
        return current;
      }).catch(() => {});
      qrLog('QR_APPROVE_FAILED', { challengeId: challengeId.slice(0, 8), uidTag, reason: 'firebase-write-failed', message: String(writeError.message || '').slice(0, 160) });
      throw writeError;
    }

    res.set('Cache-Control', 'no-store');
    return res.json({ ok: true, approved: true, message: 'desktop-authorized' });
  } catch (e) {
    console.error('[QR login] approve failed:', e.message);
    return res.status(500).json({ ok: false, error: 'qr-approval-failed' });
  }
});

router.post('/poll', async (req, res) => {
  if (!requireDb(res)) return;
  try {
    const { challengeId, pollSecret } = req.body || {};
    if (!/^[a-f0-9]{32}$/i.test(String(challengeId || '')) || !/^[a-f0-9]{64}$/i.test(String(pollSecret || ''))) return res.status(400).json({ ok: false, error: 'invalid-request' });
    const ref = db.ref(`qrLoginChallengesV2/${challengeId}`);
    const snap = await ref.once('value');
    let challenge = snap.val() || {};
    if (!safeEqualHex(hash(pollSecret), challenge.pollTokenHash)) {
      qrLog('QR_POLL_REJECTED', { challengeId: String(challengeId).slice(0, 8), reason: 'invalid-poll-token' });
      return res.status(401).json({ ok: false, error: 'invalid-poll-token' });
    }
    if (!await isChallengeCurrent(String(challengeId), challenge)) {
      await markChallengeSuperseded(String(challengeId), 'poll-for-non-current-qr').catch(() => {});
      return res.json({ ok: true, status: 'superseded' });
    }
    // Expire atomically. A plain update here can overwrite a phone approval
    // that commits after this poll's initial read but before the update.
    if (challenge.status === 'pending' && Number(challenge.expiresAt || 0) <= Date.now()) {
      const expiryTx = await ref.transaction(current => {
        if (!current || current.status !== 'pending' ||
            Number(current.expiresAt || 0) > Date.now()) return;
        current.status = 'expired';
        current.expiredAt = Date.now();
        return current;
      });
      const latest = (expiryTx.snapshot && expiryTx.snapshot.val()) || {};
      if (latest.status === 'approved' || latest.status === 'consumed' || latest.status === 'approving') {
        challenge = latest;
      } else {
        qrLog('QR_POLL_RESULT', {
          challengeId: String(challengeId).slice(0, 8),
          status: latest.status || 'missing',
          expiresAt: Number(latest.expiresAt || 0),
          serverNow: Date.now()
        });
        return res.json({ ok: true, status: latest.status || 'expired' });
      }
    }

    // Recover a completed phone approval if a concurrent/stale expiry write
    // changed only the status field. The active device session is authoritative.
    if (challenge.status === 'expired' && challenge.uid && challenge.sessionId && challenge.sessionTokenHash && await isChallengeCurrent(String(challengeId), challenge)) {
      const recoverySessionSnap = await db.ref(`users/${challenge.uid}/deviceSessions/${challenge.sessionId}`).once('value');
      const recoverySession = recoverySessionSnap.val() || {};
      if (recoverySession.status === 'active' &&
          safeEqualHex(recoverySession.tokenHash, challenge.sessionTokenHash)) {
        const recoveredTx = await ref.transaction(current => {
          if (current && current.status === 'expired' &&
              current.uid === challenge.uid &&
              current.sessionId === challenge.sessionId &&
              current.sessionTokenHash === challenge.sessionTokenHash) {
            current.status = 'approved';
            current.recoveredApprovalAt = Date.now();
            return current;
          }
        });
        const recovered = (recoveredTx.snapshot && recoveredTx.snapshot.val()) || {};
        if (recovered.status === 'approved') {
          challenge = recovered;
          qrLog('QR_POLL_RECOVERED', { challengeId: String(challengeId).slice(0, 8), result: 'approved-session-restored' });
        }
      }
    }
    // Resolve an interrupted approval instead of leaving the desktop polling an
    // 'approving' record forever after a container restart or partial write.
    if (challenge.status === 'approving' && Date.now() - Number(challenge.approvedAt || 0) >= APPROVING_RECOVERY_MS && await isChallengeCurrent(String(challengeId), challenge)) {
      const sessionRef = challenge.uid && challenge.sessionId
        ? db.ref(`users/${challenge.uid}/deviceSessions/${challenge.sessionId}`) : null;
      const sessionSnap = sessionRef ? await sessionRef.once('value') : null;
      const session = sessionSnap ? (sessionSnap.val() || {}) : {};
      if (session.status === 'active' && session.tokenHash === challenge.sessionTokenHash) {
        await ref.transaction(current => {
          if (current && current.status === 'approving' && current.sessionId === challenge.sessionId) {
            current.status = 'approved';
            return current;
          }
        });
        qrLog('QR_POLL_RECOVERED', { challengeId: String(challengeId).slice(0, 8), result: 'approved' });
      } else {
        await ref.transaction(current => {
          if (current && current.status === 'approving' && current.sessionId === challenge.sessionId) {
            current.status = Number(current.expiresAt || 0) > Date.now() ? 'pending' : 'expired';
            delete current.uid; delete current.sessionId; delete current.sessionTokenHash; delete current.approvedAt;
            return current;
          }
        });
        qrLog('QR_POLL_RECOVERED', { challengeId: String(challengeId).slice(0, 8), result: 'reset-after-incomplete-approval' });
      }
      const refreshed = await ref.once('value');
      challenge = refreshed.val() || {};
      if (!await isChallengeCurrent(String(challengeId), challenge)) {
        await markChallengeSuperseded(String(challengeId), 'poll-recovery-raced-with-new-qr').catch(() => {});
        return res.json({ ok: true, status: 'superseded' });
      }
    }
    if (challenge.status !== 'approved' && challenge.status !== 'consumed') {
      qrLog('QR_POLL_RESULT', {
        challengeId: String(challengeId).slice(0, 8),
        status: challenge.status || 'missing',
        hasUid: !!challenge.uid,
        hasSession: !!challenge.sessionId,
        expiresAt: Number(challenge.expiresAt || 0),
        serverNow: Date.now()
      });
      if (!challenge.status) {
        qrLog('QR_POLL_REJECTED', { challengeId: String(challengeId).slice(0, 8), reason: 'qr-challenge-state-missing' });
        return res.status(409).json({ ok: false, error: 'qr-challenge-state-missing' });
      }
      return res.json({ ok: true, status: challenge.status });
    }

    // Read the account before consuming the one-time challenge. If Firebase
    // has a transient read failure, the desktop can safely poll again.
    if (!await isChallengeCurrent(String(challengeId), challenge)) {
      await markChallengeSuperseded(String(challengeId), 'poll-before-handoff-non-current').catch(() => {});
      return res.json({ ok: true, status: 'superseded' });
    }
    const userSnap = await db.ref(`users/${challenge.uid}`).once('value');
    const user = userSnap.val() || {};
    const profile = user.walletClientProfile || {};
    if (!challenge.sessionId || !challenge.uid) return res.status(409).json({ ok: false, error: 'qr-session-incomplete' });

    if (challenge.status === 'approved') {
      const tx = await ref.transaction(current => {
        if (!current || !safeEqualHex(hash(pollSecret), current.pollTokenHash)) return;
        if (current.status === 'approved') {
          current.status = 'consumed';
          current.consumedAt = Date.now();
          return current;
        }
        if (current.status === 'consumed') return current;
        return;
      });
      if (!tx.committed) {
        const latest = (tx.snapshot && tx.snapshot.val()) || {};
        if (latest.status !== 'consumed' || !safeEqualHex(hash(pollSecret), latest.pollTokenHash)) {
          if (!latest.status) return res.status(409).json({ ok: false, error: 'qr-challenge-state-missing' });
          return res.json({ ok: true, status: latest.status });
        }
      }
    }
    // A new tab can replace this QR while the consume transaction is running.
    // Recheck immediately before handing the UID/session token to the browser.
    if (!await isChallengeCurrent(String(challengeId), challenge)) {
      await db.ref(`users/${challenge.uid}/deviceSessions/${challenge.sessionId}`).update({
        status: 'revoked', revokedAt: Date.now(), revokeReason: 'qr-replaced-before-poll-handoff'
      }).catch(() => {});
      return res.json({ ok: true, status: 'superseded' });
    }
    // Keep the poll hash until normal TTL cleanup so a lost HTTP response can
    // be retried idempotently by the same desktop without re-scanning.
    res.set('Cache-Control', 'no-store');
    qrLog('QR_POLL_RESULT', { challengeId: String(challengeId).slice(0, 8), status: 'approved', sessionId: String(challenge.sessionId).slice(0, 8) });
    return res.json({ ok: true, status: 'approved', uid: challenge.uid, sessionId: challenge.sessionId,
      profile: { wallet: user.wallet || '', name: profile.walletName || user.walletName || user.name || 'Wallet 1', avatarUrl: profile.avatarUrl || '' }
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
    const valid = session.status === 'active' && safeEqualHex(hash(sessionToken), session.tokenHash);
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
