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

function sanitizeSyncValue(value, depth = 0) {
  if (depth > 12 || value === null || value === undefined) return value === undefined ? null : value;
  if (Array.isArray(value)) return value.slice(0, 50000).map(v => sanitizeSyncValue(v, depth + 1));
  if (typeof value !== 'object') return value;
  const blocked = /(?:password|passwd|secret|token|otp|recoveryhash|privatekey|mnemonic|seedphrase|deviceSessions|sessionToken|apiKey|authCredential|twoFactorSecret)/i;
  const out = {};
  for (const [key, val] of Object.entries(value)) if (!blocked.test(key)) out[key] = sanitizeSyncValue(val, depth + 1);
  return out;
}
async function querySyncOrders(type, uid) {
  const ref = db.ref(`orders/${type}`);
  const snaps = await Promise.all([
    ref.orderByChild('userId').equalTo(String(uid)).once('value'),
    ref.orderByChild('user').equalTo(String(uid)).once('value'),
    ref.orderByChild('uid').equalTo(String(uid)).once('value')
  ]);
  const found = new Map();
  for (const snap of snaps) {
    const value = snap.exists() ? snap.val() : null;
    if (!value) continue;
    const entries = Array.isArray(value) ? value.map((v, i) => [String(i), v]) : Object.entries(value);
    for (const [key, order] of entries) {
      if (order && [order.userId, order.user, order.uid].some(v => String(v || '') === String(uid))) found.set(key, order);
    }
  }
  return Array.from(found.values()).map(v => sanitizeSyncValue(v));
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

router.checkFirebaseHealth = async function () {
  if (!db) return { ok:false, database:'disconnected' };
  try {
    await db.ref('users').limitToFirst(1).once('value');
    return { ok:true, database:'connected' };
  } catch (_) {
    return { ok:false, database:'unavailable' };
  }
};

router.get('/health', async (_req, res) => {
  if (!db) return res.status(503).json({ ok:false, service:'xwallet-qr-login', database:'disconnected' });
  try {
    await db.ref('users').limitToFirst(1).once('value');
    return res.status(200).json({ ok:true, service:'xwallet-qr-login', database:'connected' });
  } catch (e) {
    console.error('[QR login] Firebase health check failed:', e.message);
    return res.status(503).json({ ok:false, service:'xwallet-qr-login', database:'unavailable' });
  }
});

router.post('/create', async (_req, res) => {
  if (!requireDb(res)) return;
  try {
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
      createdAt, expiresAt, attempts: 0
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
    qrLog('QR_CREATE_VERIFIED', { challengeId: id.slice(0, 8), status: verify.status });
    res.set('Cache-Control', 'no-store');
    qrLog('QR_CREATED', { challengeId: id.slice(0, 8), expiresAt, ttl: TTL_MS });
    res.set('Cache-Control', 'no-store');
    return res.json({ ok: true, challengeId: id, qrPayload: `xwqr:${id}:${scanSecret}`, pollSecret, expiresAt, ttl: TTL_MS });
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
    if (!safeEqualHex(hash(scanSecret), existing.scanTokenHash)) {
      qrLog('QR_APPROVE_REJECTED', {
        challengeId: challengeId.slice(0, 8), reason: existing.status ? 'scan-secret-mismatch' : 'challenge-record-or-secret-missing'
      });
      return res.status(401).json({ ok: false, error: 'invalid-qr-token' });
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
      qrLog('QR_APPROVE_IDEMPOTENT', { challengeId: challengeId.slice(0, 8), uidTag, status: existing.status });
      res.set('Cache-Control', 'no-store');
      return res.json({ ok: true, approved: true, message: 'desktop-authorized' });
    }
    if (existing.status === 'approving' && existing.uid === String(uid)) {
      // Recover a crash between reserving the challenge and finishing the device write.
      const sessionId = String(existing.sessionId || '');
      const sessionSnap = sessionId ? await db.ref(`users/${uid}/deviceSessions/${sessionId}`).once('value') : null;
      const session = sessionSnap ? (sessionSnap.val() || {}) : {};
      if (session.status === 'active' && session.tokenHash === existing.sessionTokenHash) {
        await challengeRef.transaction(current => {
          if (current && current.status === 'approving' && current.sessionId === sessionId) {
            current.status = 'approved';
            current.approvedAt = current.approvedAt || Date.now();
            return current;
          }
        });
        qrLog('QR_APPROVE_RECOVERED', { challengeId: challengeId.slice(0, 8), uidTag, recovery: 'active-session' });
        res.set('Cache-Control', 'no-store');
        return res.json({ ok: true, approved: true, message: 'desktop-authorized' });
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
          qrLog('QR_APPROVE_RECOVERED', { challengeId: challengeId.slice(0, 8), uidTag, recovery: 'stale-approving-reset' });
        } else if (latest.status === 'expired') {
          qrLog('QR_APPROVE_REJECTED', { challengeId: challengeId.slice(0, 8), uidTag, reason: 'expired-during-recovery' });
          return res.status(409).json({ ok: false, error: 'qr-expired' });
        } else {
          qrLog('QR_APPROVE_PENDING', { challengeId: challengeId.slice(0, 8), uidTag, status: latest.status || 'missing' });
          return res.json({ ok: true, approved: true, pending: true, message: 'desktop-authorization-processing' });
        }
      } else {
        qrLog('QR_APPROVE_PENDING', { challengeId: challengeId.slice(0, 8), uidTag, status: 'approving' });
        res.set('Cache-Control', 'no-store');
        return res.json({ ok: true, approved: true, pending: true, message: 'desktop-authorization-processing' });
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
      if ((latest.status === 'approved' || latest.status === 'consumed' || latest.status === 'approving') && latest.uid === String(uid)) {
        res.set('Cache-Control', 'no-store');
        return res.json({ ok: true, approved: true, pending: latest.status === 'approving', message: 'desktop-authorized' });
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
      return res.status(409).json({ ok: false, error: 'qr-state-conflict' });
    }

    const device = {
      status: 'active', tokenHash: hash(sessionToken), createdAt: approvedAt,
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
      await challengeRef.update({ status: 'approved' });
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
    if (challenge.status === 'pending' && Number(challenge.expiresAt || 0) <= Date.now()) {
      await ref.update({ status: 'expired' });
      qrLog('QR_POLL_RESULT', { challengeId: String(challengeId).slice(0, 8), status: 'expired' });
      return res.json({ ok: true, status: 'expired' });
    }
    // Resolve an interrupted approval instead of leaving the desktop polling an
    // 'approving' record forever after a container restart or partial write.
    if (challenge.status === 'approving' && Date.now() - Number(challenge.approvedAt || 0) >= APPROVING_RECOVERY_MS) {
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
    }
    if (challenge.status !== 'approved' && challenge.status !== 'consumed') {
      if (challenge.status === 'expired' || challenge.status === 'locked') qrLog('QR_POLL_RESULT', { challengeId: String(challengeId).slice(0, 8), status: challenge.status });
      return res.json({ ok: true, status: challenge.status || 'expired' });
    }

    // Read the account before consuming the one-time challenge. If Firebase
    // has a transient read failure, the desktop can safely poll again.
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
          return res.json({ ok: true, status: latest.status || 'expired' });
        }
      }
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

// Desktop calls this only after its server snapshot (balance, holdings and every
// supported order category) has been fetched and applied successfully.
router.post('/sync-confirm', async (req, res) => {
  if (!requireDb(res)) return;
  try {
    const { challengeId, pollSecret, uid, syncSummary, snapshotHash, userDataHash, ordersHash, portfolioHash, relatedDataHash } = req.body || {};
    if (!/^[a-f0-9]{32}$/i.test(String(challengeId || '')) ||
        !/^[a-f0-9]{64}$/i.test(String(pollSecret || '')) ||
        !/^[a-f0-9]{64}$/i.test(String(snapshotHash || '')) ||
        !safeUid(String(uid || ''))) {
      return res.status(400).json({ ok:false, error:'invalid-request' });
    }
    const ref = db.ref(`qrLoginChallengesV2/${challengeId}`);
    const snap = await ref.once('value');
    const challenge = snap.val() || {};
    if (!safeEqualHex(hash(pollSecret), challenge.pollTokenHash)) {
      return res.status(401).json({ ok:false, error:'invalid-poll-token' });
    }
    if (String(challenge.uid || '') !== String(uid) ||
        !['approved','consumed'].includes(String(challenge.status || '')) ||
        !challenge.sessionId) {
      return res.status(409).json({ ok:false, error:'qr-approval-not-ready' });
    }
    const sessionSnap = await db.ref(`users/${uid}/deviceSessions/${challenge.sessionId}`).once('value');
    const session = sessionSnap.val() || {};
    if (session.status !== 'active' || session.tokenHash !== challenge.sessionTokenHash) {
      return res.status(409).json({ ok:false, error:'qr-device-session-not-active' });
    }
    const safeSummary = {};
    ['recharge','withdraw','buysell','swap','plan','loans','holdings','transfers','accountData','checkinRecords','luckyWheelRecords','dailyCheckinState','signIn','rouletteSpinConsumed'].forEach(key => {
      const value = syncSummary && syncSummary[key];
      if (Number.isFinite(Number(value))) safeSummary[key] = Math.max(0, Math.min(1000000, Number(value)));
    });
    if (Number(safeSummary.accountData || 0) < 1 || !Number.isFinite(Number(safeSummary.transfers)) ||
        !Number.isFinite(Number(safeSummary.checkinRecords)) || !Number.isFinite(Number(safeSummary.luckyWheelRecords)) ||
        !Number.isFinite(Number(safeSummary.dailyCheckinState)) || !Number.isFinite(Number(safeSummary.rouletteSpinConsumed))) {
      return res.status(409).json({ ok:false, error:'complete-account-snapshot-required' });
    }
    // Independently reconstruct the authoritative Firebase user and order data.
    // This prevents a desktop-provided digest from being accepted without checking
    // the actual cloud records, including check-in and lucky-wheel state.
    const [userSnap, ...orderLists] = await Promise.all([
      db.ref(`users/${uid}`).once('value'),
      ...['recharge','withdraw','buysell','swap','plan','loans'].map(type => querySyncOrders(type, uid))
    ]);
    if (!userSnap.exists()) return res.status(404).json({ ok:false, error:'account-not-found' });
    const authoritativeUser = sanitizeSyncValue(userSnap.val() || {});
    const authoritativeUserHash = hash(JSON.stringify(authoritativeUser));
    const orderTypes = ['recharge','withdraw','buysell','swap','plan','loans'];
    const authoritativeOrders = {};
    orderTypes.forEach((type, index) => { authoritativeOrders[type] = orderLists[index].slice().sort((a, b) => Number(b.timestamp || 0) - Number(a.timestamp || 0)); });
    const authoritativeOrdersHash = hash(JSON.stringify(authoritativeOrders));
    const userRaw = userSnap.val() || {};
    const transferRows = Object.values(userRaw.internalTransfers || {}).filter(Boolean);
    const portfolioMap = {};
    for (const order of orderLists[2]) {
      const coin = String(order.coin || '').toUpperCase();
      const qty = Number(order.coinQty || order.qty || order.quantity || 0);
      const isBuy = String(order.side || order.tradeType || order.type || '').toLowerCase() === 'buy';
      if (coin && qty > 0) portfolioMap[coin] = (portfolioMap[coin] || 0) + (isBuy ? qty : -qty);
    }
    for (const order of orderLists[3]) {
      const coin = String(order.coin || '').toUpperCase(), amount = Number(order.amount || 0), usdtAmount = Number(order.usdtAmount || 0);
      if (coin && amount > 0) portfolioMap[coin] = (portfolioMap[coin] || 0) - amount;
      if (usdtAmount > 0) portfolioMap.USDT = (portfolioMap.USDT || 0) + usdtAmount;
    }
    for (const transfer of transferRows) {
      if (!transfer.coin || String(transfer.coin).toUpperCase() === 'USDT') continue;
      const coin = String(transfer.coin).toUpperCase(), amount = Number(transfer.amount || 0), fee = Number(transfer.fee || 0);
      if (!Number.isFinite(amount) || amount <= 0) continue;
      if (transfer.direction === 'sent') portfolioMap[coin] = (portfolioMap[coin] || 0) - amount - fee;
      if (transfer.direction === 'received') portfolioMap[coin] = (portfolioMap[coin] || 0) + amount;
    }
    const authoritativePortfolio = {};
    for (const [coin, qty] of Object.entries(portfolioMap)) if (qty > 0.0000001) authoritativePortfolio[coin] = Number(qty.toFixed(6));
    const [profileSnap, referralSnap, commissionSnap] = await Promise.all([
      db.ref(`profiles/${uid}`).once('value'),
      db.ref(`referrals/${uid}`).once('value'),
      db.ref(`commission_logs/${uid}`).once('value')
    ]);
    const authoritativeRelatedData = {
      profile:sanitizeSyncValue(profileSnap.val() || {}),
      referrals:sanitizeSyncValue(referralSnap.val() || {}),
      commissionLogs:sanitizeSyncValue(commissionSnap.val() || {})
    };
    const authoritativePortfolioHash = hash(JSON.stringify(authoritativePortfolio));
    const authoritativeRelatedDataHash = hash(JSON.stringify(authoritativeRelatedData));
    const authoritativeSnapshotHash = hash(JSON.stringify({
      userDataHash:authoritativeUserHash, ordersHash:authoritativeOrdersHash,
      portfolioHash:authoritativePortfolioHash, relatedDataHash:authoritativeRelatedDataHash
    }));
    const checkinCount = Object.keys(userRaw.checkinRecords || {}).length;
    const luckyCount = Object.keys(userRaw.luckyWheelRecords || {}).length;
    const actualCounts = {
      recharge: authoritativeOrders.recharge.length, withdraw: authoritativeOrders.withdraw.length,
      buysell: authoritativeOrders.buysell.length, swap: authoritativeOrders.swap.length,
      plan: authoritativeOrders.plan.length, loans: authoritativeOrders.loans.length,
      checkinRecords: checkinCount, luckyWheelRecords: luckyCount,
      dailyCheckinState: userRaw.dailyCheckinState && typeof userRaw.dailyCheckinState === 'object' ? 1 : 0,
      signIn: userRaw.signIn === true ? 1 : 0,
      rouletteSpinConsumed: String(userRaw.rouletteSpinConsumed || '') ? 1 : 0,
      transfers: Object.keys(userRaw.internalTransfers || {}).length,
      holdings: Object.keys(authoritativePortfolio).length
    };
    for (const key of Object.keys(actualCounts)) {
      if (Number(safeSummary[key]) !== actualCounts[key]) return res.status(409).json({ ok:false, error:'snapshot-record-count-mismatch', category:key });
    }
    if (!safeEqualHex(authoritativeUserHash, String(userDataHash)) ||
        !safeEqualHex(authoritativeOrdersHash, String(ordersHash)) ||
        !safeEqualHex(authoritativePortfolioHash, String(portfolioHash)) ||
        !safeEqualHex(authoritativeRelatedDataHash, String(relatedDataHash)) ||
        !safeEqualHex(authoritativeSnapshotHash, String(snapshotHash))) {
      return res.status(409).json({ ok:false, error:'snapshot-content-hash-mismatch' });
    }
    const confirmedAt = Date.now();
    await ref.transaction(current => {
      if (!current || current.uid !== String(uid) ||
          !safeEqualHex(hash(pollSecret), current.pollTokenHash) ||
          !['approved','consumed'].includes(String(current.status || ''))) return;
      if (current.syncConfirmedAt) return current;
      current.syncConfirmedAt = confirmedAt;
      current.syncSummary = safeSummary;
      current.snapshotHash = String(snapshotHash).toLowerCase();
      return current;
    });
    const verified = (await ref.once('value')).val() || {};
    if (!verified.syncConfirmedAt) {
      return res.status(503).json({ ok:false, error:'qr-sync-confirmation-not-saved' });
    }
    qrLog('QR_DESKTOP_SYNC_CONFIRMED', {
      challengeId:String(challengeId).slice(0,8),
      uidTag:hash(String(uid)).slice(0,10),
      sessionId:String(challenge.sessionId).slice(0,8),
      recordCategories:Object.keys(safeSummary)
    });
    res.set('Cache-Control','no-store');
    return res.json({ ok:true, syncConfirmed:true, confirmedAt:verified.syncConfirmedAt });
  } catch (e) {
    console.error('[QR login] sync confirmation failed:', e.message);
    return res.status(500).json({ ok:false, error:'qr-sync-confirmation-failed' });
  }
});

// Phone keeps the scanner open until the desktop confirms that its complete
// account snapshot has been read and applied.
router.post('/approval-status', async (req, res) => {
  if (!requireDb(res)) return;
  try {
    const { qrPayload, uid } = req.body || {};
    const match = /^xwqr:([a-f0-9]{32}):([a-f0-9]{64})$/i.exec(String(qrPayload || ''));
    if (!match || !safeUid(String(uid || ''))) {
      return res.status(400).json({ ok:false, error:'invalid-request' });
    }
    const challengeId = match[1];
    const scanSecret = match[2];
    const snap = await db.ref(`qrLoginChallengesV2/${challengeId}`).once('value');
    const challenge = snap.val() || {};
    if (!safeEqualHex(hash(scanSecret), challenge.scanTokenHash) ||
        String(challenge.uid || '') !== String(uid)) {
      return res.status(401).json({ ok:false, error:'invalid-qr-approval' });
    }
    const approved = ['approved','consumed'].includes(String(challenge.status || ''));
    res.set('Cache-Control','no-store');
    return res.json({
      ok:true,
      approved,
      syncConfirmed:approved && !!challenge.syncConfirmedAt,
      syncConfirmedAt:Number(challenge.syncConfirmedAt || 0)
    });
  } catch (e) {
    console.error('[QR login] approval status failed:', e.message);
    return res.status(500).json({ ok:false, error:'qr-approval-status-failed' });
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
