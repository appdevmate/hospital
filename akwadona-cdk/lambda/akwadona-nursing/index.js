'use strict';
// ─────────────────────────────────────────────────────────────────────────────
// akwadona-nursing — vital signs, nursing notes, medication administration
// record, care plans, shift handovers.
// Built on the module kit (ADR-017). Behaviour: AKW-FS-03 §6c.
//
// Real-life picture: the clipboard at the foot of the bed. Whatever is written
// on it stays written — a wrong entry is not rubbed out, a new line corrects
// it. That is why vitals and notes are "append-only" here.
//
// Entities
//   vitals      NURSING_VITALS  one set of measurements          (append-only)
//   notes       NURSING_NOTE    one free-text nursing note       (append-only)
//   mar         MED_ADMIN       one planned dose and what happened to it
//   care-plans  CARE_PLAN       problem → goal → interventions
//   handovers   HANDOVER        end-of-shift report for a ward
// ─────────────────────────────────────────────────────────────────────────────
const kit = require('./module-kit');

const WARD_STAFF = ['Doctors', 'Nurses'];        // + Admin/Developers implicitly
const NURSES = ['Nurses'];
const SHIFTS = ['day', 'evening', 'night'];

// Rows owned by akwadona-inpatient. Read-only here; `phi` must match that module.
const ADMISSION_REF = { label: 'Admission', entityType: 'ADMISSION', prefix: 'ADMISSION', idField: 'admissionId',
    phi: ['patientName', 'diagnosis', 'reason', 'notes', 'dischargeSummary', 'dischargeInstructions', 'cancelReason'] };
const WARD_REF = { label: 'Ward', entityType: 'WARD', prefix: 'WARD', idField: 'wardId', phi: [] };

/**
 * Every bedside record belongs to a patient. The nurse picks EITHER a current
 * admission (the server then fills patient, ward and bed from it) OR a patient
 * who is not admitted (clinic, emergency room).
 */
async function attachPatient(item, ctx) {
    if (!kit.isBlank(item.admissionId)) {
        const { row: adm } = await ctx.tools.getEntity(ctx.tenantId, ADMISSION_REF, kit.bareId(item.admissionId)).catch(() => { throw kit.httpError(400, 'Admission not found'); });
        if (adm.status !== 'admitted') throw kit.httpError(409, 'This admission is closed');
        item.admissionId = adm.admissionId; item.patientId = adm.patientId; item.patientName = adm.patientName;
        item.wardId = adm.wardId || null; item.wardName = adm.wardName || null; item.bedNumber = adm.bedNumber || null;
        return;
    }
    if (kit.isBlank(item.patientId) || kit.isBlank(item.patientName)) throw kit.httpError(400, 'Choose an admission, or a patient');
}
const stampAuthor = (item, ctx) => { item.recordedBy = ctx.actor.email; item.recordedByName = ctx.actor.name; };
const notFuture = (v, name) => { if (Date.parse(v) > Date.now() + 5 * 60000) throw kit.httpError(400, `${name} cannot be in the future`); };

