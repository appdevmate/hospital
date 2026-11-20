'use strict';
// ─────────────────────────────────────────────────────────────────────────────
// akwadona-hr — staff records, leave, shift roster, training and licence dates.
// Built on the module kit (ADR-017). Behaviour: AKW-FS-03 §15a.
//
// Real-life picture: the personnel office. One file per employee, a leave
// book, the duty roster on the wall, and a calendar of "whose licence runs
// out when" — because a nurse with an expired licence must not be on a ward.
//
// Entities
//   staff     STAFF           one employee file
//   leave     STAFF_LEAVE     pending → approved | rejected | cancelled
//   shifts    STAFF_SHIFT     who works where, on which date and shift
//   training  STAFF_TRAINING  courses and certificates with an expiry date
//
// Not here on purpose: salaries and bank details (payroll is a separate
// system; nothing financial about a person is stored).
// ─────────────────────────────────────────────────────────────────────────────
const kit = require('./module-kit');

const HR = ['HR'];                                            // + Admin/Developers implicitly
const EXPIRY_WARNING_DAYS = 60;
const SHIFTS = ['day', 'evening', 'night'];

// Row owned by akwadona-outpatient: approved leave of a doctor blocks appointments and operations.
const DOCTOR_LEAVE_REF = { label: 'Leave', entityType: 'DOCTOR_LEAVE', prefix: 'DOCLEAVE', idField: 'leaveId', phi: ['notes'] };

const today = () => kit.nowIso().slice(0, 10);
const plusDays = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
/** valid | expiring | expired | none — for a licence or a certificate. */
const expiryState = (date) => {
    if (kit.isBlank(date)) return 'none';
    if (date < today()) return 'expired';
    return date <= plusDays(EXPIRY_WARNING_DAYS) ? 'expiring' : 'valid';
};
const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000) + 1;      // both days count
const overlap = (aFrom, aTo, bFrom, bTo) => aFrom <= bTo && bFrom <= aTo;

// ── Staff ────────────────────────────────────────────────────────────────────
const STAFF = {
    label: 'Staff member', entityType: 'STAFF', prefix: 'STAFF', idField: 'staffId', dataClass: 'PII',
    // `status` is not in this list: it changes only through suspend / terminate / reinstate.
    fields: ['fullName', 'employeeNumber', 'jobTitle', 'department', 'staffType', 'email', 'phone', 'hireDate', 'contractType', 'contractEndDate',
             'licenseNumber', 'licenseExpiry', 'doctorId', 'emergencyContactName', 'emergencyContactPhone', 'address', 'notes'],
    phi: ['fullName', 'email', 'phone', 'licenseNumber', 'emergencyContactName', 'emergencyContactPhone', 'address', 'notes', 'statusReason'],
    required: ['fullName', 'employeeNumber', 'staffType'],
    enums: { staffType: ['doctor', 'nurse', 'technician', 'pharmacist', 'administrative', 'support', 'other'],
             contractType: ['full-time', 'part-time', 'contract', 'locum'], status: ['active', 'suspended', 'terminated'] },
    rules: { fullName: { maxLength: 150 }, employeeNumber: { maxLength: 30, pattern: /^[A-Za-z0-9._-]+$/ }, jobTitle: { maxLength: 100 }, department: { maxLength: 100 },
             email: { maxLength: 254, pattern: /^[^@\s]+@[^@\s]+\.[^@\s]+$/ }, phone: { maxLength: 20 }, hireDate: { type: 'date' }, contractEndDate: { type: 'date' },
             licenseNumber: { maxLength: 60 }, licenseExpiry: { type: 'date' }, emergencyContactName: { maxLength: 150 }, emergencyContactPhone: { maxLength: 20 },
             address: { maxLength: 500 }, notes: { maxLength: 2000 }, statusReason: { maxLength: 500 }, lastWorkingDay: { type: 'date' } },
    defaults: { status: 'active', contractType: 'full-time' },
    immutable: ['employeeNumber'],
    transitions: { status: { active: ['suspended', 'terminated'], suspended: ['active', 'terminated'], terminated: ['active'] } },
    filters: ['status', 'staffType', 'department', 'contractType', 'licenceState'],
    sortField: 'employeeNumber', sortDir: 'asc',
    roles: { read: HR, write: HR },
    beforeCreate: async (item, ctx) => {
        const all = await ctx.tools.listEntity(ctx.tenantId, STAFF);
        if (all.some(s => String(s.employeeNumber).toLowerCase() === String(item.employeeNumber).toLowerCase())) throw kit.httpError(409, 'This employee number is already used');
        if (item.contractEndDate && item.hireDate && item.contractEndDate < item.hireDate) throw kit.httpError(400, 'contractEndDate cannot be before hireDate');
        if (item.doctorId) item.doctorId = kit.bareId(item.doctorId);
    },
    beforeUpdate: async (row, patch) => {
        const m = Object.assign({}, row, patch);
        if (m.contractEndDate && m.hireDate && m.contractEndDate < m.hireDate) throw kit.httpError(400, 'contractEndDate cannot be before hireDate');
        if (patch.doctorId) patch.doctorId = kit.bareId(patch.doctorId);
    },
    // Worked out at read time: is the licence still good, and is the person on leave today?
    afterList: async (rows, ctx) => {
        const d = today();
        const leave = rows.length ? (await ctx.tools.listEntity(ctx.tenantId, LEAVE)).filter(l => l.status === 'approved' && l.fromDate <= d && l.toDate >= d) : [];
        rows.forEach(r => { r.licenceState = expiryState(r.licenseExpiry); r.onLeaveToday = leave.some(l => kit.sameId(l.staffId, r.staffId)); });
        return rows;
    },
    actions: {
        suspend: { handler: async (row, body, ctx) => {
            if (kit.isBlank(body.reason)) throw kit.httpError(400, 'reason is required');
            return { status: 'suspended', statusReason: String(body.reason), statusChangedAt: kit.nowIso(), statusChangedBy: ctx.actor.email };
        } },
        terminate: { handler: async (row, body, ctx) => {
            if (kit.isBlank(body.reason)) throw kit.httpError(400, 'reason is required');
            if (kit.isBlank(body.lastWorkingDay)) throw kit.httpError(400, 'lastWorkingDay is required');
            return { status: 'terminated', statusReason: String(body.reason), lastWorkingDay: body.lastWorkingDay, statusChangedAt: kit.nowIso(), statusChangedBy: ctx.actor.email };
        } },
        reinstate: { handler: async (row, body, ctx) => ({ status: 'active', statusReason: null, lastWorkingDay: null, statusChangedAt: kit.nowIso(), statusChangedBy: ctx.actor.email }) }
    }
};

