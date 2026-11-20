'use strict';
// ─────────────────────────────────────────────────────────────────────────────
// akwadona-radiology — imaging catalogue, imaging orders, scheduling, safety
// checks, report, sign-off, addendum, critical-finding alert.
// Built on the module kit (ADR-017). Behaviour: AKW-FS-03 §10b.
//
// Real-life picture: a photo studio with a doctor's opinion attached. The
// doctor asks for the picture and says why; the studio books a slot, takes
// the picture, and a specialist (the radiologist) writes what it shows and
// signs it. A signed report is never rewritten — a correction is added
// underneath as an "addendum", like a P.S. on a letter.
//
// Entities
//   procedures  RAD_PROCEDURE   catalogue: what can be imaged, on which machine
//   orders      RAD_ORDER       one imaging request, from order to signed report
//
// Status path
//   ordered → scheduled → in-progress → performed → reported → final
//   ordered / scheduled → cancelled
//
// Picture archive (PACS) link: CONNECTOR STUB (pacsConnector below). The
// module gives every study an accession number; images stay on the machine
// or the hospital's own archive until a PACS is connected.
// ─────────────────────────────────────────────────────────────────────────────
const kit = require('./module-kit');

const RAD = ['Radiologists'];                                 // radiologists and imaging technologists
const CLINICAL = ['Doctors', 'Nurses', 'Radiologists'];       // + Admin/Developers implicitly
const DOCTORS = ['Doctors'];
const BOOKING = ['Radiologists', 'Reception'];

// Machines that use ionising radiation: pregnancy must be asked about first.
const IONISING = ['xray', 'ct', 'fluoroscopy', 'nuclear', 'mammography'];

const PATIENT_REF = { label: 'Patient', entityType: 'PATIENT', prefix: 'PATIENT', idField: 'patientId', phi: [] };

// ── Connector stub ───────────────────────────────────────────────────────────
const pacsConnector = {
    name: 'not-connected',
    /** Register the study in the picture archive. Returns the archive's status. */
    async registerStudy(/* order */) { return { status: 'skipped', detail: 'no PACS configured' }; },
    /** Link that opens the images in a viewer; null until a PACS is connected. */
    viewerUrl(/* order */) { return null; }
};

const today = () => kit.nowIso().slice(0, 10);

// ── Catalogue ────────────────────────────────────────────────────────────────
const PROCEDURE = {
    label: 'Imaging procedure', entityType: 'RAD_PROCEDURE', prefix: 'RADPROC', idField: 'procedureId', dataClass: 'SYSTEM',
    fields: ['name', 'code', 'modality', 'bodyPart', 'usesContrast', 'preparation', 'durationMinutes', 'price', 'status'],
    phi: [],
    required: ['name', 'code', 'modality'],
    enums: { modality: ['xray', 'ct', 'mri', 'ultrasound', 'mammography', 'fluoroscopy', 'nuclear', 'other'], status: ['active', 'inactive'] },
    rules: { name: { maxLength: 150 }, code: { maxLength: 30 }, bodyPart: { maxLength: 100 }, preparation: { maxLength: 1000 },
             usesContrast: { type: 'boolean' }, durationMinutes: { type: 'integer', min: 1, max: 600 }, price: { type: 'number', min: 0, max: 1000000 } },
    defaults: { status: 'active', usesContrast: false },
    filters: ['status', 'modality'],
    sortField: 'name', sortDir: 'asc',
    roles: { read: CLINICAL.concat(['Reception', 'Billing']), write: RAD },
    beforeCreate: async (item, ctx) => {
        const all = await ctx.tools.listEntity(ctx.tenantId, PROCEDURE);
        if (all.some(p => String(p.code).toLowerCase() === String(item.code).toLowerCase())) throw kit.httpError(409, 'A procedure with this code already exists');
    }
};

