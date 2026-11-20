'use strict';
// ─────────────────────────────────────────────────────────────────────────────
// akwadona-reports — management figures across the modules.
// Built on the module kit (ADR-017). Behaviour: AKW-FS-03 §14b.
//
// Real-life picture: the monthly sheet on the director's desk — how many
// patients, how full the wards, how long people waited, how much money came
// in. Only counts and sums: no patient name ever leaves this Lambda.
//
// Routes (all GET, all take ?from=YYYY-MM-DD&to=YYYY-MM-DD, default last 30 days)
//   /reports/activity    visits, stays, emergency, surgery, laboratory, radiology
//   /reports/occupancy   beds now, per ward
//   /reports/financial   invoiced, received, refunded, owed, insurance claims
//   /reports/workforce   staff numbers, leave, licences
//
// How it stays free of patient data: every row is read WITHOUT decrypting the
// patient fields (the entity views below list no patient field in `phi`).
// The one exception is the money lines inside invoices, which hold amounts.
// ─────────────────────────────────────────────────────────────────────────────
const kit = require('./module-kit');

const CLINICAL = ['Doctors', 'Nurses'];          // + Admin/Developers implicitly
const FINANCE = ['Billing'];
const HR = ['HR'];
const MAX_DAYS = 366;

// Read-only views. `phi: []` = nothing is decrypted; only plain attributes (status, dates, totals) are used.
const view = (entityType, prefix, phi) => ({ label: entityType, entityType, prefix, idField: 'id', phi: phi || [] });
const V = {
    patient: view('PATIENT', 'PATIENT'), appointment: view('APPOINTMENT', 'APPOINTMENT'), admission: view('ADMISSION', 'ADMISSION'),
    ward: view('WARD', 'WARD'), bed: view('BED', 'BED'), visit: view('ER_VISIT', 'ERVISIT'), surgery: view('SURGERY_CASE', 'SURGCASE'),
    lab: view('LAB_ORDER', 'LABORDER'), rad: view('RAD_ORDER', 'RADORDER'), claim: view('INS_CLAIM', 'INSCLAIM'),
    staff: view('STAFF', 'STAFF'), leave: view('STAFF_LEAVE', 'STAFFLEAVE'),
    // Amounts live inside the encrypted line lists of an invoice; the patient name is NOT decrypted.
    invoice: view('BILL', 'BILL', ['lines', 'payments', 'refunds'])
};

const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const day = (iso) => String(iso || '').slice(0, 10);
const hoursBetween = (a, b) => (Date.parse(b) - Date.parse(a)) / 3600000;
const avg = (list) => (list.length ? r2(list.reduce((s, x) => s + x, 0) / list.length) : null);
const median = (list) => { if (!list.length) return null; const s = list.slice().sort((a, b) => a - b); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : r2((s[m - 1] + s[m]) / 2); };
const tally = (rows, key) => rows.reduce((o, r) => { const k = r[key] === undefined || r[key] === null || r[key] === '' ? 'none' : String(r[key]); o[k] = (o[k] || 0) + 1; return o; }, {});

/** Reads and checks ?from / ?to. Dates are calendar days in UTC. */
function range(ctx) {
    const q = ctx.query || {};
    const to = kit.isBlank(q.to) ? kit.nowIso().slice(0, 10) : String(q.to);
    const from = kit.isBlank(q.from) ? new Date(Date.parse(to) - 29 * 86400000).toISOString().slice(0, 10) : String(q.from);
    const ok = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d));
    if (!ok(from) || !ok(to)) throw kit.httpError(400, 'from and to must be dates (YYYY-MM-DD)');
    if (to < from) throw kit.httpError(400, 'to cannot be before from');
    if ((Date.parse(to) - Date.parse(from)) / 86400000 > MAX_DAYS) throw kit.httpError(400, `A report can cover at most ${MAX_DAYS} days`);
    const within = (iso) => { const d = day(iso); return !!d && d >= from && d <= to; };
    return { from, to, within };
}
/** [{ date, count }] for every day of the range (days with nothing show 0). */
function series(rows, field, rg) {
    const counts = {};
    rows.forEach(r => { const d = day(r[field]); if (d) counts[d] = (counts[d] || 0) + 1; });
    const out = [];
    for (let t = Date.parse(rg.from); t <= Date.parse(rg.to); t += 86400000) { const d = new Date(t).toISOString().slice(0, 10); out.push({ date: d, count: counts[d] || 0 }); }
    return out;
}
const load = (ctx, v) => ctx.tools.listEntity(ctx.tenantId, v);

