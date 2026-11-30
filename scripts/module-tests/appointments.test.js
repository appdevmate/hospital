'use strict';
/**
 * Appointments regression tests (2026-11-30, found during the Tiryaq tour).
 * Appointment rows store doctorId, never doctorEmail (Step C.3), but three
 * places still used the e-mail:
 *   1. create refused every booking: "doctorEmail is required";
 *   2. a doctor's list used a doctorEmail index → a doctor saw nothing;
 *   3. a doctor could never update their own appointment.
 */
const path = require('path');
const mock = require('./mock-aws');
mock.install();
process.env.TABLE_NAME = 'Hospital';

const LAMBDA = path.resolve(__dirname, '..', '..', 'akwadona-cdk', 'lambda');
const appts = require(path.join(LAMBDA, 'akwadona-appointments')).handler;
const E = mock.event;
const json = (r) => JSON.parse(r.body);

const ADMIN   = { email: 'admin@a.test', name: 'Admin A', tenantId: 'T_a', 'cognito:groups': ['Admin'] };
const DOC1    = { email: 'doc1@a.test', name: 'Omar', tenantId: 'T_a', 'cognito:groups': ['Doctors'], doctorId: 'd-111' };
const DOC2    = { email: 'doc2@a.test', name: 'Huda', tenantId: 'T_a', 'cognito:groups': ['Doctors'], doctorId: 'd-222' };
const DOC_B   = { email: 'docb@b.test', name: 'Other', tenantId: 'T_b', 'cognito:groups': ['Doctors'], doctorId: 'd-111' };

function tomorrow() {
    const d = new Date(Date.now() + 86400000);
    return d.toISOString().slice(0, 10);
}

module.exports = async function (t) {
    mock.reset();
    mock.seedTenant('T_a', 'alpha');
    mock.seedTenant('T_b', 'beta');
    mock.put({ PK: 'DOCTOR#d-111', SK: 'PROFILE', EntityType: 'DOCTOR', tenantId: 'T_a', name: 'Omar' });
    mock.put({ PK: 'DOCTOR#d-222', SK: 'PROFILE', EntityType: 'DOCTOR', tenantId: 'T_a', name: 'Huda' });
    mock.put({ PK: 'PATIENT#p-1', SK: 'PROFILE', EntityType: 'PATIENT', tenantId: 'T_a', name: 'x' });

    const body = (doctorId, start, end) => ({
        doctorId, doctorName: 'Dr', department: 'General', patientId: 'PATIENT#p-1', patientName: 'Alex Bob',
        date: tomorrow(), startTime: start, endTime: end, visitType: 'scheduled', priority: 'routine'
    });

    // 1. Create without doctorEmail (what the screen sends).
    let r = await appts(E('POST', '/appointments', { claims: ADMIN, body: body('DOCTOR#d-111', '09:00', '09:30') }));
    t.eq('booking WITHOUT doctorEmail is accepted (201)', r.statusCode, 201);
    const a1 = json(r).appointmentId || (json(r).appointment || {}).appointmentId;
    r = await appts(E('POST', '/appointments', { claims: ADMIN, body: body('DOCTOR#d-222', '10:00', '10:30') }));
    t.eq('second booking for another doctor (201)', r.statusCode, 201);

    // 2. Doctor list: only their own appointments.
    const list = async (claims) => {
        const res = await appts(E('GET', '/appointments', { claims }));
        const b = json(res);
        return { code: res.statusCode, items: b.items || b.appointments || b.data || [] };
    };
    let l = await list(DOC1);
    t.ok('doctor 1 sees exactly their own appointment', l.code === 200 && l.items.length === 1 && String(l.items[0].doctorId).endsWith('d-111'));
    l = await list(DOC2);
    t.ok('doctor 2 sees exactly their own appointment', l.code === 200 && l.items.length === 1 && String(l.items[0].doctorId).endsWith('d-222'));
    l = await list(Object.assign({}, DOC1, { doctorId: undefined }));
    t.eq('a doctor login with no doctorId sees nothing (never everything)', l.items.length, 0);
    l = await list(DOC_B);
    t.eq('same doctorId in another hospital sees nothing', l.items.length, 0);
    l = await list(ADMIN);
    t.eq('admin sees both', l.items.length, 2);

    // 3. Doctor updates.
    const patch = (claims, id, b) => { const ev = E('PATCH', `/appointments/${id}`, { claims, body: b }); ev.pathParameters = { apptId: id }; return appts(ev); };
    r = await patch(DOC1, a1, { notes: 'seen' });
    t.eq('doctor can update their OWN appointment', r.statusCode, 200);
    r = await patch(DOC2, a1, { notes: 'not mine' });
    t.eq('another doctor cannot update it (403)', r.statusCode, 403);
    r = await patch(DOC1, a1, { doctorId: 'DOCTOR#d-222' });
    t.eq('a doctor cannot reassign it to another doctor (403)', r.statusCode, 403);

    // 4. Duty hours (2026-11-30): a doctor on duty 08:00-12:00 every day.
    const ALL_DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
    mock.put({ PK: 'DOCTOR#d-333', SK: 'PROFILE', EntityType: 'DOCTOR', tenantId: 'T_a', name: 'Omar',
               dutyDays: ALL_DAYS, dutyStart: '08:00', dutyEnd: '12:00' });
    r = await appts(E('POST', '/appointments', { claims: ADMIN, body: body('DOCTOR#d-333', '16:00', '16:30') }));
    t.ok('16:00 booking for an 08:00-12:00 doctor is refused (400, says duty hours)', r.statusCode === 400 && /duty hours/i.test(json(r).error || json(r).message || r.body));
    r = await appts(E('POST', '/appointments', { claims: ADMIN, body: body('DOCTOR#d-333', '11:45', '12:15') }));
    t.eq('a slot that runs past the end of duty is refused', r.statusCode, 400);
    r = await appts(E('POST', '/appointments', { claims: ADMIN, body: body('DOCTOR#d-333', '11:30', '12:00') }));
    t.eq('a slot ending exactly at the end of duty is accepted', r.statusCode, 201);
    const a3 = json(r).appointmentId || (json(r).appointment || {}).appointmentId;
    r = await patch(ADMIN, a3, { startTime: '15:00', endTime: '15:30' });
    t.eq('moving it outside duty hours is refused', r.statusCode, 400);

    // Night shift 22:00-06:00 runs past midnight.
    mock.put({ PK: 'DOCTOR#d-444', SK: 'PROFILE', EntityType: 'DOCTOR', tenantId: 'T_a', name: 'Night',
               dutyDays: ALL_DAYS, dutyStart: '22:00', dutyEnd: '06:00' });
    r = await appts(E('POST', '/appointments', { claims: ADMIN, body: body('DOCTOR#d-444', '23:00', '23:30') }));
    t.eq('night shift: 23:00 is accepted', r.statusCode, 201);
    r = await appts(E('POST', '/appointments', { claims: ADMIN, body: body('DOCTOR#d-444', '05:00', '05:30') }));
    t.eq('night shift: 05:00 is accepted', r.statusCode, 201);
    r = await appts(E('POST', '/appointments', { claims: ADMIN, body: body('DOCTOR#d-444', '14:00', '14:30') }));
    t.eq('night shift: 14:00 is refused', r.statusCode, 400);
};