/** Loads an active employee of this hospital and copies the name onto the record. */
async function attachStaff(item, ctx, mustBeActive) {
    const { row: s } = await ctx.tools.getEntity(ctx.tenantId, STAFF, kit.bareId(item.staffId)).catch(() => { throw kit.httpError(400, 'Staff member not found'); });
    if (mustBeActive && s.status !== 'active') throw kit.httpError(409, `${s.fullName} is ${s.status}`);
    item.staffId = s.staffId; item.staffName = s.fullName; item.department = item.department || s.department || null;
    return s;
}

// ── Leave ────────────────────────────────────────────────────────────────────
async function clashingLeave(ctx, staffId, from, to, selfId, states) {
    return (await ctx.tools.listEntity(ctx.tenantId, LEAVE)).find(l => kit.sameId(l.staffId, staffId) && !kit.sameId(l.leaveId, selfId) && states.includes(l.status) && overlap(from, to, l.fromDate, l.toDate));
}
const LEAVE = {
    label: 'Leave request', entityType: 'STAFF_LEAVE', prefix: 'STAFFLEAVE', idField: 'leaveId', dataClass: 'PII',
    fields: ['staffId', 'fromDate', 'toDate', 'leaveType', 'notes'],
    phi: ['staffName', 'notes', 'decisionReason'],
    required: ['staffId', 'fromDate', 'toDate'],
    enums: { leaveType: ['annual', 'sick', 'maternity', 'unpaid', 'study', 'emergency', 'other'], status: ['pending', 'approved', 'rejected', 'cancelled'] },
    rules: { fromDate: { type: 'date' }, toDate: { type: 'date' }, notes: { maxLength: 1000 }, decisionReason: { maxLength: 500 } },
    defaults: { status: 'pending', leaveType: 'annual' },
    immutable: ['staffId'],
    transitions: { status: { pending: ['approved', 'rejected', 'cancelled'], approved: ['cancelled'], rejected: [], cancelled: [] } },
    filters: ['status', 'staffId', 'leaveType'],
    dateField: 'fromDate', sortField: 'fromDate', sortDir: 'desc',
    roles: { read: HR, write: HR },
    lockedWhen: (row) => ['rejected', 'cancelled'].includes(row.status),
    beforeCreate: async (item, ctx) => {
        if (item.toDate < item.fromDate) throw kit.httpError(400, 'toDate cannot be before fromDate');
        const s = await attachStaff(item, ctx, true);
        const clash = await clashingLeave(ctx, s.staffId, item.fromDate, item.toDate, null, ['pending', 'approved']);
        if (clash) throw kit.httpError(409, `${s.fullName} already has leave from ${clash.fromDate} to ${clash.toDate} (${clash.status})`);
        item.days = daysBetween(item.fromDate, item.toDate);
        item.doctorId = s.doctorId || null;
    },
    beforeUpdate: async (row, patch, ctx) => {
        if (row.status !== 'pending') throw kit.httpError(409, 'Only a pending request can be edited');
        const from = patch.fromDate || row.fromDate, to = patch.toDate || row.toDate;
        if (to < from) throw kit.httpError(400, 'toDate cannot be before fromDate');
        const clash = await clashingLeave(ctx, row.staffId, from, to, row.leaveId, ['pending', 'approved']);
        if (clash) throw kit.httpError(409, `There is already leave from ${clash.fromDate} to ${clash.toDate} (${clash.status})`);
        patch.days = daysBetween(from, to);
    },
    actions: {
        approve: { handler: async (row, body, ctx) => {
            if (row.status !== 'pending') throw kit.httpError(409, 'Only a pending request can be approved');
            const shifts = (await ctx.tools.listEntity(ctx.tenantId, SHIFT)).filter(s => kit.sameId(s.staffId, row.staffId) && s.shiftDate >= row.fromDate && s.shiftDate <= row.toDate);
            if (shifts.length) throw kit.httpError(409, `${shifts.length} shift(s) are planned in these dates — move them first`);
            return { status: 'approved', decidedAt: kit.nowIso(), decidedBy: ctx.actor.email, decidedByName: ctx.actor.name };
        } },
        reject: { handler: async (row, body, ctx) => {
            if (row.status !== 'pending') throw kit.httpError(409, 'Only a pending request can be rejected');
            if (kit.isBlank(body.reason)) throw kit.httpError(400, 'reason is required');
            return { status: 'rejected', decisionReason: String(body.reason), decidedAt: kit.nowIso(), decidedBy: ctx.actor.email };
        } },
        cancel: { handler: async (row, body, ctx) => ({ status: 'cancelled', cancelledAt: kit.nowIso(), cancelledBy: ctx.actor.email }) }
    },
    // A doctor's approved leave also blocks appointments and operations (the outpatient "doctor leave" list).
    afterWrite: async (now, before, ctx) => {
        if (!before || !now.doctorId) return;
        const t = ctx.tools;
        if (before.status !== 'approved' && now.status === 'approved') {
            const id = t.randomUUID(); const ts = kit.nowIso();
            await t.putEntity(ctx.tenantId, DOCTOR_LEAVE_REF, {
                PK: `${DOCTOR_LEAVE_REF.prefix}#${id}`, SK: 'PROFILE', EntityType: DOCTOR_LEAVE_REF.entityType, tenantId: ctx.tenantId, leaveId: id, dataClass: 'PII',
                doctorId: now.doctorId, doctorName: now.staffName, fromDate: now.fromDate, toDate: now.toDate,
                leaveType: ['annual', 'sick', 'emergency'].includes(now.leaveType) ? now.leaveType : 'other', status: 'approved', hrLeaveId: now.leaveId,
                decidedAt: ts, decidedBy: ctx.actor.email, createdAt: ts, updatedAt: ts, createdBy: ctx.actor.email, lastModifiedBy: ctx.actor.email
            }, null, true);
        }
        if (before.status === 'approved' && now.status === 'cancelled') {
            const linked = (await t.listEntity(ctx.tenantId, DOCTOR_LEAVE_REF)).filter(l => l.hrLeaveId === now.leaveId && l.status === 'approved');
            for (const l of linked) await t.setPlain(ctx.tenantId, `${DOCTOR_LEAVE_REF.prefix}#${l.leaveId}`, { status: 'cancelled', cancelledAt: kit.nowIso() }, 'status', 'approved');
        }
    }
};

