'use strict';
/**
 * R-30 regression tests (2026-11-21) — replay memory of the older Lambdas.
 * Runs with no AWS account:   node scripts/module-tests/run.js
 *
 * Proves, for the shared helper and for real Lambdas that use it:
 *   - one hospital can never read another hospital's remembered answer, even with the same request id;
 *   - the remembered answer is encrypted (no patient data in clear text);
 *   - reference data (no patient data) is remembered without encryption, still per hospital;
 *   - every one of the 22 older Lambdas uses the helper (no hand-written IDEMP# key left).
 */
const fs = require('fs');
const path = require('path');
const mock = require('./mock-aws');
mock.install();
process.env.TABLE_NAME = 'Hospital';

const LAMBDA = path.resolve(__dirname, '..', '..', 'akwadona-cdk', 'lambda');
const idem = require(path.join(LAMBDA, 'createPatient', 'idempotency'));
const idemPlain = require(path.join(LAMBDA, 'createNewDepartment', 'idempotency'));
const E = mock.event;

const A = { email: 'admin@a.test', name: 'Admin A', tenantId: 'T_a', 'cognito:groups': ['Admin'] };
const B = { email: 'admin@b.test', name: 'Admin B', tenantId: 'T_b', 'cognito:groups': ['Admin'] };
const SAME_ID = '3f0c9a7e-1111-4222-8333-944455556666';
const REF_ID  = '7a1b2c3d-2222-4333-8444-955566667777';
const PAY_ID  = '9e8d7c6b-3333-4444-8555-966677778888';
const ev = (claims, id, method, p, body) => E(method || 'POST', p || '/x', { claims, headers: id === undefined ? {} : { 'x-client-request-id': id }, body });

