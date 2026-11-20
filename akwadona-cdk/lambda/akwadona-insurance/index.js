'use strict';
// ─────────────────────────────────────────────────────────────────────────────
// akwadona-insurance — payers, patient policies, eligibility checks,
// pre-authorisations, claims.
// Built on the module kit (ADR-017). Behaviour: AKW-FS-03 §13b.
//
// Real-life picture: three questions asked in order.
//   1. Eligibility     "Is this person covered today?"
//   2. Pre-authorisation "May we do this expensive thing and will you pay?"
//   3. Claim           "We did it. Here is the bill."
//
// Entities
//   payers       INS_PAYER        insurance companies
//   policies     INS_POLICY       which patient is covered by which payer
//   eligibility  INS_ELIGIBILITY  one coverage check (append-only)
//   preauths     INS_PREAUTH      request → submitted → approved / denied
//   claims       INS_CLAIM        draft → submitted → paid / partially-paid / denied
//
// Link to the insurance company: CONNECTOR STUB (payerConnector below). The
// hospital works the whole process here and types the payer's answer in;
// when an electronic link (portal API / EDI) is contracted, only the three
// connector functions change.
// ─────────────────────────────────────────────────────────────────────────────
const kit = require('./module-kit');

const BILLING = ['Billing'];
const DESK = ['Billing', 'Reception'];                       // + Admin/Developers implicitly
const CLINICAL_AND_BILLING = ['Billing', 'Doctors'];

// Rows owned by akwadona-billing (read-only here; `phi` must match that module).
const INVOICE_REF = { label: 'Invoice', entityType: 'BILL', prefix: 'BILL', idField: 'invoiceId',
    phi: ['patientName', 'lines', 'notes', 'discountReason', 'voidReason', 'payments', 'refunds'] };
const PATIENT_REF = { label: 'Patient', entityType: 'PATIENT', prefix: 'PATIENT', idField: 'patientId', phi: [] };

// ── Connector stub ───────────────────────────────────────────────────────────
const payerConnector = {
    name: 'not-connected',
    async checkEligibility(/* policy, serviceDate */) { return { status: 'skipped', detail: 'no payer link configured — answer is from the dates on the policy only' }; },
    async submitPreauth(/* preauth */)                { return { status: 'skipped', detail: 'no payer link configured — submit on the payer portal and record the reference here' }; },
    async submitClaim(/* claim */)                    { return { status: 'skipped', detail: 'no payer link configured — submit on the payer portal and record the reference here' }; }
};

const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const today = () => kit.nowIso().slice(0, 10);

// ── Payers ───────────────────────────────────────────────────────────────────
const PAYER = {
    label: 'Payer', entityType: 'INS_PAYER', prefix: 'INSPAYER', idField: 'payerId', dataClass: 'SYSTEM',
    fields: ['name', 'code', 'payerType', 'contactEmail', 'contactPhone', 'claimChannel', 'notes', 'status'],
    phi: [],
    required: ['name'],
    enums: { payerType: ['private', 'government', 'tpa', 'self-funded', 'other'], claimChannel: ['portal', 'email', 'edi', 'paper'], status: ['active', 'inactive'] },
    rules: { name: { maxLength: 150 }, code: { maxLength: 30 }, contactEmail: { maxLength: 254, pattern: /^[^@\s]+@[^@\s]+\.[^@\s]+$/ }, contactPhone: { maxLength: 20 }, notes: { maxLength: 1000 } },
    defaults: { payerType: 'private', claimChannel: 'portal', status: 'active' },
    filters: ['status', 'payerType'],
    sortField: 'name', sortDir: 'asc',
    roles: { read: DESK.concat(['Doctors']), write: BILLING },
    beforeCreate: async (item, ctx) => {
        const all = await ctx.tools.listEntity(ctx.tenantId, PAYER);
        if (all.some(p => String(p.name).toLowerCase() === String(item.name).toLowerCase())) throw kit.httpError(409, 'A payer with this name already exists');
    },
    beforeDelete: async (row, ctx) => {
        const pol = await ctx.tools.listEntity(ctx.tenantId, POLICY);
        if (pol.some(p => kit.sameId(p.payerId, row.payerId))) throw kit.httpError(409, 'This payer still has policies');
    }
};

