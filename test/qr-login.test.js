'use strict';

const assert = require('assert');
const http = require('http');
const express = require('express');
const crypto = require('crypto');
const { createMockDb } = require('./mock-firebase');

process.env.FIREBASE_SERVICE_ACCOUNT = '';
process.env.FIREBASE_DATABASE_URL = '';

const qrRouter = require('../qr-login');

function hash(v) {
  return crypto.createHash('sha256').update(String(v || '')).digest('hex');
}

function request(app, method, path, body) {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      const data = body ? JSON.stringify(body) : '';
      const req = http.request({
        hostname: '127.0.0.1', port, path, method,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(data)
        }
      }, res => {
        let raw = '';
        res.on('data', c => raw += c);
        res.on('end', () => {
          server.close();
          let json = {};
          try { json = JSON.parse(raw || '{}'); } catch (_) {}
          resolve({ status: res.statusCode, body: json, raw });
        });
      });
      req.on('error', err => { server.close(); reject(err); });
      if (data) req.write(data);
      req.end();
    });
  });
}

function makeApp(db) {
  qrRouter._test.setDb(db);
  const app = express();
  app.use(express.json());
  app.use('/api/qr-login', qrRouter);
  return app;
}

async function seedUser(db, uid, extra) {
  await db.ref('users/' + uid).set(Object.assign({
    balance: 123.45,
    wallet: 'W1',
    walletClientProfile: { walletName: 'Phone Wallet', avatarUrl: 'https://example.com/a.png' },
    settings: { loginPassword: 'secret-pass' },
    deviceSessions: {}
  }, extra || {}));
}