module.exports = async function (t) {
    mock.reset();
    mock.seedTenant('T_a', 'alpha');
    mock.seedTenant('T_b', 'beta');

    // ── The helper ───────────────────────────────────────────────────────────
    const kA = idem.requestKey(ev(A, SAME_ID));
    const kB = idem.requestKey(ev(B, SAME_ID));
    t.ok('the key includes the hospital from the login token', kA === `T_a#${SAME_ID}` && kB === `T_b#${SAME_ID}`);
    t.eq('no request id → no key', idem.requestKey(ev(A, undefined)), null);
    t.eq('a request id with odd characters is ignored', idem.requestKey(ev(A, 'abc#T_b#evil')), null);
    t.eq('a too-short request id is ignored', idem.requestKey(ev(A, 'abc')), null);
    t.eq('no hospital in the token → no key', idem.requestKey(ev({ email: 'x@y.z', tenantId: 'UNASSIGNED' }, SAME_ID)), null);
    t.eq('the operator gets its own space', idemPlain.requestKey(ev({ email: 'op@akwadona', role: 'operator', tenantId: 'OPERATOR' }, SAME_ID)), `OPERATOR#${SAME_ID}`);

    const answer = { statusCode: 201, body: JSON.stringify({ patientId: 'p-1', name: 'Secret Patient', qid: '28763400001' }) };
    await idem.store(kA, answer);
    const row = mock.get(`IDEMP#${kA}`, 'PROFILE');
    t.ok('the remembered answer is stored under hospital + id', !!row && row.tenantId === 'T_a');
    t.ok('the remembered answer is ciphertext (no name, no QID)', !!row._kms_dek && !String(row.response).includes('Secret Patient') && !String(row.response).includes('28763400001'));
    t.eq('the same hospital gets its answer back', JSON.stringify(await idem.check(kA)), JSON.stringify(answer));
    t.eq('another hospital with the SAME request id gets nothing', await idem.check(kB), null);
    t.ok('…and no row exists under the old, hospital-less key', mock.get(`IDEMP#${SAME_ID}`, 'PROFILE') === undefined);

    // A row planted under hospital B's key but stamped for hospital A is not trusted.
    mock.put(Object.assign({}, row, { PK: `IDEMP#${kB}` }));
    t.eq('a row whose stored hospital does not match the key is ignored', await idem.check(kB), null);

    // Expired rows are not used even if DynamoDB has not removed them yet.
    mock.put(Object.assign({}, mock.get(`IDEMP#${kA}`, 'PROFILE'), { expiresAt: Math.floor(Date.now() / 1000) - 10 }));
    t.eq('an expired answer is not used', await idem.check(kA), null);

    // If the answer cannot be encrypted, nothing is stored.
    const kGhost = `T_ghost#${SAME_ID}`;
    await idem.store(kGhost, answer);
    t.ok('a hospital with no key → nothing stored (never clear text)', mock.get(`IDEMP#${kGhost}`, 'PROFILE') === undefined);

    // Reference data: stored as is, still per hospital.
    const kRef = idemPlain.requestKey(ev(A, REF_ID));
    await idemPlain.store(kRef, { statusCode: 201, body: '{"name":"Cardiology"}' }, { plain: true });
    const refRow = mock.get(`IDEMP#${kRef}`, 'PROFILE');
    t.ok('reference data is stored without encryption', !!refRow && !refRow._kms_dek && refRow.dataClass === 'SYSTEM');
    t.eq('…and another hospital still cannot read it', await idemPlain.check(idemPlain.requestKey(ev(B, REF_ID))), null);

    // ── Every older Lambda uses the helper ───────────────────────────────────
    const users = fs.readdirSync(LAMBDA).filter(d => fs.existsSync(path.join(LAMBDA, d, 'index.js')) && fs.readFileSync(path.join(LAMBDA, d, 'index.js'), 'utf8').includes("require('./idempotency')"));
    t.eq('22 older Lambdas use the shared replay helper', users.length, 22);
    const leftovers = fs.readdirSync(LAMBDA).filter(d => {
        const p = path.join(LAMBDA, d, 'index.js');
        if (!fs.existsSync(p) || d === '_shared') return false;
        const s = fs.readFileSync(p, 'utf8');
        return /IDEMP#\$\{cid\}/.test(s);
    });
    t.eq('no Lambda builds a hospital-less IDEMP# key any more', leftovers.join(','), '');
    const missingCrypto = users.filter(d => !/plain: true/.test(fs.readFileSync(path.join(LAMBDA, d, 'index.js'), 'utf8')) && !fs.existsSync(path.join(LAMBDA, d, 'crypto.js')));
    t.eq('every Lambda that encrypts its answer ships crypto.js', missingCrypto.join(','), '');

    // ── End to end through a real older Lambda (createPatientPayment) ────────
    mock.put({ PK: 'PATIENT#p1', SK: 'PROFILE', EntityType: 'PATIENT', tenantId: 'T_a', name: 'x' });
    const pay = require(path.join(LAMBDA, 'createPatientPayment')).handler;
    const body = { amount: 120, method: 'cash', status: 'paid', description: 'Consultation' };
    const evA = E('POST', '/patients/p1/payments', { claims: A, headers: { 'x-client-request-id': PAY_ID }, body });
    evA.pathParameters = { patientID: 'p1' };
    const r1 = await pay(evA);
    const evB = E('POST', '/patients/p1/payments', { claims: B, headers: { 'x-client-request-id': PAY_ID }, body });
    evB.pathParameters = { patientID: 'p1' };
    const r2 = await pay(evB);
    t.eq('hospital A creates the payment', r1.statusCode, 201);
    t.ok('hospital B replaying hospital A\'s request id does not get A\'s answer (A\'s patient is not B\'s → 404)', r2.statusCode === 404 && r2.body !== r1.body);
    const stored = mock.all('IDEMPOTENCY').filter(i => i.PK === `IDEMP#T_a#${PAY_ID}`);
    t.ok('the real Lambda stored its answer under hospital + id, encrypted', stored.length === 1 && !!stored[0]._kms_dek && !String(stored[0].response).includes('Consultation'));
    const r3 = await pay(evA);
    t.ok('hospital A replaying its own request gets the same answer, and only one payment exists', r3.body === r1.body && mock.all('PAYMENT').length === 1);
};
