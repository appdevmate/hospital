'use strict';
// ─────────────────────────────────────────────────────────────────────────────
// akwadona-laboratory — test catalogue, lab orders, specimen tracking, results,
// second-person verification, critical-value alert.
// Built on the module kit (ADR-017). Behaviour: AKW-FS-03 §10a.
//
// Real-life picture: a parcel service. The doctor writes the order (the
// address label), the nurse takes the sample (the parcel is picked up), the
// lab receives it, works on it, and a SECOND person checks the answer before
// it is released — like a bank where one clerk prepares a transfer and
// another approves it.
//
// Entities
//   tests    LAB_TEST    the catalogue: what the lab can measure, normal range, price
//   orders   LAB_ORDER   one test for one patient, from order to verified result
//
// Status path of an order
//   ordered → collected → in-progress → resulted → verified
//   collected / in-progress → recollect → collected        (specimen rejected)
//   ordered / recollect → cancelled
//
// Analyser / external-lab link: CONNECTOR STUB (labConnector below). Results
// are typed in by the lab until an interface (HL7 / ASTM) is contracted.
// ─────────────────────────────────────────────────────────────────────────────
const kit = require('./module-kit');

const LAB = ['LabTechs'];
const CLINICAL = ['Doctors', 'Nurses', 'LabTechs'];          // + Admin/Developers implicitly
const DOCTORS = ['Doctors'];
const COLLECTORS = ['Nurses', 'LabTechs', 'Doctors'];

const PATIENT_REF = { label: 'Patient', entityType: 'PATIENT', prefix: 'PATIENT', idField: 'patientId', phi: [] };

// ── Connector stub ───────────────────────────────────────────────────────────
// Replace the body of these two functions when an analyser middleware or a
// reference laboratory is connected. Nothing else in this file changes.
const labConnector = {
    name: 'not-connected',
    /** Send the order to the analyser / reference lab. */
    async exportOrder(/* order */) { return { status: 'skipped', detail: 'no laboratory interface configured' }; },
    /** Ask the analyser for a result. */
    async fetchResult(/* order */) { return null; }
};

const num = (v) => (kit.isBlank(v) ? null : Number(v));

// ── Catalogue ────────────────────────────────────────────────────────────────
const TEST = {
    label: 'Lab test', entityType: 'LAB_TEST', prefix: 'LABTEST', idField: 'testId', dataClass: 'SYSTEM',
    fields: ['name', 'code', 'category', 'specimenType', 'resultType', 'unit', 'referenceLow', 'referenceHigh', 'referenceText',
             'criticalLow', 'criticalHigh', 'turnaroundHours', 'price', 'status'],
    phi: [],
    required: ['name', 'code'],
    enums: { category: ['haematology', 'biochemistry', 'microbiology', 'immunology', 'urinalysis', 'coagulation', 'other'],
             specimenType: ['blood', 'urine', 'stool', 'swab', 'sputum', 'csf', 'tissue', 'other'],
             resultType: ['numeric', 'text'], status: ['active', 'inactive'] },
    rules: { name: { maxLength: 150 }, code: { maxLength: 30 }, unit: { maxLength: 30 }, referenceText: { maxLength: 300 },
             referenceLow: { type: 'number' }, referenceHigh: { type: 'number' }, criticalLow: { type: 'number' }, criticalHigh: { type: 'number' },
             turnaroundHours: { type: 'number', min: 0, max: 720 }, price: { type: 'number', min: 0, max: 1000000 } },
    defaults: { category: 'other', specimenType: 'blood', resultType: 'numeric', status: 'active' },
    filters: ['status', 'category', 'specimenType'],
    sortField: 'name', sortDir: 'asc',
    roles: { read: CLINICAL.concat(['Billing']), write: LAB },
    beforeCreate: async (item, ctx) => {
        checkRanges(item);
        const all = await ctx.tools.listEntity(ctx.tenantId, TEST);
        if (all.some(t => String(t.code).toLowerCase() === String(item.code).toLowerCase())) throw kit.httpError(409, 'A test with this code already exists');
    },
    beforeUpdate: async (row, patch) => { checkRanges(Object.assign({}, row, patch)); }
};
function checkRanges(t) {
    const lo = num(t.referenceLow), hi = num(t.referenceHigh), cl = num(t.criticalLow), ch = num(t.criticalHigh);
    if (lo !== null && hi !== null && lo >= hi) throw kit.httpError(400, 'referenceLow must be below referenceHigh');
    if (cl !== null && lo !== null && cl > lo) throw kit.httpError(400, 'criticalLow cannot be above referenceLow');
    if (ch !== null && hi !== null && ch < hi) throw kit.httpError(400, 'criticalHigh cannot be below referenceHigh');
}

