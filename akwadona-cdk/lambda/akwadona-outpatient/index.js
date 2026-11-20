'use strict';
// ─────────────────────────────────────────────────────────────────────────────
// akwadona-outpatient — Outpatient (OPD) support module.  Route: /outpatient/{proxy+}
//
// Completes the Appointment and Outpatient modules (AKW-FS-03 §6a):
//   waiting-list   patients waiting for a slot with a doctor / department
//   referrals      one doctor sends a patient to another doctor, department or facility
//   follow-ups     "see this patient again by <date>" reminders for the clinic
//   doctor-leave   days a doctor is away (the appointments Lambda refuses bookings on them)
//
// All plumbing (tenant isolation, roles, encryption, audit, idempotency,
// throttling) is in ./module-kit. This file only declares the entities and
// their business rules.
// ─────────────────────────────────────────────────────────────────────────────
const kit = require('./module-kit');

const CLINICAL  = ['Doctors', 'Nurses', 'Reception'];          // + Admin/Developers implicitly
const FRONTDESK = ['Reception', 'Nurses'];
const DOCTORS   = ['Doctors'];

const today = () => new Date().toISOString().slice(0, 10);

/** True for a user who is a doctor and NOT also an administrator. */
const isDoctorOnly = (ctx) => ctx.actor.groups.includes('Doctors') && !ctx.actor.groups.some(g => kit.ADMIN_GROUPS.includes(g));

/** Doctors only see rows that involve them; everyone else in the allowed roles sees all. */
function doctorScope(fields) {
    return (row, ctx) => {
        if (!isDoctorOnly(ctx)) return true;
        if (!ctx.actor.doctorId) return false;
        return fields.some(f => kit.sameId(row[f], ctx.actor.doctorId));
    };
}

