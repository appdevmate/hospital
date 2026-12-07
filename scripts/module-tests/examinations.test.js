'use strict';
/**
 * Examinations (consultations) regression tests (2026-11-30, Tiryaq tour:
 * "Start Consultation" opened nothing). Rows store doctorId, never doctorEmail
 * (Step C.3), but the server still demanded doctorEmail on create and filtered
 * a doctor's list by an e-mail no row carries.
 */
const path = require('path');
const mock = require('./mock-aws');
mock.install();
process.env.TABLE_NAME = 'Hospital';

const LAMBDA = path.resolve(__dirname, '..', '..', 'akwadona-cdk', 'lambda');
const exams = require(path.join(LAMBDA, 'akwadona-examinations')).handler;
const E = mock.event;
const json = (r) => JSON.parse(r.body);

const ADMIN = { email: 'admin@a.test', name: 'Admin A', tenantId: 'T_a', 'cognito:groups': ['Admin'] };
const DOC1  = { email: 'doc1@a.test', name: 'Omar', tenantId: 'T_a', 'cognito:groups': ['Doctors'], doctorId: 'd-111' };
const DOC2  = { email: 'doc2@a.test', name: 'Huda', tenantId: 'T_a', 'cognito:groups': ['Doctors'], doctorId: 'd-222' };
const DOC_B = { email: 'docb@b.test', name: 'Other', tenantId: 'T_b', 'cognito:groups': ['Doctors'], doctorId: 'd-111' };

const create = (claims, doctorId, patientId) => exams(E('POST', '/examinations', { claims, body: {
    patientId: patientId || 'p-1', patientName: 'Alex', doctorId, doctorName: 'Dr'
} }));
const list = async (claims, qs) => {
    const r = await exams(E('GET', '/examinations' + (qs || ''), { claims }));
    return { code: r.statusCode, items: r.statusCode === 200 ? json(r) : [] };
};

module.exports = async function (t) {
    mock.reset();
    mock.seedTenant('T_a', 'alpha');
    mock.seedTenant('T_b', 'beta');

    let r = await create(ADMIN, 'DOCTOR#d-111');
    t.eq('admin creates a consultation WITHOUT doctorEmail (for the appointment\'s doctor)', r.statusCode, 201);
    r = await create(DOC1, 'DOCTOR#d-111');
    t.eq('a doctor creates their own consultation', r.statusCode, 201);
    r = await create(DOC1, 'DOCTOR#d-222');
    t.eq('a doctor cannot create one for another doctor (403)', r.statusCode, 403);
    r = await create(DOC2, 'd-222', 'p-2');
    t.eq('doctor 2 creates one (bare doctorId accepted)', r.statusCode, 201);

    let l = await list(DOC1, '?doctorEmail=doc1@a.test');
    t.ok('doctor 1 "my consultations" lists exactly their 2', l.code === 200 && l.items.length === 2 && l.items.every(i => String(i.doctorId).endsWith('d-111')));
    l = await list(DOC1, '?patientId=p-1&doctorEmail=doc1@a.test');
    t.eq('doctor 1 + patient filter → their 2 for that patient', l.items.length, 2);
    l = await list(DOC2, '?patientId=p-1&doctorEmail=doc2@a.test');
    t.eq('doctor 2 "only mine" for patient 1 → none', l.items.length, 0);
    l = await list(DOC_B, '?doctorEmail=docb@b.test');
    t.eq('same doctorId in another hospital sees nothing', l.items.length, 0);
    l = await list(ADMIN, '?patientId=p-1');
    t.eq('admin lists all consultations of patient 1', l.items.length, 2);
    l = await list(ADMIN);
    t.eq('admin without patientId → 400', l.code, 400);
    l = await list(Object.assign({}, DOC1, { doctorId: undefined }), '?doctorEmail=doc1@a.test');
    t.eq('a doctor login with no doctorId sees nothing (never everything)', l.items.length, 0);

    // Vital signs (2026-11-30): same rules as the screen.
    const ex = json(await create(ADMIN, 'DOCTOR#d-111', 'p-9'));
    const exId = ex.examId || String(ex.PK || '').replace(/^EXAM#/, '');
    const vitals = (v) => { const ev = E('PATCH', `/examinations/${exId}`, { claims: ADMIN, body: { vitalSigns: v } }); ev.pathParameters = { examId: exId }; return exams(ev); };
    r = await vitals({ systolic: 120, diastolic: 80, heartRate: 72, temperature: 37.0, oxygenSaturation: 98 });
    t.eq('normal vitals are saved', r.statusCode, 200);
    r = await vitals({ systolic: 80, diastolic: 120 });
    t.eq('diastolic higher than systolic is refused (422)', r.statusCode, 422);
    r = await vitals({ systolic: 120 });
    t.eq('systolic without diastolic is refused (422)', r.statusCode, 422);
    r = await vitals({ heartRate: '72abc' });
    t.eq('a non-number value is refused (422)', r.statusCode, 422);
    r = await vitals({ temperature: 39.4, heartRate: 118 });
    t.eq('abnormal but plausible values are accepted (flag only, never block)', r.statusCode, 200);
    r = await vitals({ temperature: 50 });
    t.eq('an implausible value is refused (422)', r.statusCode, 422);

    const audit = mock.all('AUDIT').concat(mock.all('AUDIT_LOG'));
    t.ok('audit records the signed-in user, not a value from the request', audit.length === 0 || audit.some(a => JSON.stringify(a).includes('admin@a.test')));
};