async function run() {
  const results = [];
  function pass(name) { results.push({ name, ok: true }); console.log('PASS', name); }
  function fail(name, err) { results.push({ name, ok: false, err: String(err && err.stack || err) }); console.error('FAIL', name, err); }

  // ---------- helpers ----------
  try {
    assert.strictEqual(qrRouter._test.safeKey('bk_abcdef0123456789'), 'bk_abcdef0123456789');
    assert.strictEqual(qrRouter._test.safeKey('bad key'), null);
    assert.strictEqual(qrRouter._test.safeUid('U123_456'), true);
    assert.strictEqual(qrRouter._test.isTerminalStatus('superseded'), true);
    assert.strictEqual(qrRouter._test.isTerminalStatus('pending'), false);
    assert.strictEqual(qrRouter._test.publicChallengeStatus({ status: 'pending', expiresAt: Date.now() + 10000 }), 'pending');
    assert.strictEqual(qrRouter._test.publicChallengeStatus({}), 'expired');
    pass('1a helpers: safeKey/safeUid/terminal/publicStatus');
  } catch (e) { fail('1a helpers', e); }

  // ---------- 1. QR generation: browserKey + clientKey, old cleaned ----------
  try {
    const db = createMockDb();
    const app = makeApp(db);
    const browserKey = 'bk_' + 'a'.repeat(32);
    const clientKey = 'ck_' + 'b'.repeat(32);

    const first = await request(app, 'POST', '/api/qr-login/create', { browserKey, clientKey });
    assert.strictEqual(first.status, 200);
    assert.strictEqual(first.body.ok, true);
    assert.ok(first.body.challengeId);
    assert.ok(first.body.qrPayload.startsWith('xwqr:'));
    assert.strictEqual(first.body.browserKey, browserKey);
    assert.strictEqual(first.body.clientKey, clientKey);

    const second = await request(app, 'POST', '/api/qr-login/create', { browserKey, clientKey });
    assert.strictEqual(second.status, 200);
    assert.notStrictEqual(first.body.challengeId, second.body.challengeId);
    assert.ok(second.body.supersededCount >= 1);

    const old = db.dump().qrLoginChallengesV2[first.body.challengeId];
    assert.strictEqual(old.status, 'superseded');
    const neu = db.dump().qrLoginChallengesV2[second.body.challengeId];
    assert.strictEqual(neu.status, 'pending');
    assert.strictEqual(neu.browserKey, browserKey);
    assert.strictEqual(neu.clientKey, clientKey);

    // Different tab (clientKey) must NOT supersede the other tab's QR.
    const otherTab = await request(app, 'POST', '/api/qr-login/create', {
      browserKey, clientKey: 'ck_' + 'c'.repeat(32)
    });
    assert.strictEqual(otherTab.status, 200);
    assert.strictEqual(db.dump().qrLoginChallengesV2[second.body.challengeId].status, 'pending');

    // Missing keys rejected.
    const bad = await request(app, 'POST', '/api/qr-login/create', {});
    assert.strictEqual(bad.status, 400);

    pass('1 QR generation: browserKey/clientKey + supersede old same-tab');
  } catch (e) { fail('1 QR generation', e); }

  // ---------- 2. Mobile approval: cannot approve superseded ----------
  try {
    const db = createMockDb();
    const app = makeApp(db);
    const uid = 'U1000_1';
    await seedUser(db, uid);
    const browserKey = 'bk_' + 'd'.repeat(32);
    const clientKey = 'ck_' + 'e'.repeat(32);

    const first = await request(app, 'POST', '/api/qr-login/create', { browserKey, clientKey });
    const second = await request(app, 'POST', '/api/qr-login/create', { browserKey, clientKey });
    assert.ok(second.body.supersededCount >= 1);

    const rejectOld = await request(app, 'POST', '/api/qr-login/approve', {
      qrPayload: first.body.qrPayload, uid
    });
    assert.strictEqual(rejectOld.status, 409);
    assert.strictEqual(rejectOld.body.error, 'qr-superseded');
    assert.strictEqual(db.dump().qrLoginChallengesV2[first.body.challengeId].status, 'superseded');

    const approveNew = await request(app, 'POST', '/api/qr-login/approve', {
      qrPayload: second.body.qrPayload, uid, deviceLabel: 'Desktop A'
    });
    assert.strictEqual(approveNew.status, 200);
    assert.strictEqual(approveNew.body.approved, true);
    assert.strictEqual(db.dump().qrLoginChallengesV2[second.body.challengeId].status, 'approved');

    pass('2 Mobile approval rejects superseded QR, accepts current');
  } catch (e) { fail('2 Mobile approval', e); }

  // ---------- 3. Server transaction: superseded cannot become approved ----------
  try {
    const db = createMockDb();
    const app = makeApp(db);
    const uid = 'U2000_2';
    await seedUser(db, uid);
    const browserKey = 'bk_' + 'f'.repeat(32);
    const clientKey = 'ck_' + 'g'.repeat(32);
    const created = await request(app, 'POST', '/api/qr-login/create', { browserKey, clientKey });
    const id = created.body.challengeId;

    // Force superseded after create (simulating concurrent refresh).
    await db.ref('qrLoginChallengesV2/' + id).update({ status: 'superseded', supersededAt: Date.now() });

    const approve = await request(app, 'POST', '/api/qr-login/approve', {
      qrPayload: created.body.qrPayload, uid
    });
    assert.strictEqual(approve.status, 409);
    assert.strictEqual(approve.body.error, 'qr-superseded');
    assert.strictEqual(db.dump().qrLoginChallengesV2[id].status, 'superseded');

    // Direct transaction guard: attempting to move superseded -> approving must no-op.
    const ref = db.ref('qrLoginChallengesV2/' + id);
    const tx = await qrRouter._test.runTransaction(ref, current => {
      if (!current) return;
      if (current.status === 'superseded') return; // same guard as production
      current.status = 'approving';
      return current;
    });
    assert.strictEqual(tx.committed, false);
    assert.strictEqual(db.dump().qrLoginChallengesV2[id].status, 'superseded');

    // Expired / consumed / revoked also stay terminal.
    for (const terminal of ['expired', 'consumed', 'revoked', 'locked']) {
      const c = await request(app, 'POST', '/api/qr-login/create', {
        browserKey: 'bk_' + terminal + 'xxxxxxxxxxxx',
        clientKey: 'ck_' + terminal + 'xxxxxxxxxxxx'
      });
      await db.ref('qrLoginChallengesV2/' + c.body.challengeId).update({ status: terminal });
      const r = await request(app, 'POST', '/api/qr-login/approve', {
        qrPayload: c.body.qrPayload, uid
      });
      assert.ok(r.status === 409 || r.status === 401, terminal + ' status=' + r.status);
      assert.notStrictEqual(db.dump().qrLoginChallengesV2[c.body.challengeId].status, 'approved');
      assert.notStrictEqual(db.dump().qrLoginChallengesV2[c.body.challengeId].status, 'approving');
    }

    pass('3 Server transaction never recovers superseded/terminal -> approved');
  } catch (e) { fail('3 Server transaction', e); }

  // ---------- 4. Desktop confirms login only after real approval ----------
  try {
    const db = createMockDb();
    const app = makeApp(db);
    const uid = 'U3000_3';
    await seedUser(db, uid, { balance: 88.5 });
    const browserKey = 'bk_' + 'h'.repeat(32);
    const clientKey = 'ck_' + 'i'.repeat(32);
    const created = await request(app, 'POST', '/api/qr-login/create', { browserKey, clientKey });

    // Poll before approve -> pending (NOT false expired while TTL remains).
    const pendingPoll = await request(app, 'POST', '/api/qr-login/poll', {
      challengeId: created.body.challengeId,
      pollSecret: created.body.pollSecret,
      browserKey, clientKey
    });
    assert.strictEqual(pendingPoll.status, 200);
    assert.strictEqual(pendingPoll.body.status, 'pending');
    assert.ok(!pendingPoll.body.uid);

    // Approve on phone.
    const approve = await request(app, 'POST', '/api/qr-login/approve', {
      qrPayload: created.body.qrPayload, uid, walletName: 'Phone Wallet'
    });
    assert.strictEqual(approve.body.approved, true);

    // Desktop poll now gets uid + session.
    const approvedPoll = await request(app, 'POST', '/api/qr-login/poll', {
      challengeId: created.body.challengeId,
      pollSecret: created.body.pollSecret,
      browserKey, clientKey
    });
    assert.strictEqual(approvedPoll.status, 200);
    assert.strictEqual(approvedPoll.body.status, 'approved');
    assert.strictEqual(approvedPoll.body.uid, uid);
    assert.ok(approvedPoll.body.sessionId);
    assert.strictEqual(approvedPoll.body.walletSnapshot.balance, 88.5);
    assert.strictEqual(approvedPoll.body.profile.name, 'Phone Wallet');

    // Stale poll of a superseded challenge must never return uid/session.
    const staleCreate = await request(app, 'POST', '/api/qr-login/create', { browserKey, clientKey });
    // first challenge already consumed/approved path; create another then supersede via refresh
    const older = staleCreate;
    const newer = await request(app, 'POST', '/api/qr-login/create', { browserKey, clientKey });
    const stalePoll = await request(app, 'POST', '/api/qr-login/poll', {
      challengeId: older.body.challengeId,
      pollSecret: older.body.pollSecret,
      browserKey, clientKey
    });
    assert.strictEqual(stalePoll.body.status, 'superseded');
    assert.ok(!stalePoll.body.uid);

    // Wrong poll secret rejected.
    const badPoll = await request(app, 'POST', '/api/qr-login/poll', {
      challengeId: newer.body.challengeId,
      pollSecret: 'f'.repeat(64),
      browserKey, clientKey
    });
    assert.strictEqual(badPoll.status, 401);

    pass('4 Desktop obtains UID/session only after genuine approval; stale poll isolated');
  } catch (e) { fail('4 Desktop login confirmation', e); }

  // ---------- 5. Same-device session revoke, preserve other devices ----------
  try {
    const db = createMockDb();
    const app = makeApp(db);
    const uid = 'U4000_4';
    await seedUser(db, uid);
    const browserA = 'bk_' + 'j'.repeat(32);
    const browserB = 'bk_' + 'k'.repeat(32);
    const clientA1 = 'ck_' + 'l'.repeat(32);
    const clientB1 = 'ck_' + 'm'.repeat(32);

    // First login on device A.
    const c1 = await request(app, 'POST', '/api/qr-login/create', { browserKey: browserA, clientKey: clientA1 });
    const a1 = await request(app, 'POST', '/api/qr-login/approve', { qrPayload: c1.body.qrPayload, uid });
    assert.strictEqual(a1.body.approved, true);
    const poll1 = await request(app, 'POST', '/api/qr-login/poll', {
      challengeId: c1.body.challengeId, pollSecret: c1.body.pollSecret, browserKey: browserA, clientKey: clientA1
    });
    const sessionA1 = poll1.body.sessionId;

    // Login on device B (other computer) — must remain active later.
    const cB = await request(app, 'POST', '/api/qr-login/create', { browserKey: browserB, clientKey: clientB1 });
    const aB = await request(app, 'POST', '/api/qr-login/approve', { qrPayload: cB.body.qrPayload, uid });
    assert.strictEqual(aB.body.approved, true);
    const pollB = await request(app, 'POST', '/api/qr-login/poll', {
      challengeId: cB.body.challengeId, pollSecret: cB.body.pollSecret, browserKey: browserB, clientKey: clientB1
    });
    const sessionB = pollB.body.sessionId;

    // Second login on same device A — old A session revoked, B untouched.
    const c2 = await request(app, 'POST', '/api/qr-login/create', { browserKey: browserA, clientKey: clientA1 });
    const a2 = await request(app, 'POST', '/api/qr-login/approve', { qrPayload: c2.body.qrPayload, uid });
    assert.strictEqual(a2.body.approved, true);
    const poll2 = await request(app, 'POST', '/api/qr-login/poll', {
      challengeId: c2.body.challengeId, pollSecret: c2.body.pollSecret, browserKey: browserA, clientKey: clientA1
    });
    const sessionA2 = poll2.body.sessionId;

    const sessions = db.dump().users[uid].deviceSessions;
    assert.strictEqual(sessions[sessionA1].status, 'revoked');
    assert.strictEqual(sessions[sessionA1].revokedReason, 'same-device-replaced');
    assert.strictEqual(sessions[sessionA2].status, 'active');
    assert.strictEqual(sessions[sessionB].status, 'active');
    assert.strictEqual(sessions[sessionA2].browserKey, browserA);
    assert.strictEqual(sessions[sessionB].browserKey, browserB);

    pass('5 Same-device old session revoked; other devices preserved');
  } catch (e) { fail('5 Device session management', e); }

  // ---------- 6. Wallet UID consistency + sync payload ----------
  try {
    const db = createMockDb();
    const app = makeApp(db);
    const uid = 'U5000_5';
    await seedUser(db, uid, {
      balance: 456.78,
      walletClientProfile: { walletName: 'Synced Name', avatarUrl: 'https://cdn/x.png' }
    });
    const browserKey = 'bk_' + 'n'.repeat(32);
    const clientKey = 'ck_' + 'o'.repeat(32);
    const created = await request(app, 'POST', '/api/qr-login/create', { browserKey, clientKey });
    const approve = await request(app, 'POST', '/api/qr-login/approve', {
      qrPayload: created.body.qrPayload, uid,
      walletName: 'Synced Name', avatarUrl: 'https://cdn/x.png'
    });
    assert.strictEqual(approve.body.approved, true);
    const poll = await request(app, 'POST', '/api/qr-login/poll', {
      challengeId: created.body.challengeId, pollSecret: created.body.pollSecret, browserKey, clientKey
    });
    assert.strictEqual(poll.body.uid, uid);
    assert.strictEqual(poll.body.walletSnapshot.uid, uid);
    assert.strictEqual(poll.body.walletSnapshot.userExists, true);
    assert.strictEqual(poll.body.walletSnapshot.balance, 456.78);
    assert.strictEqual(poll.body.profile.name, 'Synced Name');
    assert.strictEqual(poll.body.profile.avatarUrl, 'https://cdn/x.png');

    // Approving unknown business UID must fail (UID consistency).
    const created2 = await request(app, 'POST', '/api/qr-login/create', {
      browserKey: 'bk_' + 'p'.repeat(32), clientKey: 'ck_' + 'q'.repeat(32)
    });
    const missing = await request(app, 'POST', '/api/qr-login/approve', {
      qrPayload: created2.body.qrPayload, uid: 'U_MISSING_99'
    });
    assert.strictEqual(missing.status, 404);
    assert.strictEqual(missing.body.error, 'wallet-user-not-found');

    pass('6 Wallet UID consistency + balance/profile sync snapshot');
  } catch (e) { fail('6 Wallet data sync', e); }

  // ---------- Extra: multi-tab isolation + race refresh during approve ----------
  try {
    const db = createMockDb();
    const app = makeApp(db);
    const uid = 'U6000_6';
    await seedUser(db, uid);
    const browserKey = 'bk_' + 'r'.repeat(32);
    const tab1 = 'ck_' + 's'.repeat(32);
    const tab2 = 'ck_' + 't'.repeat(32);
    const a = await request(app, 'POST', '/api/qr-login/create', { browserKey, clientKey: tab1 });
    const b = await request(app, 'POST', '/api/qr-login/create', { browserKey, clientKey: tab2 });
    assert.strictEqual(db.dump().qrLoginChallengesV2[a.body.challengeId].status, 'pending');
    assert.strictEqual(db.dump().qrLoginChallengesV2[b.body.challengeId].status, 'pending');

    // Polling tab1 with tab2 keys rejected.
    const mismatch = await request(app, 'POST', '/api/qr-login/poll', {
      challengeId: a.body.challengeId, pollSecret: a.body.pollSecret,
      browserKey, clientKey: tab2
    });
    assert.strictEqual(mismatch.status, 409);
    assert.strictEqual(mismatch.body.error, 'qr-device-mismatch');

    pass('extra multi-tab clientKey isolation');
  } catch (e) { fail('extra multi-tab isolation', e); }

  const failed = results.filter(r => !r.ok);
  console.log('\nSummary:', results.length - failed.length + '/' + results.length, 'passed');
  if (failed.length) {
    failed.forEach(f => console.error(f.name, f.err));
    process.exit(1);
  }
}

run().catch(err => { console.error(err); process.exit(1); });
