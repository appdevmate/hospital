'use strict';
/**
 * Unit tests — batch 2 (inpatient, nursing, emergency, surgery).
 * Runs with no AWS account:   node scripts/module-tests/run.js
 */
const path = require('path');
const mock = require('./mock-aws');
mock.install();
process.env.TABLE_NAME = 'Hospital';

const LAMBDA = path.resolve(__dirname, '..', '..', 'akwadona-cdk', 'lambda');
const inpatient  = require(path.join(LAMBDA, 'akwadona-inpatient')).handler;
const nursing    = require(path.join(LAMBDA, 'akwadona-nursing')).handler;
const emergency  = require(path.join(LAMBDA, 'akwadona-emergency')).handler;
const surgery    = require(path.join(LAMBDA, 'akwadona-surgery')).handler;
const outpatient = require(path.join(LAMBDA, 'akwadona-outpatient')).handler;
const E = mock.event;
const json = (r) => JSON.parse(r.body);

const who = (email, name, groups, extra) => Object.assign({ email, name, tenantId: 'T_a', 'cognito:groups': groups }, extra || {});
const ADMIN_A  = who('admin@a.test', 'Admin A', ['Admin']);
const DOCTOR_A = who('doc1@a.test', 'Dr One', ['Doctors'], { doctorId: 'd-111' });
const NURSE_A  = who('nurse1@a.test', 'Nurse One', ['Nurses']);
const NURSE_A2 = who('nurse2@a.test', 'Nurse Two', ['Nurses']);
const RECEP_A  = who('desk@a.test', 'Front Desk', ['Reception']);
const PHARM_A  = who('ph@a.test', 'Pharm', ['Pharmacists']);
const ADMIN_B  = { email: 'admin@b.test', name: 'Admin B', tenantId: 'T_b', 'cognito:groups': ['Admin'] };

const day = (offset) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
const inMinutes = (m) => new Date(Date.now() + m * 60000).toISOString();

