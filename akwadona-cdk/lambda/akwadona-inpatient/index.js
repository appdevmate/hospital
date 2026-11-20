'use strict';
// ─────────────────────────────────────────────────────────────────────────────
// akwadona-inpatient — wards, beds, admissions, bed transfers, discharge.
// Built on the module kit (ADR-017). Behaviour: AKW-FS-03 §6b.
//
// Real-life picture: a hotel front desk. Wards are floors, beds are rooms.
// A room can be given to only one guest at a time (the "claim" below), must
// be cleaned before the next guest, and the desk always knows who is where.
//
// Entities
//   wards        WARD          a named group of beds                (admin sets up)
//   beds         BED           one bed; status is changed ONLY by this code
//   admissions   ADMISSION     one stay of one patient in one bed
//   transfers    BED_TRANSFER  read-only log, one row per bed move
//
// The one rule that must never break: two patients are never in the same bed.
// It is enforced by a conditional write on the bed row (status must be
// "available" at the instant we take it) — not by reading first and hoping.
// ─────────────────────────────────────────────────────────────────────────────
const kit = require('./module-kit');

const CLINICAL = ['Doctors', 'Nurses', 'Reception'];        // + Admin/Developers implicitly
const WARD_STAFF = ['Doctors', 'Nurses'];
const DOCTORS = ['Doctors'];
const ADMINS = kit.ADMINS_ONLY;

const BED_STATUSES = ['available', 'occupied', 'cleaning', 'maintenance'];
const bedPk = (id) => `BED#${kit.bareId(id)}`;
const patientPk = (id) => `PATIENT#${kit.bareId(id)}`;

// ── Entity definitions ───────────────────────────────────────────────────────
const WARD = {
    label: 'Ward', entityType: 'WARD', prefix: 'WARD', idField: 'wardId', dataClass: 'SYSTEM',
    fields: ['name', 'code', 'department', 'floor', 'wardType', 'genderPolicy', 'status', 'notes'],
    phi: [],
    required: ['name'],
    enums: { wardType: ['general', 'icu', 'nicu', 'maternity', 'paediatric', 'surgical', 'isolation', 'private', 'day-care'],
             genderPolicy: ['any', 'male', 'female'], status: ['active', 'closed'] },
    rules: { name: { maxLength: 100 }, code: { maxLength: 20 }, department: { maxLength: 100 }, floor: { maxLength: 20 }, notes: { maxLength: 1000 } },
    defaults: { wardType: 'general', genderPolicy: 'any', status: 'active' },
    filters: ['status', 'wardType', 'department'],
    sortField: 'name', sortDir: 'asc',
    roles: { read: CLINICAL, write: ADMINS },
    beforeCreate: async (item, ctx) => {
        const wards = await ctx.tools.listEntity(ctx.tenantId, WARD);
        if (wards.some(w => String(w.name).toLowerCase() === String(item.name).toLowerCase())) throw kit.httpError(409, 'A ward with this name already exists');
    },
    beforeDelete: async (row, ctx) => {
        const beds = await ctx.tools.listEntity(ctx.tenantId, BED);
        if (beds.some(b => kit.sameId(b.wardId, row.wardId))) throw kit.httpError(409, 'Remove or move the beds of this ward first');
    }
};