// GET /reports/activity
async function activity(ctx) {
    const rg = range(ctx);
    const [patients, appts, adm, visits, cases, lab, rad] = await Promise.all([V.patient, V.appointment, V.admission, V.visit, V.surgery, V.lab, V.rad].map(v => load(ctx, v)));
    const apptsIn = appts.filter(a => rg.within(a.date));
    const admitted = adm.filter(a => a.status !== 'cancelled' && rg.within(a.admittedAt));
    const discharged = adm.filter(a => a.status === 'discharged' && rg.within(a.dischargedAt));
    const visitsIn = visits.filter(v => rg.within(v.arrivalAt));
    const seen = visitsIn.filter(v => v.seenAt);
    const casesIn = cases.filter(c => rg.within(c.scheduledDate));
    const labIn = lab.filter(o => rg.within(o.orderedAt));
    const labDone = labIn.filter(o => o.status === 'verified' && o.verifiedAt);
    const radIn = rad.filter(o => rg.within(o.orderedAt));
    const radDone = radIn.filter(o => o.status === 'final' && o.signedAt);
    return kit.res(200, {
        from: rg.from, to: rg.to,
        newPatients: patients.filter(p => rg.within(p.createdAt || p.timestamp)).length,
        appointments: { total: apptsIn.length, byStatus: tally(apptsIn, 'status'), perDay: series(apptsIn, 'date', rg) },
        inpatient: {
            admissions: admitted.length, discharges: discharged.length, byType: tally(admitted, 'admissionType'), byDischargeType: tally(discharged, 'dischargeType'),
            averageStayDays: avg(discharged.map(a => hoursBetween(a.admittedAt, a.dischargedAt) / 24)), perDay: series(admitted, 'admittedAt', rg)
        },
        emergency: {
            visits: visitsIn.length, byTriageLevel: tally(visitsIn, 'triageLevel'), byOutcome: tally(visitsIn.filter(v => v.disposition), 'disposition'),
            leftWithoutBeingSeen: visitsIn.filter(v => v.status === 'left-without-being-seen').length,
            medianMinutesToDoctor: median(seen.map(v => Math.max(0, Math.round(hoursBetween(v.arrivalAt, v.seenAt) * 60)))), perDay: series(visitsIn, 'arrivalAt', rg)
        },
        surgery: { scheduled: casesIn.length, byStatus: tally(casesIn, 'status'), byPriority: tally(casesIn, 'priority') },
        laboratory: { orders: labIn.length, byStatus: tally(labIn, 'status'), verified: labDone.length, critical: labIn.filter(o => o.critical === true).length,
                      averageHoursToResult: avg(labDone.map(o => hoursBetween(o.orderedAt, o.verifiedAt))) },
        radiology: { orders: radIn.length, byStatus: tally(radIn, 'status'), byMachine: tally(radIn, 'modality'), signed: radDone.length, critical: radIn.filter(o => o.critical === true).length,
                     averageHoursToReport: avg(radDone.map(o => hoursBetween(o.orderedAt, o.signedAt))) }
    });
}

// GET /reports/occupancy — beds right now (a snapshot; the date range does not apply).
async function occupancy(ctx) {
    const [wards, beds, adm] = await Promise.all([V.ward, V.bed, V.admission].map(v => load(ctx, v)));
    const count = (list, s) => list.filter(b => b.status === s).length;
    const line = (list) => {
        const o = { beds: list.length, occupied: count(list, 'occupied'), available: count(list, 'available'), cleaning: count(list, 'cleaning'), maintenance: count(list, 'maintenance') };
        const usable = o.beds - o.maintenance;
        o.occupancyPct = usable > 0 ? Math.round((o.occupied / usable) * 100) : 0;
        return o;
    };
    const open = adm.filter(a => a.status === 'admitted');
    return kit.res(200, Object.assign({ at: kit.nowIso() }, line(beds), {
        patientsInBed: open.length,
        longestStayDays: open.length ? Math.floor(Math.max.apply(null, open.map(a => hoursBetween(a.admittedAt, kit.nowIso()) / 24))) : 0,
        wards: wards.map(w => Object.assign({ name: w.name, wardType: w.wardType, status: w.status }, line(beds.filter(b => kit.sameId(b.wardId, w.wardId)))))
    }));
}