module.exports = async function (t) {
    mock.reset();
    mock.seedTenant('T_a', 'alpha');
    mock.seedTenant('T_b', 'beta');
    const patient = (id, tenantId) => mock.put({ PK: `PATIENT#${id}`, SK: 'PROFILE', EntityType: 'PATIENT', tenantId, status: 'stable', gender: 'male' });
    patient('p1', 'T_a'); patient('p2', 'T_a'); patient('pb', 'T_b');
    let r;

    // ═════════════════════════ INPATIENT ═════════════════════════
    r = await inpatient(E('POST', '/inpatient/wards', { claims: NURSE_A, body: { name: 'Ward 1' } }));
    t.eq('nurse cannot create a ward → 403', r.statusCode, 403);
    r = await inpatient(E('POST', '/inpatient/wards', { claims: ADMIN_A, body: { name: 'Ward 1', wardType: 'general' } }));
    t.eq('admin creates a ward → 201', r.statusCode, 201);
    const ward = json(r);
    r = await inpatient(E('POST', '/inpatient/wards', { claims: ADMIN_A, body: { name: 'ward 1' } }));
    t.eq('duplicate ward name (any letter case) → 409', r.statusCode, 409);
    r = await inpatient(E('POST', '/inpatient/beds', { claims: ADMIN_A, body: { wardId: ward.wardId, bedNumber: '1', status: 'occupied', currentAdmissionId: 'x' } }));
    const bed1 = json(r);
    t.ok('bed created; client cannot set status or occupant', r.statusCode === 201 && bed1.status === 'available' && !bed1.currentAdmissionId && bed1.wardName === 'Ward 1');
    const bed2 = json(await inpatient(E('POST', '/inpatient/beds', { claims: ADMIN_A, body: { wardId: ward.wardId, bedNumber: '2' } })));
    r = await inpatient(E('POST', '/inpatient/beds', { claims: ADMIN_A, body: { wardId: ward.wardId, bedNumber: '2' } }));
    t.eq('duplicate bed number in a ward → 409', r.statusCode, 409);
    r = await inpatient(E('POST', '/inpatient/beds', { claims: ADMIN_A, body: { wardId: 'nope', bedNumber: '9' } }));
    t.eq('bed in an unknown ward → 400', r.statusCode, 400);
    await inpatient(E('PATCH', `/inpatient/beds/${bed1.bedId}`, { claims: ADMIN_A, body: { status: 'occupied', notes: 'by the window' } }));
    t.eq('PATCH cannot change bed status (not a client field)', mock.get(`BED#${bed1.bedId}`).status, 'available');

    const admitBody = (pid, bedId) => ({ patientId: `PATIENT#${pid}`, patientName: 'Ahmad Inpatient', bedId, reason: 'Pneumonia', diagnosis: 'CAP', status: 'discharged', wardName: 'FAKE' });
    r = await inpatient(E('POST', '/inpatient/admissions', { claims: PHARM_A, body: admitBody('p1', bed1.bedId) }));
    t.eq('pharmacist cannot admit → 403', r.statusCode, 403);
    r = await inpatient(E('POST', '/inpatient/admissions', { claims: RECEP_A, body: admitBody('pb', bed1.bedId) }));
    t.eq('admitting another hospital\'s patient → 400 (patient not found)', r.statusCode, 400);
    t.eq('…and the bed was not taken', mock.get(`BED#${bed1.bedId}`).status, 'available');
    r = await inpatient(E('POST', '/inpatient/admissions', { claims: RECEP_A, body: admitBody('p1', 'no-such-bed') }));
    t.eq('unknown bed → 400', r.statusCode, 400);
    r = await inpatient(E('POST', '/inpatient/admissions', { claims: RECEP_A, body: admitBody('p1', bed1.bedId) }));
    t.eq('reception admits a patient → 201', r.statusCode, 201);
    const adm = json(r);
    t.ok('server sets status, ward and bed number (body values ignored)', adm.status === 'admitted' && adm.wardName === 'Ward 1' && adm.bedNumber === '1');
    t.ok('bed is now occupied by this admission', mock.get(`BED#${bed1.bedId}`).status === 'occupied' && mock.get(`BED#${bed1.bedId}`).currentAdmissionId === adm.admissionId);
    t.ok('patient card shows admitted + ward + bed', mock.get('PATIENT#p1').status === 'admitted' && mock.get('PATIENT#p1').bedNumber === '1' && mock.get('PATIENT#p1').ward === 'ward 1');
    const storedAdm = mock.get(`ADMISSION#${adm.admissionId}`);
    t.ok('admission PHI is ciphertext at rest', storedAdm.patientName !== 'Ahmad Inpatient' && storedAdm.reason !== 'Pneumonia' && storedAdm.diagnosis !== 'CAP' && !!storedAdm._kms_dek);
    r = await inpatient(E('POST', '/inpatient/admissions', { claims: RECEP_A, body: admitBody('p2', bed1.bedId) }));
    t.eq('second patient into the same bed → 409', r.statusCode, 409);
    r = await inpatient(E('POST', '/inpatient/admissions', { claims: RECEP_A, body: admitBody('p1', bed2.bedId) }));
    t.eq('same patient admitted twice → 409', r.statusCode, 409);
    t.eq('…and the second bed stays free', mock.get(`BED#${bed2.bedId}`).status, 'available');
    r = await inpatient(E('GET', '/inpatient/beds', { claims: NURSE_A }));
    t.ok('bed list shows who is in the occupied bed', json(r).find(b => b.bedId === bed1.bedId).patientName === 'Ahmad Inpatient');
    r = await inpatient(E('DELETE', `/inpatient/beds/${bed1.bedId}`, { claims: ADMIN_A }));
    t.eq('occupied bed cannot be deleted → 409', r.statusCode, 409);
    r = await inpatient(E('POST', `/inpatient/beds/${bed1.bedId}/release`, { claims: ADMIN_A, body: {} }));
    t.eq('admin "release" refused while a patient is admitted to the bed → 409', r.statusCode, 409);
    r = await inpatient(E('DELETE', `/inpatient/wards/${ward.wardId}`, { claims: ADMIN_A }));
    t.eq('ward with beds cannot be deleted → 409', r.statusCode, 409);

    // Transfer
    r = await inpatient(E('POST', `/inpatient/admissions/${adm.admissionId}/transfer`, { claims: RECEP_A, body: { toBedId: bed2.bedId } }));
    t.eq('reception cannot transfer → 403', r.statusCode, 403);
    r = await inpatient(E('POST', `/inpatient/admissions/${adm.admissionId}/transfer`, { claims: NURSE_A, body: { toBedId: bed1.bedId } }));
    t.eq('transfer to the same bed → 400', r.statusCode, 400);
    r = await inpatient(E('POST', `/inpatient/admissions/${adm.admissionId}/transfer`, { claims: NURSE_A, body: { toBedId: bed2.bedId, reason: 'Closer to the nurses station' } }));
    t.ok('nurse transfers the patient → 200, bed 2', r.statusCode === 200 && json(r).bedNumber === '2');
    t.ok('old bed goes to cleaning, new bed occupied', mock.get(`BED#${bed1.bedId}`).status === 'cleaning' && mock.get(`BED#${bed2.bedId}`).status === 'occupied');
    t.eq('patient card follows the move', mock.get('PATIENT#p1').bedNumber, '2');
    r = await inpatient(E('GET', `/inpatient/transfers?admissionId=${adm.admissionId}`, { claims: NURSE_A }));
    t.ok('transfer log has one line, from bed 1 to bed 2', json(r).length === 1 && json(r)[0].fromBedNumber === '1' && json(r)[0].toBedNumber === '2' && json(r)[0].reason === 'Closer to the nurses station');
    r = await inpatient(E('POST', '/inpatient/transfers', { claims: ADMIN_A, body: {} }));
    t.eq('transfer log is read-only → 405', r.statusCode, 405);
    r = await inpatient(E('POST', '/inpatient/admissions', { claims: RECEP_A, body: admitBody('p2', bed1.bedId) }));
    t.eq('a bed waiting for cleaning cannot take a patient → 409', r.statusCode, 409);
    r = await inpatient(E('POST', `/inpatient/beds/${bed1.bedId}/mark-clean`, { claims: RECEP_A, body: {} }));
    t.eq('reception cannot mark a bed clean → 403', r.statusCode, 403);
    r = await inpatient(E('POST', `/inpatient/beds/${bed1.bedId}/mark-clean`, { claims: NURSE_A, body: {} }));
    t.eq('nurse marks the bed clean → available', json(r).status, 'available');
    await inpatient(E('PATCH', `/inpatient/admissions/${adm.admissionId}`, { claims: NURSE_A, body: { bedId: bed1.bedId, notes: 'Slept well' } }));
    t.ok('PATCH cannot move the patient (bedId is immutable)', mock.get(`BED#${bed1.bedId}`).status === 'available' && json(await inpatient(E('GET', `/inpatient/admissions/${adm.admissionId}`, { claims: NURSE_A }))).bedNumber === '2');

    // Tenant isolation
    for (const [m, p, b] of [['GET', `/inpatient/admissions/${adm.admissionId}`], ['PATCH', `/inpatient/admissions/${adm.admissionId}`, { notes: 'x' }],
        ['POST', `/inpatient/admissions/${adm.admissionId}/discharge`, { dischargeType: 'routine', dischargeSummary: 'x' }], ['POST', `/inpatient/beds/${bed2.bedId}/release`, {}], ['DELETE', `/inpatient/wards/${ward.wardId}`]]) {
        r = await inpatient(E(m, p, { claims: ADMIN_B, body: b }));
        t.eq(`tenant B ${m} ${p.split('/').slice(0, 3).join('/')}/… → 404`, r.statusCode, 404);
    }
    r = await inpatient(E('GET', '/inpatient/beds', { claims: ADMIN_B }));
    t.eq('tenant B sees no beds', json(r).length, 0);
    r = await inpatient(E('POST', '/inpatient/admissions', { claims: ADMIN_B, body: admitBody('pb', bed1.bedId) }));
    t.eq('tenant B cannot admit into tenant A\'s bed → 400', r.statusCode, 400);

    // Discharge
    r = await inpatient(E('POST', `/inpatient/admissions/${adm.admissionId}/discharge`, { claims: NURSE_A, body: { dischargeType: 'routine', dischargeSummary: 'ok' } }));
    t.eq('nurse cannot discharge → 403', r.statusCode, 403);
    r = await inpatient(E('POST', `/inpatient/admissions/${adm.admissionId}/discharge`, { claims: DOCTOR_A, body: { dischargeType: 'routine' } }));
    t.eq('discharge without a summary → 400', r.statusCode, 400);
    r = await inpatient(E('POST', `/inpatient/admissions/${adm.admissionId}/discharge`, { claims: DOCTOR_A, body: { dischargeType: 'bored', dischargeSummary: 'x' } }));
    t.eq('unknown discharge type → 400', r.statusCode, 400);
    r = await inpatient(E('POST', `/inpatient/admissions/${adm.admissionId}/discharge`, { claims: DOCTOR_A, body: { dischargeType: 'routine', dischargeSummary: 'Recovered', followUpDate: day(-3) } }));
    t.eq('follow-up date in the past → 400', r.statusCode, 400);
    r = await inpatient(E('POST', `/inpatient/admissions/${adm.admissionId}/discharge`, { claims: DOCTOR_A, body: { dischargeType: 'routine', dischargeSummary: 'Recovered', dischargeInstructions: 'Finish antibiotics', followUpDate: day(14) } }));
    t.ok('doctor discharges → 200', r.statusCode === 200 && json(r).status === 'discharged');
    t.ok('bed goes to cleaning (not straight to available)', mock.get(`BED#${bed2.bedId}`).status === 'cleaning' && !mock.get(`BED#${bed2.bedId}`).currentAdmissionId);
    t.ok('patient card shows discharged, no bed', mock.get('PATIENT#p1').status === 'discharged' && !mock.get('PATIENT#p1').bedNumber);
    t.ok('discharge summary is ciphertext at rest', mock.get(`ADMISSION#${adm.admissionId}`).dischargeSummary !== 'Recovered');
    r = await outpatient(E('GET', '/outpatient/follow-ups', { claims: ADMIN_A }));
    const fu = json(r).find(f => f.admissionId === adm.admissionId);
    t.ok('a follow-up appears on the outpatient list (readable by that module)', !!fu && fu.dueDate === day(14) && fu.patientName === 'Ahmad Inpatient' && fu.instructions === 'Finish antibiotics');
    r = await inpatient(E('POST', `/inpatient/admissions/${adm.admissionId}/discharge`, { claims: DOCTOR_A, body: { dischargeType: 'routine', dischargeSummary: 'again' } }));
    t.eq('discharging twice → 409', r.statusCode, 409);
    r = await inpatient(E('PATCH', `/inpatient/admissions/${adm.admissionId}`, { claims: DOCTOR_A, body: { notes: 'late edit' } }));
    t.eq('closed admission is locked → 409', r.statusCode, 409);
    r = await inpatient(E('POST', `/inpatient/admissions/${adm.admissionId}/transfer`, { claims: NURSE_A, body: { toBedId: bed1.bedId } }));
    t.eq('transfer after discharge → 409', r.statusCode, 409);
    t.eq('…and the target bed was not taken', mock.get(`BED#${bed1.bedId}`).status, 'available');

    // Cancel (entered by mistake)
    r = await inpatient(E('POST', '/inpatient/admissions', { claims: RECEP_A, body: admitBody('p2', bed1.bedId) }));
    const adm2 = json(r);
    r = await inpatient(E('POST', `/inpatient/admissions/${adm2.admissionId}/cancel`, { claims: NURSE_A, body: {} }));
    t.eq('cancel without a reason → 400', r.statusCode, 400);
    r = await inpatient(E('POST', `/inpatient/admissions/${adm2.admissionId}/cancel`, { claims: NURSE_A, body: { reason: 'Wrong patient selected' } }));
    t.ok('cancel frees the bed at once and restores the patient status', json(r).status === 'cancelled' && mock.get(`BED#${bed1.bedId}`).status === 'available' && mock.get('PATIENT#p2').status === 'stable');

    // Two desks, one bed, same moment
    const both = await Promise.all([
        inpatient(E('POST', '/inpatient/admissions', { claims: RECEP_A, body: admitBody('p1', bed1.bedId) })),
        inpatient(E('POST', '/inpatient/admissions', { claims: NURSE_A, body: admitBody('p2', bed1.bedId) }))
    ]);
    t.eq('race for one bed: exactly one admission wins', both.map(x => x.statusCode).sort().join(','), '201,409');
    t.eq('…and exactly one open admission exists', mock.all('ADMISSION').filter(a => a.status === 'admitted').length, 1);
    const liveAdm = json(both.find(x => x.statusCode === 201));

    r = await inpatient(E('POST', `/inpatient/beds/${bed2.bedId}/maintenance`, { claims: NURSE_A, body: { reason: 'Broken rail' } }));
    t.eq('bed to maintenance', json(r).status, 'maintenance');
    r = await inpatient(E('GET', '/inpatient/summary', { claims: NURSE_A }));
    const sum = json(r);
    t.ok('summary: 2 beds, 1 occupied, 1 in maintenance, 100 % of usable beds', sum.beds === 2 && sum.occupied === 1 && sum.maintenance === 1 && sum.occupancyPct === 100 && sum.wards.length === 1);
    r = await inpatient(E('GET', '/inpatient/summary', { claims: PHARM_A }));
    t.eq('pharmacist cannot read the bed summary → 403', r.statusCode, 403);

    // ═════════════════════════ NURSING ═════════════════════════
    r = await nursing(E('POST', '/nursing/vitals', { claims: NURSE_A, body: { admissionId: liveAdm.admissionId, patientId: 'PATIENT#pb', patientName: 'FAKE', temperatureC: '39.6', pulse: 88, systolic: 120, diastolic: 80, spo2: 97 } }));
    t.eq('nurse records vitals → 201', r.statusCode, 201);
    const v = json(r);
    t.ok('patient comes from the admission, not from the body', v.patientName === 'Ahmad Inpatient' && v.patientId === liveAdm.patientId && v.bedNumber === '1');
    t.ok('number sent as text is stored as a number', v.temperatureC === 39.6);
    t.ok('fever raises the alert flag with the reason', v.alert === true && /temperature/.test(v.alertReasons));
    const storedV = mock.all('NURSING_VITALS')[0];
    t.ok('measurements are ciphertext at rest', typeof storedV.temperatureC === 'string' && !String(storedV.temperatureC).includes('39.6') && typeof storedV.pulse === 'string');
    t.ok('author stamped from the login token', v.recordedBy === 'nurse1@a.test');
    r = await nursing(E('POST', '/nursing/vitals', { claims: NURSE_A, body: { admissionId: liveAdm.admissionId, temperatureC: 60 } }));
    t.eq('impossible temperature → 400', r.statusCode, 400);
    r = await nursing(E('POST', '/nursing/vitals', { claims: NURSE_A, body: { admissionId: liveAdm.admissionId, systolic: 80, diastolic: 95 } }));
    t.eq('diastolic above systolic → 400', r.statusCode, 400);
    r = await nursing(E('POST', '/nursing/vitals', { claims: NURSE_A, body: { admissionId: liveAdm.admissionId, notes: 'nothing measured' } }));
    t.eq('no measurement at all → 400', r.statusCode, 400);
    r = await nursing(E('POST', '/nursing/vitals', { claims: NURSE_A, body: { pulse: 70 } }));
    t.eq('no admission and no patient → 400', r.statusCode, 400);
    r = await nursing(E('POST', '/nursing/vitals', { claims: NURSE_A, body: { admissionId: adm.admissionId, pulse: 70 } }));
    t.eq('vitals against a closed admission → 409', r.statusCode, 409);
    r = await nursing(E('POST', '/nursing/vitals', { claims: NURSE_A, body: { admissionId: liveAdm.admissionId, pulse: 70, recordedAt: inMinutes(600) } }));
    t.eq('vitals dated in the future → 400', r.statusCode, 400);
    r = await nursing(E('POST', '/nursing/vitals', { claims: NURSE_A, body: { patientId: 'PATIENT#p2', patientName: 'Clinic Patient', pulse: 72, spo2: 99 } }));
    t.ok('vitals for a patient who is not admitted → 201, no alert', r.statusCode === 201 && json(r).alert === false);
    r = await nursing(E('PATCH', `/nursing/vitals/${v.vitalsId}`, { claims: NURSE_A, body: { pulse: 60 } }));
    t.eq('vitals cannot be edited (append-only) → 409', r.statusCode, 409);
    r = await nursing(E('DELETE', `/nursing/vitals/${v.vitalsId}`, { claims: NURSE_A }));
    t.eq('nurse cannot delete a vitals record → 403', r.statusCode, 403);
    r = await nursing(E('GET', '/nursing/vitals', { claims: RECEP_A }));
    t.eq('reception cannot read vitals → 403', r.statusCode, 403);
    r = await nursing(E('GET', '/nursing/vitals?alert=true', { claims: DOCTOR_A }));
    t.eq('doctor filters to alerts only', json(r).length, 1);
    r = await nursing(E('GET', `/nursing/vitals/${v.vitalsId}`, { claims: ADMIN_B }));
    t.eq('tenant B reading a vitals record → 404', r.statusCode, 404);

    r = await nursing(E('POST', '/nursing/notes', { claims: DOCTOR_A, body: { admissionId: liveAdm.admissionId, note: 'x' } }));
    t.eq('doctor cannot write a nursing note → 403', r.statusCode, 403);
    r = await nursing(E('POST', '/nursing/notes', { claims: NURSE_A, body: { admissionId: liveAdm.admissionId, note: 'Patient comfortable, eating well', shift: 'day' } }));
    t.ok('nurse writes a note; text is ciphertext at rest', r.statusCode === 201 && mock.all('NURSING_NOTE')[0].note !== 'Patient comfortable, eating well');
    r = await nursing(E('PATCH', `/nursing/notes/${json(r).noteId}`, { claims: NURSE_A, body: { note: 'changed' } }));
    t.eq('note cannot be edited → 409', r.statusCode, 409);

    // Medication administration
    const dose = (min) => ({ admissionId: liveAdm.admissionId, medicationName: 'Amoxicillin', dose: '500 mg', route: 'oral', scheduledAt: inMinutes(min), status: 'given' });
    r = await nursing(E('POST', '/nursing/mar', { claims: DOCTOR_A, body: dose(10) }));
    const d1 = json(r);
    t.ok('doctor orders a dose; it starts as scheduled whatever the body says', r.statusCode === 201 && d1.status === 'scheduled');
    t.ok('drug name is ciphertext at rest', mock.get(`MEDADMIN#${d1.doseId}`).medicationName !== 'Amoxicillin');
    r = await nursing(E('POST', '/nursing/mar', { claims: DOCTOR_A, body: Object.assign(dose(10), { route: 'by magic' }) }));
    t.eq('unknown route → 400', r.statusCode, 400);
    r = await nursing(E('POST', `/nursing/mar/${d1.doseId}/give`, { claims: RECEP_A, body: {} }));
    t.eq('reception cannot sign a dose → 403', r.statusCode, 403);
    r = await nursing(E('POST', `/nursing/mar/${d1.doseId}/give`, { claims: NURSE_A, body: {} }));
    t.ok('nurse gives the dose; who and when are recorded', json(r).status === 'given' && json(r).givenBy === 'nurse1@a.test' && !!json(r).givenAt);
    r = await nursing(E('POST', `/nursing/mar/${d1.doseId}/give`, { claims: NURSE_A2, body: {} }));
    t.eq('the same dose cannot be given twice → 409', r.statusCode, 409);
    r = await nursing(E('PATCH', `/nursing/mar/${d1.doseId}`, { claims: DOCTOR_A, body: { dose: '5000 mg' } }));
    t.eq('a given dose cannot be edited → 409', r.statusCode, 409);
    const d2 = json(await nursing(E('POST', '/nursing/mar', { claims: DOCTOR_A, body: dose(180) })));
    r = await nursing(E('POST', `/nursing/mar/${d2.doseId}/give`, { claims: NURSE_A, body: {} }));
    t.eq('dose due in 3 hours cannot be signed now → 409', r.statusCode, 409);
    r = await nursing(E('POST', `/nursing/mar/${d2.doseId}/hold`, { claims: NURSE_A, body: {} }));
    t.eq('hold without a reason → 400', r.statusCode, 400);
    r = await nursing(E('POST', `/nursing/mar/${d2.doseId}/refuse`, { claims: NURSE_A, body: { reason: 'Patient feels sick' } }));
    t.eq('patient refuses → refused', json(r).status, 'refused');

    // Care plans
    r = await nursing(E('POST', '/nursing/care-plans', { claims: NURSE_A, body: { admissionId: liveAdm.admissionId, problem: 'Risk of falls', goal: 'No falls during stay', interventions: 'Bed rails up; call bell in reach' } }));
    const cp = json(r);
    t.eq('care plan created → active', cp.status, 'active');
    r = await nursing(E('POST', `/nursing/care-plans/${cp.carePlanId}/discontinue`, { claims: NURSE_A, body: {} }));
    t.eq('discontinue without a reason → 400', r.statusCode, 400);
    r = await nursing(E('POST', `/nursing/care-plans/${cp.carePlanId}/resolve`, { claims: NURSE_A, body: { outcome: 'No falls' } }));
    t.eq('resolve → resolved', json(r).status, 'resolved');
    r = await nursing(E('POST', `/nursing/care-plans/${cp.carePlanId}/resolve`, { claims: NURSE_A, body: {} }));
    t.eq('resolving twice → 409', r.statusCode, 409);

    // Handover
    const ho = { wardId: ward.wardId, shiftDate: day(0), fromShift: 'day', toShift: 'evening', summary: 'Bed 1 on IV antibiotics', pendingTasks: 'Bloods at 18:00' };
    r = await nursing(E('POST', '/nursing/handovers', { claims: NURSE_A, body: Object.assign({}, ho, { toShift: 'day' }) }));
    t.eq('handover to the same shift → 400', r.statusCode, 400);
    r = await nursing(E('POST', '/nursing/handovers', { claims: NURSE_A, body: Object.assign({}, ho, { wardId: 'nope' }) }));
    t.eq('handover for an unknown ward → 400', r.statusCode, 400);
    r = await nursing(E('POST', '/nursing/handovers', { claims: NURSE_A, body: ho }));
    const h = json(r);
    t.ok('handover drafted; ward name filled by the server', r.statusCode === 201 && h.status === 'draft' && h.wardName === 'Ward 1');
    r = await nursing(E('POST', `/nursing/handovers/${h.handoverId}/acknowledge`, { claims: NURSE_A2, body: {} }));
    t.eq('a draft cannot be acknowledged → 409', r.statusCode, 409);
    r = await nursing(E('POST', `/nursing/handovers/${h.handoverId}/submit`, { claims: NURSE_A2, body: {} }));
    t.eq('only the author hands the report over → 403', r.statusCode, 403);
    r = await nursing(E('POST', `/nursing/handovers/${h.handoverId}/submit`, { claims: NURSE_A, body: {} }));
    t.eq('author submits', json(r).status, 'submitted');
    r = await nursing(E('POST', `/nursing/handovers/${h.handoverId}/acknowledge`, { claims: NURSE_A, body: {} }));
    t.eq('author cannot acknowledge her own handover → 409', r.statusCode, 409);
    r = await nursing(E('POST', `/nursing/handovers/${h.handoverId}/acknowledge`, { claims: ADMIN_A, body: {} }));
    t.eq('an administrator who is not a nurse cannot acknowledge → 403', r.statusCode, 403);
    r = await nursing(E('POST', `/nursing/handovers/${h.handoverId}/acknowledge`, { claims: NURSE_A2, body: {} }));
    t.ok('incoming nurse acknowledges', json(r).status === 'acknowledged' && json(r).acknowledgedBy === 'nurse2@a.test');
    r = await nursing(E('PATCH', `/nursing/handovers/${h.handoverId}`, { claims: NURSE_A, body: { summary: 'rewritten' } }));
    t.eq('handover text is fixed after hand-over → 409', r.statusCode, 409);
    r = await nursing(E('GET', '/nursing/summary', { claims: NURSE_A }));
    t.ok('nursing summary counts', json(r).vitalsAlerts24h === 1 && json(r).activeCarePlans === 0 && json(r).handoversToRead === 0);

    // ═════════════════════════ EMERGENCY ═════════════════════════
    r = await emergency(E('POST', '/emergency/visits', { claims: RECEP_A, body: { patientName: 'Unknown male, about 40', chiefComplaint: 'Chest pain', arrivalMode: 'ambulance', triageLevel: 5, status: 'discharged', doctorId: 'd-999' } }));
    t.eq('reception registers an unknown patient → 201', r.statusCode, 201);
    const v1 = json(r);
    t.ok('starts as waiting; triage and doctor cannot be set at registration', v1.status === 'waiting' && v1.triageLevel === undefined && v1.doctorId === undefined);
    t.ok('complaint is ciphertext at rest', mock.get(`ERVISIT#${v1.visitId}`).chiefComplaint !== 'Chest pain');
    r = await emergency(E('POST', '/emergency/visits', { claims: RECEP_A, body: { patientName: 'X', chiefComplaint: 'Y', arrivalAt: inMinutes(120) } }));
    t.eq('arrival in the future → 400', r.statusCode, 400);
    r = await emergency(E('POST', '/emergency/visits', { claims: PHARM_A, body: { patientName: 'X', chiefComplaint: 'Y' } }));
    t.eq('pharmacist cannot register → 403', r.statusCode, 403);
    r = await emergency(E('POST', `/emergency/visits/${v1.visitId}/triage`, { claims: RECEP_A, body: { triageLevel: 2 } }));
    t.eq('reception cannot triage → 403', r.statusCode, 403);
    r = await emergency(E('POST', `/emergency/visits/${v1.visitId}/triage`, { claims: NURSE_A, body: { triageLevel: 9 } }));
    t.eq('triage level 9 → 400', r.statusCode, 400);
    r = await emergency(E('POST', `/emergency/visits/${v1.visitId}/dispose`, { claims: DOCTOR_A, body: { disposition: 'discharged', dispositionNotes: 'x' } }));
    t.eq('no outcome before the patient is seen → 409', r.statusCode, 409);
    const v2 = json(await emergency(E('POST', '/emergency/visits', { claims: RECEP_A, body: { patientId: 'PATIENT#p2', patientName: 'Sprained Ankle', chiefComplaint: 'Twisted ankle', arrivalAt: inMinutes(-50) } })));
    const v3 = json(await emergency(E('POST', '/emergency/visits', { claims: RECEP_A, body: { patientName: 'Not Triaged', chiefComplaint: 'Headache', arrivalAt: inMinutes(-40) } })));
    await emergency(E('POST', `/emergency/visits/${v2.visitId}/triage`, { claims: NURSE_A, body: { triageLevel: 4 } }));
    r = await emergency(E('POST', `/emergency/visits/${v1.visitId}/triage`, { claims: NURSE_A, body: { triageLevel: 2, triageNotes: 'Sweating, pale', pulse: 118, spo2: 93 } }));
    t.ok('nurse triages to level 2 with vitals', json(r).status === 'triaged' && json(r).triageLevel === 2 && json(r).pulse === 118);
    r = await emergency(E('GET', '/emergency/visits', { claims: NURSE_A }));
    const board = json(r);
    t.eq('board order: sickest first (level 2, level 4, not triaged)', board.map(x => x.visitId).join(','), [v1.visitId, v2.visitId, v3.visitId].join(','));
    t.ok('board shows waiting minutes and flags a wait over target', board[1].waitingMinutes >= 49 && board[2].overTarget === true && board[2].triageName === 'not triaged');
    r = await emergency(E('POST', `/emergency/visits/${v1.visitId}/assign`, { claims: NURSE_A, body: { bay: 'Resus 1' } }));
    t.eq('assign without a doctor (by a nurse) → 400', r.statusCode, 400);
    r = await emergency(E('POST', `/emergency/visits/${v1.visitId}/assign`, { claims: DOCTOR_A, body: { bay: 'Resus 1' } }));
    t.ok('doctor takes the patient themselves → in treatment', json(r).status === 'in-treatment' && json(r).doctorId === 'd-111' && !!json(r).seenAt);
    r = await emergency(E('POST', `/emergency/visits/${v1.visitId}/left`, { claims: RECEP_A, body: {} }));
    t.eq('"left without being seen" refused once seen → 409', r.statusCode, 409);
    r = await emergency(E('POST', `/emergency/visits/${v1.visitId}/dispose`, { claims: NURSE_A, body: { disposition: 'discharged', dispositionNotes: 'x' } }));
    t.eq('nurse cannot close a visit → 403', r.statusCode, 403);
    r = await emergency(E('POST', `/emergency/visits/${v1.visitId}/dispose`, { claims: DOCTOR_A, body: { disposition: 'discharged' } }));
    t.eq('outcome without notes → 400', r.statusCode, 400);
    r = await emergency(E('POST', `/emergency/visits/${v1.visitId}/dispose`, { claims: DOCTOR_A, body: { disposition: 'teleported', dispositionNotes: 'x' } }));
    t.eq('unknown outcome → 400', r.statusCode, 400);
    r = await emergency(E('POST', `/emergency/visits/${v1.visitId}/dispose`, { claims: DOCTOR_A, body: { disposition: 'admitted', dispositionNotes: 'x', admissionId: 'made-up' } }));
    t.eq('admitted with a made-up admission number → 400', r.statusCode, 400);
    r = await emergency(E('POST', `/emergency/visits/${v1.visitId}/observe`, { claims: NURSE_A, body: {} }));
    t.eq('move to observation', json(r).status, 'observation');
    r = await emergency(E('POST', `/emergency/visits/${v1.visitId}/dispose`, { claims: DOCTOR_A, body: { disposition: 'admitted', dispositionNotes: 'NSTEMI, to CCU', admissionId: liveAdm.admissionId } }));
    t.ok('doctor closes the visit as admitted, linked to the stay', json(r).status === 'admitted' && json(r).admissionId === liveAdm.admissionId && !!json(r).closedAt);
    r = await emergency(E('PATCH', `/emergency/visits/${v1.visitId}`, { claims: DOCTOR_A, body: { notes: 'late' } }));
    t.eq('closed visit is locked → 409', r.statusCode, 409);
    r = await emergency(E('POST', `/emergency/visits/${v1.visitId}/assign`, { claims: DOCTOR_A, body: {} }));
    t.eq('a closed visit cannot be re-opened by "assign" → 409', r.statusCode, 409);
    r = await emergency(E('POST', `/emergency/visits/${v2.visitId}/triage`, { claims: NURSE_A, body: { triageLevel: 3 } }));
    t.ok('re-triage of a waiting patient is allowed (4 → 3)', r.statusCode === 200 && json(r).triageLevel === 3);
    r = await emergency(E('POST', `/emergency/visits/${v3.visitId}/left`, { claims: RECEP_A, body: {} }));
    t.eq('patient walked out → left-without-being-seen', json(r).status, 'left-without-being-seen');
    r = await emergency(E('GET', `/emergency/visits/${v2.visitId}`, { claims: ADMIN_B }));
    t.eq('tenant B reading a visit → 404', r.statusCode, 404);
    r = await emergency(E('POST', `/emergency/visits/${v2.visitId}/triage`, { claims: ADMIN_B, body: { triageLevel: 1 } }));
    t.eq('tenant B triaging tenant A\'s visit → 404', r.statusCode, 404);
    r = await emergency(E('GET', '/emergency/summary', { claims: NURSE_A }));
    t.ok('emergency summary: 1 triaged left, longest wait ≥ 49 min', json(r).triaged === 1 && json(r).waiting === 0 && json(r).longestWaitMinutes >= 49);

    // ═════════════════════════ SURGERY ═════════════════════════
    r = await surgery(E('POST', '/surgery/theatres', { claims: DOCTOR_A, body: { name: 'OR 1' } }));
    t.eq('doctor cannot create a theatre → 403', r.statusCode, 403);
    const or1 = json(await surgery(E('POST', '/surgery/theatres', { claims: ADMIN_A, body: { name: 'OR 1' } })));
    const or2 = json(await surgery(E('POST', '/surgery/theatres', { claims: ADMIN_A, body: { name: 'OR 2' } })));
    const caseBody = (extra) => Object.assign({ patientId: 'PATIENT#p1', patientName: 'Ahmad Inpatient', procedureName: 'Appendicectomy', status: 'completed', consentSigned: true, theatreId: or1.theatreId }, extra || {});
    r = await surgery(E('POST', '/surgery/cases', { claims: NURSE_A, body: caseBody() }));
    t.eq('nurse cannot request an operation → 403', r.statusCode, 403);
    r = await surgery(E('POST', '/surgery/cases', { claims: DOCTOR_A, body: caseBody({ patientId: 'PATIENT#pb' }) }));
    t.eq('operation for another hospital\'s patient → 400', r.statusCode, 400);
    r = await surgery(E('POST', '/surgery/cases', { claims: DOCTOR_A, body: caseBody() }));
    const c1 = json(r);
    t.ok('doctor requests an operation; status, consent and slot cannot be set by the body', r.statusCode === 201 && c1.status === 'requested' && c1.consentSigned === false && c1.theatreId === undefined && c1.surgeonId === 'd-111');
    t.ok('procedure name is ciphertext at rest', mock.get(`SURGCASE#${c1.caseId}`).procedureName !== 'Appendicectomy');
    const slot = (theatre, d, a, b) => ({ theatreId: theatre.theatreId, scheduledDate: d, startTime: a, endTime: b });
    r = await surgery(E('POST', `/surgery/cases/${c1.caseId}/schedule`, { claims: NURSE_A, body: slot(or1, day(-1), '09:00', '10:00') }));
    t.eq('schedule in the past → 400', r.statusCode, 400);
    r = await surgery(E('POST', `/surgery/cases/${c1.caseId}/schedule`, { claims: NURSE_A, body: slot(or1, day(1), '11:00', '10:00') }));
    t.eq('end before start → 400', r.statusCode, 400);
    r = await surgery(E('POST', `/surgery/cases/${c1.caseId}/schedule`, { claims: NURSE_A, body: slot({ theatreId: 'nope' }, day(1), '09:00', '10:00') }));
    t.eq('unknown theatre → 400', r.statusCode, 400);
    r = await surgery(E('POST', `/surgery/cases/${c1.caseId}/schedule`, { claims: NURSE_A, body: slot(or1, day(1), '09:00', '11:00') }));
    t.ok('scheduled tomorrow 09:00–11:00 in OR 1', json(r).status === 'scheduled' && json(r).theatreName === 'OR 1');
    const c2 = json(await surgery(E('POST', '/surgery/cases', { claims: ADMIN_A, body: caseBody({ patientId: 'PATIENT#p2', patientName: 'Second Patient', surgeonId: 'DOCTOR#d-222', surgeonName: 'Dr Two' }) })));
    r = await surgery(E('POST', `/surgery/cases/${c2.caseId}/schedule`, { claims: NURSE_A, body: slot(or1, day(1), '10:00', '12:00') }));
    t.eq('overlapping operation in the same theatre → 409', r.statusCode, 409);
    r = await surgery(E('POST', `/surgery/cases/${c2.caseId}/schedule`, { claims: NURSE_A, body: slot(or1, day(1), '11:00', '12:00') }));
    t.eq('back-to-back slot (starts when the other ends) is allowed', json(r).status, 'scheduled');
    r = await surgery(E('POST', `/surgery/cases/${c2.caseId}/schedule`, { claims: NURSE_A, body: slot(or2, day(1), '10:00', '12:00') }));
    t.ok('a scheduled case can be moved to another theatre and time', r.statusCode === 200 && json(r).theatreName === 'OR 2' && json(r).startTime === '10:00');
    const c3 = json(await surgery(E('POST', '/surgery/cases', { claims: DOCTOR_A, body: caseBody({ patientId: 'PATIENT#p2', patientName: 'Second Patient', procedureName: 'Hernia repair' }) })));
    r = await surgery(E('POST', `/surgery/cases/${c3.caseId}/schedule`, { claims: NURSE_A, body: slot(or2, day(1), '09:00', '10:00') }));
    t.ok('same surgeon in two theatres at once → 409', r.statusCode === 409 && /surgeon/i.test(json(r).message));
    // Approved leave blocks the surgeon
    await outpatient(E('POST', '/outpatient/doctor-leave', { claims: ADMIN_A, body: { doctorId: 'DOCTOR#d-111', fromDate: day(5), toDate: day(7), status: 'approved' } }));
    r = await surgery(E('POST', `/surgery/cases/${c3.caseId}/schedule`, { claims: NURSE_A, body: slot(or2, day(6), '09:00', '10:00') }));
    t.eq('surgeon on approved leave that day → 409', r.statusCode, 409);
    r = await surgery(E('POST', `/surgery/cases/${c3.caseId}/schedule`, { claims: NURSE_A, body: slot(or2, day(0), '00:00', '23:59') }));
    t.eq('case 3 scheduled today in OR 2', json(r).status, 'scheduled');
    r = await surgery(E('PATCH', `/surgery/cases/${c2.caseId}`, { claims: ADMIN_A, body: { surgeonId: 'DOCTOR#d-111', surgeonName: 'Dr One' } }));
    t.eq('changing the surgeon into a double booking → 409', r.statusCode, 409);
    r = await surgery(E('DELETE', `/surgery/theatres/${or1.theatreId}`, { claims: ADMIN_A }));
    t.eq('theatre with scheduled operations cannot be deleted → 409', r.statusCode, 409);

    // Checklist and operation note
    const signIn = { identityConfirmed: true, siteMarked: true, allergiesChecked: true };
    r = await surgery(E('POST', `/surgery/cases/${c3.caseId}/start`, { claims: NURSE_A, body: signIn }));
    t.eq('start without consent → 409', r.statusCode, 409);
    r = await surgery(E('POST', `/surgery/cases/${c3.caseId}/complete`, { claims: DOCTOR_A, body: { operativeNotes: 'x', countsCorrect: true } }));
    t.eq('complete a case that never started → 409', r.statusCode, 409);
    r = await surgery(E('POST', `/surgery/cases/${c3.caseId}/consent`, { claims: NURSE_A, body: {} }));
    t.ok('consent recorded with who and when', json(r).consentSigned === true && json(r).consentRecordedBy === 'nurse1@a.test');
    r = await surgery(E('POST', `/surgery/cases/${c3.caseId}/start`, { claims: NURSE_A, body: { identityConfirmed: true, siteMarked: true } }));
    t.eq('start with an incomplete safety checklist → 400', r.statusCode, 400);
    await surgery(E('POST', `/surgery/cases/${c1.caseId}/consent`, { claims: NURSE_A, body: {} }));
    r = await surgery(E('POST', `/surgery/cases/${c1.caseId}/start`, { claims: NURSE_A, body: signIn }));
    t.eq('starting a case scheduled for tomorrow → 409', r.statusCode, 409);
    r = await surgery(E('POST', `/surgery/cases/${c3.caseId}/start`, { claims: NURSE_A, body: signIn }));
    t.ok('start → in progress, sign-in recorded', json(r).status === 'in-progress' && !!json(r).checklistSignInAt && !!json(r).actualStart);
    r = await surgery(E('POST', `/surgery/cases/${c3.caseId}/cancel`, { claims: DOCTOR_A, body: { reason: 'x' } }));
    t.eq('a case in progress cannot be cancelled → 409', r.statusCode, 409);
    r = await surgery(E('POST', `/surgery/cases/${c3.caseId}/complete`, { claims: NURSE_A, body: { operativeNotes: 'x', countsCorrect: true } }));
    t.eq('nurse cannot write the operation note → 403', r.statusCode, 403);
    r = await surgery(E('POST', `/surgery/cases/${c3.caseId}/complete`, { claims: DOCTOR_A, body: { countsCorrect: true } }));
    t.eq('complete without an operation note → 400', r.statusCode, 400);
    r = await surgery(E('POST', `/surgery/cases/${c3.caseId}/complete`, { claims: DOCTOR_A, body: { operativeNotes: 'Mesh repair, uneventful' } }));
    t.eq('complete without confirming the counts → 400', r.statusCode, 400);
    r = await surgery(E('POST', `/surgery/cases/${c3.caseId}/complete`, { claims: DOCTOR_A, body: { operativeNotes: 'Mesh repair, uneventful', countsCorrect: true, bloodLossMl: '50' } }));
    t.ok('surgeon completes; sign-out recorded; blood loss stored as a number', json(r).status === 'completed' && !!json(r).checklistSignOutAt && json(r).bloodLossMl === 50);
    t.ok('operation note is ciphertext at rest', mock.get(`SURGCASE#${c3.caseId}`).operativeNotes !== 'Mesh repair, uneventful');
    r = await surgery(E('PATCH', `/surgery/cases/${c3.caseId}`, { claims: DOCTOR_A, body: { preOpNotes: 'late' } }));
    t.eq('completed case is locked → 409', r.statusCode, 409);
    r = await surgery(E('POST', `/surgery/cases/${c3.caseId}/complete`, { claims: DOCTOR_A, body: { operativeNotes: 'REWRITTEN', countsCorrect: true } }));
    t.eq('the operation note cannot be rewritten by completing again → 409', r.statusCode, 409);
    r = await surgery(E('POST', `/surgery/cases/${c3.caseId}/consent`, { claims: NURSE_A, body: {} }));
    t.eq('no action works on a completed case → 409', r.statusCode, 409);

    // Postpone gives the slot back
    r = await surgery(E('POST', `/surgery/cases/${c1.caseId}/postpone`, { claims: NURSE_A, body: {} }));
    t.eq('postpone without a reason → 400', r.statusCode, 400);
    r = await surgery(E('POST', `/surgery/cases/${c1.caseId}/postpone`, { claims: NURSE_A, body: { reason: 'Patient has a fever' } }));
    t.ok('postponed; the slot is cleared', json(r).status === 'postponed' && !json(r).theatreId && !json(r).scheduledDate);
    const c4 = json(await surgery(E('POST', '/surgery/cases', { claims: ADMIN_A, body: caseBody({ patientId: 'PATIENT#p2', patientName: 'Second Patient', surgeonId: 'd-333', surgeonName: 'Dr Three' }) })));
    r = await surgery(E('POST', `/surgery/cases/${c4.caseId}/schedule`, { claims: NURSE_A, body: slot(or1, day(1), '09:00', '10:30') }));
    t.eq('the freed slot can be booked by another case', json(r).status, 'scheduled');
    r = await surgery(E('POST', `/surgery/cases/${c1.caseId}/cancel`, { claims: DOCTOR_A, body: {} }));
    t.eq('cancel without a reason → 400', r.statusCode, 400);
    r = await surgery(E('POST', `/surgery/cases/${c1.caseId}/cancel`, { claims: DOCTOR_A, body: { reason: 'Treated without surgery' } }));
    t.eq('cancel → cancelled', json(r).status, 'cancelled');
    for (const [m, p, b] of [['GET', `/surgery/cases/${c2.caseId}`], ['PATCH', `/surgery/cases/${c2.caseId}`, { preOpNotes: 'x' }], ['POST', `/surgery/cases/${c2.caseId}/consent`, {}], ['DELETE', `/surgery/theatres/${or2.theatreId}`]]) {
        r = await surgery(E(m, p, { claims: ADMIN_B, body: b }));
        t.eq(`tenant B ${m} ${p.split('/').slice(0, 3).join('/')}/… → 404`, r.statusCode, 404);
    }
    r = await surgery(E('POST', `/surgery/cases/${c4.caseId}/schedule`, { claims: ADMIN_B, body: slot(or1, day(2), '09:00', '10:00') }));
    t.eq('tenant B scheduling tenant A\'s case → 404', r.statusCode, 404);
    r = await surgery(E('GET', '/surgery/summary', { claims: NURSE_A }));
    t.ok('surgery summary', json(r).today === 1 && json(r).upcoming === 2 && json(r).noConsent === 2 && json(r).inProgress === 0);

    // ── Kit rule added in batch 2: delete is for administrators unless an entity says otherwise ──
    r = await outpatient(E('POST', '/outpatient/follow-ups', { claims: DOCTOR_A, body: { patientId: 'p1', patientName: 'X', dueDate: day(3), reason: 'r' } }));
    const tmp = json(r);
    r = await outpatient(E('DELETE', `/outpatient/follow-ups/${tmp.followUpId}`, { claims: DOCTOR_A }));
    t.eq('doctor cannot delete a follow-up → 403', r.statusCode, 403);
    r = await outpatient(E('DELETE', `/outpatient/follow-ups/${tmp.followUpId}`, { claims: ADMIN_A }));
    t.eq('administrator can → 200', r.statusCode, 200);
};