const BED = {
    label: 'Bed', entityType: 'BED', prefix: 'BED', idField: 'bedId', dataClass: 'SYSTEM',
    // `status` and `currentAdmissionId` are NOT in this list: a client can never set them.
    fields: ['wardId', 'bedNumber', 'bedType', 'notes'],
    phi: [],
    required: ['wardId', 'bedNumber'],
    enums: { bedType: ['standard', 'icu', 'isolation', 'cot', 'bariatric', 'day-care'], status: BED_STATUSES },
    rules: { bedNumber: { maxLength: 20 }, notes: { maxLength: 500 } },
    defaults: { bedType: 'standard', status: 'available', currentAdmissionId: null },
    immutable: ['wardId'],
    filters: ['status', 'wardId', 'bedType'],
    sort: (a, b) => (String(a.wardName || '') + '|' + String(a.bedNumber || '').padStart(8, '0')).localeCompare(String(b.wardName || '') + '|' + String(b.bedNumber || '').padStart(8, '0')),
    roles: { read: CLINICAL, write: ADMINS },
    beforeCreate: async (item, ctx) => {
        const { row: ward } = await ctx.tools.getEntity(ctx.tenantId, WARD, kit.bareId(item.wardId)).catch(() => { throw kit.httpError(400, 'Ward not found'); });
        if (ward.status !== 'active') throw kit.httpError(409, 'This ward is closed');
        item.wardId = ward.wardId; item.wardName = ward.name;
        const beds = await ctx.tools.listEntity(ctx.tenantId, BED);
        if (beds.some(b => kit.sameId(b.wardId, ward.wardId) && String(b.bedNumber).toLowerCase() === String(item.bedNumber).toLowerCase())) {
            throw kit.httpError(409, 'This ward already has a bed with that number');
        }
    },
    beforeUpdate: async (row, patch, ctx) => {
        if ('bedNumber' in patch && String(patch.bedNumber).toLowerCase() !== String(row.bedNumber).toLowerCase()) {
            const beds = await ctx.tools.listEntity(ctx.tenantId, BED);
            if (beds.some(b => kit.sameId(b.wardId, row.wardId) && String(b.bedNumber).toLowerCase() === String(patch.bedNumber).toLowerCase())) {
                throw kit.httpError(409, 'This ward already has a bed with that number');
            }
        }
    },
    beforeDelete: async (row) => {
        if (row.status === 'occupied') throw kit.httpError(409, 'An occupied bed cannot be deleted');
    },
    // Show who is in each occupied bed (the name lives, encrypted, on the admission).
    afterList: async (rows, ctx) => {
        if (!rows.some(r => r.status === 'occupied')) return rows;
        const adm = await ctx.tools.listEntity(ctx.tenantId, ADMISSION);
        const byId = new Map(adm.filter(a => a.status === 'admitted').map(a => [a.admissionId, a]));
        rows.forEach(r => { const a = r.currentAdmissionId && byId.get(r.currentAdmissionId); if (a) { r.patientName = a.patientName; r.admittedAt = a.admittedAt; } });
        return rows;
    },
    actions: {
        // Housekeeping finished.
        'mark-clean': { roles: WARD_STAFF, handler: async (row) => {
            if (row.status !== 'cleaning') throw kit.httpError(409, `Bed is "${row.status}", not waiting for cleaning`);
            return { status: 'available' };
        } },
        'maintenance': { roles: WARD_STAFF, handler: async (row, body) => {
            if (!['available', 'cleaning'].includes(row.status)) throw kit.httpError(409, `A bed that is "${row.status}" cannot go to maintenance`);
            return { status: 'maintenance', maintenanceReason: String(body.reason || '').slice(0, 300) || null };
        } },
        'back-in-service': { roles: WARD_STAFF, handler: async (row) => {
            if (row.status !== 'maintenance') throw kit.httpError(409, 'Bed is not in maintenance');
            return { status: 'available', maintenanceReason: null };
        } },
        // Safety valve for an administrator: free a bed that shows "occupied" although nobody is admitted to it.
        'release': { roles: ADMINS, handler: async (row, body, ctx) => {
            if (row.status !== 'occupied') throw kit.httpError(409, 'Bed is not occupied');
            const adm = await ctx.tools.listEntity(ctx.tenantId, ADMISSION);
            if (adm.some(a => a.status === 'admitted' && kit.sameId(a.bedId, row.bedId))) throw kit.httpError(409, 'A patient is admitted to this bed — discharge or transfer the patient instead');
            return { status: 'cleaning', currentAdmissionId: null };
        } }
    }
};