// GET /reports/financial
async function financial(ctx) {
    const rg = range(ctx);
    const [invoices, claims] = await Promise.all([load(ctx, V.invoice), load(ctx, V.claim)]);
    const real = invoices.filter(i => i.status !== 'draft' && i.status !== 'void');
    const issued = real.filter(i => rg.within(i.issuedAt));
    const byMethod = {}; let received = 0, refunded = 0;
    for (const i of real) {
        for (const p of (i.payments || [])) if (rg.within(p.receivedAt)) { received += p.amount; byMethod[p.method] = r2((byMethod[p.method] || 0) + p.amount); }
        for (const p of (i.refunds || [])) if (rg.within(p.refundedAt)) refunded += p.amount;
    }
    const byGroup = {};
    for (const i of issued) for (const l of (i.lines || [])) byGroup[l.category || 'other'] = r2((byGroup[l.category || 'other'] || 0) + (l.lineTotal || 0));
    const today = kit.nowIso().slice(0, 10);
    const open = real.filter(i => i.balance > 0);
    const claimsIn = claims.filter(c => rg.within(c.createdAt));
    return kit.res(200, {
        from: rg.from, to: rg.to, currency: (real[0] && real[0].currency) || null,
        invoicesIssued: issued.length, invoiced: r2(issued.reduce((s, i) => s + (i.total || 0), 0)), discounts: r2(issued.reduce((s, i) => s + (i.discountAmount || 0), 0)),
        invoicedByGroup: byGroup,
        received: r2(received), receivedByMethod: byMethod, refunded: r2(refunded), netReceived: r2(received - refunded),
        owedNow: r2(open.reduce((s, i) => s + i.balance, 0)), overdueNow: r2(open.filter(i => i.dueDate && i.dueDate < today).reduce((s, i) => s + i.balance, 0)),
        voided: invoices.filter(i => i.status === 'void' && rg.within(i.voidedAt)).length,
        insurance: {
            claims: claimsIn.length, byStatus: tally(claimsIn, 'status'),
            claimed: r2(claimsIn.reduce((s, c) => s + (c.claimedAmount || 0), 0)), paidByPayers: r2(claimsIn.reduce((s, c) => s + (c.paidAmount || 0), 0)),
            waiting: r2(claims.filter(c => c.status === 'submitted').reduce((s, c) => s + (c.claimedAmount || 0), 0))
        }
    });
}

// GET /reports/workforce — a snapshot of today.
async function workforce(ctx) {
    const [staff, leave] = await Promise.all([load(ctx, V.staff), load(ctx, V.leave)]);
    const d = kit.nowIso().slice(0, 10); const soon = new Date(Date.now() + 60 * 86400000).toISOString().slice(0, 10);
    const active = staff.filter(s => s.status === 'active');
    return kit.res(200, {
        at: kit.nowIso(), activeStaff: active.length, byType: tally(active, 'staffType'), byContract: tally(active, 'contractType'), byDepartment: tally(active, 'department'),
        suspended: staff.filter(s => s.status === 'suspended').length,
        onLeaveToday: leave.filter(l => l.status === 'approved' && l.fromDate <= d && l.toDate >= d).length,
        leaveWaitingForDecision: leave.filter(l => l.status === 'pending').length,
        licencesExpired: active.filter(s => s.licenseExpiry && s.licenseExpiry < d).length,
        licencesExpiringIn60Days: active.filter(s => s.licenseExpiry && s.licenseExpiry >= d && s.licenseExpiry <= soon).length,
        contractsEndingIn60Days: active.filter(s => s.contractEndDate && s.contractEndDate >= d && s.contractEndDate <= soon).length
    });
}

exports.handler = kit.createHandler({
    module: 'reports',
    entities: {},
    custom: [
        { method: 'GET', path: 'activity',  roles: CLINICAL, handler: activity },
        { method: 'GET', path: 'occupancy', roles: CLINICAL, handler: occupancy },
        { method: 'GET', path: 'financial', roles: FINANCE,  handler: financial },
        { method: 'GET', path: 'workforce', roles: HR,       handler: workforce }
    ]
});
exports._views = V;                  // for unit tests