// ── Vital signs ──────────────────────────────────────────────────────────────
// The limits in `rules` only reject impossible values (typing mistakes).
// ADULT_ALERTS marks values a nurse should look at twice. It is a simple adult
// screen, NOT a validated early-warning score and not a diagnosis.
const MEASURES = ['temperatureC', 'pulse', 'respiratoryRate', 'systolic', 'diastolic', 'spo2', 'painScore', 'glucoseMmol', 'weightKg'];
const ADULT_ALERTS = [
    ['temperatureC',    (v) => v < 35 || v >= 38.5,  'temperature'],
    ['pulse',           (v) => v < 50 || v > 120,    'pulse'],
    ['respiratoryRate', (v) => v < 10 || v > 24,     'breathing rate'],
    ['systolic',        (v) => v < 90 || v > 180,    'blood pressure'],
    ['spo2',            (v) => v < 92,               'oxygen saturation'],
    ['glucoseMmol',     (v) => v < 3.9 || v > 13.9,  'blood glucose'],
    ['painScore',       (v) => v >= 7,               'pain']
];
const VITALS = {
    label: 'Vital-signs record', entityType: 'NURSING_VITALS', prefix: 'NVITALS', idField: 'vitalsId',
    fields: ['admissionId', 'patientId', 'patientName', 'recordedAt', 'consciousness', 'onOxygen', 'notes'].concat(MEASURES),
    phi: ['patientName', 'notes', 'consciousness', 'alertReasons'].concat(MEASURES),
    required: [],
    enums: { consciousness: ['alert', 'voice', 'pain', 'unresponsive'] },
    rules: {
        recordedAt: { type: 'datetime' }, onOxygen: { type: 'boolean' }, notes: { maxLength: 1000 },
        temperatureC: { type: 'number', min: 30, max: 45 }, pulse: { type: 'integer', min: 20, max: 250 },
        respiratoryRate: { type: 'integer', min: 4, max: 80 }, systolic: { type: 'integer', min: 40, max: 300 },
        diastolic: { type: 'integer', min: 20, max: 200 }, spo2: { type: 'integer', min: 50, max: 100 },
        painScore: { type: 'integer', min: 0, max: 10 }, glucoseMmol: { type: 'number', min: 1, max: 50 },
        weightKg: { type: 'number', min: 0.3, max: 400 }
    },
    defaults: () => ({ recordedAt: kit.nowIso() }),
    filters: ['patientId', 'admissionId', 'wardId', 'alert'],
    dateField: 'recordedAt', sortField: 'recordedAt', sortDir: 'desc',
    roles: { read: WARD_STAFF, write: WARD_STAFF },
    lockedWhen: () => true,                                   // append-only: a wrong entry is corrected by a new one
    beforeCreate: async (item, ctx) => {
        await attachPatient(item, ctx);
        notFuture(item.recordedAt, 'recordedAt');
        if (!MEASURES.some(m => !kit.isBlank(item[m])) && kit.isBlank(item.consciousness)) throw kit.httpError(400, 'Enter at least one measurement');
        if (!kit.isBlank(item.systolic) && !kit.isBlank(item.diastolic) && Number(item.diastolic) >= Number(item.systolic)) throw kit.httpError(400, 'diastolic must be lower than systolic');
        const reasons = ADULT_ALERTS.filter(([f, bad]) => !kit.isBlank(item[f]) && bad(Number(item[f]))).map(a => a[2]);
        if (item.consciousness && item.consciousness !== 'alert') reasons.push('consciousness');
        item.alert = reasons.length > 0;                      // plain true/false so the list can be filtered
        item.alertReasons = reasons.join(', ') || null;       // encrypted
        stampAuthor(item, ctx);
    }
};

// ── Nursing notes ────────────────────────────────────────────────────────────
const NOTE = {
    label: 'Nursing note', entityType: 'NURSING_NOTE', prefix: 'NNOTE', idField: 'noteId',
    fields: ['admissionId', 'patientId', 'patientName', 'noteType', 'shift', 'note', 'recordedAt'],
    phi: ['patientName', 'note'],
    required: ['note'],
    enums: { noteType: ['assessment', 'progress', 'incident', 'education', 'other'], shift: SHIFTS },
    rules: { note: { maxLength: 5000 }, recordedAt: { type: 'datetime' } },
    defaults: () => ({ noteType: 'progress', recordedAt: kit.nowIso() }),
    filters: ['patientId', 'admissionId', 'wardId', 'noteType', 'shift'],
    dateField: 'recordedAt', sortField: 'recordedAt', sortDir: 'desc',
    roles: { read: WARD_STAFF, write: NURSES },
    lockedWhen: () => true,                                   // append-only
    beforeCreate: async (item, ctx) => { await attachPatient(item, ctx); notFuture(item.recordedAt, 'recordedAt'); stampAuthor(item, ctx); }
};

