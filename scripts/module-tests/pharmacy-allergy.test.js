'use strict';
/**
 * Pharmacy allergy safety (2026-11-30, found on the Tiryaq tour).
 * Allergies are encrypted patient data; the pharmacy read them without
 * decrypting, so the allergy warning could never fire. Also: the check now
 * fails CLOSED (nothing dispensed if it cannot run).
 */
const path = require('path');
const mock = require('./mock-aws');
mock.install();
process.env.TABLE_NAME = 'Hospital';

const LAMBDA = path.resolve(__dirname, '..', '..', 'akwadona-cdk', 'lambda');
const pharmacy = require(path.join(LAMBDA, 'akwadona-pharmacy')).handler;
const crypto = require(path.join(LAMBDA, 'akwadona-pharmacy', 'crypto'));
const json = (r) => JSON.parse(r.body);

const PHARM = { email: 'ph@a.test', name: 'Huda', tenantId: 'T_a', 'cognito:groups': ['Pharmacists'] };

async function seedPatient(id, allergies) {
    const p = { PK: `PATIENT#${id}`, SK: 'PROFILE', EntityType: 'PATIENT', tenantId: 'T_a', name: 'Alex Bob', allergies };
    await crypto.encryptItem(p, crypto.PATIENT_PHI_FIELDS, 'T_a');
    mock.put(p);
}
function seedExam(examId, patientId, medication) {
    mock.put({ PK: `EXAM#${examId}`, SK: 'PROFILE', EntityType: 'EXAMINATION', tenantId: 'T_a', examId, patientId,
        patientName: 'Alex Bob', doctorName: 'Omar', status: 'completed', createdAt: new Date().toISOString(),
        prescriptions: [{ id: 'rx-1', medication, dose: '1 tablet', frequency: 'q6h', route: 'oral', status: 'ordered' }] });
}
function seedMed(medId, name) {
    mock.put({ PK: `MED#${medId}`, SK: 'PROFILE', EntityType: 'MEDICATION', tenantId: 'T_a', medId, name, genericName: name });
    mock.put({ PK: `MED#${medId}`, SK: 'INVENTORY', EntityType: 'INVENTORY', tenantId: 'T_a', medId, medName: name, stockQty: 100, unit: 'tablet' });
}
const dispense = (examId, medId, extra) => pharmacy(mock.event('POST', '/pharmacy/dispense', { claims: PHARM,
    body: Object.assign({ examId, prescriptionId: 'rx-1', medId, quantityDispensed: 10 }, extra || {}) }));

module.exports = async function (t) {
    mock.reset();
    mock.seedTenant('T_a', 'alpha');

    // Allergic patient, encrypted at rest — list form, and the older JSON-text form.
    await seedPatient('p-1', ['Penicillin']);
    await seedPatient('p-2', JSON.stringify(['penicillin', 'sulfa']));
    await seedPatient('p-3', 'NKDA');
    seedMed('m-pen', 'Penicillin V 250 mg');
    seedMed('m-para', 'Paracetamol 500 mg');
    seedExam('e-1', 'p-1', 'Penicillin V 250 mg tablet');
    seedExam('e-2', 'p-2', 'Penicillin V 250 mg tablet');
    seedExam('e-3', 'p-3', 'Paracetamol 500 mg tablet');

    const stored = mock.get('PATIENT#p-1', 'PROFILE');
    t.ok('fixture: allergies are encrypted at rest', !String(stored.allergies).toLowerCase().includes('penicillin'));

    let r = await dispense('e-1', 'm-pen');
    t.ok('ENCRYPTED allergy "Penicillin" → dispensing stops for confirmation',
        r.statusCode === 200 && json(r).requiresAllergyConfirmation === true && /penicillin/i.test(json(r).allergyWarnings.join(' ')));
    r = await dispense('e-2', 'm-pen');
    t.ok('older rows (allergies saved as JSON text) are protected too', json(r).requiresAllergyConfirmation === true);
    r = await dispense('e-1', 'm-pen', { allergyOverrideConfirmed: true });
    t.eq('override without the doctor-approved document → 400', r.statusCode, 400);

    // Queue shows the warning to the pharmacist before they even open it.
    r = await pharmacy(mock.event('GET', '/pharmacy/prescriptions', { claims: PHARM }));
    const q = (json(r).prescriptions || json(r).items || json(r) || []);
    const row = (Array.isArray(q) ? q : []).find((x) => x.examId === 'e-1');
    t.ok('prescription queue flags the allergy', !!row && (row.allergyWarnings || []).length > 0);

    // "NKDA" / "none" means no allergies — no false alarm.
    r = await dispense('e-3', 'm-para');
    t.ok('NKDA patient + paracetamol → no allergy prompt', !(r.statusCode === 200 && json(r).requiresAllergyConfirmation));

    // Fail closed: if the allergy lookup errors, nothing is dispensed.
    mock.put(Object.assign({}, mock.get('PATIENT#p-1', 'PROFILE'), { _kms_dek: 'not-a-real-key' }));
    seedExam('e-4', 'p-1', 'Penicillin V 250 mg tablet');
    r = await dispense('e-4', 'm-pen');
    t.ok('allergy check cannot run → 503 and nothing dispensed', r.statusCode === 503 && mock.all('DISPENSE').filter(d => d.examId === 'e-4').length === 0);
};
