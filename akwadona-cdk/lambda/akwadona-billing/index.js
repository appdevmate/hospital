'use strict';
// ─────────────────────────────────────────────────────────────────────────────
// akwadona-billing — price list, invoices, payments, refunds, patient balances.
// Built on the module kit (ADR-017). Behaviour: AKW-FS-03 §13a.
//
// Real-life picture: a shop till. The price list is the shelf labels; an
// invoice is the receipt roll for one customer; every payment and refund is
// a line on that same roll, so the roll always adds up. Nothing is ever
// rubbed out: a wrong invoice is voided, a wrong payment is refunded.
//
// Entities
//   price-list  PRICE_ITEM  what things cost
//   invoices    BILL        one bill for one patient; payments and refunds live INSIDE it
// Read-only views (worked out from the invoices)
//   payments, refunds, balances, summary
//
// Why payments live inside the invoice row: one row = one write = it either
// happens completely or not at all. An invoice can never say "paid 100" while
// the payment line is missing.
//
// Card data: this module never stores card numbers. A reference that looks
// like one is refused. Card terminals / online gateways are not connected
// (CONNECTOR STUB: paymentGateway below).
// ─────────────────────────────────────────────────────────────────────────────
const kit = require('./module-kit');

const BILLING = ['Billing'];
const CASHIERS = ['Billing', 'Reception'];                   // + Admin/Developers implicitly
const CURRENCY = process.env.BILLING_CURRENCY || 'QAR';
const DUE_DAYS = parseInt(process.env.BILLING_DUE_DAYS || '30', 10);
// A refund above this amount needs an administrator (two people for large money going out).
const REFUND_ADMIN_LIMIT = Number(process.env.BILLING_REFUND_ADMIN_LIMIT || '1000');
const MAX_LINES = 100;
const MAX_PAYMENTS = 200;

const PATIENT_REF = { label: 'Patient', entityType: 'PATIENT', prefix: 'PATIENT', idField: 'patientId', phi: [] };

// ── Connector stub ───────────────────────────────────────────────────────────
const paymentGateway = {
    name: 'not-connected',
    async charge(/* invoice, amount */) { return { status: 'skipped', detail: 'no payment gateway configured' }; }
};

const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const isAdmin = (ctx) => ctx.actor.groups.some(g => kit.ADMIN_GROUPS.includes(g));
const year = () => kit.nowIso().slice(0, 4);

// ── Price list ───────────────────────────────────────────────────────────────
const PRICE = {
    label: 'Price', entityType: 'PRICE_ITEM', prefix: 'PRICE', idField: 'priceItemId', dataClass: 'SYSTEM',
    fields: ['code', 'name', 'category', 'unitPrice', 'taxPercent', 'status'],
    phi: [],
    required: ['code', 'name', 'unitPrice'],
    enums: { category: ['consultation', 'laboratory', 'radiology', 'procedure', 'surgery', 'bed-day', 'pharmacy', 'supply', 'other'], status: ['active', 'inactive'] },
    rules: { code: { maxLength: 30 }, name: { maxLength: 200 }, unitPrice: { type: 'number', min: 0, max: 10000000 }, taxPercent: { type: 'number', min: 0, max: 100 } },
    defaults: { category: 'other', taxPercent: 0, status: 'active' },
    filters: ['status', 'category'],
    sortField: 'name', sortDir: 'asc',
    roles: { read: CASHIERS, write: BILLING },
    beforeCreate: async (item, ctx) => {
        const all = await ctx.tools.listEntity(ctx.tenantId, PRICE);
        if (all.some(p => String(p.code).toLowerCase() === String(item.code).toLowerCase())) throw kit.httpError(409, 'A price with this code already exists');
        item.currency = CURRENCY;
    }
};