// ── Medication administration record (MAR) ───────────────────────────────────
const needReason = (body) => { if (kit.isBlank(body.reason)) throw kit.httpError(400, 'reason is required'); return String(body.reason).slice(0, 500); };
const mustBeScheduled = (row) => { if (row.status !== 'scheduled') throw kit.httpError(409, `This dose is already "${row.status}"`); };
const MAR = {
    label: 'Medication dose', entityType: 'MED_ADMIN', prefix: 'MEDADMIN', idField: 'doseId',
    fields: ['admissionId', 'patientId', 'patientName', 'medicationName', 'dose', 'route', 'frequency', 'scheduledAt', 'prescriptionId', 'notes'],
    phi: ['patientName', 'medicationName', 'dose', 'frequency', 'notes', 'reason'],
    required: ['medicationName', 'dose', 'route', 'scheduledAt'],
    enums: { route: ['oral', 'iv', 'im', 'sc', 'topical', 'inhaled', 'rectal', 'sublingual', 'other'],
             status: ['scheduled', 'given', 'held', 'refused', 'missed'] },
    rules: { scheduledAt: { type: 'datetime' }, medicationName: { maxLength: 200 }, dose: { maxLength: 100 }, frequency: { maxLength: 100 }, notes: { maxLength: 1000 }, reason: { maxLength: 500 } },
    defaults: { status: 'scheduled' },
    immutable: ['patientId', 'admissionId'],
    transitions: { status: { scheduled: ['given', 'held', 'refused', 'missed'], given: [], held: [], refused: [], missed: [] } },
    filters: ['status', 'patientId', 'admissionId', 'wardId'],
    dateField: 'scheduledAt', sortField: 'scheduledAt', sortDir: 'asc',
    roles: { read: WARD_STAFF, write: WARD_STAFF },
    lockedWhen: (row) => row.status !== 'scheduled',          // once given / held / refused / missed it is history
    beforeCreate: async (item, ctx) => { await attachPatient(item, ctx); item.orderedBy = ctx.actor.email; item.orderedByName = ctx.actor.name; },
    actions: {
        give: { roles: WARD_STAFF, handler: async (row, body, ctx) => {
            mustBeScheduled(row);
            // A dose cannot be signed off long before it is due (typical "wrong time" error).
            if (Date.parse(row.scheduledAt) - Date.now() > 60 * 60000) throw kit.httpError(409, 'This dose is not due yet (more than 60 minutes early)');
            return { status: 'given', givenAt: kit.nowIso(), givenBy: ctx.actor.email, givenByName: ctx.actor.name, notes: body.notes ? String(body.notes).slice(0, 1000) : (row.notes || null) };
        } },
        hold:   { roles: WARD_STAFF, handler: async (row, body, ctx) => { mustBeScheduled(row); return { status: 'held',    reason: needReason(body), decidedAt: kit.nowIso(), decidedBy: ctx.actor.email }; } },
        refuse: { roles: WARD_STAFF, handler: async (row, body, ctx) => { mustBeScheduled(row); return { status: 'refused', reason: needReason(body), decidedAt: kit.nowIso(), decidedBy: ctx.actor.email }; } },
        missed: { roles: WARD_STAFF, handler: async (row, body, ctx) => { mustBeScheduled(row); return { status: 'missed',  reason: body.reason ? String(body.reason).slice(0, 500) : null, decidedAt: kit.nowIso(), decidedBy: ctx.actor.email }; } }
    }
};

// ── Care plans ───────────────────────────────────────────────────────────────
const CARE_PLAN = {
    label: 'Care plan', entityType: 'CARE_PLAN', prefix: 'CAREPLAN', idField: 'carePlanId',
    fields: ['admissionId', 'patientId', 'patientName', 'problem', 'goal', 'interventions', 'reviewDate'],
    phi: ['patientName', 'problem', 'goal', 'interventions', 'outcome'],
    required: ['problem', 'goal'],
    enums: { status: ['active', 'resolved', 'discontinued'] },
    rules: { problem: { maxLength: 1000 }, goal: { maxLength: 1000 }, interventions: { maxLength: 4000 }, outcome: { maxLength: 2000 }, reviewDate: { type: 'date' } },
    defaults: { status: 'active' },
    immutable: ['patientId', 'admissionId'],
    transitions: { status: { active: ['resolved', 'discontinued'], resolved: [], discontinued: [] } },
    filters: ['status', 'patientId', 'admissionId', 'wardId'],
    dateField: 'reviewDate', sortField: 'createdAt', sortDir: 'desc',
    roles: { read: WARD_STAFF, write: WARD_STAFF },
    lockedWhen: (row) => row.status !== 'active',
    beforeCreate: async (item, ctx) => { await attachPatient(item, ctx); stampAuthor(item, ctx); },
    actions: {
        resolve:     { roles: WARD_STAFF, handler: async (row, body, ctx) => ({ status: 'resolved',     outcome: body.outcome ? String(body.outcome).slice(0, 2000) : null, closedAt: kit.nowIso(), closedBy: ctx.actor.email }) },
        discontinue: { roles: WARD_STAFF, handler: async (row, body, ctx) => ({ status: 'discontinued', outcome: needReason(body), closedAt: kit.nowIso(), closedBy: ctx.actor.email }) }
    }
};

