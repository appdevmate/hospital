'use strict';
/**
 * Operator console — add a hospital staff user (2026-11-30).
 * The operator can TYPE the password or let the server generate one; a typed
 * password is checked against the pool policy and is never sent back.
 * Clashes (username / e-mail) are a clear 409 before anything is created.
 */
const path = require('path');
const mock = require('./mock-aws');
mock.install();
process.env.TABLE_NAME = 'Hospital';
process.env.USER_POOL_ID = 'us-east-1_mock';

const LAMBDA = path.resolve(__dirname, '..', '..', 'akwadona-cdk', 'lambda');
const op = require(path.join(LAMBDA, 'akwadona-operator-console')).handler;
const json = (r) => JSON.parse(r.body);

const OPERATOR = { email: 'op@akwadona.test', name: 'Operator', role: 'operator', tenantId: 'OPERATOR', 'cognito:groups': ['Operator'] };
const add = (body, claims) => {
    const ev = mock.event('POST', '/operator/tenants/alpha/users', { claims: claims || OPERATOR, body });
    ev.pathParameters = { proxy: 'tenants/alpha/users' };
    return op(ev);
};
const base = (extra) => Object.assign({ username: 'pharm-alpha', email: 'pharm@alpha.test', name: 'Huda', group: 'Pharmacists' }, extra || {});

module.exports = async function (t) {
    mock.reset();
    mock.seedTenant('T_a', 'alpha');

    let r = await add(base(), { email: 'a@a.test', tenantId: 'T_a', 'cognito:groups': ['Admin'] });
    t.eq('a hospital admin cannot use the operator console (403)', r.statusCode, 403);

    r = await add(base({ tempPassword: 'short1!A' }));
    t.ok('a typed password that breaks the policy → 400 listing what is missing', r.statusCode === 400 && /12 characters/.test(json(r).error || json(r).message || ''));
    t.ok('…and nothing was created', !mock.cognitoUsers.has('pharm-alpha'));

    r = await add(base({ tempPassword: 'Huda#Pharm2026', permanent: false }));
    t.eq('a typed strong password is accepted (201)', r.statusCode, 201);
    t.ok('a TYPED password is never sent back', json(r).tempPassword === undefined && json(r).passwordSource === 'typed');
    const u = mock.cognitoUsers.get('pharm-alpha');
    t.ok('the user has that password, must change it at first sign-in, is a Pharmacist of hospital alpha',
        u.password === 'Huda#Pharm2026' && u.permanent === false && u.groups.includes('Pharmacists') && u.attributes['custom:tenantId'] === 'T_a');

    r = await add(base({ email: 'other@alpha.test' }));
    t.eq('same username again → 409', r.statusCode, 409);
    r = await add(base({ username: 'pharm2-alpha' }));
    t.ok('same e-mail again → 409 with a clear message', r.statusCode === 409 && /e-mail/i.test(json(r).error || json(r).message || ''));

    r = await add({ username: 'nurse-alpha', email: 'nurse@alpha.test', name: 'Nora', group: 'Nurses' });
    t.ok('no password typed → one is generated and shown once', r.statusCode === 201 && typeof json(r).tempPassword === 'string' && json(r).tempPassword.length >= 12 && json(r).passwordSource === 'generated');
    t.ok('the generated password meets the policy', mock.cognitoUsers.get('nurse-alpha').permanent === true);

    r = await add(base({ username: 'bad user!', email: 'x@alpha.test' }));
    t.eq('a username with spaces or symbols → 400', r.statusCode, 400);
    r = await add(base({ username: 'boss-alpha', email: 'boss@alpha.test', group: 'Operator' }));
    t.eq('the Operator group can never be given to hospital staff → 400', r.statusCode, 400);
};
