'use strict';
/**
 * Unit tests — batch 4 (staff / HR, forms, reports, patient portal).
 * Runs with no AWS account:   node scripts/module-tests/run.js
 */
const path = require('path');
const mock = require('./mock-aws');
mock.install();
process.env.TABLE_NAME = 'Hospital';
process.env.PATIENT_POOL_ID = 'us-east-1_PATIENTS';

const LAMBDA = path.resolve(__dirname, '..', '..', 'akwadona-cdk', 'lambda');
const hr         = require(path.join(LAMBDA, 'akwadona-hr')).handler;
const forms      = require(path.join(LAMBDA, 'akwadona-forms')).handler;
const reports    = require(path.join(LAMBDA, 'akwadona-reports')).handler;
const portal     = require(path.join(LAMBDA, 'akwadona-portal')).handler;
const outpatient = require(path.join(LAMBDA, 'akwadona-outpatient')).handler;
const billing    = require(path.join(LAMBDA, 'akwadona-billing')).handler;
const kit        = require(path.join(LAMBDA, 'akwadona-portal', 'module-kit'));
const { encryptItem } = require(path.join(LAMBDA, 'akwadona-portal', 'crypto'));
const E = mock.event;
const json = (r) => JSON.parse(r.body);

const who = (email, name, groups, extra) => Object.assign({ email, name, tenantId: 'T_a', 'cognito:groups': groups }, extra || {});
const ADMIN_A  = who('admin@a.test', 'Admin A', ['Admin']);
const HR_A     = who('hr@a.test', 'HR Officer', ['HR']);
const DOCTOR_A = who('doc1@a.test', 'Dr One', ['Doctors'], { doctorId: 'd-111' });
const NURSE_A  = who('nurse1@a.test', 'Nurse One', ['Nurses']);
const RECEP_A  = who('desk@a.test', 'Front Desk', ['Reception']);
const BILL_A   = who('bill@a.test', 'Bill Clerk', ['Billing']);
const ADMIN_B  = { email: 'admin@b.test', name: 'Admin B', tenantId: 'T_b', 'cognito:groups': ['Admin'] };

/** A request carrying a PATIENT-pool token (nothing from the staff defaults). */
const PATIENT_ISS = 'https://cognito-idp.us-east-1.amazonaws.com/us-east-1_PATIENTS';
const patientToken = (patientId, extra) => Object.assign({ iss: PATIENT_ISS, token_use: 'id', 'custom:tenantId': 'T_a', 'custom:patientId': patientId, email: `${patientId}@patients.test` }, extra || {});
const P = (method, p, claims, body) => { const ev = E(method, p, { body }); ev.requestContext.authorizer.jwt.claims = claims; return ev; };

const day = (offset) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
const iso = (minutes) => new Date(Date.now() + minutes * 60000).toISOString();
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