// ── Shift handovers ──────────────────────────────────────────────────────────
const HANDOVER = {
    label: 'Handover', entityType: 'HANDOVER', prefix: 'HANDOVER', idField: 'handoverId',
    fields: ['wardId', 'shiftDate', 'fromShift', 'toShift', 'summary', 'concerns', 'pendingTasks'],
    phi: ['summary', 'concerns', 'pendingTasks'],
    required: ['wardId', 'shiftDate', 'fromShift', 'toShift', 'summary'],
    enums: { fromShift: SHIFTS, toShift: SHIFTS, status: ['draft', 'submitted', 'acknowledged'] },
    rules: { shiftDate: { type: 'date' }, summary: { maxLength: 6000 }, concerns: { maxLength: 3000 }, pendingTasks: { maxLength: 3000 } },
    defaults: { status: 'draft' },
    immutable: ['wardId'],
    transitions: { status: { draft: ['submitted'], submitted: ['acknowledged'], acknowledged: [] } },
    filters: ['status', 'wardId', 'fromShift', 'toShift'],
    dateField: 'shiftDate', sortField: 'createdAt', sortDir: 'desc',
    roles: { read: WARD_STAFF, write: NURSES },
    lockedWhen: (row) => row.status !== 'draft',              // after it is handed over the text is fixed
    beforeCreate: async (item, ctx) => {
        if (item.fromShift === item.toShift) throw kit.httpError(400, 'fromShift and toShift must be different');
        const { row: ward } = await ctx.tools.getEntity(ctx.tenantId, WARD_REF, kit.bareId(item.wardId)).catch(() => { throw kit.httpError(400, 'Ward not found'); });
        item.wardId = ward.wardId; item.wardName = ward.name;
        item.authorEmail = ctx.actor.email; item.authorName = ctx.actor.name;
    },
    actions: {
        submit: { roles: NURSES, handler: async (row, body, ctx) => {
            if (row.authorEmail !== ctx.actor.email && !ctx.actor.groups.some(g => kit.ADMIN_GROUPS.includes(g))) throw kit.httpError(403, 'Only the author can hand this report over');
            return { status: 'submitted', submittedAt: kit.nowIso() };
        } },
        // The incoming nurse confirms she has read it. The author cannot confirm her own report.
        acknowledge: { roles: NURSES, strict: true, allowWhenLocked: true, handler: async (row, body, ctx) => {
            if (row.status !== 'submitted') throw kit.httpError(409, 'Only a submitted handover can be acknowledged');
            if (row.authorEmail === ctx.actor.email) throw kit.httpError(409, 'The author cannot acknowledge their own handover');
            return { status: 'acknowledged', acknowledgedAt: kit.nowIso(), acknowledgedBy: ctx.actor.email, acknowledgedByName: ctx.actor.name };
        } }
    }
};

// GET /nursing/summary — the five tiles on the screen.
async function summary(ctx) {
    const t = ctx.tools; const now = Date.now(); const dayAgo = new Date(now - 86400000).toISOString();
    const [vitals, mar, plans, handovers] = await Promise.all([
        t.listEntity(ctx.tenantId, VITALS), t.listEntity(ctx.tenantId, MAR), t.listEntity(ctx.tenantId, CARE_PLAN), t.listEntity(ctx.tenantId, HANDOVER)
    ]);
    const due = mar.filter(m => m.status === 'scheduled');
    return kit.res(200, {
        vitalsAlerts24h:   vitals.filter(v => v.alert === true && String(v.recordedAt) >= dayAgo).length,
        dosesDueNow:       due.filter(m => { const d = Date.parse(m.scheduledAt) - now; return d <= 60 * 60000 && d >= -60 * 60000; }).length,
        dosesOverdue:      due.filter(m => Date.parse(m.scheduledAt) - now < -60 * 60000).length,
        activeCarePlans:   plans.filter(p => p.status === 'active').length,
        handoversToRead:   handovers.filter(h => h.status === 'submitted').length
    });
}

const entities = { vitals: VITALS, notes: NOTE, mar: MAR, 'care-plans': CARE_PLAN, handovers: HANDOVER };

exports.handler = kit.createHandler({
    module: 'nursing',
    entities,
    custom: [{ method: 'GET', path: 'summary', roles: WARD_STAFF, handler: summary }]
});
exports._entities = entities;   // for unit tests
