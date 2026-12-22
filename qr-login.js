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
  } else {
    initError = 'firebase-environment-missing';
  }
} catch (err) {
  initError = err.message || 'firebase-initialization-failed';
  console.error('[QR login] Firebase initialization failed:', initError);
}

const TTL_MS = 180 * 1000;
const MAX_ATTEMPTS = 5;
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
function requireDb(res) {
  if (db) return true;
  res.status(503).json({ ok: false, error: 'qr-database-unavailable' });
  return false;
}

router.get('/health', (_req, res) => res.json({ ok: true, service: 'xwallet-qr-login', database: !!db }));

// Resolve legacy browser UID aliases against the real Firebase user records.
// If two different IDs both exist, fail closed rather than silently choosing the wrong wallet.
router.post('/resolve-uid', async (req, res) => {
  if (!requireDb(res)) return;
  try {
    const supplied = Array.isArray(req.body && req.body.uids) ? req.body.uids : [];
    const candidates = [...new Set(supplied.map(v => String(v || '').trim()).filter(safeUid))].slice(0, 3);
    if (!candidates.length) return res.status(400).json({ ok: false, error: 'wallet-uid-missing' });
    const matches = [];
    for (const candidate of candidates) {
      const snap = await db.ref(`users/${candidate}`).once('value');
      if (snap.exists()) matches.push({ uid: candidate, user: snap.val() || {} });
    }
    if (!matches.length) return res.status(404).json({ ok: false, error: 'wallet-not-found' });
    let selected = matches[0];
    if (matches.length > 1) {
      // Older builds may already have created a blank placeholder for a generated UID.
      // Prefer the account carrying real wallet credentials and persisted wallet state.
      const score = user => {
        let n = 0;
        if (user.passwordHash) n += 12;
        if (user.settings && user.settings.loginPassword) n += 12;
        if (user.wallet) n += 4;
        if (Number(user.balance || 0) !== 0) n += 3;
        if (user.bonus && (user.bonus.claimed === true || Number(user.bonus.pendingAmount || 0) > 0)) n += 3;
        if (user.vipState && typeof user.vipState === 'object') n += 3;
        if (user.deviceSessions && Object.keys(user.deviceSessions).length) n += 2;
        if (user.walletClientProfile && typeof user.walletClientProfile === 'object') n += 1;
        if (user.withdrawPassword || (user.settings && user.settings.withdrawPassword)) n += 2;
        return n;
      };
      const ranked = matches.map(item => ({ ...item, score: score(item.user) })).sort((a, b) => b.score - a.score);
      if (ranked.length > 1 && ranked[0].score === ranked[1].score) {
        return res.status(409).json({ ok: false, error: 'wallet-uid-conflict' });
      }
      selected = ranked[0];
    }
    res.set('Cache-Control', 'no-store');
    return res.json({ ok: true, uid: selected.uid });
  } catch (e) {
    console.error('[QR login] UID resolution failed:', e.message);
    return res.status(500).json({ ok: false, error: 'wallet-uid-resolution-failed' });
  }
});

