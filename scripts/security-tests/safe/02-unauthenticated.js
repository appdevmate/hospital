'use strict';
/**
 * SAFE — read-only. Authentication enforcement on every route.
 *
 * API Gateway's HttpJwtAuthorizer must reject the request BEFORE any Lambda
 * runs, so these calls have zero side effects even on POST/DELETE.
 *
 * What it proves:
 *   • Every known route returns 401 with no token.
 *   • Forged JWT (bad signature, wrong issuer) → 401.
 *   • Expired-looking JWT → 401.
 *   • Token in the wrong place (query string, cookie) is ignored → 401.
 *   • Malformed Authorization header values never produce a 500.
 */
const { request, get, bearer } = require('../lib/http');
const { forgeJwt } = require('../lib/auth');
const { Report } = require('../lib/report');

// Representative route per Lambda — covers every integration in the stack.
const ROUTES = [
    ['GET',    '/patients'], ['POST',  '/patients'], ['GET', '/patients/x'], ['PATCH', '/patients/x'], ['DELETE', '/patients/x'],
    ['GET',    '/patients/search'], ['GET', '/doctors'], ['POST', '/doctors'], ['GET', '/doctors/x'], ['GET', '/doctors/email/x'],
    ['GET',    '/patients/x/payments'], ['POST', '/patients/x/payments'], ['GET', '/payments'], ['GET', '/invoices'],
    ['GET',    '/patients/x/surgeries'], ['GET', '/surgeries/x'],
    ['GET',    '/departments'], ['POST', '/departments'], ['DELETE', '/departments'], ['POST', '/departments/bulk'],
    ['GET',    '/specializations'], ['POST', '/specializations'], ['DELETE', '/specializations'],
    ['GET',    '/admin/users'], ['POST', '/admin/users'], ['GET', '/operator/tenants'], ['POST', '/operator/tenants'],
    ['GET',    '/examinations'], ['POST', '/examinations'],
    ['GET',    '/pharmacy/medications'], ['POST', '/pharmacy/dispense'],
    ['POST',   '/documents/upload-url'], ['POST', '/documents/download-url'], ['GET', '/documents/list'], ['DELETE', '/documents/delete'],
    ['GET',    '/audit'], ['GET', '/appointments'], ['POST', '/appointments'],
    ['GET',    '/calendars'], ['POST', '/calendars'],
    ['GET',    '/bloodbank/donors'], ['POST', '/bloodbank/requests'], ['POST', '/bloodbank/requests/x/issue'],
    ['POST',   '/scribe/sessions'], ['POST', '/scribe/sessions/x/soap'],
    // module-kit modules (ADR-017)
    ['GET',    '/outpatient/summary'], ['GET', '/outpatient/referrals'], ['POST', '/outpatient/referrals'], ['PATCH', '/outpatient/referrals/x'], ['DELETE', '/outpatient/waiting-list/x'], ['POST', '/outpatient/doctor-leave/x/approve'],
    ['GET',    '/notifications/inbox'], ['POST', '/notifications/send'], ['PATCH', '/notifications/settings'], ['GET', '/notifications/reminders'],
    ['GET',    '/inpatient/summary'], ['GET', '/inpatient/beds'], ['POST', '/inpatient/admissions'], ['POST', '/inpatient/admissions/x/discharge'], ['POST', '/inpatient/beds/x/release'],
    ['GET',    '/nursing/vitals'], ['POST', '/nursing/vitals'], ['POST', '/nursing/mar/x/give'], ['POST', '/nursing/handovers/x/acknowledge'],
    ['GET',    '/emergency/visits'], ['POST', '/emergency/visits'], ['POST', '/emergency/visits/x/triage'], ['POST', '/emergency/visits/x/dispose'],
    ['GET',    '/surgery/cases'], ['POST', '/surgery/cases'], ['POST', '/surgery/cases/x/start'], ['POST', '/surgery/cases/x/complete'], ['DELETE', '/surgery/theatres/x'],
    ['GET',    '/laboratory/orders'], ['POST', '/laboratory/orders'], ['POST', '/laboratory/orders/x/result'], ['POST', '/laboratory/orders/x/verify'],
    ['GET',    '/radiology/orders'], ['POST', '/radiology/orders'], ['POST', '/radiology/orders/x/sign'], ['POST', '/radiology/orders/x/addendum'],
    ['GET',    '/billing/invoices'], ['POST', '/billing/invoices'], ['POST', '/billing/invoices/x/pay'], ['POST', '/billing/invoices/x/refund'], ['GET', '/billing/payments'], ['GET', '/billing/balances'], ['PATCH', '/billing/price-list/x'],
    ['GET',    '/insurance/policies'], ['POST', '/insurance/claims'], ['POST', '/insurance/claims/x/record-payment'], ['POST', '/insurance/eligibility'],
    ['GET',    '/inventory/items'], ['POST', '/inventory/items/x/issue'], ['POST', '/inventory/items/x/adjust'], ['POST', '/inventory/purchase-orders/x/approve'], ['GET', '/inventory/movements'],
    ['GET',    '/forms/signed'], ['POST', '/forms/signed/x/sign'], ['GET', '/forms/check/x'], ['POST', '/forms/templates/x/publish'],
    ['GET',    '/hr/staff'], ['POST', '/hr/staff'], ['POST', '/hr/leave/x/approve'], ['GET', '/hr/shifts'],
    ['GET',    '/reports/activity'], ['GET', '/reports/financial'], ['GET', '/reports/workforce'],
    ['GET',    '/portal-admin/accounts'], ['POST', '/portal-admin/accounts'], ['POST', '/portal-admin/accounts/x/disable'],
    ['GET',    '/terminology/icd10?q=fever'], ['GET', '/terminology/loinc?q=cbc'], ['GET', '/terminology/icd10/R50.9'],
    ['GET',    '/portal/me'], ['GET', '/portal/lab-results'], ['GET', '/portal/invoices'], ['POST', '/portal/appointment-requests'], ['POST', '/portal/forms/x/sign']
];