// ── Invoice maths ────────────────────────────────────────────────────────────
/** Check the lines, take prices from the price list, and work out every total. Mutates `inv`. */
async function price(inv, ctx) {
    const lines = inv.lines;
    if (!Array.isArray(lines) || !lines.length) throw kit.httpError(400, 'An invoice needs at least one line');
    if (lines.length > MAX_LINES) throw kit.httpError(400, `An invoice can have at most ${MAX_LINES} lines`);
    const catalogue = new Map((await ctx.tools.listEntity(ctx.tenantId, PRICE)).map(p => [p.priceItemId, p]));
    const out = [];
    for (const [i, raw] of lines.entries()) {
        const n = i + 1;
        if (!raw || typeof raw !== 'object') throw kit.httpError(400, `Line ${n} is not valid`);
        const qty = Number(raw.quantity === undefined || raw.quantity === null || raw.quantity === '' ? 1 : raw.quantity);
        if (!Number.isFinite(qty) || qty <= 0 || qty > 10000) throw kit.httpError(400, `Line ${n}: quantity must be between 0 and 10,000`);
        let line;
        if (!kit.isBlank(raw.priceItemId)) {
            // A price-list line: the price comes from the list, never from the request.
            const p = catalogue.get(kit.bareId(raw.priceItemId));
            if (!p) throw kit.httpError(400, `Line ${n}: price-list item not found`);
            if (p.status !== 'active') throw kit.httpError(409, `Line ${n}: "${p.name}" is no longer on the price list`);
            line = { priceItemId: p.priceItemId, code: p.code, description: p.name, category: p.category, unitPrice: r2(p.unitPrice), taxPercent: Number(p.taxPercent) || 0 };
        } else {
            // A free-text line (something not on the list).
            if (kit.isBlank(raw.description)) throw kit.httpError(400, `Line ${n}: choose a price-list item or type a description`);
            const up = Number(raw.unitPrice);
            if (!Number.isFinite(up) || up < 0 || up > 10000000) throw kit.httpError(400, `Line ${n}: unitPrice must be zero or more`);
            const tp = Number(raw.taxPercent || 0);
            if (!Number.isFinite(tp) || tp < 0 || tp > 100) throw kit.httpError(400, `Line ${n}: taxPercent must be between 0 and 100`);
            line = { priceItemId: null, code: null, description: String(raw.description).slice(0, 200), category: 'other', unitPrice: r2(up), taxPercent: tp };
        }
        line.quantity = qty;
        line.lineTotal = r2(qty * line.unitPrice);
        out.push(line);
    }
    const subtotal = r2(out.reduce((s, l) => s + l.lineTotal, 0));
    const discount = r2(inv.discountAmount || 0);
    if (discount < 0) throw kit.httpError(400, 'discountAmount cannot be negative');
    if (discount > subtotal) throw kit.httpError(400, 'discountAmount cannot be more than the subtotal');
    if (discount > 0 && kit.isBlank(inv.discountReason)) throw kit.httpError(400, 'discountReason is required when a discount is given');
    // Tax is charged on what is left after the discount, line by line.
    const keep = subtotal > 0 ? (subtotal - discount) / subtotal : 0;
    const tax = r2(out.reduce((s, l) => s + l.lineTotal * keep * (l.taxPercent / 100), 0));
    inv.lines = out;
    inv.subtotal = subtotal; inv.discountAmount = discount; inv.taxAmount = tax;
    inv.total = r2(subtotal - discount + tax);
    settle(inv);
}
/** paid / refunded / balance / status from the payment and refund lines. Mutates `inv`. */
function settle(inv) {
    const paid = r2((inv.payments || []).reduce((s, p) => s + p.amount, 0));
    const refunded = r2((inv.refunds || []).reduce((s, p) => s + p.amount, 0));
    inv.paidAmount = paid; inv.refundedAmount = refunded;
    inv.balance = r2(inv.total - (paid - refunded));
    return inv;
}
const statusFor = (inv) => {
    const net = r2(inv.paidAmount - inv.refundedAmount);
    if (net <= 0) return 'issued';
    return net >= inv.total ? 'paid' : 'partially-paid';
};
/** 13–19 digits in a row (spaces and dashes ignored) looks like a card number. We never store those. */
const looksLikeCard = (s) => /\d{13,19}/.test(String(s || '').replace(/[\s-]/g, ''));