router.post('/create', async (_req, res) => {
  if (!requireDb(res)) return;
  try {
    // Best-effort cleanup of expired records.
    try {
      const old = await db.ref('qrLoginChallenges').orderByChild('expiresAt').endAt(Date.now()).once('value');
      const values = old.val() || {};
      const updates = {};
      Object.keys(values).forEach(key => { updates[key] = null; });
      if (Object.keys(updates).length) await db.ref('qrLoginChallenges').update(updates);
    } catch (e) { console.warn('[QR login] cleanup skipped:', e.message); }

    const id = randomHex(16);
    const scanSecret = randomHex(32);
    const pollSecret = randomHex(32);
    const createdAt = Date.now();
    const expiresAt = createdAt + TTL_MS;
    await db.ref(`qrLoginChallenges/${id}`).set({
      status: 'pending', scanTokenHash: hash(scanSecret), pollTokenHash: hash(pollSecret),
      createdAt, expiresAt, attempts: 0
    });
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
    // Never authorize a generated/stale UID that does not belong to an existing wallet.
    // This prevents a successful-looking QR login from binding the desktop to an empty account.
    const userRef = db.ref(`users/${uid}`);
    const userCheck = await userRef.once('value');
    if (!userCheck.exists()) {
      return res.status(404).json({ ok: false, error: 'wallet-not-found' });
    }

    const challengeRef = db.ref(`qrLoginChallenges/${challengeId}`);
    const existingSnap = await challengeRef.once('value');
    const existing = existingSnap.val() || {};
    if (!safeEqualHex(hash(scanSecret), existing.scanTokenHash)) {
      return res.status(401).json({ ok: false, error: 'invalid-qr-token' });
    }
    // Make retries safe: a phone may retry after a slow/mobile network response.
    if ((existing.status === 'approved' || existing.status === 'consumed') && existing.uid === String(uid)) {
      res.set('Cache-Control', 'no-store');
      return res.json({ ok: true, approved: true, message: 'desktop-authorized' });
    }
    if (existing.status === 'approving' && existing.uid === String(uid)) {
      res.set('Cache-Control', 'no-store');
      return res.json({ ok: true, approved: true, pending: true, message: 'desktop-authorization-processing' });
    }

    const sessionId = randomHex(16);
    const sessionToken = hash(`xwqr-device-session:${scanSecret}:${uid}`);
    const approvedAt = Date.now();
    const tx = await challengeRef.transaction(current => {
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
        : Number(latest.expiresAt || 0) <= Date.now() || !latest.status ? 'qr-expired-or-already-used'
        : latest.status === 'pending' ? 'invalid-qr-token' : 'qr-expired-or-already-used';
      return res.status(error === 'invalid-qr-token' ? 401 : 409).json({ ok: false, error });
    }
    const reserved = tx.snapshot.val() || {};
    if (reserved.status !== 'approving' || reserved.uid !== String(uid) || reserved.sessionId !== sessionId) {
      return res.status(409).json({ ok: false, error: 'qr-expired-or-already-used' });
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
    } catch (writeError) {
      await db.ref(`users/${uid}/deviceSessions/${sessionId}`).remove().catch(() => {});
      await challengeRef.transaction(current => {
        if (!current || current.status !== 'approving' || current.sessionId !== sessionId) return;
        current.status = Number(current.expiresAt || 0) > Date.now() ? 'pending' : 'expired';
        delete current.uid; delete current.sessionId; delete current.sessionTokenHash; delete current.approvedAt;
        return current;
      }).catch(() => {});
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
    const ref = db.ref(`qrLoginChallenges/${challengeId}`);
    const snap = await ref.once('value');
    const challenge = snap.val() || {};
    if (!safeEqualHex(hash(pollSecret), challenge.pollTokenHash)) return res.status(401).json({ ok: false, error: 'invalid-poll-token' });
    if (challenge.status === 'pending' && Number(challenge.expiresAt || 0) <= Date.now()) {
      await ref.update({ status: 'expired' });
      return res.json({ ok: true, status: 'expired' });
    }
    if (challenge.status !== 'approved' && challenge.status !== 'consumed') {
      return res.json({ ok: true, status: challenge.status || 'expired' });
    }

    // Read the account before consuming the one-time challenge. If Firebase
    // has a transient read failure, the desktop can safely poll again.
    if (!challenge.sessionId || !challenge.uid) return res.status(409).json({ ok: false, error: 'qr-session-incomplete' });
    const userSnap = await db.ref(`users/${challenge.uid}`).once('value');
    if (!userSnap.exists()) return res.status(404).json({ ok: false, error: 'wallet-not-found' });
    const user = userSnap.val() || {};
    const profile = user.walletClientProfile || {};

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
