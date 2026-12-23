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
      serviceVersion: 'qr-v2-isolated-browserkey'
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
const TERMINAL_STATUSES = new Set(['superseded', 'expired', 'consumed', 'revoked', 'locked', 'approved']);
const ACTIVE_DEVICE_STATUSES = new Set(['pending', 'approving']);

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

function safeKey(value, maxLen = 128) {
  const s = String(value || '').trim();
  return /^[A-Za-z0-9_-]{8,128}$/.test(s) && s.length <= maxLen ? s : null;
}

function isTerminalStatus(status) {
  return TERMINAL_STATUSES.has(String(status || ''));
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

async function runTransaction(ref, updateFn) {
  // applyLocally:false avoids the Admin SDK null local-cache first callback that
  // previously required a dangerous seed from a stale once('value') snapshot.
  return ref.transaction(updateFn, undefined, false);
}

async function supersedeClientChallenges(browserKey, clientKey, keepChallengeId) {
  if (!db || !browserKey || !clientKey) return [];
  const indexRef = db.ref(`qrLoginClientIndexV2/${browserKey}/${clientKey}`);
  const indexSnap = await indexRef.once('value');
  const index = indexSnap.val() || {};
  const previousIds = Object.keys(index).filter(id => id && id !== keepChallengeId);
  const superseded = [];
  await Promise.all(previousIds.map(async (oldId) => {
    const oldRef = db.ref(`qrLoginChallengesV2/${oldId}`);
    const tx = await runTransaction(oldRef, current => {
      if (!current) return;
      if (current.status === 'pending' || current.status === 'approving' || !current.status) {
        current.status = 'superseded';
        current.supersededAt = Date.now();
        current.supersededBy = keepChallengeId || null;
        return current;
      }
      // Never revive or rewrite terminal approvals from this cleanup path.
      return;
    });
    const latest = (tx.snapshot && tx.snapshot.val()) || {};
    if (latest.status === 'superseded') superseded.push(oldId);
    await indexRef.child(oldId).remove().catch(() => {});
  }));
  if (keepChallengeId) {
    await indexRef.child(keepChallengeId).set({ createdAt: Date.now(), browserKey, clientKey });
  }
  return superseded;
}

async function revokeSameDeviceSessions(uid, browserKey, keepSessionId) {
  if (!db || !safeUid(uid) || !browserKey) return { revoked: [] };
  const sessionsRef = db.ref(`users/${uid}/deviceSessions`);
  const snap = await sessionsRef.once('value');
  const sessions = snap.val() || {};
  const revoked = [];
  const updates = {};
  for (const [sessionId, session] of Object.entries(sessions)) {
    if (!session || typeof session !== 'object') continue;
    if (sessionId === keepSessionId) continue;
    if (session.status !== 'active') continue;
    // Only revoke sessions that belong to THIS browser/device.
    if (String(session.browserKey || '') !== String(browserKey)) continue;
    updates[`${sessionId}/status`] = 'revoked';
    updates[`${sessionId}/revokedAt`] = Date.now();
    updates[`${sessionId}/revokedReason`] = 'same-device-replaced';
    revoked.push(sessionId);
  }
  if (revoked.length) await sessionsRef.update(updates);
  return { revoked };
}

function publicChallengeStatus(challenge) {
  if (!challenge || typeof challenge !== 'object') return 'expired';
  const status = String(challenge.status || '');
  if (status) return status;
  if (Number(challenge.expiresAt || 0) > Date.now()) return 'pending';
  return 'expired';
}

router.get('/health', (_req, res) => res.json({
  ok: true,
  service: 'xwallet-qr-login',
  database: !!db,
  features: ['browserKey', 'clientKey', 'supersede', 'same-device-revoke', 'wallet-sync']
}));

router.post('/create', async (req, res) => {
  if (!requireDb(res)) return;
  try {
    const browserKey = safeKey((req.body || {}).browserKey);
    const clientKey = safeKey((req.body || {}).clientKey);
    if (!browserKey || !clientKey) {
      return res.status(400).json({ ok: false, error: 'browserKey-and-clientKey-required' });
    }

    const id = randomHex(16);
    const scanSecret = randomHex(32);
    const pollSecret = randomHex(32);
    const createdAt = Date.now();
    const expiresAt = createdAt + TTL_MS;
    const challengeRef = db.ref(`qrLoginChallengesV2/${id}`);

    // Supersede older challenges for this tab BEFORE writing the new pending
    // record, so a phone that still holds an old QR payload cannot approve it.
    const supersededIds = await supersedeClientChallenges(browserKey, clientKey, id);
    if (supersededIds.length) {
      qrLog('QR_SUPERSEDED_OLD', {
        challengeId: id.slice(0, 8),
        browserKeyTag: hash(browserKey).slice(0, 8),
        clientKeyTag: hash(clientKey).slice(0, 8),
        supersededCount: supersededIds.length,
        supersededSample: supersededIds.slice(0, 3).map(x => x.slice(0, 8))
      });
    }

    await challengeRef.set({
      status: 'pending',
      scanTokenHash: hash(scanSecret),
      pollTokenHash: hash(pollSecret),
      createdAt,
      expiresAt,
      attempts: 0,
      browserKey,
      clientKey
    });

    const verifySnap = await challengeRef.once('value');
    const verify = verifySnap.val() || {};
    if (verify.status !== 'pending' ||
        verify.browserKey !== browserKey ||
        verify.clientKey !== clientKey ||
        !safeEqualHex(verify.scanTokenHash, hash(scanSecret)) ||
        !safeEqualHex(verify.pollTokenHash, hash(pollSecret))) {
      console.error('[QR login] create verification failed:', JSON.stringify({
        challengeId: id.slice(0, 8), status: verify.status || 'missing',
        hasScanHash: !!verify.scanTokenHash, hasPollHash: !!verify.pollTokenHash
      }));
      await challengeRef.remove().catch(() => {});
      return res.status(503).json({ ok: false, error: 'qr-challenge-write-not-confirmed' });
    }

    qrLog('QR_CREATE_VERIFIED', {
      challengeId: id.slice(0, 8),
      status: verify.status,
      browserKeyTag: hash(browserKey).slice(0, 8),
      clientKeyTag: hash(clientKey).slice(0, 8)
    });
    res.set('Cache-Control', 'no-store');
    qrLog('QR_CREATED', { challengeId: id.slice(0, 8), expiresAt, ttl: TTL_MS });
    return res.json({
      ok: true,
      challengeId: id,
      qrPayload: `xwqr:${id}:${scanSecret}`,
      pollSecret,
      expiresAt,
      ttl: TTL_MS,
      browserKey,
      clientKey,
      supersededCount: supersededIds.length
    });
  } catch (e) {
    console.error('[QR login] create failed:', e.message);
    return res.status(500).json({ ok: false, error: 'qr-create-failed' });
  }
});

router.post('/approve', async (req, res) => {
  if (!requireDb(res)) return;
  try {
    const { qrPayload, uid, deviceLabel, walletName, avatarUrl, browserKey: bodyBrowserKey, clientKey: bodyClientKey } = req.body || {};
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

    if (!existing || !existing.scanTokenHash) {
      qrLog('QR_APPROVE_REJECTED', { challengeId: challengeId.slice(0, 8), reason: 'challenge-record-or-secret-missing' });
      return res.status(401).json({ ok: false, error: 'invalid-qr-token' });
    }
    if (!safeEqualHex(hash(scanSecret), existing.scanTokenHash)) {
      qrLog('QR_APPROVE_REJECTED', { challengeId: challengeId.slice(0, 8), reason: 'scan-secret-mismatch' });
      return res.status(401).json({ ok: false, error: 'invalid-qr-token' });
    }

    // Hard reject replaced / terminal QR codes. They must NEVER return to approved.
    if (existing.status === 'superseded') {
      qrLog('QR_APPROVE_REJECTED', { challengeId: challengeId.slice(0, 8), uidTag, reason: 'qr-superseded' });
      return res.status(409).json({ ok: false, error: 'qr-superseded' });
    }
    if (existing.status === 'expired' || Number(existing.expiresAt || 0) <= Date.now()) {
      if (existing.status !== 'approved' && existing.status !== 'consumed' && existing.status !== 'approving') {
        await runTransaction(challengeRef, current => {
          if (!current) return;
          if (current.status === 'pending' || !current.status) {
            current.status = 'expired';
            current.expiredAt = Date.now();
            return current;
          }
        }).catch(() => {});
        qrLog('QR_APPROVE_REJECTED', { challengeId: challengeId.slice(0, 8), uidTag, reason: 'qr-expired' });
        return res.status(409).json({ ok: false, error: 'qr-expired' });
      }
    }
    if (existing.status === 'locked') {
      return res.status(409).json({ ok: false, error: 'too-many-attempts' });
    }
    if (existing.status === 'revoked') {
      return res.status(409).json({ ok: false, error: 'qr-revoked' });
    }

    // Optional client-reported keys must match the challenge binding when present.
    const expectedBrowserKey = existing.browserKey || null;
    const expectedClientKey = existing.clientKey || null;
    if (bodyBrowserKey && expectedBrowserKey && String(bodyBrowserKey) !== String(expectedBrowserKey)) {
      qrLog('QR_APPROVE_REJECTED', { challengeId: challengeId.slice(0, 8), uidTag, reason: 'browserKey-mismatch' });
      return res.status(409).json({ ok: false, error: 'qr-device-mismatch' });
    }
    if (bodyClientKey && expectedClientKey && String(bodyClientKey) !== String(expectedClientKey)) {
      qrLog('QR_APPROVE_REJECTED', { challengeId: challengeId.slice(0, 8), uidTag, reason: 'clientKey-mismatch' });
      return res.status(409).json({ ok: false, error: 'qr-device-mismatch' });
    }

    // Verify this challenge is still the active QR for its browser/tab.
    if (expectedBrowserKey && expectedClientKey) {
      const indexSnap = await db.ref(`qrLoginClientIndexV2/${expectedBrowserKey}/${expectedClientKey}/${challengeId}`).once('value');
      if (!indexSnap.exists() && existing.status === 'pending') {
        // Index missing for a pending challenge means a newer QR replaced it.
        await runTransaction(challengeRef, current => {
          if (!current || current.status !== 'pending') return;
          current.status = 'superseded';
          current.supersededAt = Date.now();
          return current;
        });
        qrLog('QR_APPROVE_REJECTED', { challengeId: challengeId.slice(0, 8), uidTag, reason: 'qr-superseded-not-current' });
        return res.status(409).json({ ok: false, error: 'qr-superseded' });
      }
    }

    // Idempotent retry for the same phone UID after a lost mobile response.
    if ((existing.status === 'approved' || existing.status === 'consumed') && existing.uid === String(uid)) {
      qrLog('QR_APPROVE_IDEMPOTENT', { challengeId: challengeId.slice(0, 8), uidTag, status: existing.status });
      res.set('Cache-Control', 'no-store');
      return res.json({ ok: true, approved: true, message: 'desktop-authorized' });
    }
    if ((existing.status === 'approved' || existing.status === 'consumed') && existing.uid !== String(uid)) {
      return res.status(409).json({ ok: false, error: 'qr-already-approved' });
    }

    if (existing.status === 'approving' && existing.uid === String(uid)) {
      const sessionId = String(existing.sessionId || '');
      const sessionSnap = sessionId ? await db.ref(`users/${uid}/deviceSessions/${sessionId}`).once('value') : null;
      const session = sessionSnap ? (sessionSnap.val() || {}) : {};
      if (session.status === 'active' && session.tokenHash === existing.sessionTokenHash) {
        await runTransaction(challengeRef, current => {
          if (current && current.status === 'approving' && current.sessionId === sessionId) {
            current.status = 'approved';
            current.approvedAt = current.approvedAt || Date.now();
            return current;
          }
          // Do not revive superseded/expired/consumed records.
        });
        qrLog('QR_APPROVE_RECOVERED', { challengeId: challengeId.slice(0, 8), uidTag, recovery: 'active-session' });
        res.set('Cache-Control', 'no-store');
        return res.json({ ok: true, approved: true, message: 'desktop-authorized' });
      }
      const age = Date.now() - Number(existing.approvedAt || existing.createdAt || Date.now());
      if (age >= APPROVING_RECOVERY_MS) {
        const reset = await runTransaction(challengeRef, current => {
          if (!current || current.status !== 'approving' || current.uid !== String(uid) || current.sessionId !== sessionId) return;
          if (isTerminalStatus(current.status) && current.status !== 'approving') return;
          if (Number(current.expiresAt || 0) <= Date.now()) { current.status = 'expired'; return current; }
          current.status = 'pending';
          delete current.uid; delete current.sessionId; delete current.sessionTokenHash; delete current.approvedAt;
          return current;
        });
        const latest = (reset.snapshot && reset.snapshot.val()) || {};
        if (latest.status === 'pending') {
          qrLog('QR_APPROVE_RECOVERED', { challengeId: challengeId.slice(0, 8), uidTag, recovery: 'stale-approving-reset' });
          Object.assign(existing, latest);
        } else if (latest.status === 'expired') {
          qrLog('QR_APPROVE_REJECTED', { challengeId: challengeId.slice(0, 8), uidTag, reason: 'expired-during-recovery' });
          return res.status(409).json({ ok: false, error: 'qr-expired' });
        } else if (latest.status === 'superseded') {
          return res.status(409).json({ ok: false, error: 'qr-superseded' });
        } else {
          return res.json({ ok: true, approved: true, pending: true, message: 'desktop-authorization-processing' });
        }
      } else {
        res.set('Cache-Control', 'no-store');
        return res.json({ ok: true, approved: true, pending: true, message: 'desktop-authorization-processing' });
      }
    }

    if (existing.status && existing.status !== 'pending') {
      const reason = existing.status === 'superseded' ? 'qr-superseded'
        : existing.status === 'expired' ? 'qr-expired'
        : existing.status === 'locked' ? 'too-many-attempts'
        : (existing.status === 'approved' || existing.status === 'consumed') ? 'qr-already-approved'
        : 'qr-state-conflict';
      qrLog('QR_APPROVE_REJECTED', { challengeId: challengeId.slice(0, 8), uidTag, status: existing.status || 'missing', reason });
      return res.status(409).json({ ok: false, error: reason });
    }
    if (Number(existing.expiresAt || 0) <= Date.now()) {
      await runTransaction(challengeRef, current => {
        if (!current || (current.status && current.status !== 'pending')) return;
        current.status = 'expired';
        current.expiredAt = Date.now();
        return current;
      });
      qrLog('QR_APPROVE_REJECTED', { challengeId: challengeId.slice(0, 8), uidTag, reason: 'qr-expired' });
      return res.status(409).json({ ok: false, error: 'qr-expired' });
    }

    // Confirm the phone UID exists in the business database before authorizing.
    const userSnap = await db.ref(`users/${uid}`).once('value');
    if (!userSnap.exists()) {
      qrLog('QR_APPROVE_REJECTED', { challengeId: challengeId.slice(0, 8), uidTag, reason: 'wallet-user-not-found' });
      return res.status(404).json({ ok: false, error: 'wallet-user-not-found' });
    }

    qrLog('QR_APPROVE_PRE_TRANSACTION', {
      challengeId: challengeId.slice(0, 8),
      status: existing.status || 'missing',
      hasScanHash: !!existing.scanTokenHash,
      expiresAt: Number(existing.expiresAt || 0),
      databaseNode: 'qrLoginChallengesV2',
      browserKeyTag: expectedBrowserKey ? hash(expectedBrowserKey).slice(0, 8) : null,
      clientKeyTag: expectedClientKey ? hash(expectedClientKey).slice(0, 8) : null
    });

    const sessionId = randomHex(16);
    const sessionToken = hash(`xwqr-device-session:${scanSecret}:${uid}`);
    const approvedAt = Date.now();

    const tx = await runTransaction(challengeRef, current => {
      // Guard: never transition terminal states (especially superseded) back to approved/approving.
      if (!current) return;
      if (current.status === 'superseded' || current.status === 'expired' ||
          current.status === 'consumed' || current.status === 'revoked' ||
          current.status === 'locked' || current.status === 'approved') {
        return;
      }
      if (current.status !== 'pending') return;
      if (Number(current.expiresAt || 0) <= Date.now()) {
        current.status = 'expired';
        current.expiredAt = Date.now();
        return current;
      }
      if (!safeEqualHex(hash(scanSecret), current.scanTokenHash)) {
        current.attempts = Number(current.attempts || 0) + 1;
        if (current.attempts >= MAX_ATTEMPTS) current.status = 'locked';
        return current;
      }
      // Re-check device binding inside the transaction.
      if (expectedBrowserKey && current.browserKey && current.browserKey !== expectedBrowserKey) return;
      if (expectedClientKey && current.clientKey && current.clientKey !== expectedClientKey) return;

      current.status = 'approving';
      current.uid = String(uid);
      current.sessionId = sessionId;
      current.sessionTokenHash = hash(sessionToken);
      current.approvedAt = approvedAt;
      return current;
    });

    if (!tx.committed) {
      const latest = (tx.snapshot && tx.snapshot.val()) || {};
      if (latest.status === 'superseded') {
        qrLog('QR_APPROVE_REJECTED', { challengeId: challengeId.slice(0, 8), uidTag, reason: 'qr-superseded-during-tx' });
        return res.status(409).json({ ok: false, error: 'qr-superseded' });
      }
      if ((latest.status === 'approved' || latest.status === 'consumed' || latest.status === 'approving') && latest.uid === String(uid)) {
        res.set('Cache-Control', 'no-store');
        return res.json({ ok: true, approved: true, pending: latest.status === 'approving', message: 'desktop-authorized' });
      }
      const error = latest.status === 'locked' ? 'too-many-attempts'
        : !latest.status ? 'qr-record-disappeared-during-approval'
        : Number(latest.expiresAt || 0) <= Date.now() || latest.status === 'expired' ? 'qr-expired'
        : latest.status === 'pending' ? 'invalid-qr-token'
        : (latest.status === 'approved' || latest.status === 'consumed') ? 'qr-already-approved'
        : 'qr-state-conflict';
      qrLog('QR_APPROVE_REJECTED', { challengeId: challengeId.slice(0, 8), uidTag, status: latest.status || 'missing', reason: error });
      return res.status(error === 'invalid-qr-token' ? 401 : 409).json({ ok: false, error });
    }

    const reserved = tx.snapshot.val() || {};
    if (reserved.status !== 'approving' || reserved.uid !== String(uid) || reserved.sessionId !== sessionId) {
      qrLog('QR_APPROVE_REJECTED', {
        challengeId: challengeId.slice(0, 8), uidTag,
        status: reserved.status || 'missing', reason: 'reservation-conflict'
      });
      return res.status(409).json({
        ok: false,
        error: reserved.status === 'superseded' ? 'qr-superseded' : 'qr-state-conflict'
      });
    }

    const device = {
      status: 'active',
      tokenHash: hash(sessionToken),
      createdAt: approvedAt,
      label: String(deviceLabel || 'Desktop browser').slice(0, 100),
      userAgent: String(req.headers['user-agent'] || '').slice(0, 240),
      browserKey: expectedBrowserKey || null,
      clientKey: expectedClientKey || null
    };

    try {
      await db.ref(`users/${uid}/deviceSessions/${sessionId}`).set(device);
      if (expectedBrowserKey) {
        await revokeSameDeviceSessions(uid, expectedBrowserKey, sessionId);
      }
      await db.ref(`users/${uid}/walletClientProfile`).update({
        walletName: String(walletName || 'Wallet 1').slice(0, 48),
        avatarUrl: String(avatarUrl || '').slice(0, 2048),
        updatedAt: approvedAt
      });

      // Finalize to approved only if still approving for this session — never from superseded.
      const finalize = await runTransaction(challengeRef, current => {
        if (!current) return;
        if (current.status === 'superseded' || current.status === 'expired' ||
            current.status === 'consumed' || current.status === 'revoked') {
          return;
        }
        if (current.status === 'approving' && current.sessionId === sessionId && current.uid === String(uid)) {
          current.status = 'approved';
          current.approvedAt = current.approvedAt || Date.now();
          return current;
        }
        if (current.status === 'approved' && current.sessionId === sessionId && current.uid === String(uid)) {
          return current;
        }
      });
      const finalized = (finalize.snapshot && finalize.snapshot.val()) || {};
      if (finalized.status !== 'approved') {
        await db.ref(`users/${uid}/deviceSessions/${sessionId}`).remove().catch(() => {});
        qrLog('QR_APPROVE_REJECTED', {
          challengeId: challengeId.slice(0, 8), uidTag,
          status: finalized.status || 'missing', reason: 'finalize-blocked'
        });
        return res.status(409).json({
          ok: false,
          error: finalized.status === 'superseded' ? 'qr-superseded' : 'qr-state-conflict'
        });
      }

      qrLog('QR_APPROVE_SUCCESS', {
        challengeId: challengeId.slice(0, 8),
        uidTag,
        sessionId: sessionId.slice(0, 8),
        browserKeyTag: expectedBrowserKey ? hash(expectedBrowserKey).slice(0, 8) : null
      });
    } catch (writeError) {
      await db.ref(`users/${uid}/deviceSessions/${sessionId}`).remove().catch(() => {});
      await runTransaction(challengeRef, current => {
        if (!current || current.status !== 'approving' || current.sessionId !== sessionId) return;
        current.status = Number(current.expiresAt || 0) > Date.now() ? 'pending' : 'expired';
        delete current.uid; delete current.sessionId; delete current.sessionTokenHash; delete current.approvedAt;
        return current;
      }).catch(() => {});
      qrLog('QR_APPROVE_FAILED', {
        challengeId: challengeId.slice(0, 8), uidTag,
        reason: 'firebase-write-failed',
        message: String(writeError.message || '').slice(0, 160)
      });
      throw writeError;
    }

    res.set('Cache-Control', 'no-store');
    return res.json({ ok: true, approved: true, message: 'desktop-authorized', sessionId });
  } catch (e) {
    console.error('[QR login] approve failed:', e.message);
    return res.status(500).json({ ok: false, error: 'qr-approval-failed' });
  }
});

router.post('/poll', async (req, res) => {
  if (!requireDb(res)) return;
  try {
    const { challengeId, pollSecret, browserKey, clientKey } = req.body || {};
    if (!/^[a-f0-9]{32}$/i.test(String(challengeId || '')) || !/^[a-f0-9]{64}$/i.test(String(pollSecret || ''))) {
      return res.status(400).json({ ok: false, error: 'invalid-request' });
    }
    const ref = db.ref(`qrLoginChallengesV2/${challengeId}`);
    const snap = await ref.once('value');
    let challenge = snap.val() || {};
    if (!safeEqualHex(hash(pollSecret), challenge.pollTokenHash)) {
      qrLog('QR_POLL_REJECTED', { challengeId: String(challengeId).slice(0, 8), reason: 'invalid-poll-token' });
      return res.status(401).json({ ok: false, error: 'invalid-poll-token' });
    }

    // Optional binding check: a tab must not consume another tab's approval.
    if (browserKey && challenge.browserKey && String(browserKey) !== String(challenge.browserKey)) {
      return res.status(409).json({ ok: false, error: 'qr-device-mismatch' });
    }
    if (clientKey && challenge.clientKey && String(clientKey) !== String(challenge.clientKey)) {
      return res.status(409).json({ ok: false, error: 'qr-device-mismatch' });
    }

    if (challenge.status === 'superseded') {
      qrLog('QR_POLL_RESULT', { challengeId: String(challengeId).slice(0, 8), status: 'superseded' });
      return res.json({ ok: true, status: 'superseded' });
    }

    // Expire atomically. A plain update here can overwrite a phone approval
    // that commits after this poll's initial read but before the update.
    if ((challenge.status === 'pending' || !challenge.status) && Number(challenge.expiresAt || 0) <= Date.now()) {
      const expiryTx = await runTransaction(ref, current => {
        if (!current) return;
        if (current.status === 'approved' || current.status === 'consumed' ||
            current.status === 'approving' || current.status === 'superseded') return;
        if (current.status !== 'pending' && current.status) return;
        if (Number(current.expiresAt || 0) > Date.now()) return;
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
          status: latest.status || 'expired',
          expiresAt: Number(latest.expiresAt || 0),
          serverNow: Date.now()
        });
        return res.json({ ok: true, status: latest.status || 'expired' });
      }
    }

    // Recover a completed phone approval if a concurrent/stale expiry write
    // changed only the status field. Active device session is authoritative.
    // NEVER recover from superseded.
    if (challenge.status === 'expired' && challenge.uid && challenge.sessionId && challenge.sessionTokenHash) {
      const recoverySessionSnap = await db.ref(`users/${challenge.uid}/deviceSessions/${challenge.sessionId}`).once('value');
      const recoverySession = recoverySessionSnap.val() || {};
      if (recoverySession.status === 'active' &&
          safeEqualHex(recoverySession.tokenHash, challenge.sessionTokenHash)) {
        const recoveredTx = await runTransaction(ref, current => {
          if (!current || current.status !== 'expired') return;
          if (current.uid !== challenge.uid || current.sessionId !== challenge.sessionId) return;
          if (current.sessionTokenHash !== challenge.sessionTokenHash) return;
          current.status = 'approved';
          current.recoveredApprovalAt = Date.now();
          return current;
        });
        const recovered = (recoveredTx.snapshot && recoveredTx.snapshot.val()) || {};
        if (recovered.status === 'approved') {
          challenge = recovered;
          qrLog('QR_POLL_RECOVERED', { challengeId: String(challengeId).slice(0, 8), result: 'approved-session-restored' });
        }
      }
    }

    if (challenge.status === 'approving' && Date.now() - Number(challenge.approvedAt || 0) >= APPROVING_RECOVERY_MS) {
      const sessionRef = challenge.uid && challenge.sessionId
        ? db.ref(`users/${challenge.uid}/deviceSessions/${challenge.sessionId}`) : null;
      const sessionSnap = sessionRef ? await sessionRef.once('value') : null;
      const session = sessionSnap ? (sessionSnap.val() || {}) : {};
      if (session.status === 'active' && session.tokenHash === challenge.sessionTokenHash) {
        await runTransaction(ref, current => {
          if (current && current.status === 'approving' && current.sessionId === challenge.sessionId) {
            current.status = 'approved';
            return current;
          }
        });
        qrLog('QR_POLL_RECOVERED', { challengeId: String(challengeId).slice(0, 8), result: 'approved' });
      } else {
        await runTransaction(ref, current => {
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

    const statusNow = publicChallengeStatus(challenge);
    if (statusNow !== 'approved' && statusNow !== 'consumed') {
      qrLog('QR_POLL_RESULT', {
        challengeId: String(challengeId).slice(0, 8),
        status: statusNow,
        hasUid: !!challenge.uid,
        hasSession: !!challenge.sessionId,
        expiresAt: Number(challenge.expiresAt || 0),
        serverNow: Date.now()
      });
      // Important: never collapse unknown/pending into a false "expired" while TTL remains.
      return res.json({
        ok: true,
        status: statusNow,
        expiresAt: Number(challenge.expiresAt || 0) || undefined
      });
    }

    const userSnap = await db.ref(`users/${challenge.uid}`).once('value');
    const user = userSnap.val() || {};
    const profile = user.walletClientProfile || {};
    if (!challenge.sessionId || !challenge.uid) {
      return res.status(409).json({ ok: false, error: 'qr-session-incomplete' });
    }

    if (challenge.status === 'approved') {
      const consumeTx = await runTransaction(ref, current => {
        if (!current || !safeEqualHex(hash(pollSecret), current.pollTokenHash)) return;
        if (current.status === 'approved') {
          current.status = 'consumed';
          current.consumedAt = Date.now();
          return current;
        }
        if (current.status === 'consumed') return current;
        return;
      });
      if (!consumeTx.committed) {
        const latest = (consumeTx.snapshot && consumeTx.snapshot.val()) || {};
        if (latest.status !== 'consumed' || !safeEqualHex(hash(pollSecret), latest.pollTokenHash)) {
          return res.json({ ok: true, status: publicChallengeStatus(latest) });
        }
      }
    }

    const balance = Number(user.balance || 0);
    res.set('Cache-Control', 'no-store');
    qrLog('QR_POLL_RESULT', {
      challengeId: String(challengeId).slice(0, 8),
      status: 'approved',
      sessionId: String(challenge.sessionId).slice(0, 8),
      uidTag: hash(String(challenge.uid)).slice(0, 10)
    });
    return res.json({
      ok: true,
      status: 'approved',
      uid: challenge.uid,
      sessionId: challenge.sessionId,
      browserKey: challenge.browserKey || null,
      clientKey: challenge.clientKey || null,
      profile: {
        wallet: user.wallet || '',
        name: profile.walletName || user.walletName || user.name || 'Wallet 1',
        avatarUrl: profile.avatarUrl || ''
      },
      walletSnapshot: {
        uid: challenge.uid,
        balance,
        userExists: true
      }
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
    if (!safeUid(String(uid || '')) || !/^[a-f0-9]{32}$/i.test(String(sessionId || '')) || !/^[a-f0-9]{64}$/i.test(String(sessionToken || ''))) {
      return res.status(400).json({ ok: false, valid: false });
    }
    const ref = db.ref(`users/${uid}/deviceSessions/${sessionId}`);
    const snap = await ref.once('value');
    const session = snap.val() || {};
    const valid = session.status === 'active' && safeEqualHex(hash(sessionToken), session.tokenHash);
    if (valid) await ref.child('lastSeenAt').set(Date.now());
    return res.json({ ok: true, valid, browserKey: session.browserKey || null });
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
    const devices = Object.entries(sessions).map(([id, value]) => ({
      id,
      label: value.label || 'Device',
      createdAt: value.createdAt || 0,
      lastSeenAt: value.lastSeenAt || 0,
      status: value.status || 'revoked',
      browserKey: value.browserKey || null
    }));
    return res.json({ ok: true, devices });
  } catch (e) { return res.status(500).json({ ok: false }); }
});

router.post('/revoke-device', async (req, res) => {
  if (!requireDb(res)) return;
  try {
    const { uid, password, sessionId } = req.body || {};
    if (!safeUid(String(uid || '')) || !/^[a-f0-9]{32}$/i.test(String(sessionId || '')) || !password) {
      return res.status(400).json({ ok: false, error: 'invalid-request' });
    }
    const userRef = db.ref(`users/${uid}`);
    const snap = await userRef.once('value');
    const user = snap.val() || {};
    if (!await verifyPassword(user, password)) return res.status(401).json({ ok: false, error: 'incorrect-password' });
    await userRef.child(`deviceSessions/${sessionId}`).update({ status: 'revoked', revokedAt: Date.now() });
    return res.json({ ok: true });
  } catch (e) { return res.status(500).json({ ok: false }); }
});

// Exported helpers for automated tests (not mounted as routes).
router._test = {
  hash,
  randomHex,
  safeEqualHex,
  safeUid,
  safeKey,
  isTerminalStatus,
  publicChallengeStatus,
  TTL_MS,
  TERMINAL_STATUSES,
  supersedeClientChallenges,
  revokeSameDeviceSessions,
  runTransaction,
  get db() { return db; },
  setDb(mock) { db = mock; }
};

module.exports = router;