// ── Policies ─────────────────────────────────────────────────────────────────
function checkPolicyDates(p) {
    if (p.validFrom && p.validTo && p.validTo < p.validFrom) throw kit.httpError(400, 'validTo cannot be before validFrom');
}
const POLICY = {
    label: 'Policy', entityType: 'INS_POLICY', prefix: 'INSPOLICY', idField: 'policyId',
    fields: ['patientId', 'patientName', 'payerId', 'memberId', 'planName', 'coveragePercent', 'copayAmount', 'annualLimit', 'validFrom', 'validTo', 'priority', 'status', 'notes'],
    phi: ['patientName', 'memberId', 'notes'],
    required: ['patientId', 'patientName', 'payerId', 'memberId', 'validFrom'],
    enums: { priority: ['primary', 'secondary'], status: ['active', 'inactive'] },
    rules: { memberId: { maxLength: 60 }, planName: { maxLength: 150 }, coveragePercent: { type: 'number', min: 0, max: 100 }, copayAmount: { type: 'number', min: 0, max: 1000000 },
             annualLimit: { type: 'number', min: 0, max: 100000000 }, validFrom: { type: 'date' }, validTo: { type: 'date' }, notes: { maxLength: 1000 } },
    defaults: { coveragePercent: 100, copayAmount: 0, priority: 'primary', status: 'active' },
    immutable: ['patientId'],
    filters: ['status', 'patientId', 'payerId', 'priority'],
    sortField: 'createdAt', sortDir: 'desc',
    roles: { read: DESK.concat(['Doctors']), write: DESK },
    beforeCreate: async (item, ctx) => {
        const t = ctx.tools;
        await t.getEntity(ctx.tenantId, PATIENT_REF, kit.bareId(item.patientId)).catch(() => { throw kit.httpError(400, 'Patient not found'); });
        const { row: payer } = await t.getEntity(ctx.tenantId, PAYER, kit.bareId(item.payerId)).catch(() => { throw kit.httpError(400, 'Payer not found'); });
        if (payer.status !== 'active') throw kit.httpError(409, 'This payer is inactive');
        item.payerId = payer.payerId; item.payerName = payer.name;
        checkPolicyDates(item);
    },
    beforeUpdate: async (row, patch, ctx) => {
        checkPolicyDates(Object.assign({}, row, patch));
        if ('payerId' in patch && !kit.sameId(patch.payerId, row.payerId)) {
            const { row: payer } = await ctx.tools.getEntity(ctx.tenantId, PAYER, kit.bareId(patch.payerId)).catch(() => { throw kit.httpError(400, 'Payer not found'); });
            patch.payerId = payer.payerId; patch.payerName = payer.name;
        }
    }
};

/** Load a policy of this hospital and copy the facts every later record needs. */
async function attachPolicy(item, ctx) {
    const { row: pol } = await ctx.tools.getEntity(ctx.tenantId, POLICY, kit.bareId(item.policyId)).catch(() => { throw kit.httpError(400, 'Policy not found'); });
    Object.assign(item, { policyId: pol.policyId, patientId: pol.patientId, patientName: pol.patientName, payerId: pol.payerId, payerName: pol.payerName, memberId: pol.memberId });
    return pol;
}
/** The answer the dates on the policy give. The payer's own answer needs the connector. */
function localEligibility(pol, serviceDate) {
    if (pol.status !== 'active') return { result: 'not-eligible', reason: 'The policy is marked inactive' };
    if (pol.validFrom && serviceDate < pol.validFrom) return { result: 'not-eligible', reason: `Cover starts on ${pol.validFrom}` };
    if (pol.validTo && serviceDate > pol.validTo) return { result: 'not-eligible', reason: `Cover ended on ${pol.validTo}` };
    return { result: 'eligible', reason: null };
}

// ── Eligibility checks (append-only) ─────────────────────────────────────────
const ELIGIBILITY = {
    label: 'Eligibility check', entityType: 'INS_ELIGIBILITY', prefix: 'INSELIG', idField: 'checkId',
    fields: ['policyId', 'serviceDate', 'notes'],
    phi: ['patientName', 'memberId', 'notes'],
    required: ['policyId'],
    rules: { serviceDate: { type: 'date' }, notes: { maxLength: 500 } },
    defaults: () => ({ serviceDate: today() }),
    filters: ['patientId', 'payerId', 'policyId', 'result'],
    dateField: 'serviceDate', sortField: 'createdAt', sortDir: 'desc',
    roles: { read: DESK.concat(['Doctors']), write: DESK },
    lockedWhen: () => true,                                    // a check is a record of what was known at that moment
    beforeCreate: async (item, ctx) => {
        const pol = await attachPolicy(item, ctx);
        const local = localEligibility(pol, item.serviceDate);
        const live = await payerConnector.checkEligibility(pol, item.serviceDate).catch(() => ({ status: 'failed' }));
        Object.assign(item, { result: local.result, reason: local.reason, coveragePercent: pol.coveragePercent ?? null, copayAmount: pol.copayAmount ?? null,
            source: 'policy-dates', payerConfirmation: live.status === 'confirmed' ? 'confirmed' : 'not-connected',
            checkedBy: ctx.actor.email, checkedByName: ctx.actor.name, checkedAt: kit.nowIso() });
    }
};