/** normal | low | high | critical-low | critical-high — from the ranges copied onto the order when it was placed. */
function flagOf(order, value) {
    const v = Number(value);
    if (!Number.isFinite(v)) return null;
    const cl = num(order.criticalLow), ch = num(order.criticalHigh), lo = num(order.referenceLow), hi = num(order.referenceHigh);
    if (cl !== null && v <= cl) return 'critical-low';
    if (ch !== null && v >= ch) return 'critical-high';
    if (lo !== null && v < lo) return 'low';
    if (hi !== null && v > hi) return 'high';
    return (lo !== null || hi !== null) ? 'normal' : null;
}

// ── Orders ───────────────────────────────────────────────────────────────────
const need = (row, states, verb) => { if (!states.includes(row.status)) throw kit.httpError(409, `An order that is "${row.status}" cannot be ${verb}`); };
const ORDER = {
    label: 'Lab order', entityType: 'LAB_ORDER', prefix: 'LABORDER', idField: 'orderId',
    // Test details, specimen data and results are set by the server and the workflow buttons only.
    fields: ['patientId', 'patientName', 'testId', 'orderingDoctorId', 'orderingDoctorName', 'priority', 'clinicalNotes', 'admissionId', 'consultationId'],
    phi: ['patientName', 'testName', 'clinicalNotes', 'resultValue', 'resultText', 'resultComment', 'flag', 'rejectionReason', 'cancelReason'],
    required: ['patientId', 'patientName', 'testId'],
    enums: { priority: ['routine', 'urgent', 'stat'], status: ['ordered', 'collected', 'in-progress', 'resulted', 'verified', 'recollect', 'cancelled'] },
    rules: { clinicalNotes: { maxLength: 1000 }, resultText: { maxLength: 4000 }, resultComment: { maxLength: 2000 }, rejectionReason: { maxLength: 500 }, cancelReason: { maxLength: 500 },
             specimenBarcode: { maxLength: 60, pattern: /^[A-Za-z0-9._-]+$/ } },
    defaults: (ctx) => ({ status: 'ordered', priority: 'routine', orderingDoctorId: ctx.actor.doctorId || null, orderingDoctorName: ctx.actor.doctorId ? ctx.actor.name : null }),
    immutable: ['patientId', 'testId'],
    transitions: { status: {
        'ordered':     ['collected', 'cancelled'],
        'collected':   ['in-progress', 'recollect'],
        'in-progress': ['resulted', 'recollect'],
        'resulted':    ['verified', 'in-progress'],          // back to the bench if the checker disagrees
        'recollect':   ['collected', 'cancelled'],
        'verified': [], 'cancelled': []
    } },
    filters: ['status', 'priority', 'patientId', 'orderingDoctorId', 'testId', 'admissionId', 'critical'],
    dateField: 'orderedAt',
    // Work list: STAT first, then urgent, then routine; oldest first inside each. Finished orders after, newest first.
    sort: (a, b) => {
        const done = (r) => ['verified', 'cancelled'].includes(r.status);
        if (done(a) !== done(b)) return done(a) ? 1 : -1;
        if (done(a)) return String(b.orderedAt).localeCompare(String(a.orderedAt));
        const rank = { stat: 0, urgent: 1, routine: 2 };
        if (rank[a.priority] !== rank[b.priority]) return rank[a.priority] - rank[b.priority];
        return String(a.orderedAt).localeCompare(String(b.orderedAt));
    },
    roles: { read: CLINICAL, write: DOCTORS },
    lockedWhen: (row) => ['verified', 'cancelled'].includes(row.status),
    beforeUpdate: async (row) => {
        // Once the sample is taken the order text is fixed (the tube is already labelled with it).
        if (row.status !== 'ordered') throw kit.httpError(409, 'This order can no longer be edited — the sample has been taken');
    },
    beforeCreate: async (item, ctx) => {
        const t = ctx.tools;
        await t.getEntity(ctx.tenantId, PATIENT_REF, kit.bareId(item.patientId)).catch(() => { throw kit.httpError(400, 'Patient not found'); });
        const { row: test } = await t.getEntity(ctx.tenantId, TEST, kit.bareId(item.testId)).catch(() => { throw kit.httpError(400, 'Test not found'); });
        if (test.status !== 'active') throw kit.httpError(409, 'This test is not offered at the moment');
        // Copy the catalogue values onto the order: a later change of the normal range must not re-judge old results.
        Object.assign(item, { testId: test.testId, testName: test.name, testCode: test.code, category: test.category, specimenType: test.specimenType,
            resultType: test.resultType, unit: test.unit || null, referenceLow: test.referenceLow ?? null, referenceHigh: test.referenceHigh ?? null,
            referenceText: test.referenceText || null, criticalLow: test.criticalLow ?? null, criticalHigh: test.criticalHigh ?? null, price: test.price ?? null });
        item.orderedAt = kit.nowIso(); item.orderedBy = ctx.actor.email; item.critical = false;
        const sent = await labConnector.exportOrder(item).catch(() => ({ status: 'failed' }));
        item.interfaceStatus = sent.status;                      // "skipped" until an interface is connected
    },
    actions: {
        // The sample is taken from the patient.
        collect: { roles: COLLECTORS, handler: async (row, body, ctx) => {
            need(row, ['ordered', 'recollect'], 'collected');
            return { status: 'collected', collectedAt: kit.nowIso(), collectedBy: ctx.actor.email, collectedByName: ctx.actor.name,
                     specimenBarcode: body.specimenBarcode ? String(body.specimenBarcode) : (row.specimenBarcode || null), rejectionReason: null };
        } },
        // The lab has the sample on the bench.
        receive: { roles: LAB, handler: async (row, body, ctx) => {
            need(row, ['collected'], 'received');
            return { status: 'in-progress', receivedAt: kit.nowIso(), receivedBy: ctx.actor.email };
        } },
        // The sample cannot be used (clotted, wrong tube, unlabelled). The ward takes a new one.
        reject: { roles: LAB, handler: async (row, body, ctx) => {
            need(row, ['collected', 'in-progress'], 'rejected');
            if (kit.isBlank(body.reason)) throw kit.httpError(400, 'reason is required');
            return { status: 'recollect', rejectionReason: String(body.reason), rejectedAt: kit.nowIso(), rejectedBy: ctx.actor.email };
        } },
        // Enter (or correct, before verification) the result.
        result: { roles: LAB, repeatable: true, handler: async (row, body, ctx) => {
            need(row, ['in-progress', 'resulted'], 'resulted');
            const patch = { status: 'resulted', resultedAt: kit.nowIso(), resultedBy: ctx.actor.email, resultedByName: ctx.actor.name,
                            resultComment: body.resultComment ? String(body.resultComment) : null };
            if (row.resultType === 'numeric') {
                if (kit.isBlank(body.resultValue) || !Number.isFinite(Number(body.resultValue))) throw kit.httpError(400, 'resultValue must be a number for this test');
                patch.resultValue = Number(body.resultValue);
                patch.resultText = null;
                patch.flag = flagOf(row, patch.resultValue);
            } else {
                if (kit.isBlank(body.resultText)) throw kit.httpError(400, 'resultText is required for this test');
                patch.resultText = String(body.resultText);
                patch.resultValue = null;
                patch.flag = body.abnormal === true ? 'abnormal' : null;
            }
            patch.critical = !!patch.flag && patch.flag.startsWith('critical');     // plain true/false so the list can be filtered
            return patch;
        } },
        // A second person checks and releases the result. The one who typed it cannot release it.
        verify: { roles: LAB, strict: true, handler: async (row, body, ctx) => {
            need(row, ['resulted'], 'verified');
            if (row.resultedBy === ctx.actor.email) throw kit.httpError(409, 'A result must be verified by a second person');
            return { status: 'verified', verifiedAt: kit.nowIso(), verifiedBy: ctx.actor.email, verifiedByName: ctx.actor.name };
        } },
        // The checker does not agree: back to the bench.
        'send-back': { roles: LAB, strict: true, handler: async (row, body) => {
            need(row, ['resulted'], 'sent back');
            if (kit.isBlank(body.reason)) throw kit.httpError(400, 'reason is required');
            return { status: 'in-progress', resultComment: `Sent back: ${String(body.reason).slice(0, 500)}` };
        } },
        // The doctor confirms having seen a critical result.
        acknowledge: { roles: DOCTORS, allowWhenLocked: true, handler: async (row, body, ctx) => {
            if (row.status !== 'verified' || !row.critical) throw kit.httpError(409, 'Only a verified critical result needs acknowledgement');
            if (row.acknowledgedAt) throw kit.httpError(409, 'This result was already acknowledged');
            return { acknowledgedAt: kit.nowIso(), acknowledgedBy: ctx.actor.email, acknowledgedByName: ctx.actor.name };
        } },
        cancel: { roles: DOCTORS, handler: async (row, body, ctx) => {
            need(row, ['ordered', 'recollect'], 'cancelled');
            if (kit.isBlank(body.reason)) throw kit.httpError(400, 'reason is required');
            return { status: 'cancelled', cancelReason: String(body.reason), cancelledAt: kit.nowIso(), cancelledBy: ctx.actor.email };
        } }
    },
    // A verified critical value goes straight to the ordering doctor's inbox.
    afterWrite: async (now, before, ctx) => {
        if (before && before.status !== 'verified' && now.status === 'verified' && now.critical && now.orderingDoctorId) {
            await ctx.tools.notify(ctx.tenantId, ctx.actor, {
                audience: 'doctor', doctorId: now.orderingDoctorId, severity: 'danger', category: 'lab', link: '/laboratory',
                title: 'Critical lab result', message: `${now.patientName} — ${now.testName}: ${now.resultValue}${now.unit ? ' ' + now.unit : ''} (${now.flag}). Please acknowledge.`
            });
        }
    }
};

// GET /laboratory/summary — the tiles on the screen.
async function summary(ctx) {
    const rows = await ctx.tools.listEntity(ctx.tenantId, ORDER);
    return kit.res(200, {
        toCollect:        rows.filter(r => ['ordered', 'recollect'].includes(r.status)).length,
        inLab:            rows.filter(r => ['collected', 'in-progress'].includes(r.status)).length,
        toVerify:         rows.filter(r => r.status === 'resulted').length,
        statPending:      rows.filter(r => r.priority === 'stat' && !['verified', 'cancelled'].includes(r.status)).length,
        criticalUnseen:   rows.filter(r => r.status === 'verified' && r.critical === true && !r.acknowledgedAt).length
    });
}

const entities = { tests: TEST, orders: ORDER };

exports.handler = kit.createHandler({
    module: 'laboratory',
    entities,
    custom: [{ method: 'GET', path: 'summary', roles: CLINICAL, handler: summary }]
});
exports._entities = entities;        // for unit tests
exports._flagOf = flagOf;
exports._connector = labConnector;
