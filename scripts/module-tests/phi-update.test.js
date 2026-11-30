'use strict';
/**
 * Encrypted-field update regression (2026-11-30, seen on the Tiryaq tour:
 * a cancelled appointment showed its chief complaint and notes as ciphertext).
 *
 * appointments + examinations PATCH write a FRESH data key for the row but used
 * to re-encrypt only the fields in the request. Every other encrypted field
 * stayed under the old, discarded key and could never be read again.
 */
const path = require('path');
const mock = require('./mock-aws');
mock.install();
process.env.TABLE_NAME = 'Hospital';

const LAMBDA = path.resolve(__dirname, '..', '..', 'akwadona-cdk', 'lambda');
const appts = require(path.join(LAMBDA, 'akwadona-appointments')).handler;
const exams = require(path.join(LAMBDA, 'akwadona-examinations')).handler;
const E = mock.event;
const json = (r) => JSON.parse(r.body);

const ADMIN = { email: 'admin@a.test', name: 'Admin A', tenantId: 'T_a', 'cognito:groups': ['Admin'] };
const tomorrow = () => new Date(Date.now() + 86400000).toISOString().slice(0, 10);
const withId = (ev, k, id) => { ev.pathParameters = { [k]: id }; return ev; };

module.exports = async function (t) {
    mock.reset();
    mock.seedTenant('T_a', 'alpha');
    mock.put({ PK: 'DOCTOR#d-1', SK: 'PROFILE', EntityType: 'DOCTOR', tenantId: 'T_a', name: 'Omar' });
    mock.put({ PK: 'PATIENT#p-1', SK: 'PROFILE', EntityType: 'PATIENT', tenantId: 'T_a', name: 'x' });

    // ── Appointment: cancel must not scramble chief complaint / notes ────────
    let r = await appts(E('POST', '/appointments', { claims: ADMIN, body: {
        doctorId: 'DOCTOR#d-1', doctorName: 'Omar', department: 'General', patientId: 'PATIENT#p-1', patientName: 'Alex',
        date: tomorrow(), startTime: '09:00', endTime: '09:30', chiefComplaint: 'chest pain', notes: 'bring old ECG'
    } }));
    t.eq('appointment created', r.statusCode, 201);
    const id = json(r).appointmentId || (json(r).appointment || {}).appointmentId;

    r = await appts(withId(E('PATCH', `/appointments/${id}`, { claims: ADMIN, body: { status: 'cancelled', cancelReason: 'patient travelling' } }), 'apptId', id));
    t.eq('cancel accepted', r.statusCode, 200);

    r = await appts(withId(E('GET', `/appointments/${id}`, { claims: ADMIN }), 'apptId', id));
    const a = json(r).appointment || json(r);
    t.eq('after cancel: chief complaint still readable', a.chiefComplaint, 'chest pain');
    t.eq('after cancel: notes still readable', a.notes, 'bring old ECG');
    t.eq('after cancel: cancel reason readable', a.cancelReason, 'patient travelling');
    const row = mock.get(`APPOINTMENT#${id}`, 'PROFILE');
    t.ok('…and still stored encrypted (no clear text at rest)', !String(row.chiefComplaint).includes('chest') && !String(row.notes).includes('ECG'));

    r = await appts(E('POST', '/appointments', { claims: ADMIN, body: {
        doctorId: 'DOCTOR#d-1', doctorName: 'Omar', department: 'General', patientId: 'PATIENT#p-1', patientName: 'Alex',
        date: tomorrow(), startTime: '10:00', endTime: '10:30', chiefComplaint: 'chest pain', notes: 'to clear'
    } }));
    const id2 = json(r).appointmentId || (json(r).appointment || {}).appointmentId;
    r = await appts(withId(E('PATCH', `/appointments/${id2}`, { claims: ADMIN, body: { notes: null } }), 'apptId', id2));
    r = await appts(withId(E('GET', `/appointments/${id2}`, { claims: ADMIN }), 'apptId', id2));
    const b = json(r).appointment || json(r);
    t.ok('an explicit null still clears notes; chief complaint survives', (b.notes === null || b.notes === undefined) && b.chiefComplaint === 'chest pain');

    // ── Examination: editing one section must not scramble the others ───────
    r = await exams(E('POST', '/examinations', { claims: ADMIN, body: {
        patientId: 'PATIENT#p-1', patientName: 'Alex', doctorId: 'DOCTOR#d-1', doctorName: 'Omar', doctorEmail: 'omar@a.test'
    } }));
    t.eq('examination created', r.statusCode, 201);
    const ex = json(r).examId || (json(r).examination || {}).examId || (json(r).exam || {}).examId;
    r = await exams(withId(E('PATCH', `/examinations/${ex}`, { claims: ADMIN, body: { chiefComplaint: { cc: 'fever for 3 days' } } }), 'examId', ex));
    t.eq('chief complaint saved', r.statusCode, 200);
    r = await exams(withId(E('PATCH', `/examinations/${ex}`, { claims: ADMIN, body: { vitalSigns: { heartRate: 80, temperature: 38.2 } } }), 'examId', ex));
    t.eq('second section saved', r.statusCode, 200);
    r = await exams(withId(E('GET', `/examinations/${ex}`, { claims: ADMIN }), 'examId', ex));
    const e = json(r).examination || json(r).exam || json(r);
    t.eq('after editing another section: chief complaint still readable', (e.chiefComplaint || {}).cc, 'fever for 3 days');

    // Objects come back as objects (2026-11-30): diagnosis needs chiefComplaint.cc to be readable.
    r = await exams(withId(E('PATCH', `/examinations/${ex}`, { claims: ADMIN, body: {
        diagnosis: [{ icdCode: 'R50.9', icdDescription: 'Fever, unspecified', type: 'primary' }]
    } }), 'examId', ex));
    t.eq('a diagnosis can be added after the chief complaint', r.statusCode, 200);
    r = await exams(withId(E('GET', `/examinations/${ex}`, { claims: ADMIN }), 'examId', ex));
    const e2 = json(r).examination || json(r).exam || json(r);
    t.ok('diagnosis comes back as a list, chief complaint as an object', Array.isArray(e2.diagnosis) && e2.diagnosis[0].icdCode === 'R50.9' && typeof e2.chiefComplaint === 'object');
};