// ── Invoices ─────────────────────────────────────────────────────────────────
const INVOICE = {
    label: 'Invoice', entityType: 'BILL', prefix: 'BILL', idField: 'invoiceId',
    // Totals, number, status, payments and refunds are worked out by the server only.
    fields: ['patientId', 'patientName', 'lines', 'discountAmount', 'discountReason', 'dueDate', 'notes', 'admissionId'],
    phi: ['patientName', 'lines', 'notes', 'discountReason', 'voidReason', 'payments', 'refunds'],
    required: ['patientId', 'patientName', 'lines'],
    enums: { status: ['draft', 'issued', 'partially-paid', 'paid', 'void'] },
    rules: { discountAmount: { type: 'number', min: 0 }, discountReason: { maxLength: 300 }, dueDate: { type: 'date' }, notes: { maxLength: 2000 }, voidReason: { maxLength: 500 } },
    defaults: { status: 'draft', discountAmount: 0 },
    immutable: ['patientId'],
    transitions: { status: {
        'draft':          ['issued', 'void'],
        'issued':         ['partially-paid', 'paid', 'void'],
        'partially-paid': ['paid', 'issued'],
        'paid':           ['partially-paid', 'issued'],          // a refund moves it back
        'void': []
    } },
    filters: ['status', 'patientId', 'admissionId'],
    dateField: 'issuedAt', sortField: 'createdAt', sortDir: 'desc',
    roles: { read: CASHIERS, write: BILLING },
    lockedWhen: (row) => row.status === 'void',
    beforeCreate: async (item, ctx) => {
        await ctx.tools.getEntity(ctx.tenantId, PATIENT_REF, kit.bareId(item.patientId)).catch(() => { throw kit.httpError(400, 'Patient not found'); });
        item.currency = CURRENCY; item.payments = []; item.refunds = [];
        await price(item, ctx);
    },
    beforeUpdate: async (row, patch, ctx) => {
        // An issued invoice is a legal document: it is corrected by void + new invoice, not by editing.
        if (row.status !== 'draft') throw kit.httpError(409, 'Only a draft invoice can be edited. Void it and write a new one.');
        const merged = Object.assign({}, row, patch);
        await price(merged, ctx);
        for (const f of ['lines', 'subtotal', 'discountAmount', 'taxAmount', 'total', 'paidAmount', 'refundedAmount', 'balance']) patch[f] = merged[f];
    },
    actions: {
        // Give the invoice its number and hand it to the patient.
        issue: { roles: BILLING, handler: async (row, body, ctx) => {
            if (row.status !== 'draft') throw kit.httpError(409, 'Only a draft invoice can be issued');
            if (!(row.total > 0)) throw kit.httpError(400, 'An invoice with a total of zero cannot be issued');
            const n = await ctx.tools.nextNumber(ctx.tenantId, 'INVOICE');
            const now = kit.nowIso();
            return { status: 'issued', invoiceNumber: `INV-${year()}-${String(n).padStart(6, '0')}`, issuedAt: now, issuedBy: ctx.actor.email,
                     dueDate: row.dueDate || new Date(Date.now() + DUE_DAYS * 86400000).toISOString().slice(0, 10) };
        } },

        // Take money. Never more than what is owed.
        pay: { roles: CASHIERS, repeatable: true, handler: async (row, body, ctx) => {
            if (!['issued', 'partially-paid'].includes(row.status)) throw kit.httpError(409, `An invoice that is "${row.status}" cannot take a payment`);
            const amount = r2(body.amount);
            if (!Number.isFinite(amount) || amount <= 0) throw kit.httpError(400, 'amount must be more than zero');
            if (amount > row.balance) throw kit.httpError(400, `amount is more than the balance (${row.balance.toFixed(2)} ${row.currency})`);
            const method = body.method || 'cash';
            if (!['cash', 'card', 'bank-transfer', 'cheque', 'insurance', 'other'].includes(method)) throw kit.httpError(400, 'method must be one of: cash, card, bank-transfer, cheque, insurance, other');
            if (looksLikeCard(body.reference)) throw kit.httpError(400, 'Do not type a card number. Enter the terminal slip or authorisation number only.');
            if ((row.payments || []).length >= MAX_PAYMENTS) throw kit.httpError(409, 'This invoice has too many payment lines');
            const n = await ctx.tools.nextNumber(ctx.tenantId, 'RECEIPT');
            const line = { paymentId: ctx.tools.randomUUID(), receiptNumber: `RCT-${year()}-${String(n).padStart(6, '0')}`, amount, method,
                           reference: body.reference ? String(body.reference).slice(0, 100) : null, receivedAt: kit.nowIso(), receivedBy: ctx.actor.email, receivedByName: ctx.actor.name };
            const next = settle(Object.assign({}, row, { payments: (row.payments || []).concat([line]) }));
            return { payments: next.payments, paidAmount: next.paidAmount, refundedAmount: next.refundedAmount, balance: next.balance, status: statusFor(next), lastPaymentAt: line.receivedAt };
        } },

        // Give money back. Never more than what was taken.
        refund: { roles: BILLING, repeatable: true, handler: async (row, body, ctx) => {
            if (!['partially-paid', 'paid'].includes(row.status)) throw kit.httpError(409, 'There is nothing to refund on this invoice');
            const amount = r2(body.amount);
            if (!Number.isFinite(amount) || amount <= 0) throw kit.httpError(400, 'amount must be more than zero');
            const refundable = r2(row.paidAmount - row.refundedAmount);
            if (amount > refundable) throw kit.httpError(400, `amount is more than what can be refunded (${refundable.toFixed(2)} ${row.currency})`);
            if (kit.isBlank(body.reason)) throw kit.httpError(400, 'reason is required');
            if (amount > REFUND_ADMIN_LIMIT && !isAdmin(ctx)) throw kit.httpError(403, `A refund above ${REFUND_ADMIN_LIMIT} ${row.currency} needs an administrator`);
            if (looksLikeCard(body.reference)) throw kit.httpError(400, 'Do not type a card number.');
            const line = { refundId: ctx.tools.randomUUID(), amount, method: body.method || 'cash', reason: String(body.reason).slice(0, 500),
                           reference: body.reference ? String(body.reference).slice(0, 100) : null, refundedAt: kit.nowIso(), refundedBy: ctx.actor.email, refundedByName: ctx.actor.name };
            const next = settle(Object.assign({}, row, { refunds: (row.refunds || []).concat([line]) }));
            return { refunds: next.refunds, paidAmount: next.paidAmount, refundedAmount: next.refundedAmount, balance: next.balance, status: statusFor(next), lastRefundAt: line.refundedAt };
        } },

        // Cancel the invoice. Not possible while money is held against it — refund first.
        void: { roles: BILLING, handler: async (row, body, ctx) => {
            if (!['draft', 'issued'].includes(row.status)) throw kit.httpError(409, 'Refund the payments before voiding this invoice');
            if (kit.isBlank(body.reason)) throw kit.httpError(400, 'reason is required');
            return { status: 'void', voidReason: String(body.reason), voidedAt: kit.nowIso(), voidedBy: ctx.actor.email, balance: 0 };
        } }
    }
};