// ── Pre-authorisations ───────────────────────────────────────────────────────
const PREAUTH = {
    label: 'Pre-authorisation', entityType: 'INS_PREAUTH', prefix: 'INSPREAUTH', idField: 'preauthId',
    fields: ['policyId', 'serviceDescription', 'diagnosis', 'estimatedAmount', 'requestedByDoctorName', 'plannedDate', 'notes'],
    phi: ['patientName', 'memberId', 'serviceDescription', 'diagnosis', 'notes', 'denialReason'],
    required: ['policyId', 'serviceDescription', 'estimatedAmount'],
    enums: { status: ['draft', 'submitted', 'approved', 'partially-approved', 'denied', 'cancelled', 'expired'] },
    rules: { serviceDescription: { maxLength: 2000 }, diagnosis: { maxLength: 1000 }, estimatedAmount: { type: 'number', min: 0, max: 100000000 }, approvedAmount: { type: 'number', min: 0, max: 100000000 },
             plannedDate: { type: 'date' }, validUntil: { type: 'date' }, notes: { maxLength: 2000 }, denialReason: { maxLength: 1000 },
             payerReference: { maxLength: 100 }, authorizationNumber: { maxLength: 100 } },
    defaults: { status: 'draft' },
    immutable: ['policyId'],
    transitions: { status: {
        'draft': ['submitted', 'cancelled'], 'submitted': ['approved', 'partially-approved', 'denied', 'cancelled'],
        'approved': ['expired'], 'partially-approved': ['expired'], 'denied': [], 'cancelled': [], 'expired': []
    } },
    filters: ['status', 'patientId', 'payerId', 'policyId'],
    sortField: 'createdAt', sortDir: 'desc',
    roles: { read: DESK.concat(['Doctors']), write: CLINICAL_AND_BILLING },
    lockedWhen: (row) => row.status !== 'draft',
    beforeCreate: async (item, ctx) => {
        const pol = await attachPolicy(item, ctx);
        const e = localEligibility(pol, item.plannedDate || today());
        if (e.result !== 'eligible') throw kit.httpError(409, `The policy does not cover that date: ${e.reason}`);
        item.requestedBy = ctx.actor.email;
        if (!item.requestedByDoctorName && ctx.actor.doctorId) item.requestedByDoctorName = ctx.actor.name;
    },
    actions: {
        submit: { roles: BILLING, allowWhenLocked: true, handler: async (row, body, ctx) => {
            if (row.status !== 'draft') throw kit.httpError(409, 'Only a draft can be submitted');
            const sent = await payerConnector.submitPreauth(row).catch(() => ({ status: 'failed' }));
            return { status: 'submitted', submittedAt: kit.nowIso(), submittedBy: ctx.actor.email, submissionChannel: sent.status === 'sent' ? 'electronic' : 'manual',
                     payerReference: body.payerReference ? String(body.payerReference) : null };
        } },
        // Type in the payer's answer.
        approve: { roles: BILLING, allowWhenLocked: true, handler: async (row, body, ctx) => {
            if (row.status !== 'submitted') throw kit.httpError(409, 'Only a submitted request can be answered');
            const amount = r2(kit.isBlank(body.approvedAmount) ? row.estimatedAmount : body.approvedAmount);
            if (!Number.isFinite(amount) || amount <= 0) throw kit.httpError(400, 'approvedAmount must be more than zero');
            if (amount > row.estimatedAmount) throw kit.httpError(400, 'approvedAmount cannot be more than the amount asked for');
            if (kit.isBlank(body.authorizationNumber)) throw kit.httpError(400, 'authorizationNumber is required');
            if (!kit.isBlank(body.validUntil) && String(body.validUntil) < today()) throw kit.httpError(400, 'validUntil is in the past');
            return { status: amount < row.estimatedAmount ? 'partially-approved' : 'approved', approvedAmount: amount, authorizationNumber: String(body.authorizationNumber),
                     validUntil: body.validUntil || null, decidedAt: kit.nowIso(), recordedBy: ctx.actor.email };
        } },
        deny: { roles: BILLING, allowWhenLocked: true, handler: async (row, body, ctx) => {
            if (row.status !== 'submitted') throw kit.httpError(409, 'Only a submitted request can be answered');
            if (kit.isBlank(body.reason)) throw kit.httpError(400, 'reason is required');
            return { status: 'denied', denialReason: String(body.reason), decidedAt: kit.nowIso(), recordedBy: ctx.actor.email };
        } },
        cancel: { roles: CLINICAL_AND_BILLING, allowWhenLocked: true, handler: async (row, body, ctx) => {
            if (!['draft', 'submitted'].includes(row.status)) throw kit.httpError(409, 'This request has already been answered');
            return { status: 'cancelled', cancelledAt: kit.nowIso(), cancelledBy: ctx.actor.email };
        } }
    }
};

