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

function b64u(buf) { return Buffer.from(buf).toString('base64url'); }
function deviceTypeFromUA(ua){return /mobile|android|iphone|ipad|ipod/i.test(String(ua||''))?'mobile':'desktop';}
function fromB64u(value) { return Buffer.from(String(value || ''), 'base64url'); }
function rpContext(req) {
  const origin = String(req.headers.origin || '');
  let parsed;
  try { parsed = new URL(origin); } catch (_) { throw new Error('webauthn-origin-required'); }
  if (parsed.protocol !== 'https:' && parsed.hostname !== 'localhost') throw new Error('webauthn-https-required');
  const allowed = String(process.env.XW_ALLOWED_ORIGINS || 'https://xwalletmarket.com').split(',').map(x => x.trim()).filter(Boolean);
  if (!allowed.includes(origin) && !allowed.some(x => { try { return new URL(x).host === parsed.host; } catch (_) { return false; } })) throw new Error('webauthn-origin-not-allowed');
  return { origin, rpId: parsed.hostname };
}
function decodeCbor(buffer) {
  const b = Buffer.from(buffer); let offset = 0;
  function readLength(ai) {
    if (ai < 24) return ai;
    if (ai === 24) return b[offset++];
    if (ai === 25) { const n=b.readUInt16BE(offset); offset+=2; return n; }
    if (ai === 26) { const n=b.readUInt32BE(offset); offset+=4; return n; }
    if (ai === 27) { const n=Number(b.readBigUInt64BE(offset)); offset+=8; return n; }
    throw new Error('unsupported-cbor-length');
  }
  function item() {
    const head=b[offset++], major=head>>5, ai=head&31;
    if (major===0) return readLength(ai);
    if (major===1) return -1-readLength(ai);
    if (major===2) { const n=readLength(ai),v=b.subarray(offset,offset+n);offset+=n;return Buffer.from(v); }
    if (major===3) { const n=readLength(ai),v=b.subarray(offset,offset+n);offset+=n;return v.toString('utf8'); }
    if (major===4) { const n=readLength(ai),a=[];for(let i=0;i<n;i++)a.push(item());return a; }
    if (major===5) { const n=readLength(ai),m=new Map();for(let i=0;i<n;i++){const k=item();m.set(k,item());}return m; }
    if (major===7 && ai===20) return false;
    if (major===7 && ai===21) return true;
    if (major===7 && ai===22) return null;
    throw new Error('unsupported-cbor-item');
  }
  const value=item();
  if(offset!==b.length) throw new Error('trailing-cbor-data');
  return value;
}
function cborMapValue(map, key) { return map instanceof Map ? map.get(key) : undefined; }
function webauthnClientData(encoded, expectedType, challenge, origin) {
  const raw=fromB64u(encoded), data=JSON.parse(raw.toString('utf8'));
  if(data.type!==expectedType||data.challenge!==challenge||data.origin!==origin||data.crossOrigin===true)throw new Error('webauthn-client-data-invalid');
  return {raw,data};
}
function webauthnPublicKeyFromCose(cose) {
  const kty=cborMapValue(cose,1), alg=cborMapValue(cose,3);
  if(kty!==2||alg!==-7||cborMapValue(cose,-1)!==1)throw new Error('webauthn-key-algorithm-unsupported');
  const x=cborMapValue(cose,-2),y=cborMapValue(cose,-3);
  if(!Buffer.isBuffer(x)||!Buffer.isBuffer(y)||x.length!==32||y.length!==32)throw new Error('webauthn-ec-key-invalid');
  const jwk={kty:'EC',crv:'P-256',x:b64u(x),y:b64u(y),ext:true};
  return crypto.createPublicKey({key:jwk,format:'jwk'}).export({type:'spki',format:'pem'}).toString();
}
function verifyWebauthnAttestation(attestationObject, expectedRpId) {
  const att=decodeCbor(fromB64u(attestationObject));
  if(!(att instanceof Map)||cborMapValue(att,'fmt')!=='none')throw new Error('webauthn-attestation-format-unsupported');
  const authData=cborMapValue(att,'authData');
  if(!Buffer.isBuffer(authData)||authData.length<55)throw new Error('webauthn-auth-data-invalid');
  const rpHash=crypto.createHash('sha256').update(expectedRpId).digest();
  if(!crypto.timingSafeEqual(authData.subarray(0,32),rpHash))throw new Error('webauthn-rp-id-mismatch');
  const flags=authData[32];
  if(!(flags&0x01)||!(flags&0x04)||!(flags&0x40))throw new Error('webauthn-user-verification-required');
  const idLen=authData.readUInt16BE(53),idStart=55,idEnd=idStart+idLen;
  if(!idLen||idEnd>=authData.length)throw new Error('webauthn-credential-id-invalid');
  const credentialId=authData.subarray(idStart,idEnd);
  const cose=decodeCbor(authData.subarray(idEnd));
  return {credentialId:b64u(credentialId),publicKeyPem:webauthnPublicKeyFromCose(cose),signCount:authData.readUInt32BE(33)};
}
function verifyWebauthnAssertion(assertion, credential, challenge, origin, rpId) {
  const client=webauthnClientData(assertion.clientDataJSON,'webauthn.get',challenge,origin);
  const authData=fromB64u(assertion.authenticatorData),signature=fromB64u(assertion.signature);
  if(authData.length<37)throw new Error('webauthn-auth-data-invalid');
  const rpHash=crypto.createHash('sha256').update(rpId).digest();
  if(!crypto.timingSafeEqual(authData.subarray(0,32),rpHash))throw new Error('webauthn-rp-id-mismatch');
  const flags=authData[32],counter=authData.readUInt32BE(33);
  if(!(flags&0x01)||!(flags&0x04))throw new Error('webauthn-user-verification-required');
  const signed=Buffer.concat([authData,crypto.createHash('sha256').update(client.raw).digest()]);
  if(!crypto.verify('sha256',signed,credential.publicKeyPem,signature))throw new Error('webauthn-signature-invalid');
  if(counter&&Number(credential.signCount||0)&&counter<=Number(credential.signCount||0))throw new Error('webauthn-counter-replay');
  return counter;
}
function verifySignedDeviceProof(token) {
  try {
    const secret=String(process.env.AUTH_SESSION_SECRET||''),parts=String(token||'').split('.');
    if(secret.length<32||parts.length!==2)return null;
    const sig=crypto.createHmac('sha256',secret).update(parts[0]).digest('base64url');
    const a=Buffer.from(sig),b=Buffer.from(parts[1]);
    if(a.length!==b.length||!crypto.timingSafeEqual(a,b))return null;
    const p=JSON.parse(Buffer.from(parts[0],'base64url').toString('utf8'));
    return Number(p.exp||0)>Date.now()?p:null;
  } catch (_) { return null; }
}
function issueSignedDeviceProof(payload) {
  const secret=String(process.env.AUTH_SESSION_SECRET||'');
  if(secret.length<32)throw new Error('AUTH_SESSION_SECRET must contain at least 32 characters');
  const body=b64u(Buffer.from(JSON.stringify({...payload,exp:Date.now()+120000})));
  return body+'.'+crypto.createHmac('sha256',secret).update(body).digest('base64url');
}
function verifyWalletAuthToken(token, uid) {
  try {
    const secret=String(process.env.AUTH_SESSION_SECRET||''),parts=String(token||'').split('.');
    if(secret.length<32||parts.length!==2)return false;
    const sig=crypto.createHmac('sha256',secret).update(parts[0]).digest('base64url');
    const a=Buffer.from(sig),b=Buffer.from(parts[1]);
    if(a.length!==b.length||!crypto.timingSafeEqual(a,b))return false;
    const p=JSON.parse(Buffer.from(parts[0],'base64url').toString('utf8'));
    return String(p.uid||'')===String(uid)&&Number(p.exp||0)>Math.floor(Date.now()/1000);
  } catch (_) { return false; }
}
function qrCookie(req,name){const raw=String(req.headers.cookie||'');for(const part of raw.split(';')){const i=part.indexOf('=');if(i<0)continue;if(part.slice(0,i).trim()===name){try{return decodeURIComponent(part.slice(i+1).trim());}catch(_){return part.slice(i+1).trim();}}}return '';}
async function verifyExistingDeviceSession(uid, req) {
  const sid=String(req.headers['x-xw-device-session']||req.body&&req.body.sessionId||qrCookie(req,'xw_qr_session_id'));
  const token=String(req.headers['x-xw-device-token']||req.body&&req.body.sessionToken||qrCookie(req,'xw_qr_session_token'));
  if(sid||token){
    if(!/^[a-f0-9]{32}$/i.test(sid)||!/^[a-f0-9]{64}$/i.test(token))return null;
    const snap=await db.ref(`users/${uid}/deviceSessions/${sid}`).once('value'),session=snap.val()||{};
    const supplied=hash(token);
    if(session.status!=='active'||!safeEqualHex(supplied,session.tokenHash))return null;
    if(session.deviceKey){const slot=(await db.ref(`users/${uid}/deviceSlots/${session.deviceKey}`).once('value')).val()||{};if(slot.activeSessionId!==sid)return null;}
    return {sessionId:sid,sessionToken:token,session};
  }
  const bearer=String(req.headers.authorization||'').replace(/^Bearer\s+/i,'')||qrCookie(req,'xw_auth_session_token');
  if(verifyWalletAuthToken(bearer,uid))return {authToken:bearer};
  return null;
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

router.post('/create', async (req, res) => {
  if (!requireDb(res)) return;
  try {
    // Do not globally delete challenge records during QR creation: cleanup can
    // race with an approval in another browser tab. Expiry is enforced per challenge.

    const deviceProof = verifySignedDeviceProof(req.body && req.body.deviceProof);
    const deviceKey = deviceProof ? String(deviceProof.deviceKey || '') : '';
    const id = randomHex(16);
    const scanSecret = randomHex(32);
    const pollSecret = randomHex(32);
    const createdAt = Date.now();
    const expiresAt = createdAt + TTL_MS;
    const challengeRef = db.ref(`qrLoginChallengesV2/${id}`);
    await challengeRef.set({
      status: 'pending', scanTokenHash: hash(scanSecret), pollTokenHash: hash(pollSecret),
      createdAt, expiresAt, attempts: 0,
      deviceKey: /^[a-f0-9]{64}$/.test(deviceKey) ? deviceKey : '',
      deviceProofUid: deviceProof ? String(deviceProof.uid || '') : '',
      deviceType: deviceTypeFromUA(req.headers['user-agent'])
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
    if(!safeUid(String(uid||''))||!(await verifyExistingDeviceSession(String(uid),req)))return res.status(401).json({ok:false,error:'phone-device-session-required'});
    const match = /^xwqr:([a-f0-9]{32}):([a-f0-9]{64})$/i.exec(String(qrPayload || ''));
    // Possession of the short-lived, one-time QR secret from the already-open
    // wallet scanner is the approval. No second button or password is needed.
    if (!match || !safeUid(String(uid || ''))) {
      return res.status(400).json({ ok: false, error: 'invalid-approval-request' });
    }
    const challengeId = match[1];
    const scanSecret = match[2];
    const uidTag = hash(String(uid)).slice(0, 10);
    if (existing.deviceProofUid && String(existing.deviceProofUid) !== String(uid)) return res.status(403).json({ok:false,error:'device-passkey-account-mismatch'});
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

    const deviceKey = /^[a-f0-9]{64}$/.test(String(existing.deviceKey || '')) ? String(existing.deviceKey) : ('browser-' + randomHex(12));
    const slotRef = db.ref(`users/${uid}/deviceSlots/${deviceKey}`);
    let previousSessionId = '';
    const slotTx = await slotRef.transaction(current => {
      previousSessionId = String(current && current.activeSessionId || '');
      return { activeSessionId: sessionId, deviceType: String(existing.deviceType||'desktop'), credentialBacked: deviceKey.length === 64, createdAt: current && current.createdAt || approvedAt, lastSeenAt: approvedAt };
    });
    if (!slotTx.committed) throw new Error('device-slot-reservation-failed');
    if (previousSessionId && previousSessionId !== sessionId) await db.ref(`users/${uid}/deviceSessions/${previousSessionId}`).update({status:'revoked',revokedAt:approvedAt,revokedReason:'same-device-new-browser-session'}).catch(()=>{});
    const device = {
      status: 'active', tokenHash: hash(sessionToken), createdAt: approvedAt, deviceKey,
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
      await slotRef.transaction(current=>{if(!current||String(current.activeSessionId||'')!==sessionId)return;return previousSessionId?{...current,activeSessionId:previousSessionId,lastSeenAt:Date.now()} : null;}).catch(()=>{});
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
    return res.json({ ok: true, status: 'approved', uid: challenge.uid, sessionId: challenge.sessionId, deviceKey: challenge.deviceKey || '',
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
    const { challengeId, pollSecret, uid, syncSummary, snapshotHash, snapshotProof } = req.body || {};
    if (!/^[a-f0-9]{32}$/i.test(String(challengeId || '')) ||
        !/^[a-f0-9]{64}$/i.test(String(pollSecret || '')) ||
        !/^[a-f0-9]{64}$/i.test(String(snapshotHash || '')) ||
        !safeUid(String(uid || ''))) {
      return res.status(400).json({ ok:false, error:'invalid-request' });
    }
    const proof=verifySignedDeviceProof(snapshotProof);
    if(!proof||String(proof.uid||'')!==String(uid)||!proof.sessionId||!safeEqualHex(String(proof.hash||''),String(snapshotHash||''))||Number(proof.exp||0)<=Date.now())return res.status(401).json({ok:false,error:'server-snapshot-proof-invalid'});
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
    if (session.status !== 'active' || session.tokenHash !== challenge.sessionTokenHash || String(proof.sessionId)!==String(challenge.sessionId)) {
      return res.status(409).json({ ok:false, error:'qr-device-session-not-active' });
    }
    const safeSummary = {};
    ['recharge','withdraw','buysell','swap','plan','loans','holdings','transfers','accountData'].forEach(key => {
      const value = syncSummary && syncSummary[key];
      if (Number.isFinite(Number(value))) safeSummary[key] = Math.max(0, Math.min(1000000, Number(value)));
    });
    if (Number(safeSummary.accountData || 0) < 1 || !Number.isFinite(Number(safeSummary.transfers))) {
      return res.status(409).json({ ok:false, error:'complete-account-snapshot-required' });
    }
    for (const key of Object.keys(proof.summary || {})) {
      if (Number(safeSummary[key]) !== Number(proof.summary[key])) return res.status(409).json({ok:false,error:'snapshot-record-count-mismatch',category:key});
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
    if(!safeUid(String(uid||''))||!(await verifyExistingDeviceSession(String(uid),req)))return res.status(401).json({ok:false,error:'phone-device-session-required'});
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


router.post('/device-auth/assert-options', async (req,res)=>{
  if(!requireDb(res))return;
  try{
    const ctx=rpContext(req),challengeId=randomHex(16),challenge=b64u(crypto.randomBytes(32)),createdAt=Date.now();
    await db.ref(`deviceAuthChallenges/${challengeId}`).set({purpose:'assert',challenge,origin:ctx.origin,rpId:ctx.rpId,createdAt,expiresAt:createdAt+120000});
    res.set('Cache-Control','no-store');
    return res.json({ok:true,challengeId,publicKey:{challenge:Buffer.from(challenge,'base64url'),rpId:ctx.rpId,timeout:90000,userVerification:'required'}});
  }catch(e){return res.status(400).json({ok:false,error:e.message||'device-auth-options-failed'});}
});
router.post('/device-auth/assert', async(req,res)=>{
  if(!requireDb(res))return;
  try{
    const {challengeId,assertion}=req.body||{};
    if(!/^[a-f0-9]{32}$/.test(String(challengeId||''))||!assertion||assertion.type!=='public-key'||!assertion.id||(assertion.rawId&&assertion.rawId!==assertion.id))return res.status(400).json({ok:false,error:'invalid-device-assertion'});
    const chRef=db.ref(`deviceAuthChallenges/${challengeId}`),ch=(await chRef.once('value')).val()||{};
    if(ch.purpose!=='assert'||Number(ch.expiresAt||0)<=Date.now())return res.status(410).json({ok:false,error:'device-auth-challenge-expired'});
    const credHash=hash(assertion.id),index=(await db.ref(`webauthnCredentialIndex/${credHash}`).once('value')).val()||{};
    if(!index.uid)return res.status(401).json({ok:false,error:'device-passkey-not-registered'});
    const credRef=db.ref(`users/${index.uid}/deviceCredentials/${credHash}`),credential=(await credRef.once('value')).val()||{};
    if(!credential.publicKeyPem||credential.credentialId!==assertion.id)return res.status(401).json({ok:false,error:'device-passkey-not-found'});
    if(assertion.response&&assertion.response.userHandle&&assertion.response.userHandle!==b64u(crypto.createHash('sha256').update(String(index.uid)).digest().subarray(0,32)))return res.status(401).json({ok:false,error:'device-passkey-user-mismatch'});
    const counter=verifyWebauthnAssertion(assertion,credential,ch.challenge,ch.origin,ch.rpId);
    if(counter)await credRef.update({signCount:counter,lastUsedAt:Date.now()});else await credRef.child('lastUsedAt').set(Date.now());
    await chRef.update({usedAt:Date.now()});
    const deviceType=deviceTypeFromUA(req.headers['user-agent']);
    const deviceKey=hash(credHash+':'+deviceType);
    const deviceProof=issueSignedDeviceProof({uid:String(index.uid),deviceKey,credentialId:assertion.id,deviceType});
    return res.json({ok:true,uid:String(index.uid),deviceKey,deviceProof});
  }catch(e){return res.status(401).json({ok:false,error:e.message||'device-passkey-verification-failed'});}
});
router.post('/device-auth/register-options', async(req,res)=>{
  if(!requireDb(res))return;
  try{
    const uid=String(req.body&&req.body.uid||'').trim();
    if(!safeUid(uid))return res.status(400).json({ok:false,error:'invalid-uid'});
    const auth=await verifyExistingDeviceSession(uid,req);
    if(!auth)return res.status(401).json({ok:false,error:'account-session-required'});
    const deviceType=deviceTypeFromUA(req.headers['user-agent']);
    const ctx=rpContext(req),challengeId=randomHex(16),challenge=b64u(crypto.randomBytes(32)),createdAt=Date.now();
    await db.ref(`deviceAuthChallenges/${challengeId}`).set({purpose:'register',uid,challenge,origin:ctx.origin,rpId:ctx.rpId,createdAt,expiresAt:createdAt+120000,sessionId:auth.sessionId||''});
    return res.json({ok:true,challengeId,publicKey:{challenge:Buffer.from(challenge,'base64url'),rp:{id:ctx.rpId,name:'X-WALLET'},user:{id:b64u(crypto.createHash('sha256').update(uid).digest().subarray(0,32)),name:uid,displayName:'X-WALLET Account'},pubKeyCredParams:[{type:'public-key',alg:-7}],timeout:90000,attestation:'none',authenticatorSelection:{authenticatorAttachment:'platform',residentKey:'required',userVerification:'required'}}});
  }catch(e){return res.status(400).json({ok:false,error:e.message||'device-registration-options-failed'});}
});
router.post('/device-auth/register', async(req,res)=>{
  if(!requireDb(res))return;
  try{
    const {uid,challengeId,attestation}=req.body||{};
    if(!safeUid(String(uid||''))||!attestation||attestation.type!=='public-key'||!attestation.id||(attestation.rawId&&attestation.rawId!==attestation.id))return res.status(400).json({ok:false,error:'invalid-device-registration'});
    const auth=await verifyExistingDeviceSession(String(uid),req);
    if(!auth)return res.status(401).json({ok:false,error:'account-session-required'});
    const chRef=db.ref(`deviceAuthChallenges/${challengeId}`),ch=(await chRef.once('value')).val()||{};
    if(ch.purpose!=='register'||ch.uid!==String(uid)||Number(ch.expiresAt||0)<=Date.now())return res.status(410).json({ok:false,error:'device-registration-challenge-expired'});
    const client=webauthnClientData(attestation.response.clientDataJSON,'webauthn.create',ch.challenge,ch.origin);
    const parsed=verifyWebauthnAttestation(attestation.response.attestationObject,ch.rpId);
    if(parsed.credentialId!==attestation.id)return res.status(400).json({ok:false,error:'device-credential-id-mismatch'});
    const credHash=hash(parsed.credentialId),credRef=db.ref(`users/${uid}/deviceCredentials/${credHash}`),globalRef=db.ref(`webauthnCredentialIndex/${credHash}`);
    const prior=(await globalRef.once('value')).val()||{};
    if(prior.uid&&prior.uid!==String(uid))return res.status(409).json({ok:false,error:'device-passkey-already-linked'});
    const deviceType=deviceTypeFromUA(req.headers['user-agent']);
    const record={credentialId:parsed.credentialId,publicKeyPem:parsed.publicKeyPem,signCount:parsed.signCount||0,rpId:ch.rpId,createdAt:Date.now(),lastUsedAt:Date.now(),deviceType};
    await credRef.set(record);await globalRef.set({uid:String(uid),createdAt:record.createdAt});await chRef.update({usedAt:Date.now()});
    const deviceKey=hash(credHash+':'+deviceType);
    let sessionId=auth.sessionId,sessionToken=auth.sessionToken,createdSession=false;
    if(!sessionId){
      sessionId=randomHex(16);sessionToken=randomHex(32);createdSession=true;
      await db.ref(`users/${uid}/deviceSessions/${sessionId}`).set({status:'pending',tokenHash:hash(sessionToken),createdAt:Date.now(),lastSeenAt:Date.now(),label:'Passkey device',deviceKey,authMethod:'passkey'});
    }
    const slotRef=db.ref(`users/${uid}/deviceSlots/${deviceKey}`);
    let oldId='';const tx=await slotRef.transaction(current=>{oldId=String(current&&current.activeSessionId||'');return{activeSessionId:sessionId,deviceType,credentialBacked:true,createdAt:current&&current.createdAt||Date.now(),lastSeenAt:Date.now()};});
    if(!tx.committed){if(createdSession)await db.ref(`users/${uid}/deviceSessions/${sessionId}`).remove().catch(()=>{});return res.status(409).json({ok:false,error:'device-slot-registration-conflict'});}
    await db.ref(`users/${uid}/deviceSessions/${sessionId}`).update({status:'active',deviceKey,passkeyCredentialHash:credHash,lastSeenAt:Date.now()});
    if(auth.session&&auth.session.deviceKey&&auth.session.deviceKey!==deviceKey){const oldSlotRef=db.ref(`users/${uid}/deviceSlots/${auth.session.deviceKey}`);await oldSlotRef.transaction(current=>current&&String(current.activeSessionId||'')===String(sessionId)?null:current).catch(()=>{});}
    if(oldId&&oldId!==sessionId)await db.ref(`users/${uid}/deviceSessions/${oldId}`).update({status:'revoked',revokedAt:Date.now(),revokedReason:'passkey-device-session-replaced'}).catch(()=>{});
    res.set('Cache-Control','no-store');
    return res.json({ok:true,deviceKey,sessionId,sessionToken:sessionToken||null,registered:true});
  }catch(e){return res.status(400).json({ok:false,error:e.message||'device-passkey-registration-failed'});}
});
router.post('/device-auth/session', async(req,res)=>{
  if(!requireDb(res))return;
  try{
    const {uid,deviceProof}=req.body||{},proof=verifySignedDeviceProof(deviceProof);
    if(!safeUid(String(uid||''))||!proof||String(proof.uid)!==String(uid))return res.status(401).json({ok:false,error:'device-proof-invalid'});
    const deviceKey=String(proof.deviceKey||'');
    if(!/^[a-f0-9]{64}$/.test(deviceKey))return res.status(400).json({ok:false,error:'device-key-invalid'});
    const sessionId=randomHex(16),sessionToken=randomHex(32),createdAt=Date.now(),deviceType=String(proof.deviceType||deviceTypeFromUA(req.headers['user-agent'])),slotRef=db.ref(`users/${uid}/deviceSlots/${deviceKey}`),sessionRef=db.ref(`users/${uid}/deviceSessions/${sessionId}`);
    await sessionRef.set({status:'pending',tokenHash:hash(sessionToken),deviceKey,passkeyCredentialHash:String(proof.credentialId||''),createdAt,lastSeenAt:createdAt,label:'Passkey device',authMethod:'passkey'});
    let oldId='';const tx=await slotRef.transaction(current=>{oldId=String(current&&current.activeSessionId||'');return{activeSessionId:sessionId,deviceType,credentialBacked:true,createdAt:current&&current.createdAt||createdAt,lastSeenAt:createdAt};});
    if(!tx.committed){await sessionRef.remove().catch(()=>{});return res.status(409).json({ok:false,error:'device-slot-conflict'});}
    await sessionRef.update({status:'active'});
    if(oldId&&oldId!==sessionId)await db.ref(`users/${uid}/deviceSessions/${oldId}`).update({status:'revoked',revokedAt:createdAt,revokedReason:'same-passkey-session-replaced'}).catch(()=>{});
    return res.json({ok:true,uid,sessionId,sessionToken,deviceKey});
  }catch(e){return res.status(401).json({ok:false,error:e.message||'device-session-create-failed'});}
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
    if (valid && session.deviceKey) {
      const slot=(await db.ref(`users/${uid}/deviceSlots/${session.deviceKey}`).once('value')).val()||{};
      valid=String(slot.activeSessionId||'')===String(sessionId);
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