// ── Shift roster ─────────────────────────────────────────────────────────────
async function checkShift(ctx, s, self) {
    const staff = await attachStaff(s, ctx, true);
    if (expiryState(staff.licenseExpiry) === 'expired') throw kit.httpError(409, `${staff.fullName}'s licence expired on ${staff.licenseExpiry}`);
    const away = await clashingLeave(ctx, staff.staffId, s.shiftDate, s.shiftDate, null, ['approved']);
    if (away) throw kit.httpError(409, `${staff.fullName} is on leave from ${away.fromDate} to ${away.toDate}`);
    const same = (await ctx.tools.listEntity(ctx.tenantId, SHIFT)).filter(x => kit.sameId(x.staffId, staff.staffId) && x.shiftDate === s.shiftDate && !kit.sameId(x.shiftId, self));
    if (same.some(x => x.shift === s.shift)) throw kit.httpError(409, `${staff.fullName} already has the ${s.shift} shift on ${s.shiftDate}`);
    if (same.length >= 2) throw kit.httpError(409, `${staff.fullName} already has two shifts on ${s.shiftDate}`);
}
const SHIFT = {
    label: 'Shift', entityType: 'STAFF_SHIFT', prefix: 'STAFFSHIFT', idField: 'shiftId', dataClass: 'PII',
    fields: ['staffId', 'shiftDate', 'shift', 'location', 'notes'],
    phi: ['staffName', 'notes'],
    required: ['staffId', 'shiftDate', 'shift'],
    enums: { shift: SHIFTS },
    rules: { shiftDate: { type: 'date' }, location: { maxLength: 100 }, notes: { maxLength: 500 } },
    immutable: ['staffId'],
    filters: ['staffId', 'shiftDate', 'shift', 'location'],
    dateField: 'shiftDate',
    sort: (a, b) => (String(a.shiftDate) + SHIFTS.indexOf(a.shift)).localeCompare(String(b.shiftDate) + SHIFTS.indexOf(b.shift)),
    roles: { read: HR.concat(['Nurses', 'Doctors']), write: HR, remove: HR },
    beforeCreate: async (item, ctx) => { await checkShift(ctx, item, null); },
    beforeUpdate: async (row, patch, ctx) => { await checkShift(ctx, Object.assign({}, row, patch), row.shiftId); }
};