module.exports = async function (t) {
    mock.reset();
    mock.seedTenant('T_a', 'alpha');
    mock.seedTenant('T_b', 'beta');
    const seedPatient = async (id, tenantId, name, email) => {
        const p = { PK: `PATIENT#${id}`, SK: 'PROFILE', EntityType: 'PATIENT', tenantId, status: 'stable', gender: 'female', createdAt: iso(-60), name, email, phone: '+97455500011' };
        await encryptItem(p, ['name', 'email', 'phone'], tenantId);
        mock.put(p);
    };
    await seedPatient('p1', 'T_a', 'Portal Patient', 'Portal.Patient@example.test');
    await seedPatient('p2', 'T_a', 'Other Patient', null);
    await seedPatient('pb', 'T_b', 'Tenant B Patient', 'b@example.test');
    let r;

    // ═════════════════════════ STAFF / HR ═════════════════════════
    const person = (extra) => Object.assign({ fullName: 'Dr One', employeeNumber: 'E-001', staffType: 'doctor', department: 'Surgery', email: 'doc1@a.test', doctorId: 'DOCTOR#d-111', licenseNumber: 'LIC-9', licenseExpiry: day(400), status: 'terminated' }, extra || {});
    r = await hr(E('GET', '/hr/staff', { claims: NURSE_A }));
    t.eq('nurse cannot read staff files → 403', r.statusCode, 403);
    r = await hr(E('POST', '/hr/staff', { claims: HR_A, body: person() }));
    const s1 = json(r);
    t.ok('HR creates a staff file; status cannot be set by the body', r.statusCode === 201 && s1.status === 'active' && s1.doctorId === 'd-111');
    const rawStaff = mock.get(`STAFF#${s1.staffId}`);
    t.ok('name, e-mail and licence number are ciphertext at rest', rawStaff.fullName !== 'Dr One' && rawStaff.email !== 'doc1@a.test' && rawStaff.licenseNumber !== 'LIC-9');
    r = await hr(E('POST', '/hr/staff', { claims: HR_A, body: person({ employeeNumber: 'e-001' }) }));
    t.eq('duplicate employee number → 409', r.statusCode, 409);
    r = await hr(E('POST', '/hr/staff', { claims: HR_A, body: person({ employeeNumber: 'E-002', email: 'not-an-email' }) }));
    t.eq('bad e-mail → 400', r.statusCode, 400);
    const s2 = json(await hr(E('POST', '/hr/staff', { claims: HR_A, body: person({ fullName: 'Nurse Old Licence', employeeNumber: 'E-002', staffType: 'nurse', doctorId: null, email: 'n@a.test', licenseExpiry: day(-5) }) })));
    r = await hr(E('GET', '/hr/staff?licenceState=expired', { claims: HR_A }));
    t.ok('licence state is worked out; filter finds the expired one', json(r).length === 1 && json(r)[0].staffId === s2.staffId);

    r = await hr(E('POST', '/hr/leave', { claims: HR_A, body: { staffId: s1.staffId, fromDate: day(2), toDate: day(0) } }));
    t.eq('leave that ends before it starts → 400', r.statusCode, 400);
    r = await hr(E('POST', '/hr/leave', { claims: HR_A, body: { staffId: s1.staffId, fromDate: day(0), toDate: day(2), status: 'approved' } }));
    const lv = json(r);
    t.ok('leave request starts as pending; days are counted (3)', r.statusCode === 201 && lv.status === 'pending' && lv.days === 3 && lv.staffName === 'Dr One');
    r = await hr(E('POST', '/hr/leave', { claims: HR_A, body: { staffId: s1.staffId, fromDate: day(1), toDate: day(5) } }));
    t.eq('overlapping leave for the same person → 409', r.statusCode, 409);
    r = await hr(E('POST', `/hr/leave/${lv.leaveId}/approve`, { claims: NURSE_A, body: {} }));
    t.eq('nurse cannot approve leave → 403', r.statusCode, 403);
    r = await hr(E('POST', `/hr/leave/${lv.leaveId}/approve`, { claims: HR_A, body: {} }));
    t.eq('HR approves', json(r).status, 'approved');
    r = await outpatient(E('GET', '/outpatient/doctor-leave?status=approved', { claims: ADMIN_A }));
    t.ok('a doctor\'s approved leave appears on the doctor-leave list (blocks appointments and operations)', json(r).some(l => l.doctorId === 'd-111' && l.fromDate === day(0) && l.hrLeaveId === lv.leaveId));
    r = await hr(E('GET', `/hr/staff/${s1.staffId}`, { claims: HR_A }));
    t.eq('staff file shows "on leave today"', json(r).onLeaveToday, true);
    r = await hr(E('POST', '/hr/shifts', { claims: HR_A, body: { staffId: s1.staffId, shiftDate: day(1), shift: 'day' } }));
    t.eq('shift on a day of approved leave → 409', r.statusCode, 409);
    r = await hr(E('POST', '/hr/shifts', { claims: HR_A, body: { staffId: s2.staffId, shiftDate: day(3), shift: 'day' } }));
    t.eq('shift for someone whose licence has expired → 409', r.statusCode, 409);
    r = await hr(E('POST', '/hr/shifts', { claims: HR_A, body: { staffId: s1.staffId, shiftDate: day(10), shift: 'day', location: 'Theatre 1' } }));
    const sh = json(r);
    t.ok('shift planned; name copied from the staff file', r.statusCode === 201 && sh.staffName === 'Dr One');
    r = await hr(E('POST', '/hr/shifts', { claims: HR_A, body: { staffId: s1.staffId, shiftDate: day(10), shift: 'day' } }));
    t.eq('same person, same date, same shift → 409', r.statusCode, 409);
    await hr(E('POST', '/hr/shifts', { claims: HR_A, body: { staffId: s1.staffId, shiftDate: day(10), shift: 'evening' } }));
    r = await hr(E('POST', '/hr/shifts', { claims: HR_A, body: { staffId: s1.staffId, shiftDate: day(10), shift: 'night' } }));
    t.eq('a third shift on one date → 409', r.statusCode, 409);
    const lv2 = json(await hr(E('POST', '/hr/leave', { claims: HR_A, body: { staffId: s1.staffId, fromDate: day(9), toDate: day(11) } })));
    r = await hr(E('POST', `/hr/leave/${lv2.leaveId}/approve`, { claims: HR_A, body: {} }));
    t.eq('leave over planned shifts cannot be approved until they are moved → 409', r.statusCode, 409);
    r = await hr(E('POST', `/hr/leave/${lv2.leaveId}/reject`, { claims: HR_A, body: {} }));
    t.eq('reject without a reason → 400', r.statusCode, 400);
    r = await hr(E('GET', '/hr/shifts', { claims: NURSE_A }));
    t.eq('nurse can read the roster', r.statusCode, 200);
    r = await hr(E('DELETE', `/hr/shifts/${sh.shiftId}`, { claims: NURSE_A }));
    t.eq('…but cannot change it → 403', r.statusCode, 403);
    r = await hr(E('DELETE', `/hr/shifts/${sh.shiftId}`, { claims: HR_A }));
    t.eq('HR removes a shift', r.statusCode, 200);
    r = await hr(E('POST', `/hr/leave/${lv.leaveId}/cancel`, { claims: HR_A, body: {} }));
    t.eq('approved leave is cancelled', json(r).status, 'cancelled');
    r = await outpatient(E('GET', '/outpatient/doctor-leave?status=approved', { claims: ADMIN_A }));
    t.eq('…and the doctor-leave block is lifted', json(r).filter(l => l.hrLeaveId === lv.leaveId).length, 0);
    r = await hr(E('POST', `/hr/staff/${s1.staffId}/suspend`, { claims: HR_A, body: {} }));
    t.eq('suspend without a reason → 400', r.statusCode, 400);
    await hr(E('POST', `/hr/staff/${s1.staffId}/suspend`, { claims: HR_A, body: { reason: 'Investigation' } }));
    r = await hr(E('POST', '/hr/shifts', { claims: HR_A, body: { staffId: s1.staffId, shiftDate: day(20), shift: 'day' } }));
    t.eq('no shift for a suspended person → 409', r.statusCode, 409);
    r = await hr(E('POST', `/hr/staff/${s1.staffId}/reinstate`, { claims: HR_A, body: {} }));
    t.eq('reinstated → active', json(r).status, 'active');
    r = await hr(E('POST', `/hr/staff/${s2.staffId}/terminate`, { claims: HR_A, body: { reason: 'Resigned' } }));
    t.eq('terminate without a last working day → 400', r.statusCode, 400);
    r = await hr(E('POST', '/hr/training', { claims: HR_A, body: { staffId: s1.staffId, courseName: 'Basic life support', completedOn: day(5) } }));
    t.eq('training completed in the future → 400', r.statusCode, 400);
    r = await hr(E('POST', '/hr/training', { claims: HR_A, body: { staffId: s1.staffId, courseName: 'Basic life support', completedOn: day(-700), expiresOn: day(20) } }));
    t.eq('training record created', r.statusCode, 201);
    r = await hr(E('GET', '/hr/training?state=expiring', { claims: HR_A }));
    t.eq('certificate that runs out within 60 days is flagged', json(r).length, 1);
    for (const [m, p, b] of [['GET', `/hr/staff/${s1.staffId}`], ['POST', `/hr/staff/${s1.staffId}/terminate`, { reason: 'x', lastWorkingDay: day(0) }], ['POST', '/hr/leave', { staffId: s1.staffId, fromDate: day(50), toDate: day(51) }]]) {
        r = await hr(E(m, p, { claims: ADMIN_B, body: b }));
        t.eq(`tenant B ${m} ${p.split('/').slice(0, 3).join('/')}… → ${p === '/hr/leave' ? 400 : 404}`, r.statusCode, p === '/hr/leave' ? 400 : 404);
    }
    r = await hr(E('GET', '/hr/summary', { claims: HR_A }));
    t.ok('HR summary', json(r).activeStaff === 2 && json(r).leaveToDecide === 1 && json(r).licencesExpired === 1 && json(r).trainingExpiring === 1 && json(r).onLeaveToday === 0);

    // ═════════════════════════ FORMS ═════════════════════════
    const wording = { name: 'Consent for surgery', category: 'consent', body: 'I agree to the operation explained to me. Version one.', status: 'published', version: 9 };
    r = await forms(E('POST', '/forms/templates', { claims: NURSE_A, body: wording }));
    t.eq('nurse cannot write form wording → 403', r.statusCode, 403);
    r = await forms(E('POST', '/forms/templates', { claims: ADMIN_A, body: wording }));
    const v1 = json(r);
    t.ok('admin drafts a template; version and status come from the server', r.statusCode === 201 && v1.status === 'draft' && v1.version === 1);
    const sheet = (templateId, pid) => ({ templateId, patientId: `PATIENT#${pid || 'p1'}`, patientName: 'Portal Patient', relatedType: 'surgery', status: 'signed', signerName: 'FAKE' });
    r = await forms(E('POST', '/forms/signed', { claims: NURSE_A, body: sheet(v1.templateId) }));
    t.eq('a draft cannot be given to a patient → 409', r.statusCode, 409);
    r = await forms(E('POST', `/forms/templates/${v1.templateId}/publish`, { claims: NURSE_A, body: {} }));
    t.eq('nurse cannot publish → 403', r.statusCode, 403);
    await forms(E('POST', `/forms/templates/${v1.templateId}/publish`, { claims: ADMIN_A, body: {} }));
    r = await forms(E('PATCH', `/forms/templates/${v1.templateId}`, { claims: ADMIN_A, body: { body: 'Quietly changed' } }));
    t.eq('published wording cannot be edited → 409', r.statusCode, 409);
    r = await forms(E('POST', '/forms/signed', { claims: NURSE_A, body: sheet(v1.templateId, 'pb') }));
    t.eq('form for another hospital\'s patient → 400', r.statusCode, 400);
    r = await forms(E('POST', '/forms/signed', { claims: NURSE_A, body: sheet(v1.templateId) }));
    const f1 = json(r);
    t.ok('nurse prepares a form: pending, wording copied, signature cannot be set by the body', r.statusCode === 201 && f1.status === 'pending' && f1.templateVersion === 1 && /Version one/.test(f1.body) && f1.signerName === undefined);
    // New version of the wording
    await forms(E('POST', `/forms/templates/${v1.templateId}/new-version`, { claims: ADMIN_A, body: {} }));
    r = await forms(E('POST', `/forms/templates/${v1.templateId}/new-version`, { claims: ADMIN_A, body: {} }));
    t.eq('a second draft of the next version is refused → 409', r.statusCode, 409);
    const v2 = json(await forms(E('GET', '/forms/templates?status=draft', { claims: ADMIN_A })))[0];
    t.ok('new version is a draft numbered 2 with the same wording', v2.version === 2 && v2.templateKey === v1.templateKey && v2.body === v1.body);
    await forms(E('PATCH', `/forms/templates/${v2.templateId}`, { claims: ADMIN_A, body: { body: 'I agree to the operation explained to me. Version two.' } }));
    await forms(E('POST', `/forms/templates/${v2.templateId}/publish`, { claims: ADMIN_A, body: {} }));
    t.eq('publishing version 2 retires version 1', mock.get(`FORMTPL#${v1.templateId}`).status, 'retired');
    r = await forms(E('POST', '/forms/signed', { claims: NURSE_A, body: sheet(v1.templateId) }));
    t.eq('retired wording cannot be given out → 409', r.statusCode, 409);
    r = await forms(E('GET', `/forms/signed/${f1.formId}`, { claims: NURSE_A }));
    t.ok('the form already prepared keeps the wording the patient was shown (version 1)', json(r).templateVersion === 1 && /Version one/.test(json(r).body));
    // Signing
    const sig = { signerName: 'Portal Patient', signerRelation: 'self', signatureMethod: 'drawn', signatureData: PNG, readConfirmed: true };
    r = await forms(E('POST', `/forms/signed/${f1.formId}/sign`, { claims: NURSE_A, body: Object.assign({}, sig, { readConfirmed: false }) }));
    t.eq('sign without "read and understood" → 400', r.statusCode, 400);
    r = await forms(E('POST', `/forms/signed/${f1.formId}/sign`, { claims: NURSE_A, body: Object.assign({}, sig, { signerName: '' }) }));
    t.eq('sign without a name → 400', r.statusCode, 400);
    r = await forms(E('POST', `/forms/signed/${f1.formId}/sign`, { claims: NURSE_A, body: Object.assign({}, sig, { signatureData: 'data:text/html;base64,PHNjcmlwdD4=' }) }));
    t.eq('"signature" that is not a PNG picture → 400', r.statusCode, 400);
    r = await forms(E('POST', `/forms/signed/${f1.formId}/sign`, { claims: NURSE_A, body: Object.assign({}, sig, { signatureMethod: 'paper', signatureData: undefined }) }));
    t.eq('paper signature without the scan reference → 400', r.statusCode, 400);
    r = await forms(E('POST', `/forms/signed/${f1.formId}/sign`, { claims: BILL_A, body: sig }));
    t.eq('billing clerk cannot witness a consent → 403', r.statusCode, 403);
    r = await forms(E('POST', `/forms/signed/${f1.formId}/sign`, { claims: NURSE_A, body: sig }));
    const signed = json(r);
    t.ok('signed: witness and fingerprint recorded', signed.status === 'signed' && signed.witnessEmail === 'nurse1@a.test' && /^[0-9a-f]{64}$/.test(signed.documentHash) && signed.signedVia === 'staff');
    const rawForm = mock.get(`SIGNEDFORM#${f1.formId}`);
    t.ok('signer name and signature picture are ciphertext at rest', rawForm.signerName !== 'Portal Patient' && !String(rawForm.signatureData).startsWith('data:image'));
    r = await forms(E('GET', `/forms/check/${f1.formId}`, { claims: DOCTOR_A }));
    t.eq('tamper check on the untouched form → valid', json(r).valid, true);
    r = await forms(E('POST', `/forms/signed/${f1.formId}/sign`, { claims: NURSE_A, body: sig }));
    t.eq('signing twice → 409', r.statusCode, 409);
    r = await forms(E('PATCH', `/forms/signed/${f1.formId}`, { claims: NURSE_A, body: { notes: 'edit' } }));
    t.eq('a signed form cannot be edited → 409', r.statusCode, 409);
    const f2 = json(await forms(E('POST', '/forms/signed', { claims: NURSE_A, body: sheet(v2.templateId) })));
    r = await forms(E('GET', '/forms/signed', { claims: NURSE_A }));
    t.ok('the list leaves the signature picture out', json(r).length === 2 && json(r).every(f => f.signatureData === undefined) && json(r).some(f => f.hasSignatureImage === true));
    r = await forms(E('POST', `/forms/signed/${f2.formId}/decline`, { claims: NURSE_A, body: {} }));
    t.eq('decline without a reason → 400', r.statusCode, 400);
    // Tamper directly in the database
    const tampered = mock.get(`SIGNEDFORM#${f1.formId}`); tampered.body = tampered.body.replace('Version one', 'Version one, and I give up my house');
    mock.put(tampered);
    r = await forms(E('GET', `/forms/check/${f1.formId}`, { claims: DOCTOR_A }));
    t.eq('wording changed behind the system\'s back → tamper check says NOT valid', json(r).valid, false);
    tampered.body = tampered.body.replace(', and I give up my house', ''); mock.put(tampered);
    r = await forms(E('POST', `/forms/signed/${f1.formId}/revoke`, { claims: NURSE_A, body: {} }));
    t.eq('revoke without a reason → 400', r.statusCode, 400);
    r = await forms(E('POST', `/forms/signed/${f1.formId}/revoke`, { claims: NURSE_A, body: { reason: 'Patient changed her mind' } }));
    t.ok('consent withdrawn: the form stays on file as revoked', json(r).status === 'revoked' && json(r).signerName === 'Portal Patient');
    r = await forms(E('POST', `/forms/signed/${f1.formId}/revoke`, { claims: NURSE_A, body: { reason: 'again' } }));
    t.eq('revoking twice → 409', r.statusCode, 409);
    for (const [m, p, b] of [['GET', `/forms/signed/${f2.formId}`], ['GET', `/forms/check/${f1.formId}`], ['POST', `/forms/signed/${f2.formId}/sign`, sig], ['POST', `/forms/templates/${v2.templateId}/retire`, {}]]) {
        r = await forms(E(m, p, { claims: ADMIN_B, body: b }));
        t.eq(`tenant B ${m} ${p.split('/').slice(0, 3).join('/')}/… → 404`, r.statusCode, 404);
    }
    r = await forms(E('GET', '/forms/summary', { claims: NURSE_A }));
    t.ok('forms summary', json(r).templatesInUse === 1 && json(r).waitingToSign === 1 && json(r).revoked === 1);

    // ═════════════════════════ PATIENT PORTAL ═════════════════════════
    // Data owned by other modules, written the way those modules write it.
    const put = (def, row) => kit.putEntity('T_a', def, Object.assign({ SK: 'PROFILE', EntityType: def.entityType, tenantId: 'T_a', createdAt: iso(-30), updatedAt: iso(-30) }, row), null, true);
    const LABDEF = { entityType: 'LAB_ORDER', prefix: 'LABORDER', phi: ['patientName', 'testName', 'clinicalNotes', 'resultValue', 'resultText', 'resultComment', 'flag', 'rejectionReason', 'cancelReason'] };
    const lab = (id, pid, extra) => put(LABDEF, Object.assign({ PK: `LABORDER#${id}`, orderId: id, patientId: `PATIENT#${pid}`, patientName: 'x', testName: `Test ${id}`, unit: 'g/dL', referenceLow: 12, referenceHigh: 16, orderedAt: iso(-300), status: 'verified', verifiedAt: iso(-100), resultValue: 14, flag: 'normal', critical: false, clinicalNotes: 'SECRET NOTE FOR THE LAB' }, extra || {}));
    await lab('l-normal', 'p1'); await lab('l-crit-unseen', 'p1', { resultValue: 5, flag: 'critical-low', critical: true });
    await lab('l-crit-seen', 'p1', { resultValue: 5, flag: 'critical-low', critical: true, acknowledgedAt: iso(-50) });
    await lab('l-unverified', 'p1', { status: 'resulted', verifiedAt: null }); await lab('l-other', 'p2');
    const RADDEF = { entityType: 'RAD_ORDER', prefix: 'RADORDER', phi: ['patientName', 'procedureName', 'clinicalIndication', 'pregnancyStatus', 'pregnancyOverrideReason', 'findings', 'impression', 'addenda', 'cancelReason', 'technicianNotes'] };
    await put(RADDEF, { PK: 'RADORDER#r1', orderId: 'r1', patientId: 'PATIENT#p1', patientName: 'x', procedureName: 'Chest X-ray', modality: 'xray', accessionNumber: 'RAD-1', status: 'final', signedAt: iso(-90), orderedAt: iso(-200), findings: 'Clear lungs', impression: 'Normal', addenda: [], clinicalIndication: 'SECRET REASON', critical: false });
    await put(RADDEF, { PK: 'RADORDER#r2', orderId: 'r2', patientId: 'PATIENT#p1', patientName: 'x', procedureName: 'CT', modality: 'ct', status: 'reported', orderedAt: iso(-200), findings: 'draft', impression: 'draft', addenda: [] });
    const appt = (id, pid, d) => mock.put({ PK: `APPOINTMENT#${id}`, SK: 'PROFILE', EntityType: 'APPOINTMENT', tenantId: 'T_a', patientId: `PATIENT#${pid}`, doctorName: 'dr one', date: d, startTime: '09:00', endTime: '09:30', status: 'scheduled', chiefComplaint: 'CIPHERTEXT-COMPLAINT' });
    appt('a1', 'p1', day(0)); appt('a2', 'p1', day(0)); appt('a3', 'p2', day(0));
    const price = json(await billing(E('POST', '/billing/price-list', { claims: BILL_A, body: { code: 'CONS', name: 'Consultation', unitPrice: 200 } })));
    const mkInvoice = async (pid) => { const i = json(await billing(E('POST', '/billing/invoices', { claims: BILL_A, body: { patientId: `PATIENT#${pid}`, patientName: 'x', lines: [{ priceItemId: price.priceItemId }] } }))); await billing(E('POST', `/billing/invoices/${i.invoiceId}/issue`, { claims: BILL_A, body: {} })); return i; };
    const inv1 = await mkInvoice('p1'); await mkInvoice('p2');
    await billing(E('POST', `/billing/invoices/${inv1.invoiceId}/pay`, { claims: BILL_A, body: { amount: 50, method: 'cash' } }));

    // Staff door
    r = await portal(E('POST', '/portal-admin/accounts', { claims: NURSE_A, body: { patientId: 'p1' } }));
    t.eq('nurse cannot invite a patient to the portal → 403', r.statusCode, 403);
    r = await portal(E('POST', '/portal-admin/accounts', { claims: RECEP_A, body: { patientId: 'PATIENT#p2' } }));
    t.eq('patient with no e-mail address cannot be invited → 400', r.statusCode, 400);
    r = await portal(E('POST', '/portal-admin/accounts', { claims: ADMIN_B, body: { patientId: 'p1' } }));
    t.eq('hospital B cannot invite hospital A\'s patient → 400', r.statusCode, 400);
    r = await portal(E('POST', '/portal-admin/accounts', { claims: RECEP_A, body: { patientId: 'PATIENT#p1', status: 'active' } }));
    const acc = json(r);
    t.ok('front desk invites the patient; the account starts as invited', r.statusCode === 201 && acc.status === 'invited' && acc.accountId === 'p1');
    const login = mock.cognitoUsers.get('portal.patient@example.test');
    t.ok('the login is created in the PATIENT pool with the hospital and patient stamped on it', !!login && login.attributes['custom:tenantId'] === 'T_a' && login.attributes['custom:patientId'] === 'p1' && mock.cognitoCalls[0].input.UserPoolId === 'us-east-1_PATIENTS');
    t.ok('the account row holds a masked e-mail only', /^p\*+@example\.test$/.test(acc.emailMasked) && !JSON.stringify(mock.get('PORTALACC#p1')).toLowerCase().includes('portal.patient@'));
    r = await portal(E('POST', '/portal-admin/accounts', { claims: RECEP_A, body: { patientId: 'p1' } }));
    t.eq('a second invitation for the same patient → 409', r.statusCode, 409);
    r = await portal(E('DELETE', '/portal-admin/accounts/p1', { claims: ADMIN_A }));
    t.eq('an account is switched off, not deleted → 409', r.statusCode, 409);

    // Patient door — who gets in
    const ME = patientToken('p1');
    r = await portal(E('GET', '/portal/me', { claims: ADMIN_A }));
    t.eq('a STAFF token on the patient door → 403', r.statusCode, 403);
    r = await portal(P('GET', '/portal-admin/accounts', ME));
    t.eq('a PATIENT token on the staff door → 403', r.statusCode, 403);
    r = await portal(P('GET', '/portal/me', patientToken('p1', { token_use: 'access' })));
    t.eq('an access token (not the ID token) → 403', r.statusCode, 403);
    r = await portal(P('GET', '/portal/me', patientToken('p1', { iss: 'https://cognito-idp.us-east-1.amazonaws.com/us-east-1_SOMEONE_ELSE' })));
    t.eq('a token from another user pool → 403', r.statusCode, 403);
    r = await portal(P('GET', '/portal/me', patientToken('p2')));
    t.eq('a patient with no portal account → 403', r.statusCode, 403);
    r = await portal(P('GET', '/portal/me', patientToken('p1', { 'custom:tenantId': 'T_b' })));
    t.eq('right patient id, wrong hospital → 403', r.statusCode, 403);
    r = await portal(P('GET', '/portal/me', ME));
    t.ok('the patient sees her own details and the hospital name', r.statusCode === 200 && json(r).name === 'Portal Patient' && json(r).hospital === 'alpha hospital');
    t.eq('first visit turns the account from invited to active', mock.get('PORTALACC#p1').status, 'active');

    // Patient door — only her own, only what is released
    r = await portal(P('GET', '/portal/appointments', ME));
    t.ok('appointments: her two, not the other patient\'s, and no complaint text', json(r).length === 2 && !r.body.includes('COMPLAINT'));
    r = await portal(P('GET', '/portal/lab-results', ME));
    const labs = json(r).map(x => x.orderId).sort().join(',');
    t.eq('lab results: verified ones only; a critical one only after a doctor has seen it; nobody else\'s', labs, 'l-crit-seen,l-normal');
    t.ok('…with the result and normal range, without the doctor\'s note to the lab', json(r)[0].resultValue !== undefined && json(r)[0].referenceLow === 12 && !r.body.includes('SECRET'));
    t.ok('reading results leaves an audit line', mock.all('AUDIT').some(a => a.action === 'PORTAL_VIEW_LAB_RESULTS' && a.entityId === 'p1'));
    r = await portal(P('GET', '/portal/imaging-reports', ME));
    t.ok('imaging: the signed report only, without the clinical reason', json(r).length === 1 && json(r)[0].impression === 'Normal' && !r.body.includes('SECRET'));
    r = await portal(P('GET', '/portal/invoices', ME));
    t.ok('bills: her invoice with the balance; no internal price ids', json(r).length === 1 && json(r)[0].balance === 150 && json(r)[0].lines[0].description === 'Consultation' && !r.body.includes('priceItemId'));

    // Appointment request
    r = await portal(P('POST', '/portal/appointment-requests', ME, { reason: 'Knee pain' }));
    t.eq('appointment request without a department → 400', r.statusCode, 400);
    r = await portal(P('POST', '/portal/appointment-requests', ME, { department: 'Orthopaedics', reason: 'Knee pain', preferredFrom: day(-2) }));
    t.eq('preferred date in the past → 400', r.statusCode, 400);
    r = await portal(P('POST', '/portal/appointment-requests', ME, { department: 'Orthopaedics', reason: 'Knee pain', patientId: 'PATIENT#p2', status: 'booked' }));
    t.eq('appointment request accepted → 201', r.statusCode, 201);
    r = await outpatient(E('GET', '/outpatient/waiting-list', { claims: RECEP_A }));
    const req = json(r).find(w => w.source === 'portal');
    t.ok('it lands on the front desk\'s waiting list under HER name, as waiting (body values ignored)', !!req && req.patientName === 'Portal Patient' && req.status === 'waiting' && kit.sameId(req.patientId, 'p1'));
    await portal(P('POST', '/portal/appointment-requests', ME, { department: 'ENT', reason: 'a' }));
    await portal(P('POST', '/portal/appointment-requests', ME, { department: 'ENT', reason: 'b' }));
    r = await portal(P('POST', '/portal/appointment-requests', ME, { department: 'ENT', reason: 'c' }));
    t.eq('a fourth open request is refused → 429', r.statusCode, 429);

    // Forms through the portal
    const fOther = json(await forms(E('POST', '/forms/signed', { claims: NURSE_A, body: sheet(v2.templateId, 'p2') })));
    r = await portal(P('GET', '/portal/forms', ME));
    t.ok('forms: her own (pending and revoked), with the wording to read', json(r).length === 2 && json(r).some(f => f.formId === f2.formId && f.status === 'pending' && /Version two/.test(f.body)) && !json(r).some(f => f.formId === fOther.formId));
    r = await portal(P('POST', `/portal/forms/${fOther.formId}/sign`, ME, { signerName: 'Portal Patient', readConfirmed: true }));
    t.eq('signing ANOTHER patient\'s form → 404', r.statusCode, 404);
    t.eq('…and that form is untouched', mock.get(`SIGNEDFORM#${fOther.formId}`).status, 'pending');
    r = await portal(P('POST', `/portal/forms/${f2.formId}/sign`, ME, { signerName: 'Portal Patient' }));
    t.eq('sign without "read and understood" → 400', r.statusCode, 400);
    r = await portal(P('POST', `/portal/forms/${f2.formId}/sign`, ME, { signerName: 'Portal Patient', readConfirmed: true, signatureData: PNG }));
    t.ok('patient signs her form in the portal', r.statusCode === 200 && json(r).status === 'signed');
    r = await forms(E('GET', `/forms/signed/${f2.formId}`, { claims: NURSE_A }));
    t.ok('staff see it signed "via portal" with no staff witness', json(r).signedVia === 'portal' && json(r).signerRelation === 'self' && !json(r).witnessEmail);
    r = await forms(E('GET', `/forms/check/${f2.formId}`, { claims: NURSE_A }));
    t.eq('the staff tamper check accepts a portal signature (same fingerprint formula)', json(r).valid, true);
    r = await portal(P('POST', `/portal/forms/${f2.formId}/sign`, ME, { signerName: 'Portal Patient', readConfirmed: true }));
    t.eq('signing twice → 409', r.statusCode, 409);
    r = await portal(P('GET', '/portal/everything', ME));
    t.eq('unknown portal route → 404', r.statusCode, 404);
    r = await portal(P('DELETE', '/portal/me', ME));
    t.eq('no delete on the portal → 404', r.statusCode, 404);

    // Switch off / on
    r = await portal(E('POST', '/portal-admin/accounts/p1/disable', { claims: RECEP_A, body: { reason: 'Patient asked' } }));
    t.ok('front desk switches the account off (login disabled too)', json(r).status === 'disabled' && mock.cognitoUsers.get('portal.patient@example.test').enabled === false);
    r = await portal(P('GET', '/portal/lab-results', ME));
    t.eq('a token issued before the switch-off no longer works → 403', r.statusCode, 403);
    r = await portal(E('POST', '/portal-admin/accounts/p1/enable', { claims: RECEP_A, body: {} }));
    t.eq('switched on again → active', json(r).status, 'active');
    r = await portal(P('GET', '/portal/me', ME));
    t.eq('…and the patient is back in', r.statusCode, 200);
    r = await portal(E('GET', '/portal-admin/accounts', { claims: ADMIN_B }));
    t.eq('hospital B sees no portal accounts of hospital A', json(r).length, 0);

    // ═════════════════════════ REPORTS ═════════════════════════
    mock.put({ PK: 'WARD#w1', SK: 'PROFILE', EntityType: 'WARD', tenantId: 'T_a', wardId: 'w1', name: 'Ward 1', status: 'active' });
    ['occupied', 'available', 'maintenance'].forEach((s, i) => mock.put({ PK: `BED#b${i}`, SK: 'PROFILE', EntityType: 'BED', tenantId: 'T_a', bedId: `b${i}`, wardId: 'w1', status: s }));
    mock.put({ PK: 'ADMISSION#ad1', SK: 'PROFILE', EntityType: 'ADMISSION', tenantId: 'T_a', admissionId: 'ad1', status: 'discharged', admissionType: 'emergency', dischargeType: 'routine', admittedAt: iso(-2 * 1440), dischargedAt: iso(0) });
    mock.put({ PK: 'ADMISSION#ad2', SK: 'PROFILE', EntityType: 'ADMISSION', tenantId: 'T_a', admissionId: 'ad2', status: 'admitted', admissionType: 'elective', admittedAt: iso(-3 * 1440) });
    mock.put({ PK: 'ERVISIT#e1', SK: 'PROFILE', EntityType: 'ER_VISIT', tenantId: 'T_a', visitId: 'e1', status: 'discharged', disposition: 'discharged', triageLevel: 3, arrivalAt: iso(-120), seenAt: iso(-100) });
    mock.put({ PK: 'ERVISIT#e2', SK: 'PROFILE', EntityType: 'ER_VISIT', tenantId: 'T_a', visitId: 'e2', status: 'left-without-being-seen', disposition: 'left-without-being-seen', arrivalAt: iso(-90) });
    r = await reports(E('GET', '/reports/activity', { claims: BILL_A }));
    t.eq('billing clerk cannot read the clinical activity report → 403', r.statusCode, 403);
    r = await reports(E('GET', '/reports/activity?from=2026-13-45', { claims: NURSE_A }));
    t.eq('report with a bad date → 400', r.statusCode, 400);
    r = await reports(E('GET', `/reports/activity?from=${day(5)}&to=${day(1)}`, { claims: NURSE_A }));
    t.eq('report that ends before it starts → 400', r.statusCode, 400);
    r = await reports(E('GET', `/reports/activity?from=${day(-800)}&to=${day(0)}`, { claims: NURSE_A }));
    t.eq('report over more than 366 days → 400', r.statusCode, 400);
    r = await reports(E('GET', '/reports/activity', { claims: NURSE_A }));
    const act = json(r);
    t.ok('activity: appointments, stays and average length of stay', act.appointments.total === 3 && act.inpatient.admissions === 2 && act.inpatient.discharges === 1 && act.inpatient.averageStayDays === 2);
    t.ok('activity: emergency visits, median wait, walk-outs', act.emergency.visits === 2 && act.emergency.medianMinutesToDoctor === 20 && act.emergency.leftWithoutBeingSeen === 1 && act.emergency.byTriageLevel['3'] === 1);
    t.ok('activity: lab orders and turnaround; one line per day (30 days)', act.laboratory.orders === 5 && act.laboratory.verified === 4 && act.laboratory.critical === 2 && act.appointments.perDay.length === 30);
    t.ok('the report carries no patient name', !r.body.includes('Portal Patient') && !r.body.includes('Other Patient'));
    r = await reports(E('GET', '/reports/occupancy', { claims: DOCTOR_A }));
    t.ok('occupancy: 1 of 2 usable beds = 50 %, longest stay 3 days', json(r).beds === 3 && json(r).occupancyPct === 50 && json(r).patientsInBed === 1 && json(r).longestStayDays === 3 && json(r).wards[0].occupied === 1);
    r = await reports(E('GET', '/reports/financial', { claims: NURSE_A }));
    t.eq('nurse cannot read the financial report → 403', r.statusCode, 403);
    r = await reports(E('GET', '/reports/financial', { claims: BILL_A }));
    const fin = json(r);
    t.ok('financial: invoiced 400, received 50 in cash, 350 still owed', fin.invoicesIssued === 2 && fin.invoiced === 400 && fin.received === 50 && fin.receivedByMethod.cash === 50 && fin.owedNow === 350 && fin.netReceived === 50);
    t.ok('the financial report carries no patient name', !r.body.includes('Portal Patient'));
    r = await reports(E('GET', '/reports/workforce', { claims: BILL_A }));
    t.eq('billing clerk cannot read the workforce report → 403', r.statusCode, 403);
    r = await reports(E('GET', '/reports/workforce', { claims: HR_A }));
    t.ok('workforce: 2 active staff by type, 1 expired licence', json(r).activeStaff === 2 && json(r).byType.doctor === 1 && json(r).licencesExpired === 1 && !r.body.includes('Dr One'));
    r = await reports(E('GET', '/reports/activity', { claims: ADMIN_B }));
    t.ok('hospital B\'s report is empty', json(r).appointments.total === 0 && json(r).laboratory.orders === 0 && json(r).newPatients === 1);
    r = await reports(E('POST', '/reports/activity', { claims: ADMIN_A, body: {} }));
    t.eq('reports are read-only → 404', r.statusCode, 404);
};
