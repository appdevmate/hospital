'use strict';
/**
 * Unit tests — batch 3 (laboratory, radiology, billing, insurance, inventory).
 * Runs with no AWS account:   node scripts/module-tests/run.js
 */
const path = require('path');
const mock = require('./mock-aws');
mock.install();
process.env.TABLE_NAME = 'Hospital';

const LAMBDA = path.resolve(__dirname, '..', '..', 'akwadona-cdk', 'lambda');
const laboratory = require(path.join(LAMBDA, 'akwadona-laboratory')).handler;
const radiology  = require(path.join(LAMBDA, 'akwadona-radiology')).handler;
const billing    = require(path.join(LAMBDA, 'akwadona-billing')).handler;
const insurance  = require(path.join(LAMBDA, 'akwadona-insurance')).handler;
const inventory  = require(path.join(LAMBDA, 'akwadona-inventory')).handler;
const notifications = require(path.join(LAMBDA, 'akwadona-notifications')).handler;
const outpatient = require(path.join(LAMBDA, 'akwadona-outpatient')).handler;
const E = mock.event;
const json = (r) => JSON.parse(r.body);

const who = (email, name, groups, extra) => Object.assign({ email, name, tenantId: 'T_a', 'cognito:groups': groups }, extra || {});
const ADMIN_A  = who('admin@a.test', 'Admin A', ['Admin']);
const ADMIN_A2 = who('admin2@a.test', 'Admin Two', ['Admin']);
const DOCTOR_A = who('doc1@a.test', 'Dr One', ['Doctors'], { doctorId: 'd-111' });
const NURSE_A  = who('nurse1@a.test', 'Nurse One', ['Nurses']);
const NURSE_A2 = who('nurse2@a.test', 'Nurse Two', ['Nurses']);
const LAB1     = who('lab1@a.test', 'Lab One', ['LabTechs']);
const LAB2     = who('lab2@a.test', 'Lab Two', ['LabTechs']);
const RAD1     = who('rad1@a.test', 'Rad One', ['Radiologists']);
const BILL_A   = who('bill@a.test', 'Bill Clerk', ['Billing']);
const RECEP_A  = who('desk@a.test', 'Front Desk', ['Reception']);
const STORE_A  = who('store@a.test', 'Store Keeper', ['Stores']);
const ADMIN_B  = { email: 'admin@b.test', name: 'Admin B', tenantId: 'T_b', 'cognito:groups': ['Admin'] };

const day = (offset) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
const YEAR = new Date().toISOString().slice(0, 4);