const entities = {
    // ── Waiting list ─────────────────────────────────────────────────────────
    'waiting-list': {
        label: 'Waiting-list entry', entityType: 'WAITLIST', prefix: 'WAITLIST', idField: 'waitlistId',
        fields: ['patientId', 'patientName', 'doctorId', 'doctorName', 'department', 'preferredFrom', 'preferredTo',
                 'priority', 'status', 'reason', 'notes', 'contactPhone', 'offeredDate', 'offeredStartTime', 'offeredEndTime', 'appointmentId'],
        phi: ['patientName', 'reason', 'notes', 'contactPhone'],
        required: ['patientId', 'patientName'],
        enums: { priority: ['routine', 'urgent'], status: ['waiting', 'offered', 'booked', 'cancelled', 'expired'] },
        rules: { preferredFrom: { type: 'date' }, preferredTo: { type: 'date' }, offeredDate: { type: 'date' },
                 offeredStartTime: { type: 'time' }, offeredEndTime: { type: 'time' }, notes: { maxLength: 2000 }, reason: { maxLength: 500 } },
        defaults: { status: 'waiting', priority: 'routine' },
        immutable: ['patientId'],
        transitions: { status: { waiting: ['offered', 'booked', 'cancelled', 'expired'], offered: ['waiting', 'booked', 'cancelled', 'expired'], booked: [], cancelled: [], expired: ['waiting'] } },
        filters: ['status', 'priority', 'doctorId', 'patientId', 'department'],
        dateField: 'preferredFrom', sortField: 'createdAt', sortDir: 'asc',       // first come, first served
        roles: { read: CLINICAL, write: FRONTDESK.concat(DOCTORS) },
        scope: doctorScope(['doctorId']),
        beforeCreate: async (item) => {
            if (!item.doctorId && !item.department) throw kit.httpError(400, 'Either doctorId or department is required');
            if (item.preferredFrom && item.preferredTo && item.preferredTo < item.preferredFrom) throw kit.httpError(400, 'preferredTo cannot be before preferredFrom');
        },
        actions: {
            // Offer a concrete slot to the patient.
            offer: {
                handler: async (row, body) => {
                    if (!['waiting', 'offered'].includes(row.status)) throw kit.httpError(409, `Cannot offer a slot when status is "${row.status}"`);
                    if (!body.offeredDate || !body.offeredStartTime) throw kit.httpError(400, 'offeredDate and offeredStartTime are required');
                    if (body.offeredDate < today()) throw kit.httpError(400, 'offeredDate is in the past');
                    return { status: 'offered', offeredDate: body.offeredDate, offeredStartTime: body.offeredStartTime, offeredEndTime: body.offeredEndTime || null, offeredAt: kit.nowIso() };
                }
            },
            // Mark as booked once the appointment exists (created through /appointments).
            book: {
                handler: async (row, body) => {
                    if (!body.appointmentId) throw kit.httpError(400, 'appointmentId is required');
                    return { status: 'booked', appointmentId: String(body.appointmentId), bookedAt: kit.nowIso() };
                }
            },
            cancel: {
                handler: async (row, body) => ({ status: 'cancelled', cancelReason: String(body.reason || '').slice(0, 500) || null, cancelledAt: kit.nowIso() })
            }
        }
    },

    // ── Referrals ────────────────────────────────────────────────────────────
    referrals: {
        label: 'Referral', entityType: 'REFERRAL', prefix: 'REFERRAL', idField: 'referralId',
        fields: ['patientId', 'patientName', 'fromDoctorId', 'fromDoctorName', 'toDoctorId', 'toDoctorName', 'toDepartment',
                 'externalFacility', 'referralType', 'urgency', 'status', 'reason', 'clinicalSummary', 'notes', 'consultationId', 'responseNotes', 'appointmentId'],
        phi: ['patientName', 'reason', 'clinicalSummary', 'notes', 'responseNotes'],
        required: ['patientId', 'patientName', 'reason'],
        enums: { referralType: ['internal', 'external'], urgency: ['routine', 'urgent', 'emergency'],
                 status: ['draft', 'sent', 'accepted', 'declined', 'completed', 'cancelled'] },
        rules: { reason: { maxLength: 1000 }, clinicalSummary: { maxLength: 5000 }, notes: { maxLength: 2000 } },
        defaults: (ctx) => ({ status: 'draft', urgency: 'routine', referralType: 'internal', fromDoctorId: ctx.actor.doctorId || null, fromDoctorName: ctx.actor.name }),
        initialStates: { status: ['draft', 'sent'] },             // create-and-send in one step is allowed
        immutable: ['patientId', 'fromDoctorId'],
        transitions: { status: { draft: ['sent', 'cancelled'], sent: ['accepted', 'declined', 'cancelled'], accepted: ['completed', 'cancelled'], declined: [], completed: [], cancelled: [] } },
        filters: ['status', 'urgency', 'referralType', 'patientId', 'fromDoctorId', 'toDoctorId', 'toDepartment'],
        roles: { read: CLINICAL, write: DOCTORS },
        scope: doctorScope(['fromDoctorId', 'toDoctorId']),
        lockedWhen: (row) => ['completed', 'cancelled', 'declined'].includes(row.status),
        beforeCreate: async (item, ctx) => {
            // A doctor always refers in their own name (cannot write a referral "from" a colleague).
            if (isDoctorOnly(ctx) && ctx.actor.doctorId) { item.fromDoctorId = ctx.actor.doctorId; item.fromDoctorName = ctx.actor.name; }
            if (item.referralType === 'external') {
                if (!item.externalFacility) throw kit.httpError(400, 'externalFacility is required for an external referral');
            } else if (!item.toDoctorId && !item.toDepartment) {
                throw kit.httpError(400, 'toDoctorId or toDepartment is required for an internal referral');
            }
            if (item.toDoctorId && kit.sameId(item.toDoctorId, item.fromDoctorId)) throw kit.httpError(400, 'A doctor cannot refer a patient to themselves');
        },
        actions: {
            send:     { handler: async () => ({ status: 'sent', sentAt: kit.nowIso() }) },
            accept:   { handler: async (row, body, ctx) => ({ status: 'accepted', acceptedAt: kit.nowIso(), acceptedBy: ctx.actor.email, responseNotes: body.responseNotes || row.responseNotes || null }) },
            decline:  { handler: async (row, body, ctx) => {
                if (!body.responseNotes) throw kit.httpError(400, 'responseNotes (the reason for declining) is required');
                return { status: 'declined', declinedAt: kit.nowIso(), declinedBy: ctx.actor.email, responseNotes: String(body.responseNotes).slice(0, 2000) };
            } },
            complete: { handler: async (row, body) => ({ status: 'completed', completedAt: kit.nowIso(), responseNotes: body.responseNotes || row.responseNotes || null, appointmentId: body.appointmentId || row.appointmentId || null }) },
            cancel:   { handler: async () => ({ status: 'cancelled', cancelledAt: kit.nowIso() }) }
        }
    },

    // ── Follow-ups ───────────────────────────────────────────────────────────
    'follow-ups': {
        label: 'Follow-up', entityType: 'FOLLOWUP', prefix: 'FOLLOWUP', idField: 'followUpId',
        fields: ['patientId', 'patientName', 'doctorId', 'doctorName', 'dueDate', 'reason', 'instructions', 'status', 'consultationId', 'appointmentId', 'outcome'],
        phi: ['patientName', 'reason', 'instructions', 'outcome'],
        required: ['patientId', 'patientName', 'dueDate', 'reason'],
        enums: { status: ['pending', 'scheduled', 'completed', 'missed', 'cancelled'] },
        rules: { dueDate: { type: 'date' }, reason: { maxLength: 1000 }, instructions: { maxLength: 3000 }, outcome: { maxLength: 3000 } },
        defaults: (ctx) => ({ status: 'pending', doctorId: ctx.actor.doctorId || null, doctorName: ctx.actor.name }),
        immutable: ['patientId'],
        transitions: { status: { pending: ['scheduled', 'completed', 'missed', 'cancelled'], scheduled: ['completed', 'missed', 'cancelled', 'pending'], missed: ['pending', 'scheduled', 'cancelled'], completed: [], cancelled: [] } },
        filters: ['status', 'patientId', 'doctorId'],
        dateField: 'dueDate', sortField: 'dueDate', sortDir: 'asc',
        roles: { read: CLINICAL, write: DOCTORS.concat(FRONTDESK) },
        scope: doctorScope(['doctorId']),
        lockedWhen: (row) => ['completed', 'cancelled'].includes(row.status),
        beforeCreate: async (item, ctx) => {
            // A doctor plans follow-ups for their own patients only.
            if (isDoctorOnly(ctx) && ctx.actor.doctorId) { item.doctorId = ctx.actor.doctorId; item.doctorName = ctx.actor.name; }
        },
        actions: {
            schedule: { handler: async (row, body) => {
                if (!body.appointmentId) throw kit.httpError(400, 'appointmentId is required');
                return { status: 'scheduled', appointmentId: String(body.appointmentId), scheduledAt: kit.nowIso() };
            } },
            complete: { handler: async (row, body) => ({ status: 'completed', completedAt: kit.nowIso(), outcome: body.outcome || row.outcome || null }) },
            missed:   { handler: async () => ({ status: 'missed', missedAt: kit.nowIso() }) },
            cancel:   { handler: async () => ({ status: 'cancelled', cancelledAt: kit.nowIso() }) }
        }
    },

    // ── Doctor leave ─────────────────────────────────────────────────────────
    'doctor-leave': {
        label: 'Leave record', entityType: 'DOCTOR_LEAVE', prefix: 'DOCLEAVE', idField: 'leaveId', dataClass: 'PII',
        fields: ['doctorId', 'doctorName', 'fromDate', 'toDate', 'leaveType', 'status', 'notes'],
        phi: ['notes'],
        required: ['doctorId', 'fromDate', 'toDate'],
        enums: { leaveType: ['annual', 'sick', 'conference', 'emergency', 'other'], status: ['pending', 'approved', 'rejected', 'cancelled'] },
        rules: { fromDate: { type: 'date' }, toDate: { type: 'date' }, notes: { maxLength: 1000 } },
        defaults: { status: 'pending', leaveType: 'annual' },
        initialStates: { status: ['pending', 'approved'] },      // an administrator may record leave that is already approved
        immutable: ['doctorId'],
        transitions: { status: { pending: ['approved', 'rejected', 'cancelled'], approved: ['cancelled'], rejected: [], cancelled: [] } },
        filters: ['status', 'doctorId', 'leaveType'],
        dateField: 'fromDate', sortField: 'fromDate', sortDir: 'desc',
        // A doctor may request their own leave; only Admin/Developers approve (see actions).
        roles: { read: CLINICAL, write: DOCTORS },
        scope: doctorScope(['doctorId']),
        beforeCreate: async (item, ctx) => {
            if (item.toDate < item.fromDate) throw kit.httpError(400, 'toDate cannot be before fromDate');
            const isAdmin = ctx.actor.groups.some(g => kit.ADMIN_GROUPS.includes(g));
            if (!isAdmin) {
                if (!ctx.actor.doctorId || !kit.sameId(item.doctorId, ctx.actor.doctorId)) throw kit.httpError(403, 'A doctor can only request leave for themselves');
                item.status = 'pending';                       // a doctor cannot self-approve
            }
        },
        beforeUpdate: async (row, patch, ctx) => {
            const isAdmin = ctx.actor.groups.some(g => kit.ADMIN_GROUPS.includes(g));
            if (!isAdmin && 'status' in patch && patch.status !== 'cancelled') throw kit.httpError(403, 'Only an administrator can approve or reject leave');
            const from = patch.fromDate || row.fromDate, to = patch.toDate || row.toDate;
            if (to < from) throw kit.httpError(400, 'toDate cannot be before fromDate');
        },
        actions: {
            approve: { roles: [], strict: false, handler: async (row, body, ctx) => {
                if (!ctx.actor.groups.some(g => kit.ADMIN_GROUPS.includes(g))) throw kit.httpError(403, 'Only an administrator can approve leave');
                return { status: 'approved', decidedAt: kit.nowIso(), decidedBy: ctx.actor.email };
            } },
            reject:  { roles: [], strict: false, handler: async (row, body, ctx) => {
                if (!ctx.actor.groups.some(g => kit.ADMIN_GROUPS.includes(g))) throw kit.httpError(403, 'Only an administrator can reject leave');
                return { status: 'rejected', decidedAt: kit.nowIso(), decidedBy: ctx.actor.email };
            } },
            cancel:  { handler: async () => ({ status: 'cancelled', cancelledAt: kit.nowIso() }) }
        }
    }
};

