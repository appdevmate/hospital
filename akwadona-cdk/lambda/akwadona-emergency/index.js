'use strict';
// ─────────────────────────────────────────────────────────────────────────────
// akwadona-emergency — emergency-room visits: registration, triage, treatment,
// outcome. Built on the module kit (ADR-017). Behaviour: AKW-FS-03 §6d.
//
// Real-life picture: the emergency room does NOT work "first come, first
// served". A nurse sorts arrivals by how sick they are (triage). Level 1 is
// seen at once; level 5 can wait. The list this module returns is in that
// order: sickest first, and inside one level the one who has waited longest.
//
// One entity: visits (ER_VISIT). Status path:
//   waiting → triaged → in-treatment ⇄ observation → discharged | admitted |
//   transferred | deceased        (waiting / triaged → left-without-being-seen)
// ─────────────────────────────────────────────────────────────────────────────
const kit = require('./module-kit');

const CLINICAL = ['Doctors', 'Nurses', 'Reception'];        // + Admin/Developers implicitly
const WARD_STAFF = ['Doctors', 'Nurses'];
const DOCTORS = ['Doctors'];

const ACTIVE = ['waiting', 'triaged', 'in-treatment', 'observation'];
const OUTCOMES = ['discharged', 'admitted', 'transferred', 'deceased', 'left-without-being-seen'];
// Five-level triage scale (same idea as ESI / Manchester / CTAS): 1 = most urgent.
const TRIAGE = { 1: 'resuscitation', 2: 'emergent', 3: 'urgent', 4: 'less-urgent', 5: 'non-urgent' };
// Target "seen by a doctor within" minutes per level — used only to flag a breach on the board.
const TARGET_MINUTES = { 1: 0, 2: 10, 3: 30, 4: 60, 5: 120 };
const TRIAGE_VITALS = ['temperatureC', 'pulse', 'respiratoryRate', 'systolic', 'diastolic', 'spo2', 'painScore'];

const ADMISSION_REF = { label: 'Admission', entityType: 'ADMISSION', prefix: 'ADMISSION', idField: 'admissionId',
    phi: ['patientName', 'diagnosis', 'reason', 'notes', 'dischargeSummary', 'dischargeInstructions', 'cancelReason'] };

const minutesSince = (iso) => Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000));
const isActive = (row) => ACTIVE.includes(row.status);