// ── Read-only views ──────────────────────────────────────────────────────────
const live = async (ctx) => (await ctx.tools.listEntity(ctx.tenantId, INVOICE)).filter(i => i.status !== 'void' && i.status !== 'draft');
const inRange = (iso, q) => (kit.isBlank(q.from) || String(iso).slice(0, 10) >= q.from) && (kit.isBlank(q.to) || String(iso).slice(0, 10) <= q.to);

// GET /billing/payments?from=&to=&method=&patientId=
async function payments(ctx) {
    const out = [];
    for (const inv of await live(ctx)) {
        if (!kit.isBlank(ctx.query.patientId) && !kit.sameId(inv.patientId, ctx.query.patientId)) continue;
        for (const p of (inv.payments || [])) {
            if (!inRange(p.receivedAt, ctx.query)) continue;
            if (!kit.isBlank(ctx.query.method) && p.method !== ctx.query.method) continue;
            out.push(Object.assign({ invoiceId: inv.invoiceId, invoiceNumber: inv.invoiceNumber, patientId: inv.patientId, patientName: inv.patientName, currency: inv.currency }, p));
        }
    }
    out.sort((a, b) => String(b.receivedAt).localeCompare(String(a.receivedAt)));
    return kit.res(200, out);
}
// GET /billing/refunds?from=&to=&patientId=
async function refunds(ctx) {
    const out = [];
    for (const inv of await live(ctx)) {
        if (!kit.isBlank(ctx.query.patientId) && !kit.sameId(inv.patientId, ctx.query.patientId)) continue;
        for (const p of (inv.refunds || [])) {
            if (!inRange(p.refundedAt, ctx.query)) continue;
            out.push(Object.assign({ invoiceId: inv.invoiceId, invoiceNumber: inv.invoiceNumber, patientId: inv.patientId, patientName: inv.patientName, currency: inv.currency }, p));
        }
    }
    out.sort((a, b) => String(b.refundedAt).localeCompare(String(a.refundedAt)));
    return kit.res(200, out);
}
// GET /billing/balances — who owes what, largest first.
async function balances(ctx) {
    const today = kit.nowIso().slice(0, 10);
    const by = new Map();
    for (const inv of await live(ctx)) {
        if (!(inv.balance > 0)) continue;
        const k = kit.bareId(inv.patientId);
        const b = by.get(k) || { patientId: inv.patientId, patientName: inv.patientName, currency: inv.currency, invoices: 0, outstanding: 0, overdue: 0, oldestDueDate: null };
        b.invoices++; b.outstanding = r2(b.outstanding + inv.balance);
        if (inv.dueDate && inv.dueDate < today) b.overdue = r2(b.overdue + inv.balance);
        if (inv.dueDate && (!b.oldestDueDate || inv.dueDate < b.oldestDueDate)) b.oldestDueDate = inv.dueDate;
        by.set(k, b);
    }
    return kit.res(200, [...by.values()].sort((a, b) => b.outstanding - a.outstanding));
}
// GET /billing/summary — the tiles on the screen.
async function summary(ctx) {
    const all = await ctx.tools.listEntity(ctx.tenantId, INVOICE);
    const today = kit.nowIso().slice(0, 10);
    const open = all.filter(i => ['issued', 'partially-paid'].includes(i.status));
    const sumToday = (list, key, at) => r2(all.reduce((s, i) => s + (i[list] || []).filter(p => String(p[at]).slice(0, 10) === today).reduce((x, p) => x + p[key], 0), 0));
    return kit.res(200, {
        drafts:           all.filter(i => i.status === 'draft').length,
        unpaidInvoices:   open.length,
        outstanding:      r2(open.reduce((s, i) => s + i.balance, 0)),
        overdue:          r2(open.filter(i => i.dueDate && i.dueDate < today).reduce((s, i) => s + i.balance, 0)),
        receivedToday:    sumToday('payments', 'amount', 'receivedAt'),
        refundedToday:    sumToday('refunds', 'amount', 'refundedAt'),
        currency:         CURRENCY
    });
}

const entities = { 'price-list': PRICE, invoices: INVOICE };

exports.handler = kit.createHandler({
    module: 'billing',
    entities,
    custom: [
        { method: 'GET', path: 'summary',  roles: CASHIERS, handler: summary },
        { method: 'GET', path: 'payments', roles: CASHIERS, handler: payments },
        { method: 'GET', path: 'refunds',  roles: BILLING,  handler: refunds },
        { method: 'GET', path: 'balances', roles: CASHIERS, handler: balances }
    ]
});
exports._entities = entities;        // for unit tests
exports._gateway = paymentGateway;
exports._REFUND_ADMIN_LIMIT = REFUND_ADMIN_LIMIT;