// ── Orders ───────────────────────────────────────────────────────────────────
const need = (row, states, verb) => { if (!states.includes(row.status)) throw kit.httpError(409, `An order that is "${row.status}" cannot be ${verb}`); };
const ORDER = {
    label: 'Imaging order', entityType: 'RAD_ORDER', prefix: 'RADORDER', idField: 'orderId',
    fields: ['patientId', 'patientName', 'procedureId', 'orderingDoctorId', 'orderingDoctorName', 'priority', 'clinicalIndication',
             'pregnancyStatus', 'pregnancyOverrideReason', 'contrastAllergyChecked', 'admissionId', 'consultationId'],
    phi: ['patientName', 'procedureName', 'clinicalIndication', 'pregnancyStatus', 'pregnancyOverrideReason', 'findings', 'impression', 'addenda', 'cancelReason', 'technicianNotes'],
    required: ['patientId', 'patientName', 'procedureId', 'clinicalIndication'],
    enums: { priority: ['routine', 'urgent', 'stat'], pregnancyStatus: ['not-applicable', 'not-pregnant', 'pregnant', 'unknown'],
             status: ['ordered', 'scheduled', 'in-progress', 'performed', 'reported', 'final', 'cancelled'] },
    rules: { clinicalIndication: { maxLength: 2000 }, pregnancyOverrideReason: { maxLength: 500 }, contrastAllergyChecked: { type: 'boolean' },
             findings: { maxLength: 10000 }, impression: { maxLength: 4000 }, technicianNotes: { maxLength: 1000 }, cancelReason: { maxLength: 500 },
             scheduledDate: { type: 'date' }, startTime: { type: 'time' }, room: { maxLength: 50 } },
    defaults: (ctx) => ({ status: 'ordered', priority: 'routine', orderingDoctorId: ctx.actor.doctorId || null, orderingDoctorName: ctx.actor.doctorId ? ctx.actor.name : null }),
    immutable: ['patientId', 'procedureId'],
    transitions: { status: {
        'ordered':     ['scheduled', 'in-progress', 'cancelled'],     // a STAT study can start without a booked slot
        'scheduled':   ['in-progress', 'cancelled', 'ordered'],
        'in-progress': ['performed'],
        'performed':   ['reported'],
        'reported':    ['final'],
        'final': [], 'cancelled': []
    } },
    filters: ['status', 'priority', 'modality', 'patientId', 'orderingDoctorId', 'scheduledDate', 'critical'],
    dateField: 'scheduledDate',
    sort: (a, b) => {
        const done = (r) => ['final', 'cancelled'].includes(r.status);
        if (done(a) !== done(b)) return done(a) ? 1 : -1;
        if (done(a)) return String(b.orderedAt).localeCompare(String(a.orderedAt));
        const rank = { stat: 0, urgent: 1, routine: 2 };
        if (rank[a.priority] !== rank[b.priority]) return rank[a.priority] - rank[b.priority];
        return String(a.orderedAt).localeCompare(String(b.orderedAt));
    },
    roles: { read: CLINICAL.concat(['Reception']), write: DOCTORS },
    lockedWhen: (row) => ['final', 'cancelled'].includes(row.status),
    // The front desk books the slot; it does not need to read why the study was asked for or what it showed.
    view: (v, ctx) => {
        const g = ctx.actor.groups;
        const clinical = g.some(x => CLINICAL.includes(x) || kit.ADMIN_GROUPS.includes(x));
        if (!clinical) for (const f of ['clinicalIndication', 'pregnancyStatus', 'pregnancyOverrideReason', 'findings', 'impression', 'addenda', 'technicianNotes']) delete v[f];
        return v;
    },
    beforeCreate: async (item, ctx) => {
        const t = ctx.tools;
        await t.getEntity(ctx.tenantId, PATIENT_REF, kit.bareId(item.patientId)).catch(() => { throw kit.httpError(400, 'Patient not found'); });
        const { row: proc } = await t.getEntity(ctx.tenantId, PROCEDURE, kit.bareId(item.procedureId)).catch(() => { throw kit.httpError(400, 'Procedure not found'); });
        if (proc.status !== 'active') throw kit.httpError(409, 'This procedure is not offered at the moment');
        Object.assign(item, { procedureId: proc.procedureId, procedureName: proc.name, procedureCode: proc.code, modality: proc.modality,
            bodyPart: proc.bodyPart || null, usesContrast: !!proc.usesContrast, preparation: proc.preparation || null, price: proc.price ?? null });
        safetyAtOrder(item);
        item.orderedAt = kit.nowIso(); item.orderedBy = ctx.actor.email; item.critical = false; item.addenda = [];
        // Accession number: the label that ties order, images and report together.
        const n = await t.nextNumber(ctx.tenantId, 'RADACC');
        item.accessionNumber = `RAD-${today().replace(/-/g, '')}-${String(n).padStart(5, '0')}`;
        const reg = await pacsConnector.registerStudy(item).catch(() => ({ status: 'failed' }));
        item.pacsStatus = reg.status;                             // "skipped" until a PACS is connected
    },
    beforeUpdate: async (row, patch) => {
        if (!['ordered', 'scheduled'].includes(row.status)) throw kit.httpError(409, 'This order can no longer be edited — the study has started');
        safetyAtOrder(Object.assign({}, row, patch));
    },
    actions: {
        schedule: { roles: BOOKING, repeatable: true, handler: async (row, body, ctx) => {
            need(row, ['ordered', 'scheduled'], 'scheduled');
            if (kit.isBlank(body.scheduledDate) || kit.isBlank(body.startTime)) throw kit.httpError(400, 'scheduledDate and startTime are required');
            if (String(body.scheduledDate) < today()) throw kit.httpError(400, 'scheduledDate is in the past');
            return { status: 'scheduled', scheduledDate: body.scheduledDate, startTime: body.startTime, room: body.room ? String(body.room) : (row.room || null), scheduledBy: ctx.actor.email };
        } },
        // The technologist confirms the safety questions at the machine, then starts.
        start: { roles: RAD, handler: async (row, body, ctx) => {
            need(row, ['ordered', 'scheduled'], 'started');
            if (body.identityConfirmed !== true) throw kit.httpError(400, 'Confirm the patient identity before starting');
            if (IONISING.includes(row.modality) && body.pregnancyConfirmed !== true) throw kit.httpError(400, 'Confirm the pregnancy question again at the machine');
            if (row.usesContrast && body.contrastChecked !== true) throw kit.httpError(400, 'Confirm the contrast allergy and kidney-function check');
            return { status: 'in-progress', startedAt: kit.nowIso(), startedBy: ctx.actor.email };
        } },
        perform: { roles: RAD, handler: async (row, body, ctx) => {
            need(row, ['in-progress'], 'completed');
            return { status: 'performed', performedAt: kit.nowIso(), performedBy: ctx.actor.email, performedByName: ctx.actor.name,
                     technicianNotes: body.technicianNotes ? String(body.technicianNotes) : null };
        } },
        // The radiologist writes the report. Can be saved again until it is signed.
        report: { roles: RAD, repeatable: true, handler: async (row, body, ctx) => {
            need(row, ['performed', 'reported'], 'reported');
            if (kit.isBlank(body.findings) || kit.isBlank(body.impression)) throw kit.httpError(400, 'findings and impression are required');
            return { status: 'reported', findings: String(body.findings), impression: String(body.impression), critical: body.critical === true,
                     reportedAt: kit.nowIso(), reportedBy: ctx.actor.email, reportedByName: ctx.actor.name };
        } },
        // Signing makes the report final. Only a radiologist signs (an administrator cannot).
        sign: { roles: RAD, strict: true, handler: async (row, body, ctx) => {
            need(row, ['reported'], 'signed');
            return { status: 'final', signedAt: kit.nowIso(), signedBy: ctx.actor.email, signedByName: ctx.actor.name };
        } },
        // A signed report is never rewritten. A correction is added underneath.
        addendum: { roles: RAD, strict: true, allowWhenLocked: true, handler: async (row, body, ctx) => {
            if (row.status !== 'final') throw kit.httpError(409, 'An addendum can only be added to a signed report');
            if (kit.isBlank(body.text)) throw kit.httpError(400, 'text is required');
            const list = Array.isArray(row.addenda) ? row.addenda.slice() : [];
            if (list.length >= 20) throw kit.httpError(409, 'This report already has the maximum number of addenda');
            list.push({ text: String(body.text).slice(0, 4000), at: kit.nowIso(), by: ctx.actor.email, byName: ctx.actor.name });
            return { addenda: list, critical: row.critical || body.critical === true };
        } },
        // The doctor confirms having seen a critical finding.
        acknowledge: { roles: DOCTORS, allowWhenLocked: true, handler: async (row, body, ctx) => {
            if (row.status !== 'final' || !row.critical) throw kit.httpError(409, 'Only a signed critical report needs acknowledgement');
            if (row.acknowledgedAt) throw kit.httpError(409, 'This report was already acknowledged');
            return { acknowledgedAt: kit.nowIso(), acknowledgedBy: ctx.actor.email, acknowledgedByName: ctx.actor.name };
        } },
        cancel: { roles: DOCTORS.concat(RAD), handler: async (row, body, ctx) => {
            need(row, ['ordered', 'scheduled'], 'cancelled');
            if (kit.isBlank(body.reason)) throw kit.httpError(400, 'reason is required');
            return { status: 'cancelled', cancelReason: String(body.reason), cancelledAt: kit.nowIso(), cancelledBy: ctx.actor.email };
        } }
    },
    afterList: async (rows) => { rows.forEach(r => { r.viewerUrl = pacsConnector.viewerUrl(r); }); return rows; },
    afterWrite: async (now, before, ctx) => {
        if (before && before.status !== 'final' && now.status === 'final' && now.critical && now.orderingDoctorId) {
            await ctx.tools.notify(ctx.tenantId, ctx.actor, {
                audience: 'doctor', doctorId: now.orderingDoctorId, severity: 'danger', category: 'system', link: '/radiology',
                title: 'Critical imaging finding', message: `${now.patientName} — ${now.procedureName} (${now.accessionNumber}). Please read the report and acknowledge.`
            });
        }
    }
};

