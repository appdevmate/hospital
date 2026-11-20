'use strict';
/**
 * Unit tests — batch 1 (outpatient + notifications modules, module kit).
 * Runs with no AWS account:   node scripts/module-tests/run.js
 */
const path = require('path');
const mock = require('./mock-aws');
mock.install();
process.env.TABLE_NAME = 'Hospital';

const LAMBDA = path.resolve(__dirname, '..', '..', 'akwadona-cdk', 'lambda');
const outpatient    = require(path.join(LAMBDA, 'akwadona-outpatient')).handler;
const notifications = require(path.join(LAMBDA, 'akwadona-notifications'));
const E = mock.event;
const json = (r) => JSON.parse(r.body);

const ADMIN_A   = { email: 'admin@a.test', name: 'Admin A', tenantId: 'T_a', 'cognito:groups': ['Admin'] };
const DOCTOR_A  = { email: 'doc1@a.test',  name: 'Dr One',  tenantId: 'T_a', 'cognito:groups': ['Doctors'], doctorId: 'd-111' };
const DOCTOR_A2 = { email: 'doc2@a.test',  name: 'Dr Two',  tenantId: 'T_a', 'cognito:groups': ['Doctors'], doctorId: 'd-222' };
const PHARM_A   = { email: 'ph@a.test',    name: 'Pharm',   tenantId: 'T_a', 'cognito:groups': ['Pharmacists'] };
const ADMIN_B   = { email: 'admin@b.test', name: 'Admin B', tenantId: 'T_b', 'cognito:groups': ['Admin'] };