// GET /outpatient/summary — counters for the dashboard tiles.
async function summary(ctx) {
    const t = ctx.tools;
    const [wl, rf, fu] = await Promise.all([
        t.listEntity(ctx.tenantId, entities['waiting-list']),
        t.listEntity(ctx.tenantId, entities.referrals),
        t.listEntity(ctx.tenantId, entities['follow-ups'])
    ]);
    const mine = (def, rows) => (def.scope ? rows.filter(r => def.scope(r, ctx)) : rows);
    const d = today();
    return kit.res(200, {
        waiting:            mine(entities['waiting-list'], wl).filter(r => r.status === 'waiting').length,
        offered:            mine(entities['waiting-list'], wl).filter(r => r.status === 'offered').length,
        referralsOpen:      mine(entities.referrals, rf).filter(r => ['sent', 'accepted'].includes(r.status)).length,
        followUpsDue:       mine(entities['follow-ups'], fu).filter(r => r.status === 'pending' && r.dueDate <= d).length,
        followUpsUpcoming:  mine(entities['follow-ups'], fu).filter(r => r.status === 'pending' && r.dueDate > d).length
    });
}

exports.handler = kit.createHandler({
    module: 'outpatient',
    entities,
    custom: [{ method: 'GET', path: 'summary', roles: CLINICAL, handler: summary }]
});
exports._entities = entities;   // for unit tests
