'use strict';
// ─────────────────────────────────────────────────────────────────────────────
// akwadona-surgery — operating theatres and surgical cases: request, schedule,
// safety checklist, operation note. Built on the module kit (ADR-017).
// Behaviour: AKW-FS-03 §6e.
//
// Real-life picture: an airport runway. Only one plane may use it at a time
// (no two operations overlap in one theatre), the pilot cannot be in two
// planes (no surgeon double-booking), and nobody takes off before the
// pre-flight checklist is ticked (consent + "sign in" before the first cut).
//
// Entities
//   theatres  THEATRE        an operating room                (admin sets up)
//   cases     SURGERY_CASE   one planned or performed operation
//
// (The older /surgeries routes — PATIENT#…/SURGERY#… rows — are a placeholder
// from 2026 that no screen uses. This module replaces them; see AKW-RR-12 D-12.)
// ─────────────────────────────────────────────────────────────────────────────
const kit = require('./module-kit');

const WARD_STAFF = ['Doctors', 'Nurses'];        // + Admin/Developers implicitly
const DOCTORS = ['Doctors'];
const ADMINS = kit.ADMINS_ONLY;
const BLOCKING = ['scheduled', 'in-progress'];   // states that hold a theatre slot

const LEAVE_REF = { label: 'Leave', entityType: 'DOCTOR_LEAVE', prefix: 'DOCLEAVE', idField: 'leaveId', phi: ['notes'] };
const PATIENT_REF = { label: 'Patient', entityType: 'PATIENT', prefix: 'PATIENT', idField: 'patientId', phi: [] };

const overlaps = (aStart, aEnd, bStart, bEnd) => aStart < bEnd && bStart < aEnd;       // "HH:MM" strings compare correctly
const today = () => kit.nowIso().slice(0, 10);

const THEATRE = {
    label: 'Theatre', entityType: 'THEATRE', prefix: 'THEATRE', idField: 'theatreId', dataClass: 'SYSTEM',
    fields: ['name', 'code', 'location', 'status', 'notes'],
    phi: [],
    required: ['name'],
    enums: { status: ['active', 'closed'] },
    rules: { name: { maxLength: 100 }, code: { maxLength: 20 }, location: { maxLength: 100 }, notes: { maxLength: 1000 } },
    defaults: { status: 'active' },
    filters: ['status'],
    sortField: 'name', sortDir: 'asc',
    roles: { read: WARD_STAFF, write: ADMINS },
    beforeCreate: async (item, ctx) => {
        const all = await ctx.tools.listEntity(ctx.tenantId, THEATRE);
        if (all.some(t => String(t.name).toLowerCase() === String(item.name).toLowerCase())) throw kit.httpError(409, 'A theatre with this name already exists');
    },
    beforeDelete: async (row, ctx) => {
        const cases = await ctx.tools.listEntity(ctx.tenantId, CASE);
        if (cases.some(c => BLOCKING.includes(c.status) && kit.sameId(c.theatreId, row.theatreId))) throw kit.httpError(409, 'This theatre still has scheduled operations');
    }
};

/** Theatre free? Surgeon free? Surgeon not on approved leave? Throws 409 naming the clash. */
async function checkSlot(ctx, self, slot) {
    const t = ctx.tools;
    if (kit.isBlank(slot.theatreId) || kit.isBlank(slot.scheduledDate) || kit.isBlank(slot.startTime) || kit.isBlank(slot.endTime)) {
        throw kit.httpError(400, 'theatreId, scheduledDate, startTime and endTime are required');
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(slot.scheduledDate))) throw kit.httpError(400, 'scheduledDate must be a date (YYYY-MM-DD)');
    if (!/^\d{2}:\d{2}$/.test(String(slot.startTime)) || !/^\d{2}:\d{2}$/.test(String(slot.endTime))) throw kit.httpError(400, 'startTime and endTime must be times (HH:MM)');
    if (slot.endTime <= slot.startTime) throw kit.httpError(400, 'endTime must be after startTime');
    if (slot.scheduledDate < today()) throw kit.httpError(400, 'scheduledDate is in the past');

    const { row: theatre } = await t.getEntity(ctx.tenantId, THEATRE, kit.bareId(slot.theatreId)).catch(() => { throw kit.httpError(400, 'Theatre not found'); });
    if (theatre.status !== 'active') throw kit.httpError(409, 'This theatre is closed');

    const others = (await t.listEntity(ctx.tenantId, CASE)).filter(c => BLOCKING.includes(c.status) && c.scheduledDate === slot.scheduledDate && !kit.sameId(c.caseId, self.caseId));
    const room = others.find(c => kit.sameId(c.theatreId, theatre.theatreId) && overlaps(slot.startTime, slot.endTime, c.startTime, c.endTime));
    if (room) throw kit.httpError(409, `${theatre.name} is already booked ${room.startTime}–${room.endTime} on ${slot.scheduledDate}`);
    const surgeon = self.surgeonId && others.find(c => kit.sameId(c.surgeonId, self.surgeonId) && overlaps(slot.startTime, slot.endTime, c.startTime, c.endTime));
    if (surgeon) throw kit.httpError(409, `The surgeon is already operating ${surgeon.startTime}–${surgeon.endTime} on ${slot.scheduledDate}`);

    if (self.surgeonId) {
        const leave = (await t.listEntity(ctx.tenantId, LEAVE_REF)).find(l => l.status === 'approved' && kit.sameId(l.doctorId, self.surgeonId) && l.fromDate <= slot.scheduledDate && l.toDate >= slot.scheduledDate);
        if (leave) throw kit.httpError(409, `The surgeon is on leave from ${leave.fromDate} to ${leave.toDate}`);
    }
    return theatre;
}