// ── Training and certificates ────────────────────────────────────────────────
const TRAINING = {
    label: 'Training record', entityType: 'STAFF_TRAINING', prefix: 'STAFFTRAIN', idField: 'trainingId', dataClass: 'PII',
    fields: ['staffId', 'courseName', 'provider', 'completedOn', 'expiresOn', 'certificateRef', 'notes'],
    phi: ['staffName', 'notes'],
    required: ['staffId', 'courseName', 'completedOn'],
    rules: { courseName: { maxLength: 200 }, provider: { maxLength: 150 }, completedOn: { type: 'date' }, expiresOn: { type: 'date' }, certificateRef: { maxLength: 100 }, notes: { maxLength: 1000 } },
    immutable: ['staffId'],
    filters: ['staffId', 'state'],
    dateField: 'completedOn', sortField: 'expiresOn', sortDir: 'asc',
    roles: { read: HR, write: HR },
    beforeCreate: async (item, ctx) => {
        if (item.completedOn > today()) throw kit.httpError(400, 'completedOn cannot be in the future');
        if (item.expiresOn && item.expiresOn < item.completedOn) throw kit.httpError(400, 'expiresOn cannot be before completedOn');
        await attachStaff(item, ctx, false);
    },
    afterList: async (rows) => { rows.forEach(r => { r.state = expiryState(r.expiresOn); }); return rows; }
};

// GET /hr/summary — the tiles on the screen.
async function summary(ctx) {
    const t = ctx.tools; const d = today();
    const [staff, leave, training] = await Promise.all([t.listEntity(ctx.tenantId, STAFF), t.listEntity(ctx.tenantId, LEAVE), t.listEntity(ctx.tenantId, TRAINING)]);
    const active = staff.filter(s => s.status === 'active');
    const activeIds = new Set(active.map(s => s.staffId));
    return kit.res(200, {
        activeStaff:        active.length,
        onLeaveToday:       leave.filter(l => l.status === 'approved' && l.fromDate <= d && l.toDate >= d && activeIds.has(l.staffId)).length,
        leaveToDecide:      leave.filter(l => l.status === 'pending').length,
        licencesExpiring:   active.filter(s => expiryState(s.licenseExpiry) === 'expiring').length,
        licencesExpired:    active.filter(s => expiryState(s.licenseExpiry) === 'expired').length,
        trainingExpiring:   training.filter(x => activeIds.has(x.staffId) && ['expiring', 'expired'].includes(expiryState(x.expiresOn))).length
    });
}

const entities = { staff: STAFF, leave: LEAVE, shifts: SHIFT, training: TRAINING };

exports.handler = kit.createHandler({
    module: 'hr',
    entities,
    custom: [{ method: 'GET', path: 'summary', roles: HR, handler: summary }]
});
exports._entities = entities;        // for unit tests
exports._EXPIRY_WARNING_DAYS = EXPIRY_WARNING_DAYS;