// ── Claims ───────────────────────────────────────────────────────────────────
const CLAIM = {
    label: 'Claim', entityType: 'INS_CLAIM', prefix: 'INSCLAIM', idField: 'claimId',
    fields: ['policyId', 'invoiceId', 'preauthId', 'claimedAmount', 'notes'],
    phi: ['patientName', 'memberId', 'notes', 'denialReason'],
    required: ['policyId', 'invoiceId'],
    enums: { status: ['draft', 'submitted', 'paid', 'partially-paid', 'denied', 'cancelled'] },
    rules: { claimedAmount: { type: 'number', min: 0, max: 100000000 }, paidAmount: { type: 'number', min: 0, max: 100000000 }, notes: { maxLength: 2000 },
             denialReason: { maxLength: 1000 }, denialCode: { maxLength: 50 }, payerReference: { maxLength: 100 }, remittanceReference: { maxLength: 100 } },
    defaults: { status: 'draft' },
    immutable: ['policyId', 'invoiceId'],
    transitions: { status: {
        'draft': ['submitted', 'cancelled'], 'submitted': ['paid', 'partially-paid', 'denied', 'cancelled'],
        'denied': ['submitted', 'cancelled'],                   // appeal / resubmit
        'paid': [], 'partially-paid': [], 'cancelled': []
    } },
    filters: ['status', 'patientId', 'payerId', 'policyId', 'invoiceId'],
    sortField: 'createdAt', sortDir: 'desc',
    roles: { read: DESK, write: BILLING },
    lockedWhen: (row) => row.status !== 'draft',
    beforeCreate: async (item, ctx) => {
        const t = ctx.tools;
        const pol = await attachPolicy(item, ctx);
        const { row: inv } = await t.getEntity(ctx.tenantId, INVOICE_REF, kit.bareId(item.invoiceId)).catch(() => { throw kit.httpError(400, 'Invoice not found'); });
        if (!kit.sameId(inv.patientId, pol.patientId)) throw kit.httpError(400, 'The invoice and the policy belong to different patients');
        if (!['issued', 'partially-paid'].includes(inv.status)) throw kit.httpError(409, 'Only an issued invoice with a balance can be claimed');
        const open = (await t.listEntity(ctx.tenantId, CLAIM)).find(c => kit.sameId(c.invoiceId, inv.invoiceId) && kit.sameId(c.policyId, pol.policyId) && !['denied', 'cancelled'].includes(c.status));
        if (open) throw kit.httpError(409, 'This invoice already has a claim on this policy');
        // Default: the covered share of the invoice, after the patient's co-payment.
        const covered = r2(Math.max(0, (inv.total - (Number(pol.copayAmount) || 0)) * ((pol.coveragePercent ?? 100) / 100)));
        const asked = kit.isBlank(item.claimedAmount) ? covered : r2(item.claimedAmount);
        if (!(asked > 0)) throw kit.httpError(400, 'claimedAmount must be more than zero');
        if (asked > inv.total) throw kit.httpError(400, 'claimedAmount cannot be more than the invoice total');
        Object.assign(item, { invoiceId: inv.invoiceId, invoiceNumber: inv.invoiceNumber, invoiceTotal: inv.total, currency: inv.currency, claimedAmount: asked, patientShare: r2(inv.total - asked) });
        if (!kit.isBlank(item.preauthId)) {
            const { row: pa } = await t.getEntity(ctx.tenantId, PREAUTH, kit.bareId(item.preauthId)).catch(() => { throw kit.httpError(400, 'Pre-authorisation not found'); });
            if (!kit.sameId(pa.policyId, pol.policyId)) throw kit.httpError(400, 'That pre-authorisation belongs to another policy');
            if (!['approved', 'partially-approved'].includes(pa.status)) throw kit.httpError(409, 'That pre-authorisation was not approved');
            item.preauthId = pa.preauthId; item.authorizationNumber = pa.authorizationNumber || null;
        }
    },
    actions: {
        submit: { roles: BILLING, allowWhenLocked: true, repeatable: true, handler: async (row, body, ctx) => {
            if (!['draft', 'denied'].includes(row.status)) throw kit.httpError(409, 'Only a draft or a denied claim can be submitted');
            const sent = await payerConnector.submitClaim(row).catch(() => ({ status: 'failed' }));
            return { status: 'submitted', submittedAt: kit.nowIso(), submittedBy: ctx.actor.email, submissionChannel: sent.status === 'sent' ? 'electronic' : 'manual',
                     payerReference: body.payerReference ? String(body.payerReference) : (row.payerReference || null), submissions: (Number(row.submissions) || 0) + 1 };
        } },
        // The payer paid (all or part). The money itself is recorded on the invoice in Billing with method "insurance".
        'record-payment': { roles: BILLING, allowWhenLocked: true, handler: async (row, body, ctx) => {
            if (row.status !== 'submitted') throw kit.httpError(409, 'Only a submitted claim can be paid');
            const amount = r2(body.paidAmount);
            if (!Number.isFinite(amount) || amount <= 0) throw kit.httpError(400, 'paidAmount must be more than zero');
            if (amount > row.claimedAmount) throw kit.httpError(400, 'paidAmount cannot be more than the claimed amount');
            return { status: amount < row.claimedAmount ? 'partially-paid' : 'paid', paidAmount: amount, shortfall: r2(row.claimedAmount - amount),
                     remittanceReference: body.remittanceReference ? String(body.remittanceReference) : null, paidAt: kit.nowIso(), recordedBy: ctx.actor.email };
        } },
        deny: { roles: BILLING, allowWhenLocked: true, handler: async (row, body, ctx) => {
            if (row.status !== 'submitted') throw kit.httpError(409, 'Only a submitted claim can be denied');
            if (kit.isBlank(body.reason)) throw kit.httpError(400, 'reason is required');
            return { status: 'denied', denialReason: String(body.reason), denialCode: body.denialCode ? String(body.denialCode) : null, deniedAt: kit.nowIso(), recordedBy: ctx.actor.email };
        } },
        cancel: { roles: BILLING, allowWhenLocked: true, handler: async (row, body, ctx) => {
            if (!['draft', 'submitted', 'denied'].includes(row.status)) throw kit.httpError(409, 'A paid claim cannot be cancelled');
            return { status: 'cancelled', cancelledAt: kit.nowIso(), cancelledBy: ctx.actor.email };
        } }
    }
};