module.exports = async function (t) {
    mock.reset();
    mock.seedTenant('T_a', 'alpha');
    mock.seedTenant('T_b', 'beta');

    // ── Kit: auth + tenant gates ────────────────────────────────────────────
    let r = await outpatient(E('GET', '/outpatient/referrals', { claims: { tenantId: 'UNASSIGNED' } }));
    t.eq('unassigned tenant → 403', r.statusCode, 403);
    r = await outpatient(E('GET', '/outpatient/referrals', { claims: { tenantId: 'OPERATOR', role: 'operator' } }));
    t.eq('operator token on a tenant module → 403', r.statusCode, 403);
    r = await outpatient(E('GET', '/outpatient/nope', { claims: ADMIN_A }));
    t.eq('unknown entity → 404', r.statusCode, 404);
    r = await outpatient(E('POST', '/outpatient/referrals', { claims: ADMIN_A, body: '{not json' }));
    t.eq('malformed JSON → 400', r.statusCode, 400);
    r = await outpatient(E('GET', '/outpatient/referrals', { claims: PHARM_A }));
    t.eq('pharmacist cannot read referrals → 403', r.statusCode, 403);

    // ── Referrals: create, encryption at rest, validation ───────────────────
    r = await outpatient(E('POST', '/outpatient/referrals', { claims: DOCTOR_A, body: { patientId: 'PATIENT#p1', patientName: 'Ahmad Test', reason: 'Chest pain review', toDoctorId: 'DOCTOR#d-222', tenantId: 'T_b', status: 'completed', evil: 'x' } }));
    t.eq('doctor creates referral → 201', r.statusCode, 201);
    const ref = json(r);
    t.eq('cannot create a referral that is already completed (forced to draft)', ref.status, 'draft');
    const stored = mock.all('REFERRAL')[0];
    t.ok('row stamped with JWT tenant, not body tenant', stored.tenantId === 'T_a');
    t.ok('unknown field dropped (mass-assignment guard)', stored.evil === undefined);
    t.ok('patientName is ciphertext at rest', stored.patientName !== 'Ahmad Test' && typeof stored.patientName === 'string');
    t.ok('reason is ciphertext at rest', stored.reason !== 'Chest pain review');
    t.ok('wrapped DEK stored on the row', !!stored._kms_dek);
    t.ok('response hides storage internals', ref.PK === undefined && ref._kms_dek === undefined && ref.tenantId === undefined);
    t.ok('fromDoctorId defaulted from the JWT', ref.fromDoctorId === 'd-111');

    r = await outpatient(E('POST', '/outpatient/referrals', { claims: DOCTOR_A, body: { patientId: 'p', patientName: 'X' } }));
    t.eq('missing required reason → 400', r.statusCode, 400);
    r = await outpatient(E('POST', '/outpatient/referrals', { claims: DOCTOR_A, body: { patientId: 'p', patientName: 'X', reason: 'r', urgency: 'whenever', toDepartment: 'Cardiology' } }));
    t.eq('bad enum → 400', r.statusCode, 400);
    r = await outpatient(E('POST', '/outpatient/referrals', { claims: DOCTOR_A, body: { patientId: 'p', patientName: 'X', reason: 'r' } }));
    t.eq('internal referral with no target → 400', r.statusCode, 400);
    r = await outpatient(E('POST', '/outpatient/referrals', { claims: DOCTOR_A, body: { patientId: 'p', patientName: 'X', reason: 'r', toDoctorId: 'DOCTOR#d-111' } }));
    t.eq('self-referral (prefixed id vs bare claim) → 400', r.statusCode, 400);
    r = await outpatient(E('POST', '/outpatient/referrals', { claims: DOCTOR_A, body: { patientId: 'p', patientName: 'X', reason: 'r', referralType: 'external' } }));
    t.eq('external referral with no facility → 400', r.statusCode, 400);

    r = await outpatient(E('POST', '/outpatient/referrals', { claims: DOCTOR_A, body: { patientId: 'p', patientName: 'X', reason: 'r', fromDoctorId: 'DOCTOR#d-222', toDepartment: 'ENT' } }));
    t.ok('doctor cannot write a referral in a colleague\'s name (forced to own id)', json(r).fromDoctorId === 'd-111');
    r = await outpatient(E('POST', '/outpatient/follow-ups', { claims: DOCTOR_A, body: { patientId: 'p', patientName: 'X', dueDate: '2030-02-02', reason: 'r', doctorId: 'DOCTOR#d-222' } }));
    t.ok('doctor cannot plan a follow-up under a colleague (forced to own id)', json(r).doctorId === 'd-111');
    await outpatient(E('DELETE', `/outpatient/follow-ups/${json(r).followUpId}`, { claims: ADMIN_A }));

    // ── Referral workflow + transitions ─────────────────────────────────────
    r = await outpatient(E('POST', '/outpatient/referrals', { claims: DOCTOR_A, body: { patientId: 'PATIENT#p2', patientName: 'Sara Test', reason: 'Dermatology opinion', toDoctorId: 'd-222' } }));
    const ref2 = json(r);
    t.eq('new referral starts as draft', ref2.status, 'draft');
    r = await outpatient(E('POST', `/outpatient/referrals/${ref2.referralId}/accept`, { claims: DOCTOR_A2, body: {} }));
    t.eq('cannot accept a draft (transition guard) → 409', r.statusCode, 409);
    r = await outpatient(E('POST', `/outpatient/referrals/${ref2.referralId}/send`, { claims: DOCTOR_A, body: {} }));
    t.eq('send → 200', r.statusCode, 200);
    r = await outpatient(E('POST', `/outpatient/referrals/${ref2.referralId}/decline`, { claims: DOCTOR_A2, body: {} }));
    t.eq('decline without a reason → 400', r.statusCode, 400);
    r = await outpatient(E('POST', `/outpatient/referrals/${ref2.referralId}/accept`, { claims: DOCTOR_A2, body: { responseNotes: 'Will see next week' } }));
    t.eq('receiving doctor accepts → 200', r.statusCode, 200);
    t.eq('status is accepted', json(r).status, 'accepted');
    r = await outpatient(E('GET', `/outpatient/referrals/${ref2.referralId}`, { claims: DOCTOR_A }));
    t.ok('PHI decrypts on read', json(r).patientName === 'Sara Test' && json(r).responseNotes === 'Will see next week');
    r = await outpatient(E('POST', `/outpatient/referrals/${ref2.referralId}/complete`, { claims: DOCTOR_A2, body: {} }));
    r = await outpatient(E('PATCH', `/outpatient/referrals/${ref2.referralId}`, { claims: DOCTOR_A, body: { notes: 'late edit' } }));
    t.eq('completed referral is locked → 409', r.statusCode, 409);
    r = await outpatient(E('POST', `/outpatient/referrals/${ref2.referralId}/complete`, { claims: DOCTOR_A2, body: { responseNotes: 'REWRITTEN' } }));
    t.eq('a completed referral cannot be completed again (reply stays as written) → 409', r.statusCode, 409);
    r = await outpatient(E('POST', `/outpatient/referrals/${ref2.referralId}/explode`, { claims: DOCTOR_A, body: {} }));
    t.eq('unknown action → 404', r.statusCode, 404);

    // ── Doctor scoping + tenant isolation ───────────────────────────────────
    r = await outpatient(E('POST', '/outpatient/referrals', { claims: ADMIN_A, body: { patientId: 'p9', patientName: 'Other', reason: 'r', fromDoctorId: 'd-999', toDepartment: 'ENT' } }));
    const foreignToDoc = json(r);
    r = await outpatient(E('GET', '/outpatient/referrals', { claims: DOCTOR_A }));
    t.ok('doctor list shows only referrals that involve them', json(r).every(x => ['d-111', 'DOCTOR#d-111'].includes(x.fromDoctorId) || ['d-111', 'DOCTOR#d-111'].includes(x.toDoctorId)));
    r = await outpatient(E('GET', `/outpatient/referrals/${foreignToDoc.referralId}`, { claims: DOCTOR_A }));
    t.eq('doctor reading a referral that is not theirs → 404', r.statusCode, 404);
    r = await outpatient(E('GET', '/outpatient/referrals', { claims: ADMIN_B }));
    t.eq('tenant B sees none of tenant A rows', json(r).length, 0);
    for (const [m, p, b] of [['GET', `/outpatient/referrals/${ref2.referralId}`], ['PATCH', `/outpatient/referrals/${ref2.referralId}`, { notes: 'HACKED' }], ['DELETE', `/outpatient/referrals/${ref2.referralId}`], ['POST', `/outpatient/referrals/${ref2.referralId}/cancel`, {}]]) {
        r = await outpatient(E(m, p, { claims: ADMIN_B, body: b }));
        t.eq(`tenant B ${m} on tenant A id → 404`, r.statusCode, 404);
    }

    // ── Soft delete, audit, idempotency ─────────────────────────────────────
    r = await outpatient(E('DELETE', `/outpatient/referrals/${foreignToDoc.referralId}`, { claims: ADMIN_A }));
    t.eq('admin soft-deletes → 200', r.statusCode, 200);
    r = await outpatient(E('GET', `/outpatient/referrals/${foreignToDoc.referralId}`, { claims: ADMIN_A }));
    t.eq('deleted row reads as 404', r.statusCode, 404);
    t.ok('row still exists in storage (soft delete)', mock.all('REFERRAL').some(x => x.referralId === foreignToDoc.referralId && x.deletedAt));
    const audits = mock.all('AUDIT');
    t.ok('audit rows written', audits.length >= 6);
    t.ok('audit rows carry tenant + actor', audits.every(a => a.tenantId === 'T_a' && a.actorEmail));
    t.ok('audit before/after are ciphertext', audits.filter(a => a.after).every(a => !String(a.after).includes('Test')));

    const idem = { 'x-client-request-id': 'req-123' };
    const body = { patientId: 'p3', patientName: 'Idem', dueDate: '2030-01-10', reason: 'BP check' };
    const r1 = await outpatient(E('POST', '/outpatient/follow-ups', { claims: DOCTOR_A, headers: idem, body }));
    const r2 = await outpatient(E('POST', '/outpatient/follow-ups', { claims: DOCTOR_A, headers: idem, body }));
    t.ok('same X-Client-Request-Id returns the same row', json(r1).followUpId === json(r2).followUpId);
    t.ok('the remembered answer is ciphertext at rest (no patient name in the idempotency row)', mock.all('IDEMPOTENCY').length === 1 && !JSON.stringify(mock.all('IDEMPOTENCY')).includes('Idem'));
    t.eq('…and only one row exists', mock.all('FOLLOWUP').filter(x => !x.deletedAt).length, 1);
    r = await outpatient(E('POST', '/outpatient/follow-ups', { claims: DOCTOR_A, body: Object.assign({}, body, { dueDate: '10/01/2030' }) }));
    t.eq('bad date format → 400', r.statusCode, 400);

    // ── Waiting list ────────────────────────────────────────────────────────
    r = await outpatient(E('POST', '/outpatient/waiting-list', { claims: ADMIN_A, body: { patientId: 'p4', patientName: 'Wait One' } }));
    t.eq('waiting-list entry needs a doctor or a department → 400', r.statusCode, 400);
    r = await outpatient(E('POST', '/outpatient/waiting-list', { claims: ADMIN_A, body: { patientId: 'p4', patientName: 'Wait One', department: 'Cardiology', priority: 'urgent' } }));
    const wl = json(r);
    t.eq('waiting-list entry created', r.statusCode, 201);
    r = await outpatient(E('POST', `/outpatient/waiting-list/${wl.waitlistId}/offer`, { claims: ADMIN_A, body: { offeredDate: '2001-01-01', offeredStartTime: '09:00' } }));
    t.eq('offer in the past → 400', r.statusCode, 400);
    r = await outpatient(E('POST', `/outpatient/waiting-list/${wl.waitlistId}/offer`, { claims: ADMIN_A, body: { offeredDate: '2031-05-05', offeredStartTime: '09:00' } }));
    t.eq('offer a slot → offered', json(r).status, 'offered');
    r = await outpatient(E('POST', `/outpatient/waiting-list/${wl.waitlistId}/book`, { claims: ADMIN_A, body: { appointmentId: 'appt-1' } }));
    t.eq('book → booked', json(r).status, 'booked');
    r = await outpatient(E('POST', `/outpatient/waiting-list/${wl.waitlistId}/cancel`, { claims: ADMIN_A, body: {} }));
    t.eq('booked entry cannot be cancelled → 409', r.statusCode, 409);
    r = await outpatient(E('GET', '/outpatient/waiting-list?status=booked', { claims: ADMIN_A }));
    t.eq('filter by status', json(r).length, 1);
    r = await outpatient(E('GET', '/outpatient/waiting-list?status=waiting', { claims: ADMIN_A }));
    t.eq('filter excludes non-matching', json(r).length, 0);

    // ── Doctor leave ────────────────────────────────────────────────────────
    r = await outpatient(E('POST', '/outpatient/doctor-leave', { claims: DOCTOR_A, body: { doctorId: 'DOCTOR#d-222', fromDate: '2031-01-01', toDate: '2031-01-05' } }));
    t.eq('doctor cannot request leave for another doctor → 403', r.statusCode, 403);
    r = await outpatient(E('POST', '/outpatient/doctor-leave', { claims: DOCTOR_A, body: { doctorId: 'DOCTOR#d-111', fromDate: '2031-01-05', toDate: '2031-01-01' } }));
    t.eq('toDate before fromDate → 400', r.statusCode, 400);
    r = await outpatient(E('POST', '/outpatient/doctor-leave', { claims: DOCTOR_A, body: { doctorId: 'DOCTOR#d-111', fromDate: '2031-01-01', toDate: '2031-01-05', status: 'approved' } }));
    const lv = json(r);
    t.eq('doctor cannot self-approve (forced to pending)', lv.status, 'pending');
    r = await outpatient(E('POST', `/outpatient/doctor-leave/${lv.leaveId}/approve`, { claims: DOCTOR_A, body: {} }));
    t.eq('doctor approving own leave → 403', r.statusCode, 403);
    r = await outpatient(E('PATCH', `/outpatient/doctor-leave/${lv.leaveId}`, { claims: DOCTOR_A, body: { status: 'approved' } }));
    t.eq('doctor PATCHing status=approved → 403', r.statusCode, 403);
    r = await outpatient(E('POST', `/outpatient/doctor-leave/${lv.leaveId}/approve`, { claims: ADMIN_A, body: {} }));
    t.eq('admin approves → approved', json(r).status, 'approved');

    r = await outpatient(E('GET', '/outpatient/summary', { claims: ADMIN_A }));
    t.ok('summary returns counters', r.statusCode === 200 && typeof json(r).waiting === 'number');

    // ── Notifications: send, inbox addressing, read state ───────────────────
    const N = notifications.handler;
    r = await N(E('POST', '/notifications/send', { claims: DOCTOR_A, body: { audience: 'all', title: 'x', message: 'y' } }));
    t.eq('non-admin cannot send → 403', r.statusCode, 403);
    r = await N(E('POST', '/notifications/send', { claims: ADMIN_A, body: { audience: 'role', roleGroup: 'Wizards', title: 'x', message: 'y' } }));
    t.eq('unknown role group → 400', r.statusCode, 400);
    r = await N(E('POST', '/notifications/send', { claims: ADMIN_A, body: { audience: 'all', title: 'x', message: 'y', link: 'https://evil.example/login' } }));
    t.eq('external link in an announcement → 400', r.statusCode, 400);
    r = await N(E('POST', '/notifications/send', { claims: ADMIN_A, body: { audience: 'all', title: 'x', message: 'y', link: 'javascript:alert(1)' } }));
    t.eq('javascript: link in an announcement → 400', r.statusCode, 400);
    await N(E('POST', '/notifications/send', { claims: ADMIN_A, body: { audience: 'all', title: 'Fire drill', message: 'Tuesday 10:00' } }));
    await N(E('POST', '/notifications/send', { claims: ADMIN_A, body: { audience: 'role', roleGroup: 'Pharmacists', title: 'Stock count', message: 'Friday' } }));
    await N(E('POST', '/notifications/send', { claims: ADMIN_A, body: { audience: 'user', recipientEmail: 'DOC1@a.test', title: 'Private', message: 'For Dr One only' } }));
    const notifRow = mock.all('NOTIFICATION').find(n => n.audience === 'user');
    t.ok('recipient e-mail is not stored (hash only)', !JSON.stringify(notifRow).toLowerCase().includes('doc1@a.test') && !!notifRow.recipientHash);
    t.ok('notification text is ciphertext at rest', !JSON.stringify(mock.all('NOTIFICATION')).includes('Fire drill'));
    r = await N(E('GET', '/notifications/inbox', { claims: DOCTOR_A }));
    t.eq('doctor sees "all" + own private (2)', json(r).length, 2);
    r = await N(E('GET', '/notifications/inbox', { claims: DOCTOR_A2 }));
    t.eq('other doctor sees only "all" (1)', json(r).length, 1);
    r = await N(E('GET', '/notifications/inbox', { claims: PHARM_A }));
    t.eq('pharmacist sees "all" + role (2)', json(r).length, 2);
    r = await N(E('GET', '/notifications/inbox', { claims: ADMIN_B }));
    t.eq('tenant B inbox is empty', json(r).length, 0);
    const priv = json(await N(E('GET', '/notifications/inbox', { claims: DOCTOR_A }))).find(n => n.title === 'Private');
    r = await N(E('POST', `/notifications/inbox/${priv.notificationId}/read`, { claims: DOCTOR_A2, body: {} }));
    t.eq('marking someone else\'s notification read changes nothing', json(r).updated, 0);
    r = await N(E('POST', `/notifications/inbox/${priv.notificationId}/read`, { claims: DOCTOR_A, body: {} }));
    t.eq('mark own notification read', json(r).updated, 1);
    r = await N(E('GET', '/notifications/unread-count', { claims: DOCTOR_A }));
    t.eq('unread count drops to 1', json(r).unread, 1);
    r = await N(E('POST', '/notifications/read-all', { claims: DOCTOR_A, body: {} }));
    r = await N(E('GET', '/notifications/unread-count', { claims: DOCTOR_A }));
    t.eq('read-all → 0 unread', json(r).unread, 0);
    r = await N(E('GET', '/notifications/unread-count', { claims: DOCTOR_A2 }));
    t.eq('…but the other doctor still has 1 unread (per-user state)', json(r).unread, 1);

    // ── Settings ────────────────────────────────────────────────────────────
    r = await N(E('GET', '/notifications/settings', { claims: DOCTOR_A }));
    t.eq('non-admin cannot read settings → 403', r.statusCode, 403);
    r = await N(E('PATCH', '/notifications/settings', { claims: ADMIN_A, body: { hoursBefore: 9999 } }));
    t.eq('hoursBefore out of range → 400', r.statusCode, 400);
    r = await N(E('PATCH', '/notifications/settings', { claims: ADMIN_A, body: { hoursBefore: 48 } }));
    t.eq('settings saved', json(r).hoursBefore, 48);
    r = await N(E('POST', '/notifications/reminders', { claims: ADMIN_A, body: {} }));
    t.eq('reminder log is read-only → 405', r.statusCode, 405);

    // ── Scheduled reminder job ──────────────────────────────────────────────
    const { encryptItem } = require(path.join(LAMBDA, 'akwadona-notifications', 'crypto'));
    const patient = { PK: 'PATIENT#p77', SK: 'PROFILE', EntityType: 'PATIENT', tenantId: 'T_a', name: 'Reminder Patient', email: 'patient77@example.test', phone: '+97455500077' };
    await encryptItem(patient, ['name', 'email', 'phone'], 'T_a');
    mock.put(patient);
    const soon = new Date(Date.now() + 3 * 3600000 + 180 * 60000);       // 3 h from now, expressed in hospital-local time (UTC+3)
    const far  = new Date(Date.now() + 30 * 86400000 + 180 * 60000);
    const mk = (id, d, extra) => mock.put(Object.assign({ PK: `APPOINTMENT#${id}`, SK: 'PROFILE', EntityType: 'APPOINTMENT', tenantId: 'T_a', patientId: 'PATIENT#p77', patientName: 'Reminder Patient', doctorId: 'DOCTOR#d-111', date: d.toISOString().slice(0, 10), startTime: d.toISOString().slice(11, 16), status: 'scheduled' }, extra || {}));
    mk('soon', soon); mk('far', far); mk('cancelled', soon, { status: 'cancelled' }); mk('otherTenant', soon, { tenantId: 'T_b' });
    let job = await N({ source: 'aws.events' });
    t.eq('job sends exactly one e-mail (the one inside the window)', mock.sentEmails.length, 1);
    t.eq('…to the decrypted patient address', mock.sentEmails[0].Destination.ToAddresses[0], 'patient77@example.test');
    const mailBody = mock.sentEmails[0].Content.Simple.Body.Text.Data;
    t.ok('e-mail carries no patient name / clinical detail', !mailBody.includes('Reminder Patient') && mailBody.includes('alpha hospital'));
    t.ok('appointment marked reminderSentAt', !!mock.get('APPOINTMENT#soon').reminderSentAt);
    t.ok('far-future appointment untouched', !mock.get('APPOINTMENT#far').reminderSentAt);
    t.ok('tenant B appointment: no patient e-mail leak across tenants', mock.sentEmails.length === 1);
    job = await N({ source: 'aws.events' });
    t.eq('second run sends nothing (at-most-once)', mock.sentEmails.length, 1);
    r = await N(E('GET', '/notifications/reminders', { claims: ADMIN_A }));
    t.ok('reminder log has a "sent" row', json(r).some(x => x.status === 'sent' && x.channel === 'email'));
    r = await N(E('GET', '/notifications/inbox', { claims: DOCTOR_A }));
    t.ok('doctor got an in-app note (prefixed doctorId matched bare claim)', json(r).some(n => n.category === 'reminder'));

    mock.mockState.sesFails = true;
    mk('soon2', new Date(soon.getTime() + 60000));
    await N({ source: 'aws.events' });
    r = await N(E('GET', '/notifications/reminders?status=failed', { claims: ADMIN_A }));
    t.eq('SES failure is logged as failed, job does not crash', json(r).length, 1);
    mock.mockState.sesFails = false;

    // ── DEK reuse on update (no key churn) ──────────────────────────────────
    const liveFu = () => mock.all('FOLLOWUP').filter(x => !x.deletedAt)[0];
    const before = liveFu()._kms_dek;
    const fid = liveFu().followUpId;
    await outpatient(E('PATCH', `/outpatient/follow-ups/${fid}`, { claims: DOCTOR_A, body: { instructions: 'Bring BP diary' } }));
    t.ok('update re-uses the row data key', liveFu()._kms_dek === before);
    r = await outpatient(E('GET', `/outpatient/follow-ups/${fid}`, { claims: DOCTOR_A }));
    t.ok('…and both old and new PHI decrypt', json(r).reason === 'BP check' && json(r).instructions === 'Bring BP diary');
};