const VISIT = {
    label: 'Emergency visit', entityType: 'ER_VISIT', prefix: 'ERVISIT', idField: 'visitId',
    // Triage, doctor, bay and outcome are set through actions only.
    fields: ['patientId', 'patientName', 'arrivalAt', 'arrivalMode', 'chiefComplaint', 'contactPhone', 'notes'],
    phi: ['patientName', 'chiefComplaint', 'contactPhone', 'notes', 'triageNotes', 'dispositionNotes'].concat(TRIAGE_VITALS),
    required: ['patientName', 'chiefComplaint'],                // patientId is optional: an unknown patient is registered by description
    enums: { arrivalMode: ['walk-in', 'ambulance', 'referral', 'police', 'other'], status: ACTIVE.concat(OUTCOMES) },
    rules: {
        arrivalAt: { type: 'datetime' }, patientName: { maxLength: 200 }, chiefComplaint: { maxLength: 1000 }, contactPhone: { maxLength: 20 },
        notes: { maxLength: 3000 }, triageNotes: { maxLength: 2000 }, dispositionNotes: { maxLength: 4000 }, bay: { maxLength: 30 },
        triageLevel: { type: 'integer', min: 1, max: 5 },
        temperatureC: { type: 'number', min: 30, max: 45 }, pulse: { type: 'integer', min: 20, max: 250 },
        respiratoryRate: { type: 'integer', min: 4, max: 80 }, systolic: { type: 'integer', min: 40, max: 300 },
        diastolic: { type: 'integer', min: 20, max: 200 }, spo2: { type: 'integer', min: 50, max: 100 }, painScore: { type: 'integer', min: 0, max: 10 }
    },
    defaults: () => ({ status: 'waiting', arrivalMode: 'walk-in', arrivalAt: kit.nowIso() }),
    immutable: ['arrivalAt'],
    transitions: { status: {
        'waiting':      ['triaged', 'in-treatment', 'left-without-being-seen'],
        'triaged':      ['in-treatment', 'left-without-being-seen'],
        'in-treatment': ['observation', 'discharged', 'admitted', 'transferred', 'deceased'],
        'observation':  ['in-treatment', 'discharged', 'admitted', 'transferred', 'deceased'],
        'discharged': [], 'admitted': [], 'transferred': [], 'deceased': [], 'left-without-being-seen': []
    } },
    filters: ['status', 'triageLevel', 'patientId', 'doctorId', 'arrivalMode'],
    dateField: 'arrivalAt',
    // Open visits first, sickest first, longest wait first; closed visits after, newest first.
    sort: (a, b) => {
        const aa = isActive(a), bb = isActive(b);
        if (aa !== bb) return aa ? -1 : 1;
        if (!aa) return String(b.arrivalAt).localeCompare(String(a.arrivalAt));
        const la = a.triageLevel || 9, lb = b.triageLevel || 9;          // not yet triaged sorts after level 5 — and is flagged below
        if (la !== lb) return la - lb;
        return String(a.arrivalAt).localeCompare(String(b.arrivalAt));
    },
    roles: { read: CLINICAL, write: CLINICAL },
    lockedWhen: (row) => !isActive(row),
    beforeCreate: async (item, ctx) => {
        if (Date.parse(item.arrivalAt) > Date.now() + 5 * 60000) throw kit.httpError(400, 'arrivalAt cannot be in the future');
        item.registeredBy = ctx.actor.email;
    },
    // Waiting time and "over target" are worked out at read time, never stored.
    afterList: async (rows) => {
        rows.forEach(r => {
            if (!isActive(r)) return;
            // Until a doctor takes the patient: minutes since arrival. Afterwards: how long they waited.
            r.waitingMinutes = r.seenAt ? Math.max(0, Math.round((Date.parse(r.seenAt) - Date.parse(r.arrivalAt)) / 60000)) : minutesSince(r.arrivalAt);
            r.triageName = r.triageLevel ? TRIAGE[r.triageLevel] : 'not triaged';
            r.overTarget = !r.seenAt && (r.triageLevel ? minutesSince(r.arrivalAt) > TARGET_MINUTES[r.triageLevel] : minutesSince(r.arrivalAt) > 15);
        });
        return rows;
    },
    actions: {
        // Nurse or doctor sorts the patient into one of five urgency levels. Can be repeated (re-triage).
        triage: { roles: WARD_STAFF, repeatable: true, handler: async (row, body, ctx) => {
            if (!['waiting', 'triaged'].includes(row.status)) throw kit.httpError(409, `A visit that is "${row.status}" cannot be triaged`);
            const level = Number(body.triageLevel);
            if (!Number.isInteger(level) || level < 1 || level > 5) throw kit.httpError(400, 'triageLevel must be a whole number from 1 (most urgent) to 5');
            const patch = { status: 'triaged', triageLevel: level, triageNotes: body.triageNotes ? String(body.triageNotes) : (row.triageNotes || null),
                            triagedAt: kit.nowIso(), triagedBy: ctx.actor.email, triagedByName: ctx.actor.name };
            for (const v of TRIAGE_VITALS) if (!kit.isBlank(body[v])) patch[v] = body[v];
            return patch;
        } },
        // A doctor takes the patient. A doctor who presses the button without choosing a name takes the patient themselves.
        assign: { roles: WARD_STAFF, repeatable: true, handler: async (row, body, ctx) => {
            if (!isActive(row)) throw kit.httpError(409, 'This visit is closed');
            const doctorId = body.doctorId || ctx.actor.doctorId;
            if (kit.isBlank(doctorId)) throw kit.httpError(400, 'doctorId is required');
            const mine = kit.sameId(doctorId, ctx.actor.doctorId);
            return { status: 'in-treatment', doctorId: kit.bareId(doctorId), doctorName: body.doctorName || (mine ? ctx.actor.name : null),
                     bay: body.bay ? String(body.bay).slice(0, 30) : (row.bay || null), seenAt: row.seenAt || kit.nowIso() };
        } },
        observe: { roles: WARD_STAFF, handler: async (row) => {
            if (row.status !== 'in-treatment') throw kit.httpError(409, 'Only a patient in treatment can be moved to observation');
            return { status: 'observation', observationStartedAt: kit.nowIso() };
        } },
        resume: { roles: WARD_STAFF, handler: async (row) => {
            if (row.status !== 'observation') throw kit.httpError(409, 'The patient is not in observation');
            return { status: 'in-treatment' };
        } },
        // The doctor closes the visit with an outcome.
        dispose: { roles: DOCTORS, handler: async (row, body, ctx) => {
            if (!['in-treatment', 'observation'].includes(row.status)) throw kit.httpError(409, 'Only a patient who has been seen can be given an outcome');
            const d = body.disposition;
            if (!['discharged', 'admitted', 'transferred', 'deceased'].includes(d)) throw kit.httpError(400, 'disposition must be one of: discharged, admitted, transferred, deceased');
            if (kit.isBlank(body.dispositionNotes)) throw kit.httpError(400, 'dispositionNotes is required');
            const patch = { status: d, disposition: d, dispositionNotes: String(body.dispositionNotes), closedAt: kit.nowIso(), closedBy: ctx.actor.email, closedByName: ctx.actor.name };
            if (d === 'admitted' && !kit.isBlank(body.admissionId)) {
                // Link to the stay created on the Inpatient page. It must be a real admission of this hospital.
                const { row: adm } = await ctx.tools.getEntity(ctx.tenantId, ADMISSION_REF, kit.bareId(body.admissionId)).catch(() => { throw kit.httpError(400, 'Admission not found'); });
                if (row.patientId && !kit.sameId(adm.patientId, row.patientId)) throw kit.httpError(400, 'That admission belongs to another patient');
                patch.admissionId = adm.admissionId;
            }
            return patch;
        } },
        // The patient walked out before a doctor saw them.
        'left': { roles: CLINICAL, handler: async (row, body, ctx) => {
            if (!['waiting', 'triaged'].includes(row.status)) throw kit.httpError(409, 'The patient has already been seen');
            return { status: 'left-without-being-seen', disposition: 'left-without-being-seen', closedAt: kit.nowIso(), closedBy: ctx.actor.email,
                     dispositionNotes: body.dispositionNotes ? String(body.dispositionNotes) : null };
        } }
    }
};

// GET /emergency/summary — the tiles above the board.
async function summary(ctx) {
    const rows = (await ctx.tools.listEntity(ctx.tenantId, VISIT)).filter(isActive);
    const unseen = rows.filter(r => !r.seenAt);
    return kit.res(200, {
        waiting:            rows.filter(r => r.status === 'waiting').length,
        triaged:            rows.filter(r => r.status === 'triaged').length,
        inTreatment:        rows.filter(r => r.status === 'in-treatment').length,
        observation:        rows.filter(r => r.status === 'observation').length,
        critical:           rows.filter(r => r.triageLevel === 1 || r.triageLevel === 2).length,
        longestWaitMinutes: unseen.length ? Math.max.apply(null, unseen.map(r => minutesSince(r.arrivalAt))) : 0
    });
}

const entities = { visits: VISIT };

exports.handler = kit.createHandler({
    module: 'emergency',
    entities,
    custom: [{ method: 'GET', path: 'summary', roles: CLINICAL, handler: summary }]
});
exports._entities = entities;   // for unit tests
exports._TARGET_MINUTES = TARGET_MINUTES;