const CASE = {
    label: 'Surgical case', entityType: 'SURGERY_CASE', prefix: 'SURGCASE', idField: 'caseId',
    // Slot, status, checklist times and the operation note are set through actions only.
    fields: ['patientId', 'patientName', 'procedureName', 'procedureCode', 'surgeonId', 'surgeonName', 'anaesthetistName', 'assistantNames', 'nurseNames',
             'priority', 'anaesthesiaType', 'admissionId', 'preOpDiagnosis', 'preOpNotes', 'estimatedMinutes'],
    phi: ['patientName', 'procedureName', 'preOpDiagnosis', 'preOpNotes', 'postOpDiagnosis', 'operativeNotes', 'complications', 'postOpInstructions', 'cancelReason'],
    required: ['patientId', 'patientName', 'procedureName', 'surgeonId'],
    enums: { priority: ['elective', 'urgent', 'emergency'], anaesthesiaType: ['general', 'regional', 'local', 'sedation', 'none'],
             status: ['requested', 'scheduled', 'in-progress', 'completed', 'cancelled', 'postponed'] },
    rules: {
        procedureName: { maxLength: 300 }, procedureCode: { maxLength: 30 }, anaesthetistName: { maxLength: 150 }, assistantNames: { maxLength: 500 }, nurseNames: { maxLength: 500 },
        preOpDiagnosis: { maxLength: 2000 }, preOpNotes: { maxLength: 4000 }, postOpDiagnosis: { maxLength: 2000 }, operativeNotes: { maxLength: 10000 },
        complications: { maxLength: 3000 }, postOpInstructions: { maxLength: 4000 }, cancelReason: { maxLength: 500 },
        estimatedMinutes: { type: 'integer', min: 5, max: 1440 }, bloodLossMl: { type: 'integer', min: 0, max: 20000 },
        scheduledDate: { type: 'date' }, startTime: { type: 'time' }, endTime: { type: 'time' }
    },
    defaults: (ctx) => ({ status: 'requested', priority: 'elective', anaesthesiaType: 'general', consentSigned: false,
                          surgeonId: ctx.actor.doctorId || null, surgeonName: ctx.actor.doctorId ? ctx.actor.name : null }),
    immutable: ['patientId'],
    transitions: { status: {
        'requested':   ['scheduled', 'cancelled'],
        'scheduled':   ['in-progress', 'postponed', 'cancelled'],
        'postponed':   ['scheduled', 'cancelled'],
        'in-progress': ['completed'],
        'completed': [], 'cancelled': []
    } },
    filters: ['status', 'priority', 'patientId', 'surgeonId', 'theatreId', 'scheduledDate'],
    dateField: 'scheduledDate',
    // Theatre list order: by day, then start time; cases without a slot (requested / postponed) at the end.
    sort: (a, b) => (String(a.scheduledDate || '9999') + String(a.startTime || '99')).localeCompare(String(b.scheduledDate || '9999') + String(b.startTime || '99')),
    roles: { read: WARD_STAFF, write: DOCTORS },
    lockedWhen: (row) => ['in-progress', 'completed', 'cancelled'].includes(row.status),
    beforeCreate: async (item, ctx) => {
        await ctx.tools.getEntity(ctx.tenantId, PATIENT_REF, kit.bareId(item.patientId)).catch(() => { throw kit.httpError(400, 'Patient not found'); });
        item.requestedBy = ctx.actor.email;
    },
    beforeUpdate: async (row, patch, ctx) => {
        // Changing the surgeon of an already scheduled case must not create a double booking.
        if ('surgeonId' in patch && !kit.sameId(patch.surgeonId, row.surgeonId) && row.status === 'scheduled') {
            await checkSlot(ctx, Object.assign({}, row, { surgeonId: patch.surgeonId }), row);
        }
    },
    actions: {
        // Give the case a theatre and a time. Also used to re-book a postponed case or move a scheduled one.
        schedule: { roles: WARD_STAFF, repeatable: true, handler: async (row, body, ctx) => {
            if (!['requested', 'postponed', 'scheduled'].includes(row.status)) throw kit.httpError(409, `A case that is "${row.status}" cannot be scheduled`);
            const theatre = await checkSlot(ctx, row, body);
            return { status: 'scheduled', theatreId: theatre.theatreId, theatreName: theatre.name, scheduledDate: body.scheduledDate,
                     startTime: body.startTime, endTime: body.endTime, scheduledBy: ctx.actor.email, scheduledAt: kit.nowIso() };
        } },
        // The patient (or guardian) has signed the consent form.
        consent: { roles: WARD_STAFF, handler: async (row, body, ctx) => {
            if (['in-progress', 'completed', 'cancelled'].includes(row.status)) throw kit.httpError(409, 'Too late to record consent for this case');
            return { consentSigned: true, consentAt: kit.nowIso(), consentRecordedBy: ctx.actor.email, consentDocumentId: body.consentDocumentId ? String(body.consentDocumentId).slice(0, 200) : null };
        } },
        // WHO Surgical Safety Checklist step 1 ("sign in") + start of the operation.
        start: { roles: WARD_STAFF, handler: async (row, body, ctx) => {
            if (row.status !== 'scheduled') throw kit.httpError(409, 'Only a scheduled case can be started');
            if (!row.consentSigned) throw kit.httpError(409, 'Consent has not been recorded for this case');
            if (body.identityConfirmed !== true || body.siteMarked !== true || body.allergiesChecked !== true) {
                throw kit.httpError(400, 'Confirm patient identity, operation site and allergies before starting');
            }
            if (row.scheduledDate !== today()) throw kit.httpError(409, `This case is scheduled for ${row.scheduledDate}, not today`);
            return { status: 'in-progress', actualStart: kit.nowIso(), checklistSignInAt: kit.nowIso(), checklistSignInBy: ctx.actor.email };
        } },
        // Step 3 ("sign out") + the operation note.
        complete: { roles: DOCTORS, allowWhenLocked: true, handler: async (row, body, ctx) => {
            if (row.status !== 'in-progress') throw kit.httpError(409, 'Only a case in progress can be completed');
            if (kit.isBlank(body.operativeNotes)) throw kit.httpError(400, 'operativeNotes is required');
            if (body.countsCorrect !== true) throw kit.httpError(400, 'Confirm that the instrument, sponge and needle counts are correct');
            const patch = { status: 'completed', actualEnd: kit.nowIso(), checklistSignOutAt: kit.nowIso(), checklistSignOutBy: ctx.actor.email,
                            operativeNotes: String(body.operativeNotes), postOpDiagnosis: body.postOpDiagnosis ? String(body.postOpDiagnosis) : (row.preOpDiagnosis || null),
                            complications: body.complications ? String(body.complications) : null,
                            postOpInstructions: body.postOpInstructions ? String(body.postOpInstructions) : null };
            if (!kit.isBlank(body.bloodLossMl)) patch.bloodLossMl = body.bloodLossMl;
            return patch;
        } },
        postpone: { roles: WARD_STAFF, handler: async (row, body) => {
            if (row.status !== 'scheduled') throw kit.httpError(409, 'Only a scheduled case can be postponed');
            if (kit.isBlank(body.reason)) throw kit.httpError(400, 'reason is required');
            // The slot is given back: theatre and times are cleared.
            return { status: 'postponed', postponeReason: String(body.reason).slice(0, 500), theatreId: null, theatreName: null, scheduledDate: null, startTime: null, endTime: null };
        } },
        cancel: { roles: DOCTORS, handler: async (row, body, ctx) => {
            if (!['requested', 'scheduled', 'postponed'].includes(row.status)) throw kit.httpError(409, `A case that is "${row.status}" cannot be cancelled`);
            if (kit.isBlank(body.reason)) throw kit.httpError(400, 'reason is required');
            return { status: 'cancelled', cancelReason: String(body.reason), cancelledAt: kit.nowIso(), cancelledBy: ctx.actor.email };
        } }
    }
};

// GET /surgery/summary — the tiles on the screen.
async function summary(ctx) {
    const rows = await ctx.tools.listEntity(ctx.tenantId, CASE); const d = today();
    return kit.res(200, {
        today:        rows.filter(c => c.scheduledDate === d && ['scheduled', 'in-progress', 'completed'].includes(c.status)).length,
        inProgress:   rows.filter(c => c.status === 'in-progress').length,
        upcoming:     rows.filter(c => c.status === 'scheduled' && c.scheduledDate > d).length,
        toSchedule:   rows.filter(c => ['requested', 'postponed'].includes(c.status)).length,
        noConsent:    rows.filter(c => c.status === 'scheduled' && !c.consentSigned).length
    });
}

const entities = { theatres: THEATRE, cases: CASE };

exports.handler = kit.createHandler({
    module: 'surgery',
    entities,
    custom: [{ method: 'GET', path: 'summary', roles: WARD_STAFF, handler: summary }]
});
exports._entities = entities;   // for unit tests