module.exports = async function run(ctx) {
    const r = new Report('02 Unauthenticated access');
    let all401 = true; const bad = [];
    for (const [method, path] of ROUTES) {
        const res = await request(`${ctx.apiBase}${path}`, { method, headers: { 'content-type': 'application/json' }, body: method === 'GET' || method === 'DELETE' ? undefined : '{}' });
        if (res.status !== 401) { all401 = false; bad.push(`${method} ${path} → ${res.status}`); }
    }
    r.expect(`All ${ROUTES.length} routes return 401 with no token`, all401, bad.slice(0, 5).join('; '));

    const forged = await get(`${ctx.apiBase}/patients`, { headers: bearer(forgeJwt()) });
    r.expect('Forged JWT (bad signature) → 401', forged.status === 401, `status=${forged.status}`);

    const expired = await get(`${ctx.apiBase}/patients`, { headers: bearer(forgeJwt({ exp: Math.floor(Date.now() / 1000) - 3600 })) });
    r.expect('Expired forged JWT → 401', expired.status === 401, `status=${expired.status}`);

    const algNone = (() => { const b = (o) => Buffer.from(JSON.stringify(o)).toString('base64url'); return `${b({ alg: 'none', typ: 'JWT' })}.${b({ sub: 'x', tenantId: 'T_x', role: 'operator', exp: Math.floor(Date.now() / 1000) + 3600 })}.`; })();
    const none = await get(`${ctx.apiBase}/patients`, { headers: bearer(algNone) });
    r.expect('alg=none JWT → 401', none.status === 401, `status=${none.status}`);

    const inQuery = await get(`${ctx.apiBase}/patients?access_token=${forgeJwt()}`);
    r.expect('Token in query string ignored → 401', inQuery.status === 401, `status=${inQuery.status}`);

    const inCookie = await get(`${ctx.apiBase}/patients`, { headers: { cookie: `accessToken=${forgeJwt()}` } });
    r.expect('Token in cookie ignored → 401', inCookie.status === 401, `status=${inCookie.status}`);

    // Values Node's fetch itself refuses (trailing space, NUL) never reach the
    // wire; count those as "not a 5xx" and move on.
    let no500 = true; const junk = ['Bearer', 'Bearer ', 'Basic YWRtaW46YWRtaW4=', 'Bearer a.b', 'Bearer ' + 'A'.repeat(8192), 'Bearer \u0000', 'Bearer %00', 'bearer x', 'BEARER x.y.z', 'Bearer x y z'];
    for (const v of junk) {
        let res;
        try { res = await get(`${ctx.apiBase}/patients`, { headers: { authorization: v } }); }
        catch (_) { continue; }
        if (res.status >= 500) { no500 = false; break; }
    }
    r.expect('Malformed Authorization never yields 5xx', no500);

    return r;
};