/** Questions that must be answered when the order is written. */
function safetyAtOrder(o) {
    if (IONISING.includes(o.modality)) {
        if (kit.isBlank(o.pregnancyStatus)) throw kit.httpError(400, 'pregnancyStatus is required for this kind of imaging (it uses radiation)');
        if (['pregnant', 'unknown'].includes(o.pregnancyStatus) && kit.isBlank(o.pregnancyOverrideReason)) {
            throw kit.httpError(400, 'Imaging with radiation on a patient who is or may be pregnant needs a written reason (pregnancyOverrideReason)');
        }
    }
    if (o.usesContrast && o.contrastAllergyChecked !== true) throw kit.httpError(400, 'Confirm that contrast allergy has been checked (contrastAllergyChecked)');
}

// GET /radiology/summary — the tiles on the screen.
async function summary(ctx) {
    const rows = await ctx.tools.listEntity(ctx.tenantId, ORDER); const d = today();
    return kit.res(200, {
        toSchedule:     rows.filter(r => r.status === 'ordered').length,
        today:          rows.filter(r => r.status === 'scheduled' && r.scheduledDate === d).length,
        toReport:       rows.filter(r => r.status === 'performed').length,
        toSign:         rows.filter(r => r.status === 'reported').length,
        criticalUnseen: rows.filter(r => r.status === 'final' && r.critical === true && !r.acknowledgedAt).length
    });
}

const entities = { procedures: PROCEDURE, orders: ORDER };

exports.handler = kit.createHandler({
    module: 'radiology',
    entities,
    custom: [{ method: 'GET', path: 'summary', roles: CLINICAL.concat(['Reception']), handler: summary }]
});
exports._entities = entities;        // for unit tests
exports._connector = pacsConnector;