const ADMISSION = {
    label: 'Admission', entityType: 'ADMISSION', prefix: 'ADMISSION', idField: 'admissionId',
    // Ward, bed number, status and all discharge fields are set by the server only.
    fields: ['patientId', 'patientName', 'admittingDoctorId', 'admittingDoctorName', 'bedId', 'admissionType', 'admittedAt',
             'expectedDischargeDate', 'diagnosis', 'reason', 'notes', 'sourceVisitId'],
    phi: ['patientName', 'diagnosis', 'reason', 'notes', 'dischargeSummary', 'dischargeInstructions', 'cancelReason'],
    required: ['patientId', 'patientName', 'bedId', 'reason'],
    enums: { admissionType: ['elective', 'emergency', 'transfer-in', 'day-case'], status: ['admitted', 'discharged', 'cancelled'],
             dischargeType: ['routine', 'against-medical-advice', 'transfer-out', 'deceased', 'absconded'] },
    rules: { admittedAt: { type: 'datetime' }, expectedDischargeDate: { type: 'date' }, followUpDate: { type: 'date' },
             diagnosis: { maxLength: 2000 }, reason: { maxLength: 2000 }, notes: { maxLength: 3000 },
             dischargeSummary: { maxLength: 8000 }, dischargeInstructions: { maxLength: 4000 }, cancelReason: { maxLength: 500 } },
    defaults: (ctx) => ({ status: 'admitted', admissionType: 'elective', admittedAt: kit.nowIso(),
                          admittingDoctorId: ctx.actor.doctorId || null, admittingDoctorName: ctx.actor.doctorId ? ctx.actor.name : null }),
    immutable: ['patientId', 'bedId'],                       // a bed changes only through the transfer action
    transitions: { status: { admitted: ['discharged', 'cancelled'], discharged: [], cancelled: [] } },
    filters: ['status', 'wardId', 'bedId', 'patientId', 'admittingDoctorId', 'admissionType'],
    dateField: 'admittedAt', sortField: 'admittedAt', sortDir: 'desc',
    roles: { read: CLINICAL, write: CLINICAL },
    lockedWhen: (row) => row.status !== 'admitted',

    beforeCreate: async (item, ctx) => {
        const t = ctx.tools;
        if (Date.parse(item.admittedAt) > Date.now() + 5 * 60000) throw kit.httpError(400, 'admittedAt cannot be in the future');
        // The patient must be a patient of THIS hospital (another hospital's id reads as "not found").
        const { row: patient } = await t.getEntity(ctx.tenantId, PATIENT_REF, kit.bareId(item.patientId)).catch(() => { throw kit.httpError(400, 'Patient not found'); });
        item.priorPatientStatus = patient.status || null;         // restored if the admission is cancelled
        // One open stay per patient.
        const open = (await t.listEntity(ctx.tenantId, ADMISSION)).find(a => a.status === 'admitted' && kit.sameId(a.patientId, item.patientId));
        if (open) throw kit.httpError(409, `Patient is already admitted (${open.wardName || 'ward'}, bed ${open.bedNumber || '?'})`);

        const { row: bed } = await t.getEntity(ctx.tenantId, BED, kit.bareId(item.bedId)).catch(() => { throw kit.httpError(400, 'Bed not found'); });
        const { row: ward } = await t.getEntity(ctx.tenantId, WARD, kit.bareId(bed.wardId)).catch(() => { throw kit.httpError(409, 'The ward of this bed no longer exists'); });
        if (ward.status !== 'active') throw kit.httpError(409, 'This ward is closed');

        // Take the bed. Succeeds only if it is still "available" at this instant.
        const got = await t.setPlain(ctx.tenantId, bedPk(bed.bedId), { status: 'occupied', currentAdmissionId: item.admissionId }, 'status', 'available');
        if (!got) throw kit.httpError(409, `Bed ${bed.bedNumber} is not available`);
        item.bedId = bed.bedId; item.bedNumber = bed.bedNumber; item.wardId = ward.wardId; item.wardName = ward.name;
    },
    rollbackCreate: async (item, ctx) => {
        await ctx.tools.setPlain(ctx.tenantId, bedPk(item.bedId), { status: 'available', currentAdmissionId: null }, 'currentAdmissionId', item.admissionId);
    },

    // Keeps the bed, the transfer log and the patient card in step with the stay.
    afterWrite: async (now, before, ctx) => {
        const t = ctx.tools; const tenantId = ctx.tenantId;
        if (!before) {                                            // new admission
            await t.setPlain(tenantId, patientPk(now.patientId), { status: 'admitted', ward: String(now.wardName || '').toLowerCase(), bedNumber: now.bedNumber, admissionDate: String(now.admittedAt).slice(0, 10) });
            return;
        }
        if (before.status === 'admitted' && now.status !== 'admitted') {          // discharged or cancelled
            const next = now.status === 'cancelled' ? 'available' : 'cleaning';
            await t.setPlain(tenantId, bedPk(now.bedId), { status: next, currentAdmissionId: null }, 'currentAdmissionId', now.admissionId);
            await t.setPlain(tenantId, patientPk(now.patientId), { status: now.status === 'cancelled' ? (now.priorPatientStatus || null) : (now.dischargeType === 'deceased' ? 'dead' : 'discharged'), ward: null, bedNumber: null });
            if (now.status === 'discharged' && now.followUpDate) await createFollowUp(t, tenantId, ctx.actor, now);
            return;
        }
        if (!kit.sameId(before.bedId, now.bedId)) {                                // transferred
            await t.setPlain(tenantId, bedPk(before.bedId), { status: 'cleaning', currentAdmissionId: null }, 'currentAdmissionId', now.admissionId);
            await t.setPlain(tenantId, patientPk(now.patientId), { ward: String(now.wardName || '').toLowerCase(), bedNumber: now.bedNumber });
            const id = t.randomUUID(); const ts = kit.nowIso();
            await t.putEntity(tenantId, TRANSFER, {
                PK: `${TRANSFER.prefix}#${id}`, SK: 'PROFILE', EntityType: TRANSFER.entityType, tenantId, transferId: id, dataClass: 'PHI',
                admissionId: now.admissionId, patientId: now.patientId, patientName: now.patientName,
                fromBedId: before.bedId, fromBedNumber: before.bedNumber, fromWardName: before.wardName,
                toBedId: now.bedId, toBedNumber: now.bedNumber, toWardName: now.wardName,
                reason: now.lastTransferReason || null, transferredAt: ts, transferredBy: ctx.actor.email,
                createdAt: ts, updatedAt: ts, createdBy: ctx.actor.email, lastModifiedBy: ctx.actor.email
            }, null, true);
        }
    },

    actions: {
        // Move the patient to another bed (same or another ward).
        transfer: { roles: WARD_STAFF, handler: async (row, body, ctx) => {
            const t = ctx.tools;
            if (row.status !== 'admitted') throw kit.httpError(409, 'Only an admitted patient can be transferred');
            if (kit.isBlank(body.toBedId)) throw kit.httpError(400, 'toBedId is required');
            if (kit.sameId(body.toBedId, row.bedId)) throw kit.httpError(400, 'The patient is already in this bed');
            const { row: bed } = await t.getEntity(ctx.tenantId, BED, kit.bareId(body.toBedId)).catch(() => { throw kit.httpError(400, 'Bed not found'); });
            const { row: ward } = await t.getEntity(ctx.tenantId, WARD, kit.bareId(bed.wardId)).catch(() => { throw kit.httpError(409, 'The ward of this bed no longer exists'); });
            if (ward.status !== 'active') throw kit.httpError(409, 'This ward is closed');
            const got = await t.setPlain(ctx.tenantId, bedPk(bed.bedId), { status: 'occupied', currentAdmissionId: row.admissionId }, 'status', 'available');
            if (!got) throw kit.httpError(409, `Bed ${bed.bedNumber} is not available`);
            // If the stay cannot be saved (someone discharged the patient this very second), give the new bed back.
            ctx._undo = () => t.setPlain(ctx.tenantId, bedPk(bed.bedId), { status: 'available', currentAdmissionId: null }, 'currentAdmissionId', row.admissionId);
            return { bedId: bed.bedId, bedNumber: bed.bedNumber, wardId: ward.wardId, wardName: ward.name,
                     lastTransferAt: kit.nowIso(), lastTransferReason: String(body.reason || '').slice(0, 500) || null };
        } },

        // End the stay. The bed goes to "cleaning", never straight to "available".
        discharge: { roles: DOCTORS, handler: async (row, body, ctx) => {
            if (row.status !== 'admitted') throw kit.httpError(409, 'This admission is already closed');
            if (!ADMISSION.enums.dischargeType.includes(body.dischargeType)) throw kit.httpError(400, `dischargeType must be one of: ${ADMISSION.enums.dischargeType.join(', ')}`);
            if (kit.isBlank(body.dischargeSummary)) throw kit.httpError(400, 'dischargeSummary is required');
            if (!kit.isBlank(body.followUpDate) && String(body.followUpDate) < kit.nowIso().slice(0, 10)) throw kit.httpError(400, 'followUpDate is in the past');
            return { status: 'discharged', dischargedAt: kit.nowIso(), dischargedBy: ctx.actor.email, dischargedByName: ctx.actor.name,
                     dischargeType: body.dischargeType, dischargeSummary: String(body.dischargeSummary),
                     dischargeInstructions: body.dischargeInstructions ? String(body.dischargeInstructions) : null,
                     followUpDate: body.followUpDate || null };
        } },

        // The admission was entered by mistake. The bed is free again at once (nobody lay in it).
        cancel: { roles: WARD_STAFF, handler: async (row, body) => {
            if (row.status !== 'admitted') throw kit.httpError(409, 'This admission is already closed');
            if (kit.isBlank(body.reason)) throw kit.httpError(400, 'reason is required');
            return { status: 'cancelled', cancelledAt: kit.nowIso(), cancelReason: String(body.reason) };
        } }
    }
};