// GET /insurance/summary — the tiles on the screen.
async function summary(ctx) {
    const t = ctx.tools;
    const [pol, pa, cl] = await Promise.all([t.listEntity(ctx.tenantId, POLICY), t.listEntity(ctx.tenantId, PREAUTH), t.listEntity(ctx.tenantId, CLAIM)]);
    const d = today();
    return kit.res(200, {
        activePolicies:   pol.filter(p => localEligibility(p, d).result === 'eligible').length,
        preauthsWaiting:  pa.filter(p => p.status === 'submitted').length,
        claimsToSubmit:   cl.filter(c => c.status === 'draft').length,
        claimsWaiting:    cl.filter(c => c.status === 'submitted').length,
        claimsDenied:     cl.filter(c => c.status === 'denied').length,
        amountWaiting:    r2(cl.filter(c => c.status === 'submitted').reduce((s, c) => s + (c.claimedAmount || 0), 0))
    });
}

const entities = { payers: PAYER, policies: POLICY, eligibility: ELIGIBILITY, preauths: PREAUTH, claims: CLAIM };

exports.handler = kit.createHandler({
    module: 'insurance',
    entities,
    custom: [{ method: 'GET', path: 'summary', roles: DESK, handler: summary }]
});
exports._entities = entities;        // for unit tests
exports._connector = payerConnector;