module.exports = async function (t) {
    mock.reset();
    mock.seedTenant('T_a', 'alpha');
    mock.seedTenant('T_b', 'beta');
    const patient = (id, tenantId) => mock.put({ PK: `PATIENT#${id}`, SK: 'PROFILE', EntityType: 'PATIENT', tenantId, status: 'stable' });
    patient('p1', 'T_a'); patient('p2', 'T_a'); patient('pb', 'T_b');
    let r;

    // ═════════════════════════ LABORATORY ═════════════════════════
    const hbBody = { name: 'Haemoglobin', code: 'HB', category: 'haematology', unit: 'g/dL', referenceLow: 12, referenceHigh: 16, criticalLow: 7, criticalHigh: 20, price: 30 };
    r = await laboratory(E('POST', '/laboratory/tests', { claims: NURSE_A, body: hbBody }));
    t.eq('nurse cannot add a test to the catalogue → 403', r.statusCode, 403);
    r = await laboratory(E('POST', '/laboratory/tests', { claims: LAB1, body: Object.assign({}, hbBody, { referenceLow: 16, referenceHigh: 12 }) }));
    t.eq('normal range upside down → 400', r.statusCode, 400);
    r = await laboratory(E('POST', '/laboratory/tests', { claims: LAB1, body: Object.assign({}, hbBody, { criticalLow: 13 }) }));
    t.eq('critical limit inside the normal range → 400', r.statusCode, 400);
    const hb = json(await laboratory(E('POST', '/laboratory/tests', { claims: LAB1, body: hbBody })));
    r = await laboratory(E('POST', '/laboratory/tests', { claims: LAB1, body: Object.assign({}, hbBody, { code: 'hb' }) }));
    t.eq('duplicate test code → 409', r.statusCode, 409);
    const culture = json(await laboratory(E('POST', '/laboratory/tests', { claims: LAB1, body: { name: 'Urine culture', code: 'UCULT', resultType: 'text', specimenType: 'urine' } })));
    const retired = json(await laboratory(E('POST', '/laboratory/tests', { claims: LAB1, body: { name: 'Old test', code: 'OLD', status: 'inactive' } })));

    const ord = (testId, extra) => Object.assign({ patientId: 'PATIENT#p1', patientName: 'Lab Patient', testId, status: 'verified', resultValue: 99, flag: 'normal' }, extra || {});
    r = await laboratory(E('POST', '/laboratory/orders', { claims: NURSE_A, body: ord(hb.testId) }));
    t.eq('nurse cannot order a test → 403', r.statusCode, 403);
    r = await laboratory(E('POST', '/laboratory/orders', { claims: DOCTOR_A, body: ord(hb.testId, { patientId: 'PATIENT#pb' }) }));
    t.eq('order for another hospital\'s patient → 400', r.statusCode, 400);
    r = await laboratory(E('POST', '/laboratory/orders', { claims: DOCTOR_A, body: ord(retired.testId) }));
    t.eq('order for a test that is switched off → 409', r.statusCode, 409);
    r = await laboratory(E('POST', '/laboratory/orders', { claims: DOCTOR_A, body: ord(hb.testId) }));
    const o1 = json(r);
    t.ok('doctor orders; status and result cannot be set by the body', r.statusCode === 201 && o1.status === 'ordered' && o1.resultValue === undefined && o1.flag === undefined);
    t.ok('normal range is copied from the catalogue onto the order', o1.referenceLow === 12 && o1.criticalLow === 7 && o1.unit === 'g/dL' && o1.testName === 'Haemoglobin');
    t.eq('interface status says the analyser link is a stub', o1.interfaceStatus, 'skipped');
    r = await laboratory(E('GET', '/laboratory/orders', { claims: RECEP_A }));
    t.eq('reception cannot read lab orders → 403', r.statusCode, 403);
    r = await laboratory(E('POST', `/laboratory/orders/${o1.orderId}/receive`, { claims: LAB1, body: {} }));
    t.eq('lab cannot receive a sample that was never taken → 409', r.statusCode, 409);
    r = await laboratory(E('POST', `/laboratory/orders/${o1.orderId}/collect`, { claims: NURSE_A, body: { specimenBarcode: '<script>' } }));
    t.eq('barcode with odd characters is refused → 409', r.statusCode, 409);
    r = await laboratory(E('POST', `/laboratory/orders/${o1.orderId}/collect`, { claims: NURSE_A, body: { specimenBarcode: 'S-0001' } }));
    t.ok('nurse takes the sample', json(r).status === 'collected' && json(r).collectedBy === 'nurse1@a.test');
    r = await laboratory(E('PATCH', `/laboratory/orders/${o1.orderId}`, { claims: DOCTOR_A, body: { clinicalNotes: 'changed' } }));
    t.eq('order cannot be edited once the sample is taken → 409', r.statusCode, 409);
    r = await laboratory(E('POST', `/laboratory/orders/${o1.orderId}/receive`, { claims: NURSE_A, body: {} }));
    t.eq('nurse cannot receive in the lab → 403', r.statusCode, 403);
    await laboratory(E('POST', `/laboratory/orders/${o1.orderId}/receive`, { claims: LAB1, body: {} }));
    r = await laboratory(E('POST', `/laboratory/orders/${o1.orderId}/reject`, { claims: LAB1, body: {} }));
    t.eq('reject a sample without a reason → 400', r.statusCode, 400);
    r = await laboratory(E('POST', `/laboratory/orders/${o1.orderId}/reject`, { claims: LAB1, body: { reason: 'Clotted' } }));
    t.eq('rejected sample → recollect', json(r).status, 'recollect');
    await laboratory(E('POST', `/laboratory/orders/${o1.orderId}/collect`, { claims: NURSE_A, body: {} }));
    await laboratory(E('POST', `/laboratory/orders/${o1.orderId}/receive`, { claims: LAB1, body: {} }));
    r = await laboratory(E('POST', `/laboratory/orders/${o1.orderId}/result`, { claims: DOCTOR_A, body: { resultValue: 14 } }));
    t.eq('doctor cannot enter a lab result → 403', r.statusCode, 403);
    r = await laboratory(E('POST', `/laboratory/orders/${o1.orderId}/result`, { claims: LAB1, body: { resultValue: 'low-ish' } }));
    t.eq('text where a number is expected → 400', r.statusCode, 400);
    r = await laboratory(E('POST', `/laboratory/orders/${o1.orderId}/result`, { claims: LAB1, body: { resultValue: 18 } }));
    t.ok('result 18 → high, not critical', json(r).flag === 'high' && json(r).critical === false);
    r = await laboratory(E('POST', `/laboratory/orders/${o1.orderId}/result`, { claims: LAB1, body: { resultValue: '6.5' } }));
    t.ok('result corrected before verification: 6.5 → critical-low', json(r).status === 'resulted' && json(r).resultValue === 6.5 && json(r).flag === 'critical-low' && json(r).critical === true);
    t.ok('result is ciphertext at rest', typeof mock.get(`LABORDER#${o1.orderId}`).resultValue === 'string' && !String(mock.get(`LABORDER#${o1.orderId}`).resultValue).includes('6.5'));
    r = await laboratory(E('POST', `/laboratory/orders/${o1.orderId}/verify`, { claims: LAB1, body: {} }));
    t.eq('the person who typed the result cannot verify it → 409', r.statusCode, 409);
    r = await laboratory(E('POST', `/laboratory/orders/${o1.orderId}/verify`, { claims: ADMIN_A, body: {} }));
    t.eq('an administrator who is not lab staff cannot verify → 403', r.statusCode, 403);
    r = await laboratory(E('POST', `/laboratory/orders/${o1.orderId}/acknowledge`, { claims: DOCTOR_A, body: {} }));
    t.eq('nothing to acknowledge before verification → 409', r.statusCode, 409);
    r = await laboratory(E('POST', `/laboratory/orders/${o1.orderId}/verify`, { claims: LAB2, body: {} }));
    t.ok('second lab person verifies', json(r).status === 'verified' && json(r).verifiedBy === 'lab2@a.test');
    r = await notifications(E('GET', '/notifications/inbox', { claims: DOCTOR_A }));
    const crit = json(r).find(n => n.title === 'Critical lab result');
    t.ok('ordering doctor gets "Critical lab result" in the inbox', !!crit && crit.severity === 'danger' && /Haemoglobin/.test(crit.message));
    t.ok('…and that message is ciphertext at rest', !JSON.stringify(mock.all('NOTIFICATION')).includes('Haemoglobin'));
    r = await laboratory(E('POST', `/laboratory/orders/${o1.orderId}/result`, { claims: LAB1, body: { resultValue: 14 } }));
    t.eq('a verified result cannot be changed → 409', r.statusCode, 409);
    r = await laboratory(E('POST', `/laboratory/orders/${o1.orderId}/acknowledge`, { claims: NURSE_A, body: {} }));
    t.eq('nurse cannot acknowledge for the doctor → 403', r.statusCode, 403);
    r = await laboratory(E('POST', `/laboratory/orders/${o1.orderId}/acknowledge`, { claims: DOCTOR_A, body: {} }));
    t.ok('doctor acknowledges the critical result', !!json(r).acknowledgedAt && json(r).status === 'verified');
    r = await laboratory(E('POST', `/laboratory/orders/${o1.orderId}/acknowledge`, { claims: DOCTOR_A, body: {} }));
    t.eq('acknowledging twice → 409', r.statusCode, 409);
    // Catalogue change must not re-judge an old result
    await laboratory(E('PATCH', `/laboratory/tests/${hb.testId}`, { claims: LAB1, body: { referenceLow: 5, criticalLow: 2 } }));
    r = await laboratory(E('GET', `/laboratory/orders/${o1.orderId}`, { claims: DOCTOR_A }));
    t.ok('changing the catalogue range later does not touch the old order', json(r).referenceLow === 12 && json(r).flag === 'critical-low');
    // Text result + send back + work-list order
    const o2 = json(await laboratory(E('POST', '/laboratory/orders', { claims: DOCTOR_A, body: ord(culture.testId, { priority: 'routine' }) })));
    const o3 = json(await laboratory(E('POST', '/laboratory/orders', { claims: DOCTOR_A, body: ord(hb.testId, { patientId: 'PATIENT#p2', priority: 'stat' }) })));
    r = await laboratory(E('GET', '/laboratory/orders', { claims: LAB1 }));
    t.eq('work list: STAT first, finished orders last', json(r).map(x => x.orderId).join(','), [o3.orderId, o2.orderId, o1.orderId].join(','));
    await laboratory(E('POST', `/laboratory/orders/${o2.orderId}/collect`, { claims: NURSE_A, body: {} }));
    await laboratory(E('POST', `/laboratory/orders/${o2.orderId}/receive`, { claims: LAB1, body: {} }));
    r = await laboratory(E('POST', `/laboratory/orders/${o2.orderId}/result`, { claims: LAB1, body: {} }));
    t.eq('text test without a text result → 400', r.statusCode, 400);
    r = await laboratory(E('POST', `/laboratory/orders/${o2.orderId}/result`, { claims: LAB1, body: { resultText: 'E. coli > 100,000 CFU/ml', abnormal: true } }));
    t.eq('text result marked abnormal', json(r).flag, 'abnormal');
    r = await laboratory(E('POST', `/laboratory/orders/${o2.orderId}/send-back`, { claims: LAB2, body: { reason: 'Sensitivities missing' } }));
    t.eq('checker sends it back to the bench', json(r).status, 'in-progress');
    r = await laboratory(E('POST', `/laboratory/orders/${o3.orderId}/cancel`, { claims: DOCTOR_A, body: {} }));
    t.eq('cancel without a reason → 400', r.statusCode, 400);
    r = await laboratory(E('POST', `/laboratory/orders/${o2.orderId}/cancel`, { claims: DOCTOR_A, body: { reason: 'x' } }));
    t.eq('an order already in the lab cannot be cancelled → 409', r.statusCode, 409);
    for (const [m, p, b] of [['GET', `/laboratory/orders/${o3.orderId}`], ['POST', `/laboratory/orders/${o3.orderId}/collect`, {}], ['PATCH', `/laboratory/tests/${hb.testId}`, { price: 1 }]]) {
        r = await laboratory(E(m, p, { claims: ADMIN_B, body: b }));
        t.eq(`tenant B ${m} ${p.split('/').slice(0, 3).join('/')}/… → 404`, r.statusCode, 404);
    }
    r = await laboratory(E('GET', '/laboratory/summary', { claims: LAB1 }));
    t.ok('lab summary', json(r).toCollect === 1 && json(r).inLab === 1 && json(r).statPending === 1 && json(r).criticalUnseen === 0);

    // ═════════════════════════ RADIOLOGY ═════════════════════════
    r = await radiology(E('POST', '/radiology/procedures', { claims: DOCTOR_A, body: { name: 'CT head', code: 'CTH', modality: 'ct' } }));
    t.eq('doctor cannot add an imaging procedure → 403', r.statusCode, 403);
    const ct = json(await radiology(E('POST', '/radiology/procedures', { claims: RAD1, body: { name: 'CT head with contrast', code: 'CTHC', modality: 'ct', usesContrast: true, price: 900 } })));
    const us = json(await radiology(E('POST', '/radiology/procedures', { claims: RAD1, body: { name: 'Ultrasound abdomen', code: 'USA', modality: 'ultrasound' } })));
    const img = (proc, extra) => Object.assign({ patientId: 'PATIENT#p1', patientName: 'Imaging Patient', procedureId: proc.procedureId, clinicalIndication: 'Sudden severe headache', status: 'final', findings: 'FAKE' }, extra || {});
    r = await radiology(E('POST', '/radiology/orders', { claims: DOCTOR_A, body: img(ct) }));
    t.eq('CT without the pregnancy question answered → 400', r.statusCode, 400);
    r = await radiology(E('POST', '/radiology/orders', { claims: DOCTOR_A, body: img(ct, { pregnancyStatus: 'pregnant', contrastAllergyChecked: true }) }));
    t.eq('CT on a pregnant patient without a written reason → 400', r.statusCode, 400);
    r = await radiology(E('POST', '/radiology/orders', { claims: DOCTOR_A, body: img(ct, { pregnancyStatus: 'not-pregnant' }) }));
    t.eq('contrast study without the allergy check → 400', r.statusCode, 400);
    r = await radiology(E('POST', '/radiology/orders', { claims: DOCTOR_A, body: img(ct, { pregnancyStatus: 'not-pregnant', contrastAllergyChecked: true, patientId: 'PATIENT#pb' }) }));
    t.eq('imaging for another hospital\'s patient → 400', r.statusCode, 400);
    r = await radiology(E('POST', '/radiology/orders', { claims: DOCTOR_A, body: img(ct, { pregnancyStatus: 'not-pregnant', contrastAllergyChecked: true, priority: 'urgent' }) }));
    const x1 = json(r);
    t.ok('doctor orders a CT; status and report cannot be set by the body', r.statusCode === 201 && x1.status === 'ordered' && x1.findings === undefined && x1.modality === 'ct');
    t.ok('accession number issued, PACS link reported as a stub', /^RAD-\d{8}-00001$/.test(x1.accessionNumber) && x1.pacsStatus === 'skipped');
    r = await radiology(E('POST', '/radiology/orders', { claims: DOCTOR_A, body: img(us, { patientId: 'PATIENT#p2' }) }));
    const x2 = json(r);
    t.ok('ultrasound needs no pregnancy answer; next accession number', r.statusCode === 201 && /-00002$/.test(x2.accessionNumber));
    r = await radiology(E('GET', '/radiology/orders', { claims: RECEP_A }));
    t.ok('front desk sees the booking list but not the clinical reason', json(r).length === 2 && json(r).every(o => o.clinicalIndication === undefined && o.pregnancyStatus === undefined && !!o.patientName));
    r = await radiology(E('GET', `/radiology/orders/${x1.orderId}`, { claims: DOCTOR_A }));
    t.eq('doctor sees the clinical reason', json(r).clinicalIndication, 'Sudden severe headache');
    r = await radiology(E('POST', `/radiology/orders/${x1.orderId}/schedule`, { claims: NURSE_A, body: { scheduledDate: day(1), startTime: '09:00' } }));
    t.eq('nurse cannot book the scanner → 403', r.statusCode, 403);
    r = await radiology(E('POST', `/radiology/orders/${x1.orderId}/schedule`, { claims: RECEP_A, body: { scheduledDate: day(-1), startTime: '09:00' } }));
    t.eq('booking in the past → 400', r.statusCode, 400);
    r = await radiology(E('POST', `/radiology/orders/${x1.orderId}/schedule`, { claims: RECEP_A, body: { scheduledDate: day(0), startTime: '09:00', room: 'CT 1' } }));
    t.eq('front desk books the slot', json(r).status, 'scheduled');
    r = await radiology(E('POST', `/radiology/orders/${x1.orderId}/start`, { claims: RAD1, body: {} }));
    t.eq('start without confirming identity → 400', r.statusCode, 400);
    r = await radiology(E('POST', `/radiology/orders/${x1.orderId}/start`, { claims: RAD1, body: { identityConfirmed: true } }));
    t.eq('CT start without re-asking about pregnancy → 400', r.statusCode, 400);
    r = await radiology(E('POST', `/radiology/orders/${x1.orderId}/start`, { claims: RAD1, body: { identityConfirmed: true, pregnancyConfirmed: true } }));
    t.eq('contrast start without the contrast check → 400', r.statusCode, 400);
    r = await radiology(E('POST', `/radiology/orders/${x1.orderId}/report`, { claims: RAD1, body: { findings: 'x', impression: 'y' } }));
    t.eq('report before the pictures are taken → 409', r.statusCode, 409);
    r = await radiology(E('POST', `/radiology/orders/${x1.orderId}/start`, { claims: RAD1, body: { identityConfirmed: true, pregnancyConfirmed: true, contrastChecked: true } }));
    t.eq('start → in progress', json(r).status, 'in-progress');
    r = await radiology(E('PATCH', `/radiology/orders/${x1.orderId}`, { claims: DOCTOR_A, body: { clinicalIndication: 'changed' } }));
    t.eq('order cannot be edited once the study has started → 409', r.statusCode, 409);
    r = await radiology(E('POST', `/radiology/orders/${x1.orderId}/cancel`, { claims: DOCTOR_A, body: { reason: 'x' } }));
    t.eq('a started study cannot be cancelled → 409', r.statusCode, 409);
    await radiology(E('POST', `/radiology/orders/${x1.orderId}/perform`, { claims: RAD1, body: {} }));
    r = await radiology(E('POST', `/radiology/orders/${x1.orderId}/report`, { claims: DOCTOR_A, body: { findings: 'x', impression: 'y' } }));
    t.eq('ordering doctor cannot write the radiology report → 403', r.statusCode, 403);
    r = await radiology(E('POST', `/radiology/orders/${x1.orderId}/report`, { claims: RAD1, body: { findings: 'Hyperdense area' } }));
    t.eq('report without an impression → 400', r.statusCode, 400);
    await radiology(E('POST', `/radiology/orders/${x1.orderId}/report`, { claims: RAD1, body: { findings: 'Hyperdense area', impression: 'Draft' } }));
    r = await radiology(E('POST', `/radiology/orders/${x1.orderId}/report`, { claims: RAD1, body: { findings: 'Hyperdense area in the right basal ganglia', impression: 'Acute haemorrhage', critical: true } }));
    t.ok('report can be saved again before signing', json(r).status === 'reported' && json(r).impression === 'Acute haemorrhage' && json(r).critical === true);
    t.ok('report text is ciphertext at rest', mock.get(`RADORDER#${x1.orderId}`).impression !== 'Acute haemorrhage');
    r = await radiology(E('POST', `/radiology/orders/${x1.orderId}/sign`, { claims: ADMIN_A, body: {} }));
    t.eq('an administrator cannot sign a radiology report → 403', r.statusCode, 403);
    r = await radiology(E('POST', `/radiology/orders/${x1.orderId}/addendum`, { claims: RAD1, body: { text: 'x' } }));
    t.eq('no addendum on an unsigned report → 409', r.statusCode, 409);
    r = await radiology(E('POST', `/radiology/orders/${x1.orderId}/sign`, { claims: RAD1, body: {} }));
    t.ok('radiologist signs → final', json(r).status === 'final' && json(r).signedBy === 'rad1@a.test');
    r = await notifications(E('GET', '/notifications/inbox', { claims: DOCTOR_A }));
    t.ok('ordering doctor gets "Critical imaging finding"', json(r).some(n => n.title === 'Critical imaging finding'));
    r = await radiology(E('POST', `/radiology/orders/${x1.orderId}/report`, { claims: RAD1, body: { findings: 'REWRITTEN', impression: 'REWRITTEN' } }));
    t.eq('a signed report cannot be rewritten → 409', r.statusCode, 409);
    r = await radiology(E('POST', `/radiology/orders/${x1.orderId}/addendum`, { claims: RAD1, body: {} }));
    t.eq('empty addendum → 400', r.statusCode, 400);
    r = await radiology(E('POST', `/radiology/orders/${x1.orderId}/addendum`, { claims: RAD1, body: { text: 'Compared with the scan of last year: new.' } }));
    t.ok('addendum is added underneath; the signed text is untouched', json(r).addenda.length === 1 && json(r).impression === 'Acute haemorrhage' && json(r).addenda[0].by === 'rad1@a.test');
    r = await radiology(E('POST', `/radiology/orders/${x1.orderId}/acknowledge`, { claims: DOCTOR_A, body: {} }));
    t.ok('doctor acknowledges the critical report', !!json(r).acknowledgedAt);
    r = await radiology(E('POST', `/radiology/orders/${x2.orderId}/cancel`, { claims: DOCTOR_A, body: { reason: 'Symptoms resolved' } }));
    t.eq('an order not yet started can be cancelled', json(r).status, 'cancelled');
    for (const [m, p, b] of [['GET', `/radiology/orders/${x1.orderId}`], ['POST', `/radiology/orders/${x1.orderId}/cancel`, { reason: 'x' }], ['DELETE', `/radiology/procedures/${ct.procedureId}`]]) {
        r = await radiology(E(m, p, { claims: ADMIN_B, body: b }));
        t.eq(`tenant B ${m} ${p.split('/').slice(0, 3).join('/')}/… → 404`, r.statusCode, 404);
    }
    r = await radiology(E('GET', '/radiology/summary', { claims: RAD1 }));
    t.ok('radiology summary', json(r).toSchedule === 0 && json(r).toReport === 0 && json(r).toSign === 0 && json(r).criticalUnseen === 0);

    // ═════════════════════════ BILLING ═════════════════════════
    r = await billing(E('POST', '/billing/price-list', { claims: RECEP_A, body: { code: 'CONS', name: 'Consultation', unitPrice: 200 } }));
    t.eq('front desk cannot change the price list → 403', r.statusCode, 403);
    const pCons = json(await billing(E('POST', '/billing/price-list', { claims: BILL_A, body: { code: 'CONS', name: 'Consultation', unitPrice: 200, category: 'consultation' } })));
    const pLab = json(await billing(E('POST', '/billing/price-list', { claims: BILL_A, body: { code: 'LABHB', name: 'Haemoglobin test', unitPrice: 50, category: 'laboratory' } })));
    const pBig = json(await billing(E('POST', '/billing/price-list', { claims: BILL_A, body: { code: 'SURG', name: 'Operation', unitPrice: 5000, category: 'surgery' } })));
    const pOff = json(await billing(E('POST', '/billing/price-list', { claims: BILL_A, body: { code: 'OLD', name: 'Old price', unitPrice: 1, status: 'inactive' } })));
    r = await billing(E('POST', '/billing/price-list', { claims: BILL_A, body: { code: 'cons', name: 'x', unitPrice: 1 } }));
    t.eq('duplicate price code → 409', r.statusCode, 409);
    r = await billing(E('POST', '/billing/price-list', { claims: BILL_A, body: { code: 'NEG', name: 'x', unitPrice: -5 } }));
    t.eq('negative price → 400', r.statusCode, 400);

    const inv = (lines, extra) => Object.assign({ patientId: 'PATIENT#p1', patientName: 'Paying Patient', lines, status: 'paid', total: 1, paidAmount: 999, invoiceNumber: 'FAKE' }, extra || {});
    r = await billing(E('POST', '/billing/invoices', { claims: RECEP_A, body: inv([{ priceItemId: pCons.priceItemId }]) }));
    t.eq('front desk cannot write an invoice → 403', r.statusCode, 403);
    r = await billing(E('POST', '/billing/invoices', { claims: BILL_A, body: inv([{ priceItemId: pCons.priceItemId }], { patientId: 'PATIENT#pb' }) }));
    t.eq('invoice for another hospital\'s patient → 400', r.statusCode, 400);
    r = await billing(E('POST', '/billing/invoices', { claims: BILL_A, body: inv([]) }));
    t.eq('invoice without lines → 400', r.statusCode, 400);
    r = await billing(E('POST', '/billing/invoices', { claims: BILL_A, body: inv([{ priceItemId: 'nope' }]) }));
    t.eq('unknown price-list item → 400', r.statusCode, 400);
    r = await billing(E('POST', '/billing/invoices', { claims: BILL_A, body: inv([{ priceItemId: pOff.priceItemId }]) }));
    t.eq('price that is switched off → 409', r.statusCode, 409);
    r = await billing(E('POST', '/billing/invoices', { claims: BILL_A, body: inv([{ priceItemId: pCons.priceItemId, quantity: 0 }]) }));
    t.eq('quantity zero → 400', r.statusCode, 400);
    r = await billing(E('POST', '/billing/invoices', { claims: BILL_A, body: inv([{ priceItemId: pCons.priceItemId }], { discountAmount: 500, discountReason: 'x' }) }));
    t.eq('discount larger than the bill → 400', r.statusCode, 400);
    r = await billing(E('POST', '/billing/invoices', { claims: BILL_A, body: inv([{ priceItemId: pCons.priceItemId }], { discountAmount: 10 }) }));
    t.eq('discount without a reason → 400', r.statusCode, 400);
    r = await billing(E('POST', '/billing/invoices', { claims: BILL_A, body: inv([
        { priceItemId: pCons.priceItemId, unitPrice: 1 },                 // tries to pay 1 instead of 200
        { priceItemId: pLab.priceItemId, quantity: 2 },
        { description: 'Dressing', unitPrice: 25 }
    ], { discountAmount: 25, discountReason: 'Staff family' }) }));
    const i1 = json(r);
    t.ok('invoice drafted; price comes from the list, not from the request', r.statusCode === 201 && i1.lines[0].unitPrice === 200 && i1.subtotal === 325 && i1.total === 300 && i1.balance === 300);
    t.ok('status, number and paid amount cannot be set by the body', i1.status === 'draft' && i1.invoiceNumber === undefined && i1.paidAmount === 0);
    t.ok('invoice lines are ciphertext at rest', typeof mock.get(`BILL#${i1.invoiceId}`).lines === 'string' && !mock.get(`BILL#${i1.invoiceId}`).lines.includes('Dressing'));
    r = await billing(E('POST', `/billing/invoices/${i1.invoiceId}/pay`, { claims: BILL_A, body: { amount: 10 } }));
    t.eq('a draft cannot take a payment → 409', r.statusCode, 409);
    r = await billing(E('PATCH', `/billing/invoices/${i1.invoiceId}`, { claims: BILL_A, body: { lines: [{ priceItemId: pCons.priceItemId }, { priceItemId: pLab.priceItemId, quantity: 2 }], discountAmount: 0 } }));
    t.ok('editing a draft re-prices it', json(r).total === 300 && json(r).lines.length === 2);
    r = await billing(E('POST', `/billing/invoices/${i1.invoiceId}/issue`, { claims: RECEP_A, body: {} }));
    t.eq('front desk cannot issue → 403', r.statusCode, 403);
    r = await billing(E('POST', `/billing/invoices/${i1.invoiceId}/issue`, { claims: BILL_A, body: {} }));
    t.ok('issued with a number and a due date', json(r).status === 'issued' && json(r).invoiceNumber === `INV-${YEAR}-000001` && json(r).dueDate === day(30));
    r = await billing(E('POST', `/billing/invoices/${i1.invoiceId}/issue`, { claims: BILL_A, body: {} }));
    t.eq('issuing twice → 409', r.statusCode, 409);
    r = await billing(E('PATCH', `/billing/invoices/${i1.invoiceId}`, { claims: BILL_A, body: { notes: 'edit' } }));
    t.eq('an issued invoice cannot be edited → 409', r.statusCode, 409);
    r = await billing(E('POST', `/billing/invoices/${i1.invoiceId}/pay`, { claims: RECEP_A, body: { amount: 0 } }));
    t.eq('payment of zero → 400', r.statusCode, 400);
    r = await billing(E('POST', `/billing/invoices/${i1.invoiceId}/pay`, { claims: RECEP_A, body: { amount: 300.01 } }));
    t.eq('paying more than is owed → 400', r.statusCode, 400);
    r = await billing(E('POST', `/billing/invoices/${i1.invoiceId}/pay`, { claims: RECEP_A, body: { amount: 100, method: 'card', reference: '4111 1111 1111 1111' } }));
    t.eq('a card number typed as the reference is refused → 400', r.statusCode, 400);
    r = await billing(E('POST', `/billing/invoices/${i1.invoiceId}/pay`, { claims: RECEP_A, body: { amount: 100, method: 'bitcoin' } }));
    t.eq('unknown payment method → 400', r.statusCode, 400);
    r = await billing(E('POST', `/billing/invoices/${i1.invoiceId}/pay`, { claims: RECEP_A, body: { amount: 100, method: 'card', reference: 'AUTH-778899' } }));
    t.ok('front desk takes 100 → partially paid, receipt number issued', json(r).status === 'partially-paid' && json(r).balance === 200 && json(r).payments[0].receiptNumber === `RCT-${YEAR}-000001`);
    r = await billing(E('POST', `/billing/invoices/${i1.invoiceId}/void`, { claims: BILL_A, body: { reason: 'x' } }));
    t.eq('an invoice holding money cannot be voided → 409', r.statusCode, 409);
    r = await billing(E('POST', `/billing/invoices/${i1.invoiceId}/pay`, { claims: BILL_A, body: { amount: 200 } }));
    t.ok('pay the rest → paid, balance 0', json(r).status === 'paid' && json(r).balance === 0 && json(r).paidAmount === 300);
    r = await billing(E('POST', `/billing/invoices/${i1.invoiceId}/pay`, { claims: BILL_A, body: { amount: 1 } }));
    t.eq('a paid invoice takes no more money → 409', r.statusCode, 409);
    r = await billing(E('POST', `/billing/invoices/${i1.invoiceId}/refund`, { claims: RECEP_A, body: { amount: 10, reason: 'x' } }));
    t.eq('front desk cannot refund → 403', r.statusCode, 403);
    r = await billing(E('POST', `/billing/invoices/${i1.invoiceId}/refund`, { claims: BILL_A, body: { amount: 400, reason: 'x' } }));
    t.eq('refund larger than what was paid → 400', r.statusCode, 400);
    r = await billing(E('POST', `/billing/invoices/${i1.invoiceId}/refund`, { claims: BILL_A, body: { amount: 50 } }));
    t.eq('refund without a reason → 400', r.statusCode, 400);
    r = await billing(E('POST', `/billing/invoices/${i1.invoiceId}/refund`, { claims: BILL_A, body: { amount: 50, reason: 'Test not done' } }));
    t.ok('refund 50 → partially paid again, balance 50', json(r).status === 'partially-paid' && json(r).balance === 50 && json(r).refundedAmount === 50);

    // Two tills, one invoice, same moment
    const i2 = json(await billing(E('POST', '/billing/invoices', { claims: BILL_A, body: inv([{ priceItemId: pCons.priceItemId }], { patientId: 'PATIENT#p2' }) })));
    await billing(E('POST', `/billing/invoices/${i2.invoiceId}/issue`, { claims: BILL_A, body: {} }));
    const both = await Promise.all([
        billing(E('POST', `/billing/invoices/${i2.invoiceId}/pay`, { claims: BILL_A, body: { amount: 150 } })),
        billing(E('POST', `/billing/invoices/${i2.invoiceId}/pay`, { claims: RECEP_A, body: { amount: 150 } }))
    ]);
    t.eq('two payments at the same moment: one is accepted, one is told to reload', both.map(x => x.statusCode).sort().join(','), '200,409');
    r = await billing(E('GET', `/billing/invoices/${i2.invoiceId}`, { claims: BILL_A }));
    t.ok('…and the invoice shows 150 paid, not 300', json(r).paidAmount === 150 && json(r).balance === 50 && json(r).payments.length === 1);

    // Large refund needs an administrator
    const i3 = json(await billing(E('POST', '/billing/invoices', { claims: BILL_A, body: inv([{ priceItemId: pBig.priceItemId }]) })));
    await billing(E('POST', `/billing/invoices/${i3.invoiceId}/issue`, { claims: BILL_A, body: {} }));
    await billing(E('POST', `/billing/invoices/${i3.invoiceId}/pay`, { claims: BILL_A, body: { amount: 5000, method: 'bank-transfer' } }));
    r = await billing(E('POST', `/billing/invoices/${i3.invoiceId}/refund`, { claims: BILL_A, body: { amount: 2000, reason: 'Operation cancelled' } }));
    t.eq('refund above the limit by a billing clerk → 403', r.statusCode, 403);
    r = await billing(E('POST', `/billing/invoices/${i3.invoiceId}/refund`, { claims: ADMIN_A, body: { amount: 5000, reason: 'Operation cancelled' } }));
    t.ok('administrator refunds everything → back to issued, full balance', json(r).status === 'issued' && json(r).balance === 5000);
    r = await billing(E('POST', `/billing/invoices/${i3.invoiceId}/void`, { claims: BILL_A, body: {} }));
    t.eq('void without a reason → 400', r.statusCode, 400);
    r = await billing(E('POST', `/billing/invoices/${i3.invoiceId}/void`, { claims: BILL_A, body: { reason: 'Operation cancelled' } }));
    t.eq('void → void', json(r).status, 'void');
    r = await billing(E('POST', `/billing/invoices/${i3.invoiceId}/pay`, { claims: BILL_A, body: { amount: 1 } }));
    t.eq('nothing works on a void invoice → 409', r.statusCode, 409);
    const iZero = json(await billing(E('POST', '/billing/invoices', { claims: BILL_A, body: inv([{ description: 'Free check', unitPrice: 0 }]) })));
    r = await billing(E('POST', `/billing/invoices/${iZero.invoiceId}/issue`, { claims: BILL_A, body: {} }));
    t.eq('an invoice of zero cannot be issued → 400', r.statusCode, 400);

    r = await billing(E('GET', '/billing/payments', { claims: RECEP_A }));
    t.ok('payments view lists every payment with its invoice number (void invoices left out)', json(r).length === 3 && json(r).every(p => /^INV-/.test(p.invoiceNumber) && /^RCT-/.test(p.receiptNumber)));
    r = await billing(E('GET', '/billing/payments?method=card', { claims: RECEP_A }));
    t.eq('payments view filters by method', json(r).length, 1);
    r = await billing(E('GET', '/billing/refunds', { claims: RECEP_A }));
    t.eq('front desk cannot read refunds → 403', r.statusCode, 403);
    r = await billing(E('GET', '/billing/balances', { claims: BILL_A }));
    t.ok('balances: two patients, 50 each', json(r).length === 2 && json(r).every(b => b.outstanding === 50));
    r = await billing(E('GET', '/billing/summary', { claims: BILL_A }));
    t.ok('billing summary', json(r).unpaidInvoices === 2 && json(r).outstanding === 100 && json(r).drafts === 1 && json(r).receivedToday === 5450 && json(r).refundedToday === 5050);
    for (const [m, p, b] of [['GET', `/billing/invoices/${i1.invoiceId}`], ['POST', `/billing/invoices/${i1.invoiceId}/pay`, { amount: 1 }], ['PATCH', `/billing/price-list/${pCons.priceItemId}`, { unitPrice: 1 }]]) {
        r = await billing(E(m, p, { claims: ADMIN_B, body: b }));
        t.eq(`tenant B ${m} ${p.split('/').slice(0, 3).join('/')}/… → 404`, r.statusCode, 404);
    }
    r = await billing(E('GET', '/billing/payments', { claims: ADMIN_B }));
    t.eq('tenant B sees no payments', json(r).length, 0);
    r = await billing(E('POST', '/billing/invoices', { claims: ADMIN_B, body: { patientId: 'PATIENT#pb', patientName: 'B', lines: [{ priceItemId: pCons.priceItemId }] } }));
    t.eq('tenant B cannot use tenant A\'s price list → 400', r.statusCode, 400);

    // ═════════════════════════ INSURANCE ═════════════════════════
    r = await insurance(E('POST', '/insurance/payers', { claims: RECEP_A, body: { name: 'QIC' } }));
    t.eq('front desk cannot add a payer → 403', r.statusCode, 403);
    const payer = json(await insurance(E('POST', '/insurance/payers', { claims: BILL_A, body: { name: 'QIC', payerType: 'private' } })));
    r = await insurance(E('POST', '/insurance/payers', { claims: BILL_A, body: { name: 'qic' } }));
    t.eq('duplicate payer → 409', r.statusCode, 409);
    const pol = (extra) => Object.assign({ patientId: 'PATIENT#p1', patientName: 'Paying Patient', payerId: payer.payerId, memberId: 'M-778899', validFrom: day(-100), validTo: day(100), coveragePercent: 80, copayAmount: 20 }, extra || {});
    r = await insurance(E('POST', '/insurance/policies', { claims: RECEP_A, body: pol({ patientId: 'PATIENT#pb' }) }));
    t.eq('policy for another hospital\'s patient → 400', r.statusCode, 400);
    r = await insurance(E('POST', '/insurance/policies', { claims: RECEP_A, body: pol({ validTo: day(-200) }) }));
    t.eq('policy that ends before it starts → 400', r.statusCode, 400);
    r = await insurance(E('POST', '/insurance/policies', { claims: RECEP_A, body: pol({ coveragePercent: 140 }) }));
    t.eq('cover above 100 % → 400', r.statusCode, 400);
    r = await insurance(E('POST', '/insurance/policies', { claims: RECEP_A, body: pol() }));
    const policy = json(r);
    t.ok('front desk records a policy; payer name filled by the server', r.statusCode === 201 && policy.payerName === 'QIC');
    t.ok('member number is ciphertext at rest', mock.get(`INSPOLICY#${policy.policyId}`).memberId !== 'M-778899');
    r = await insurance(E('DELETE', `/insurance/payers/${payer.payerId}`, { claims: ADMIN_A }));
    t.eq('payer with policies cannot be deleted → 409', r.statusCode, 409);

    r = await insurance(E('POST', '/insurance/eligibility', { claims: RECEP_A, body: { policyId: policy.policyId, result: 'eligible' } }));
    t.ok('eligibility today → eligible; payer link reported as not connected', json(r).result === 'eligible' && json(r).payerConfirmation === 'not-connected' && json(r).source === 'policy-dates');
    r = await insurance(E('POST', '/insurance/eligibility', { claims: RECEP_A, body: { policyId: policy.policyId, serviceDate: day(200), result: 'eligible' } }));
    t.ok('service after the policy ends → not eligible, with the reason (body value ignored)', json(r).result === 'not-eligible' && /ended/.test(json(r).reason));
    r = await insurance(E('PATCH', `/insurance/eligibility/${json(r).checkId}`, { claims: RECEP_A, body: { notes: 'x' } }));
    t.eq('an eligibility check cannot be edited → 409', r.statusCode, 409);

    r = await insurance(E('POST', '/insurance/preauths', { claims: RECEP_A, body: { policyId: policy.policyId, serviceDescription: 'MRI knee', estimatedAmount: 1000 } }));
    t.eq('front desk cannot request a pre-authorisation → 403', r.statusCode, 403);
    r = await insurance(E('POST', '/insurance/preauths', { claims: DOCTOR_A, body: { policyId: policy.policyId, serviceDescription: 'MRI knee', estimatedAmount: 1000, plannedDate: day(300) } }));
    t.eq('pre-authorisation for a date the policy does not cover → 409', r.statusCode, 409);
    r = await insurance(E('POST', '/insurance/preauths', { claims: DOCTOR_A, body: { policyId: policy.policyId, serviceDescription: 'MRI knee', diagnosis: 'Meniscus tear', estimatedAmount: 1000, status: 'approved', approvedAmount: 1000 } }));
    const pa = json(r);
    t.ok('doctor requests; it starts as a draft whatever the body says', r.statusCode === 201 && pa.status === 'draft' && pa.approvedAmount === undefined && pa.requestedByDoctorName === 'Dr One');
    r = await insurance(E('POST', `/insurance/preauths/${pa.preauthId}/approve`, { claims: BILL_A, body: { authorizationNumber: 'A1' } }));
    t.eq('a draft cannot be answered → 409', r.statusCode, 409);
    r = await insurance(E('POST', `/insurance/preauths/${pa.preauthId}/submit`, { claims: DOCTOR_A, body: {} }));
    t.eq('doctor cannot submit to the payer → 403', r.statusCode, 403);
    r = await insurance(E('POST', `/insurance/preauths/${pa.preauthId}/submit`, { claims: BILL_A, body: { payerReference: 'PORTAL-55' } }));
    t.ok('billing submits; channel is manual (stub)', json(r).status === 'submitted' && json(r).submissionChannel === 'manual');
    r = await insurance(E('PATCH', `/insurance/preauths/${pa.preauthId}`, { claims: DOCTOR_A, body: { estimatedAmount: 9 } }));
    t.eq('a submitted request cannot be edited → 409', r.statusCode, 409);
    r = await insurance(E('POST', `/insurance/preauths/${pa.preauthId}/approve`, { claims: BILL_A, body: { approvedAmount: 2000, authorizationNumber: 'A1' } }));
    t.eq('approved amount above what was asked → 400', r.statusCode, 400);
    r = await insurance(E('POST', `/insurance/preauths/${pa.preauthId}/approve`, { claims: BILL_A, body: { approvedAmount: 600 } }));
    t.eq('approval without the authorisation number → 400', r.statusCode, 400);
    r = await insurance(E('POST', `/insurance/preauths/${pa.preauthId}/approve`, { claims: BILL_A, body: { approvedAmount: 600, authorizationNumber: 'AUTH-9', validUntil: day(30) } }));
    t.eq('600 of 1000 → partially approved', json(r).status, 'partially-approved');
    r = await insurance(E('POST', `/insurance/preauths/${pa.preauthId}/deny`, { claims: BILL_A, body: { reason: 'x' } }));
    t.eq('an answered request cannot be answered again → 409', r.statusCode, 409);

    // Claims — against the invoices made above (i1: p1, partially paid, total 300; i2: p2)
    r = await insurance(E('POST', '/insurance/claims', { claims: RECEP_A, body: { policyId: policy.policyId, invoiceId: i1.invoiceId } }));
    t.eq('front desk cannot create a claim → 403', r.statusCode, 403);
    r = await insurance(E('POST', '/insurance/claims', { claims: BILL_A, body: { policyId: policy.policyId, invoiceId: iZero.invoiceId } }));
    t.eq('claim on a draft invoice → 409', r.statusCode, 409);
    r = await insurance(E('POST', '/insurance/claims', { claims: BILL_A, body: { policyId: policy.policyId, invoiceId: i2.invoiceId } }));
    t.eq('invoice and policy of different patients → 400', r.statusCode, 400);
    r = await insurance(E('POST', '/insurance/claims', { claims: BILL_A, body: { policyId: policy.policyId, invoiceId: i1.invoiceId, claimedAmount: 999 } }));
    t.eq('claim above the invoice total → 400', r.statusCode, 400);
    r = await insurance(E('POST', '/insurance/claims', { claims: BILL_A, body: { policyId: policy.policyId, invoiceId: i1.invoiceId, preauthId: pa.preauthId, status: 'paid', paidAmount: 1 } }));
    const cl = json(r);
    t.ok('claim drafted: (300 − 20 co-pay) × 80 % = 224; patient share 76', r.statusCode === 201 && cl.status === 'draft' && cl.claimedAmount === 224 && cl.patientShare === 76 && cl.paidAmount === undefined);
    t.ok('invoice number and authorisation number are copied onto the claim', cl.invoiceNumber === `INV-${YEAR}-000001` && cl.authorizationNumber === 'AUTH-9');
    r = await insurance(E('POST', '/insurance/claims', { claims: BILL_A, body: { policyId: policy.policyId, invoiceId: i1.invoiceId } }));
    t.eq('second claim for the same invoice and policy → 409', r.statusCode, 409);
    r = await insurance(E('POST', `/insurance/claims/${cl.claimId}/record-payment`, { claims: BILL_A, body: { paidAmount: 10 } }));
    t.eq('a claim not yet submitted cannot be paid → 409', r.statusCode, 409);
    await insurance(E('POST', `/insurance/claims/${cl.claimId}/submit`, { claims: BILL_A, body: { payerReference: 'CLM-1' } }));
    r = await insurance(E('POST', `/insurance/claims/${cl.claimId}/deny`, { claims: BILL_A, body: {} }));
    t.eq('deny without a reason → 400', r.statusCode, 400);
    r = await insurance(E('POST', `/insurance/claims/${cl.claimId}/deny`, { claims: BILL_A, body: { reason: 'Missing report', denialCode: 'D17' } }));
    t.eq('payer denies → denied', json(r).status, 'denied');
    r = await insurance(E('POST', `/insurance/claims/${cl.claimId}/submit`, { claims: BILL_A, body: {} }));
    t.ok('a denied claim can be sent again; the count goes up', json(r).status === 'submitted' && json(r).submissions === 2 && json(r).payerReference === 'CLM-1');
    r = await insurance(E('POST', `/insurance/claims/${cl.claimId}/record-payment`, { claims: BILL_A, body: { paidAmount: 500 } }));
    t.eq('payer payment above the claimed amount → 400', r.statusCode, 400);
    r = await insurance(E('POST', `/insurance/claims/${cl.claimId}/record-payment`, { claims: BILL_A, body: { paidAmount: 200, remittanceReference: 'REM-7' } }));
    t.ok('payer pays 200 of 224 → partially paid, shortfall 24', json(r).status === 'partially-paid' && json(r).shortfall === 24);
    r = await insurance(E('POST', `/insurance/claims/${cl.claimId}/cancel`, { claims: BILL_A, body: {} }));
    t.eq('a paid claim cannot be cancelled → 409', r.statusCode, 409);
    r = await insurance(E('GET', '/insurance/claims', { claims: DOCTOR_A }));
    t.eq('doctor cannot read claims → 403', r.statusCode, 403);
    for (const [m, p, b] of [['GET', `/insurance/policies/${policy.policyId}`], ['POST', `/insurance/claims/${cl.claimId}/cancel`, {}], ['POST', '/insurance/eligibility', { policyId: policy.policyId }]]) {
        r = await insurance(E(m, p, { claims: ADMIN_B, body: b }));
        t.eq(`tenant B ${m} ${p.split('/').slice(0, 3).join('/')}… → ${m === 'POST' && p.endsWith('eligibility') ? 400 : 404}`, r.statusCode, m === 'POST' && p.endsWith('eligibility') ? 400 : 404);
    }
    r = await insurance(E('GET', '/insurance/summary', { claims: BILL_A }));
    t.ok('insurance summary', json(r).activePolicies === 1 && json(r).claimsWaiting === 0 && json(r).preauthsWaiting === 0);

    // ═════════════════════════ INVENTORY ═════════════════════════
    r = await inventory(E('POST', '/inventory/items', { claims: NURSE_A, body: { name: 'Gloves', sku: 'GLV-1' } }));
    t.eq('nurse cannot create a stock item → 403', r.statusCode, 403);
    r = await inventory(E('POST', '/inventory/items', { claims: STORE_A, body: { name: 'Gloves, box of 100', sku: 'GLV-1', reorderLevel: 10, unitCost: 2.5, onHand: 9999 } }));
    const gloves = json(r);
    t.ok('storekeeper creates an item; stock level cannot be typed', r.statusCode === 201 && gloves.onHand === 0);
    const syringes = json(await inventory(E('POST', '/inventory/items', { claims: STORE_A, body: { name: 'Syringe 5 ml', sku: 'SYR-5', reorderLevel: 20 } })));
    r = await inventory(E('POST', '/inventory/items', { claims: STORE_A, body: { name: 'x', sku: 'glv-1' } }));
    t.eq('duplicate SKU → 409', r.statusCode, 409);
    r = await inventory(E('POST', '/inventory/items', { claims: STORE_A, body: { name: 'x', sku: 'bad sku!' } }));
    t.eq('SKU with spaces or symbols → 400', r.statusCode, 400);
    await inventory(E('PATCH', `/inventory/items/${gloves.itemId}`, { claims: STORE_A, body: { onHand: 500, location: 'Shelf A' } }));
    t.eq('PATCH cannot change the stock level', mock.get(`INVITEM#${gloves.itemId}`).onHand, 0);
    r = await inventory(E('POST', `/inventory/items/${gloves.itemId}/receive`, { claims: STORE_A, body: { quantity: 50 } }));
    t.eq('receipt without a reason → 400', r.statusCode, 400);
    r = await inventory(E('POST', `/inventory/items/${gloves.itemId}/receive`, { claims: STORE_A, body: { quantity: 50, reason: 'Opening stock' } }));
    t.eq('receive 50 → 50 on the shelf', json(r).onHand, 50);
    r = await inventory(E('POST', `/inventory/items/${gloves.itemId}/issue`, { claims: STORE_A, body: { quantity: 60, department: 'Ward 1' } }));
    t.eq('issuing more than is on the shelf → 409', r.statusCode, 409);
    r = await inventory(E('POST', `/inventory/items/${gloves.itemId}/issue`, { claims: STORE_A, body: { quantity: 2.5, department: 'Ward 1' } }));
    t.eq('half a box → 400', r.statusCode, 400);
    r = await inventory(E('POST', `/inventory/items/${gloves.itemId}/issue`, { claims: NURSE_A, body: { quantity: 5, department: 'Ward 1' } }));
    t.eq('nurse cannot take stock herself → 403', r.statusCode, 403);
    r = await inventory(E('POST', `/inventory/items/${gloves.itemId}/issue`, { claims: STORE_A, body: { quantity: 5, department: 'Ward 1' } }));
    t.eq('issue 5 → 45', json(r).onHand, 45);
    r = await inventory(E('POST', `/inventory/items/${gloves.itemId}/adjust`, { claims: STORE_A, body: { countedQuantity: 40, reason: 'Stock count' } }));
    t.eq('storekeeper cannot adjust a count alone → 403', r.statusCode, 403);
    r = await inventory(E('POST', `/inventory/items/${gloves.itemId}/adjust`, { claims: ADMIN_A, body: { countedQuantity: 40 } }));
    t.eq('adjust without a reason → 400', r.statusCode, 400);
    r = await inventory(E('POST', `/inventory/items/${gloves.itemId}/adjust`, { claims: ADMIN_A, body: { countedQuantity: 40, reason: 'Stock count' } }));
    t.eq('administrator adjusts to the counted 40', json(r).onHand, 40);
    r = await inventory(E('POST', `/inventory/items/${gloves.itemId}/write-off`, { claims: STORE_A, body: { quantity: 2, reason: 'Water damage' } }));
    t.eq('write off 2 → 38', json(r).onHand, 38);
    r = await inventory(E('GET', `/inventory/movements?itemId=${gloves.itemId}`, { claims: STORE_A }));
    const led = json(r);
    t.ok('ledger has 4 lines whose running balance ends at 38', led.length === 4 && led.map(m => m.quantity).sort((a, b) => a - b).join(',') === '-5,-5,-2,50' && led.some(m => m.balanceAfter === 38 && m.movementType === 'write-off'));
    r = await inventory(E('POST', '/inventory/movements', { claims: ADMIN_A, body: {} }));
    t.eq('the ledger is read-only → 405', r.statusCode, 405);
    r = await inventory(E('GET', '/inventory/movements', { claims: NURSE_A }));
    t.eq('nurse cannot read the ledger → 403', r.statusCode, 403);
    const race = await Promise.all([
        inventory(E('POST', `/inventory/items/${gloves.itemId}/issue`, { claims: STORE_A, body: { quantity: 30, department: 'ER' } })),
        inventory(E('POST', `/inventory/items/${gloves.itemId}/issue`, { claims: ADMIN_A, body: { quantity: 30, department: 'OR' } }))
    ]);
    t.eq('two issues of 30 from a shelf of 38: one wins, one is refused', race.map(x => x.statusCode).sort().join(','), '200,409');
    t.eq('…and the shelf holds 8, never a negative number', mock.get(`INVITEM#${gloves.itemId}`).onHand, 8);
    r = await inventory(E('GET', '/inventory/items?low=true', { claims: NURSE_A }));
    t.ok('nurse can see the stock list; low-stock filter finds both items', json(r).length === 2 && json(r).every(i => i.low === true));

    // Requisition
    const slip = (lines) => ({ department: 'Ward 1', lines, status: 'fulfilled' });
    r = await inventory(E('POST', '/inventory/requisitions', { claims: NURSE_A, body: slip([{ itemId: gloves.itemId, quantity: 2 }, { itemId: gloves.itemId, quantity: 3 }]) }));
    t.eq('same item twice on one slip → 400', r.statusCode, 400);
    r = await inventory(E('POST', '/inventory/requisitions', { claims: NURSE_A, body: slip([{ itemId: 'nope', quantity: 2 }]) }));
    t.eq('unknown item on a slip → 400', r.statusCode, 400);
    r = await inventory(E('POST', '/inventory/requisitions', { claims: NURSE_A, body: slip([{ itemId: gloves.itemId, quantity: 5 }, { itemId: syringes.itemId, quantity: 3 }]) }));
    const req = json(r);
    t.ok('nurse hands in a slip; it starts as submitted', r.statusCode === 201 && req.status === 'submitted' && req.lines[0].itemName === 'Gloves, box of 100');
    r = await inventory(E('GET', `/inventory/requisitions/${req.requisitionId}`, { claims: NURSE_A2 }));
    t.eq('another nurse cannot open this slip → 404', r.statusCode, 404);
    r = await inventory(E('GET', '/inventory/requisitions', { claims: NURSE_A2 }));
    t.eq('…and does not see it in the list', json(r).length, 0);
    r = await inventory(E('POST', `/inventory/requisitions/${req.requisitionId}/fulfil`, { claims: STORE_A, body: {} }));
    t.eq('fulfil before approval → 409', r.statusCode, 409);
    r = await inventory(E('POST', `/inventory/requisitions/${req.requisitionId}/approve`, { claims: NURSE_A, body: {} }));
    t.eq('nurse cannot approve her own slip → 403', r.statusCode, 403);
    await inventory(E('POST', `/inventory/requisitions/${req.requisitionId}/approve`, { claims: STORE_A, body: {} }));
    r = await inventory(E('POST', `/inventory/requisitions/${req.requisitionId}/fulfil`, { claims: STORE_A, body: {} }));
    t.eq('one shelf is empty → the whole slip is refused (409)', r.statusCode, 409);
    t.eq('…and the gloves already taken are put back', mock.get(`INVITEM#${gloves.itemId}`).onHand, 8);
    await inventory(E('POST', `/inventory/items/${syringes.itemId}/receive`, { claims: STORE_A, body: { quantity: 10, reason: 'Delivery' } }));
    r = await inventory(E('POST', `/inventory/requisitions/${req.requisitionId}/fulfil`, { claims: STORE_A, body: {} }));
    t.ok('fulfilled; both shelves go down', json(r).status === 'fulfilled' && mock.get(`INVITEM#${gloves.itemId}`).onHand === 3 && mock.get(`INVITEM#${syringes.itemId}`).onHand === 7);
    r = await inventory(E('POST', `/inventory/requisitions/${req.requisitionId}/fulfil`, { claims: STORE_A, body: {} }));
    t.eq('fulfilling twice → 409', r.statusCode, 409);
    t.eq('…and no stock leaves the second time', mock.get(`INVITEM#${gloves.itemId}`).onHand, 3);

    // Suppliers and purchase orders
    r = await inventory(E('POST', '/inventory/suppliers', { claims: STORE_A, body: { name: 'MedSupply', contactName: 'Layla', email: 'layla@medsupply.test', phone: '+97444000000' } }));
    const sup = json(r);
    t.ok('supplier created; contact details are ciphertext at rest', r.statusCode === 201 && !JSON.stringify(mock.get(`INVSUPPLIER#${sup.supplierId}`)).includes('layla@medsupply.test'));
    r = await inventory(E('GET', '/inventory/suppliers', { claims: NURSE_A }));
    t.eq('nurse cannot read suppliers → 403', r.statusCode, 403);
    r = await inventory(E('POST', '/inventory/purchase-orders', { claims: STORE_A, body: { supplierId: sup.supplierId, lines: [{ itemId: gloves.itemId, quantity: 100 }], status: 'received', poNumber: 'FAKE' } }));
    const po = json(r);
    t.ok('purchase order drafted: number from the server, cost from the item, total worked out', r.statusCode === 201 && po.status === 'draft' && po.poNumber === `PO-${YEAR}-00001` && po.total === 250);
    r = await inventory(E('POST', `/inventory/purchase-orders/${po.poId}/approve`, { claims: STORE_A, body: {} }));
    t.eq('storekeeper cannot approve spending → 403', r.statusCode, 403);
    r = await inventory(E('POST', `/inventory/purchase-orders/${po.poId}/order`, { claims: STORE_A, body: {} }));
    t.eq('an order cannot be sent before approval → 409', r.statusCode, 409);
    const poAdmin = json(await inventory(E('POST', '/inventory/purchase-orders', { claims: ADMIN_A, body: { supplierId: sup.supplierId, lines: [{ itemId: syringes.itemId, quantity: 10, unitCost: 1 }] } })));
    r = await inventory(E('POST', `/inventory/purchase-orders/${poAdmin.poId}/approve`, { claims: ADMIN_A, body: {} }));
    t.eq('the person who wrote an order cannot approve it → 409', r.statusCode, 409);
    r = await inventory(E('POST', `/inventory/purchase-orders/${poAdmin.poId}/approve`, { claims: ADMIN_A2, body: {} }));
    t.eq('a second administrator approves it', json(r).status, 'approved');
    await inventory(E('POST', `/inventory/purchase-orders/${po.poId}/approve`, { claims: ADMIN_A, body: {} }));
    r = await inventory(E('PATCH', `/inventory/purchase-orders/${po.poId}`, { claims: STORE_A, body: { lines: [{ itemId: gloves.itemId, quantity: 9999 }] } }));
    t.eq('an approved order cannot be edited → 409', r.statusCode, 409);
    r = await inventory(E('POST', `/inventory/purchase-orders/${po.poId}/receive`, { claims: STORE_A, body: { lines: [{ itemId: gloves.itemId, quantity: 10 }] } }));
    t.eq('goods cannot be received before the order is sent → 409', r.statusCode, 409);
    r = await inventory(E('POST', `/inventory/purchase-orders/${po.poId}/order`, { claims: STORE_A, body: {} }));
    t.ok('sent to the supplier; channel is manual (stub)', json(r).status === 'ordered' && json(r).sendChannel === 'manual');
    r = await inventory(E('POST', `/inventory/purchase-orders/${po.poId}/receive`, { claims: STORE_A, body: { lines: [{ itemId: gloves.itemId, quantity: 101 }] } }));
    t.eq('receiving more than was ordered → 400', r.statusCode, 400);
    r = await inventory(E('POST', `/inventory/purchase-orders/${po.poId}/receive`, { claims: STORE_A, body: { lines: [{ itemId: syringes.itemId, quantity: 1 }] } }));
    t.eq('receiving an item that is not on the order → 400', r.statusCode, 400);
    r = await inventory(E('POST', `/inventory/purchase-orders/${po.poId}/receive`, { claims: STORE_A, body: { lines: [{ itemId: gloves.itemId, quantity: 40 }], deliveryNote: 'DN-1' } }));
    t.ok('40 of 100 arrive → partially received; shelf 3 → 43', json(r).status === 'partially-received' && json(r).lines[0].receivedQuantity === 40 && mock.get(`INVITEM#${gloves.itemId}`).onHand === 43);
    r = await inventory(E('POST', `/inventory/purchase-orders/${po.poId}/cancel`, { claims: STORE_A, body: { reason: 'x' } }));
    t.eq('an order with deliveries cannot be cancelled → 409', r.statusCode, 409);
    r = await inventory(E('POST', `/inventory/purchase-orders/${po.poId}/receive`, { claims: STORE_A, body: { lines: [{ itemId: gloves.itemId, quantity: 61 }] } }));
    t.eq('only 60 are still outstanding → 400', r.statusCode, 400);
    r = await inventory(E('POST', `/inventory/purchase-orders/${po.poId}/receive`, { claims: STORE_A, body: { lines: [{ itemId: gloves.itemId, quantity: 60 }] } }));
    t.ok('the rest arrives → received; shelf 103', json(r).status === 'received' && mock.get(`INVITEM#${gloves.itemId}`).onHand === 103);
    r = await inventory(E('POST', `/inventory/purchase-orders/${po.poId}/receive`, { claims: STORE_A, body: { lines: [{ itemId: gloves.itemId, quantity: 1 }] } }));
    t.eq('a fully received order takes nothing more → 409', r.statusCode, 409);
    r = await inventory(E('GET', `/inventory/movements?reference=${po.poNumber}`, { claims: STORE_A }));
    t.eq('ledger shows the two deliveries against the order number', json(r).length, 2);
    r = await inventory(E('DELETE', `/inventory/items/${gloves.itemId}`, { claims: ADMIN_A }));
    t.eq('an item with stock cannot be deleted → 409', r.statusCode, 409);
    for (const [m, p, b] of [['GET', `/inventory/items/${gloves.itemId}`], ['POST', `/inventory/items/${gloves.itemId}/issue`, { quantity: 1, department: 'x' }], ['POST', `/inventory/purchase-orders/${po.poId}/cancel`, { reason: 'x' }]]) {
        r = await inventory(E(m, p, { claims: ADMIN_B, body: b }));
        t.eq(`tenant B ${m} ${p.split('/').slice(0, 3).join('/')}/… → 404`, r.statusCode, 404);
    }
    t.eq('…and tenant B\'s attempt moved no stock', mock.get(`INVITEM#${gloves.itemId}`).onHand, 103);
    r = await inventory(E('GET', '/inventory/summary', { claims: STORE_A }));
    t.ok('inventory summary', json(r).items === 2 && json(r).lowStock === 1 && json(r).outOfStock === 0 && json(r).openOrders === 1);

    // ── Kit rules added in batch 3 ──────────────────────────────────────────────
    // Two people edit the same record at the same moment: the second is told to reload.
    const wl = json(await outpatient(E('POST', '/outpatient/waiting-list', { claims: ADMIN_A, body: { patientId: 'p1', patientName: 'Race', department: 'ENT' } })));
    const edits = await Promise.all([
        outpatient(E('PATCH', `/outpatient/waiting-list/${wl.waitlistId}`, { claims: ADMIN_A, body: { notes: 'first' } })),
        outpatient(E('PATCH', `/outpatient/waiting-list/${wl.waitlistId}`, { claims: ADMIN_A2, body: { reason: 'second' } }))
    ]);
    t.eq('two edits of one record at the same moment: one saved, one told to reload', edits.map(x => x.statusCode).sort().join(','), '200,409');
    // A replayed action (same X-Client-Request-Id) acts once.
    const i4 = json(await billing(E('POST', '/billing/invoices', { claims: BILL_A, body: inv([{ priceItemId: pCons.priceItemId }]) })));
    await billing(E('POST', `/billing/invoices/${i4.invoiceId}/issue`, { claims: BILL_A, body: {} }));
    const hdr = { 'x-client-request-id': 'pay-once-1' };
    const a = await billing(E('POST', `/billing/invoices/${i4.invoiceId}/pay`, { claims: BILL_A, headers: hdr, body: { amount: 80 } }));
    const b = await billing(E('POST', `/billing/invoices/${i4.invoiceId}/pay`, { claims: BILL_A, headers: hdr, body: { amount: 80 } }));
    r = await billing(E('GET', `/billing/invoices/${i4.invoiceId}`, { claims: BILL_A }));
    t.ok('the same payment request sent twice is taken once', a.statusCode === 200 && b.statusCode === 200 && json(r).paidAmount === 80 && json(r).payments.length === 1);
};