const TRANSFER = {
    label: 'Transfer', entityType: 'BED_TRANSFER', prefix: 'BEDTRANSFER', idField: 'transferId', readOnly: true,
    fields: [], phi: ['patientName', 'reason'],
    filters: ['admissionId', 'patientId'],
    dateField: 'transferredAt', sortField: 'transferredAt', sortDir: 'desc',
    roles: { read: CLINICAL }
};

// Read-only view of a patient row: used to check the patient exists in this hospital.
// `phi` is empty on purpose — nothing is decrypted, only plain attributes are read.
const PATIENT_REF = { label: 'Patient', entityType: 'PATIENT', prefix: 'PATIENT', idField: 'patientId', phi: [] };

// A discharge with a follow-up date drops a row into the outpatient follow-up list
// (same shape as akwadona-outpatient writes; keep `phi` identical to that definition).
const FOLLOWUP_REF = { label: 'Follow-up', entityType: 'FOLLOWUP', prefix: 'FOLLOWUP', idField: 'followUpId', phi: ['patientName', 'reason', 'instructions', 'outcome'] };
async function createFollowUp(t, tenantId, actor, adm) {
    const id = t.randomUUID(); const ts = kit.nowIso();
    await t.putEntity(tenantId, FOLLOWUP_REF, {
        PK: `${FOLLOWUP_REF.prefix}#${id}`, SK: 'PROFILE', EntityType: FOLLOWUP_REF.entityType, tenantId, followUpId: id, dataClass: 'PHI',
        patientId: adm.patientId, patientName: adm.patientName, doctorId: adm.admittingDoctorId || null, doctorName: adm.admittingDoctorName || null,
        dueDate: adm.followUpDate, reason: 'Follow-up after hospital discharge', instructions: adm.dischargeInstructions || null,
        status: 'pending', admissionId: adm.admissionId,
        createdAt: ts, updatedAt: ts, createdBy: actor.email, lastModifiedBy: actor.email
    }, null, true);
}

// GET /inpatient/summary — bed counters for the tiles, plus one line per ward.
async function summary(ctx) {
    const t = ctx.tools;
    const [wards, beds] = await Promise.all([t.listEntity(ctx.tenantId, WARD), t.listEntity(ctx.tenantId, BED)]);
    const count = (list, s) => list.filter(b => b.status === s).length;
    const line = (list) => ({ beds: list.length, occupied: count(list, 'occupied'), available: count(list, 'available'), cleaning: count(list, 'cleaning'), maintenance: count(list, 'maintenance') });
    const total = line(beds);
    const usable = total.beds - total.maintenance;
    return kit.res(200, Object.assign(total, {
        occupancyPct: usable > 0 ? Math.round((total.occupied / usable) * 100) : 0,
        wards: wards.map(w => Object.assign({ wardId: w.wardId, name: w.name, status: w.status }, line(beds.filter(b => kit.sameId(b.wardId, w.wardId)))))
    }));
}

const entities = { wards: WARD, beds: BED, admissions: ADMISSION, transfers: TRANSFER };

exports.handler = kit.createHandler({
    module: 'inpatient',
    entities,
    custom: [{ method: 'GET', path: 'summary', roles: CLINICAL, handler: summary }]
});
exports._entities = entities;   // for unit tests
