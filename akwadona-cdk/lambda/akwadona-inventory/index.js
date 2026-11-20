'use strict';
// ─────────────────────────────────────────────────────────────────────────────
// akwadona-inventory — general (non-pharmacy) stock: items, suppliers,
// department requisitions, purchase orders, goods receipt, stock movements.
// Built on the module kit (ADR-017). Behaviour: AKW-FS-03 §10c.
//
// Real-life picture: the hospital store room. Departments hand in a request
// slip (requisition); the storekeeper issues from the shelf; when a shelf
// runs low the storekeeper writes a purchase order; a manager approves it;
// when the boxes arrive they are counted in. Every change to a shelf is
// written in a ledger that is never edited (stock movements).
//
// Medicines are NOT here — they stay in the pharmacy module (§10), which has
// its own batch and expiry rules.
//
// Entities
//   items            INV_ITEM         one stock item; `onHand` changes ONLY through this code
//   suppliers        INV_SUPPLIER
//   requisitions     INV_REQUISITION  submitted → approved → fulfilled | rejected | cancelled
//   purchase-orders  INV_PO           draft → approved → ordered → partially-received → received | cancelled
//   movements        INV_MOVEMENT     read-only ledger
//
// Supplier link (sending the order by e-mail / EDI): CONNECTOR STUB
// (supplierConnector below). "Ordered" means a person sent it.
// ─────────────────────────────────────────────────────────────────────────────
const kit = require('./module-kit');

const STORES = ['Stores'];
const REQUESTERS = ['Stores', 'Nurses', 'Doctors', 'LabTechs', 'Radiologists', 'Pharmacists', 'Reception'];   // + Admin/Developers implicitly
const ADMINS = kit.ADMINS_ONLY;
const MAX_LINES = 100;

const supplierConnector = {
    name: 'not-connected',
    async sendOrder(/* po */) { return { status: 'skipped', detail: 'no supplier link configured — send the order yourself' }; }
};

const itemPk = (id) => `INVITEM#${kit.bareId(id)}`;
const isAdmin = (ctx) => ctx.actor.groups.some(g => kit.ADMIN_GROUPS.includes(g));
const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const qtyOf = (v, what) => {
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0 || n > 1000000 || !Number.isInteger(n)) throw kit.httpError(400, `${what}: quantity must be a whole number above zero`);
    return n;
};

// ── Ledger ───────────────────────────────────────────────────────────────────
const MOVEMENT = {
    label: 'Stock movement', entityType: 'INV_MOVEMENT', prefix: 'INVMOVE', idField: 'movementId', readOnly: true, dataClass: 'SYSTEM',
    fields: [], phi: [],
    filters: ['itemId', 'movementType', 'department', 'reference'],
    dateField: 'at', sortField: 'at', sortDir: 'desc',
    roles: { read: STORES }
};
async function ledger(ctx, item, movementType, quantity, balanceAfter, extra) {
    const t = ctx.tools; const id = t.randomUUID(); const ts = kit.nowIso();
    await t.putEntity(ctx.tenantId, MOVEMENT, Object.assign({
        PK: `${MOVEMENT.prefix}#${id}`, SK: 'PROFILE', EntityType: MOVEMENT.entityType, tenantId: ctx.tenantId, movementId: id, dataClass: 'SYSTEM',
        itemId: item.itemId, itemName: item.name, sku: item.sku, unit: item.unit || null, movementType, quantity, balanceAfter,
        at: ts, by: ctx.actor.email, byName: ctx.actor.name, createdAt: ts, updatedAt: ts, createdBy: ctx.actor.email, lastModifiedBy: ctx.actor.email
    }, extra || {}), null, true);
}

/**
 * Change the quantity on the shelf by `delta` (negative = take out) — safely.
 * The write succeeds only if the shelf still holds what we just read, so two
 * people issuing the last box at the same moment cannot both get it. Retries
 * a few times when someone else was faster. Returns the new quantity.
 */
async function moveStock(ctx, itemId, delta, movementType, extra) {
    const t = ctx.tools;
    for (let attempt = 0; attempt < 5; attempt++) {
        const { row: item } = await t.getEntity(ctx.tenantId, ITEM, kit.bareId(itemId)).catch(() => { throw kit.httpError(400, 'Item not found'); });
        const have = Number(item.onHand) || 0;
        const next = have + delta;
        if (next < 0) throw kit.httpError(409, `Not enough "${item.name}" in stock (have ${have}, need ${-delta})`);
        const ok = await t.setPlain(ctx.tenantId, itemPk(item.itemId), { onHand: next, lastMovementAt: kit.nowIso() }, 'onHand', have);
        if (ok) { await ledger(ctx, item, movementType, delta, next, extra); return { item, onHand: next }; }
    }
    throw kit.httpError(409, 'The stock of this item is changing right now. Try again.');
}

// ── Items ────────────────────────────────────────────────────────────────────
const ITEM = {
    label: 'Stock item', entityType: 'INV_ITEM', prefix: 'INVITEM', idField: 'itemId', dataClass: 'SYSTEM',
    // `onHand` is not in this list: nobody can type a stock level.
    fields: ['name', 'sku', 'category', 'unit', 'reorderLevel', 'reorderQuantity', 'location', 'unitCost', 'status', 'notes'],
    phi: [],
    required: ['name', 'sku'],
    enums: { category: ['medical-supply', 'surgical', 'laboratory', 'radiology', 'office', 'cleaning', 'linen', 'equipment', 'other'], status: ['active', 'inactive'] },
    rules: { name: { maxLength: 150 }, sku: { maxLength: 40, pattern: /^[A-Za-z0-9._-]+$/ }, unit: { maxLength: 30 }, location: { maxLength: 100 }, notes: { maxLength: 1000 },
             reorderLevel: { type: 'integer', min: 0, max: 1000000 }, reorderQuantity: { type: 'integer', min: 0, max: 1000000 }, unitCost: { type: 'number', min: 0, max: 10000000 } },
    defaults: { category: 'other', unit: 'each', reorderLevel: 0, reorderQuantity: 0, status: 'active', onHand: 0 },
    immutable: ['sku'],
    filters: ['status', 'category', 'low'],
    sortField: 'name', sortDir: 'asc',
    roles: { read: REQUESTERS, write: STORES },
    beforeCreate: async (item, ctx) => {
        const all = await ctx.tools.listEntity(ctx.tenantId, ITEM);
        if (all.some(i => String(i.sku).toLowerCase() === String(item.sku).toLowerCase())) throw kit.httpError(409, 'An item with this SKU already exists');
        item.onHand = 0;
    },
    beforeDelete: async (row) => { if ((Number(row.onHand) || 0) > 0) throw kit.httpError(409, 'An item that still has stock cannot be deleted'); },
    // `low` is worked out at read time so the list can be filtered with ?low=true.
    afterList: async (rows) => { rows.forEach(r => { r.low = r.status === 'active' && (Number(r.onHand) || 0) <= (Number(r.reorderLevel) || 0); }); return rows; },
    actions: {
        // Hand stock to a department without a requisition (urgent need).
        issue: { roles: STORES, repeatable: true, handler: async (row, body, ctx) => {
            const q = qtyOf(body.quantity, 'issue');
            if (kit.isBlank(body.department)) throw kit.httpError(400, 'department is required');
            await moveStock(ctx, row.itemId, -q, 'issue', { department: String(body.department).slice(0, 100), reason: body.reason ? String(body.reason).slice(0, 300) : null });
            return null;                                         // the shelf was already changed atomically; nothing more to write
        } },
        // Stock arrives outside a purchase order (donation, return from a ward).
        receive: { roles: STORES, repeatable: true, handler: async (row, body, ctx) => {
            const q = qtyOf(body.quantity, 'receive');
            if (kit.isBlank(body.reason)) throw kit.httpError(400, 'reason is required');
            await moveStock(ctx, row.itemId, q, 'receipt', { reason: String(body.reason).slice(0, 300), reference: body.reference ? String(body.reference).slice(0, 100) : null });
            return null;
        } },
        // Broken, expired, lost.
        'write-off': { roles: STORES, repeatable: true, handler: async (row, body, ctx) => {
            const q = qtyOf(body.quantity, 'write-off');
            if (kit.isBlank(body.reason)) throw kit.httpError(400, 'reason is required');
            await moveStock(ctx, row.itemId, -q, 'write-off', { reason: String(body.reason).slice(0, 300) });
            return null;
        } },
        // After a stock count: set the shelf to what was counted. Administrators only, always with a reason.
        adjust: { roles: ADMINS, repeatable: true, handler: async (row, body, ctx) => {
            const counted = Number(body.countedQuantity);
            if (!Number.isInteger(counted) || counted < 0 || counted > 1000000) throw kit.httpError(400, 'countedQuantity must be a whole number, zero or more');
            if (kit.isBlank(body.reason)) throw kit.httpError(400, 'reason is required');
            const delta = counted - (Number(row.onHand) || 0);
            if (delta === 0) throw kit.httpError(409, 'The count matches the system — nothing to adjust');
            await moveStock(ctx, row.itemId, delta, 'adjustment', { reason: String(body.reason).slice(0, 300) });
            return null;
        } }
    }
};

// ── Suppliers ────────────────────────────────────────────────────────────────
const SUPPLIER = {
    label: 'Supplier', entityType: 'INV_SUPPLIER', prefix: 'INVSUPPLIER', idField: 'supplierId', dataClass: 'PII',
    fields: ['name', 'contactName', 'email', 'phone', 'address', 'paymentTerms', 'status', 'notes'],
    phi: ['contactName', 'email', 'phone', 'address'],
    required: ['name'],
    enums: { status: ['active', 'inactive'] },
    rules: { name: { maxLength: 150 }, contactName: { maxLength: 150 }, email: { maxLength: 254, pattern: /^[^@\s]+@[^@\s]+\.[^@\s]+$/ }, phone: { maxLength: 20 },
             address: { maxLength: 500 }, paymentTerms: { maxLength: 100 }, notes: { maxLength: 1000 } },
    defaults: { status: 'active' },
    filters: ['status'],
    sortField: 'name', sortDir: 'asc',
    roles: { read: STORES, write: STORES },
    beforeCreate: async (item, ctx) => {
        const all = await ctx.tools.listEntity(ctx.tenantId, SUPPLIER);
        if (all.some(s => String(s.name).toLowerCase() === String(item.name).toLowerCase())) throw kit.httpError(409, 'A supplier with this name already exists');
    }
};

/** Check request lines against the item list; returns clean lines with names filled in. */
async function cleanLines(ctx, lines, withCost) {
    if (!Array.isArray(lines) || !lines.length) throw kit.httpError(400, 'Add at least one line');
    if (lines.length > MAX_LINES) throw kit.httpError(400, `At most ${MAX_LINES} lines`);
    const items = new Map((await ctx.tools.listEntity(ctx.tenantId, ITEM)).map(i => [i.itemId, i]));
    const seen = new Set(); const out = [];
    for (const [i, raw] of lines.entries()) {
        const n = i + 1;
        const it = raw && items.get(kit.bareId(raw.itemId));
        if (!it) throw kit.httpError(400, `Line ${n}: item not found`);
        if (it.status !== 'active') throw kit.httpError(409, `Line ${n}: "${it.name}" is inactive`);
        if (seen.has(it.itemId)) throw kit.httpError(400, `Line ${n}: "${it.name}" is listed twice`);
        seen.add(it.itemId);
        const line = { itemId: it.itemId, itemName: it.name, sku: it.sku, unit: it.unit || null, quantity: qtyOf(raw.quantity, `Line ${n}`) };
        if (withCost) {
            const c = Number(kit.isBlank(raw.unitCost) ? (it.unitCost || 0) : raw.unitCost);
            if (!Number.isFinite(c) || c < 0 || c > 10000000) throw kit.httpError(400, `Line ${n}: unitCost must be zero or more`);
            line.unitCost = r2(c); line.lineTotal = r2(c * line.quantity); line.receivedQuantity = 0;
        }
        out.push(line);
    }
    return out;
}

// ── Requisitions ─────────────────────────────────────────────────────────────
const REQUISITION = {
    label: 'Requisition', entityType: 'INV_REQUISITION', prefix: 'INVREQ', idField: 'requisitionId', dataClass: 'SYSTEM',
    fields: ['department', 'lines', 'neededBy', 'notes'],
    phi: [],
    required: ['department', 'lines'],
    enums: { status: ['submitted', 'approved', 'fulfilled', 'rejected', 'cancelled'] },
    rules: { department: { maxLength: 100 }, neededBy: { type: 'date' }, notes: { maxLength: 1000 }, rejectionReason: { maxLength: 500 } },
    defaults: { status: 'submitted' },
    transitions: { status: { submitted: ['approved', 'rejected', 'cancelled'], approved: ['fulfilled', 'cancelled'], fulfilled: [], rejected: [], cancelled: [] } },
    filters: ['status', 'department', 'requestedBy'],
    sortField: 'createdAt', sortDir: 'desc',
    roles: { read: REQUESTERS, write: REQUESTERS },
    // A department sees its own slips; the store and administrators see all.
    scope: (row, ctx) => ctx.actor.groups.some(g => STORES.includes(g) || kit.ADMIN_GROUPS.includes(g)) || row.requestedBy === ctx.actor.email,
    lockedWhen: (row) => row.status !== 'submitted',
    beforeCreate: async (item, ctx) => { item.lines = await cleanLines(ctx, item.lines, false); item.requestedBy = ctx.actor.email; item.requestedByName = ctx.actor.name; },
    beforeUpdate: async (row, patch, ctx) => { if ('lines' in patch) patch.lines = await cleanLines(ctx, patch.lines, false); },
    actions: {
        approve: { roles: STORES, allowWhenLocked: true, handler: async (row, body, ctx) => {
            if (row.status !== 'submitted') throw kit.httpError(409, 'Only a submitted requisition can be approved');
            return { status: 'approved', approvedAt: kit.nowIso(), approvedBy: ctx.actor.email };
        } },
        reject: { roles: STORES, allowWhenLocked: true, handler: async (row, body, ctx) => {
            if (row.status !== 'submitted') throw kit.httpError(409, 'Only a submitted requisition can be rejected');
            if (kit.isBlank(body.reason)) throw kit.httpError(400, 'reason is required');
            return { status: 'rejected', rejectionReason: String(body.reason), rejectedAt: kit.nowIso(), rejectedBy: ctx.actor.email };
        } },
        // Hand everything over. All lines or none: if one shelf is short, nothing leaves the store.
        fulfil: { roles: STORES, allowWhenLocked: true, handler: async (row, body, ctx) => {
            if (row.status !== 'approved') throw kit.httpError(409, 'Only an approved requisition can be fulfilled');
            const done = [];
            // Put back what was already taken for this slip (used when a later line is short, or the slip itself cannot be saved).
            const putBack = async () => { for (const l of done.splice(0)) await moveStock(ctx, l.itemId, l.quantity, 'return', { department: row.department, reference: row.requisitionId, reason: 'requisition could not be completed' }).catch(() => {}); };
            ctx._undo = putBack;
            try {
                for (const l of row.lines) { await moveStock(ctx, l.itemId, -l.quantity, 'issue', { department: row.department, reference: row.requisitionId }); done.push(l); }
            } catch (e) { await putBack(); throw e; }
            return { status: 'fulfilled', fulfilledAt: kit.nowIso(), fulfilledBy: ctx.actor.email };
        } },
        cancel: { roles: REQUESTERS, allowWhenLocked: true, handler: async (row, body, ctx) => {
            if (!['submitted', 'approved'].includes(row.status)) throw kit.httpError(409, 'This requisition is already closed');
            return { status: 'cancelled', cancelledAt: kit.nowIso(), cancelledBy: ctx.actor.email };
        } }
    }
};

// ── Purchase orders ──────────────────────────────────────────────────────────
const PO = {
    label: 'Purchase order', entityType: 'INV_PO', prefix: 'INVPO', idField: 'poId', dataClass: 'SYSTEM',
    fields: ['supplierId', 'lines', 'expectedDate', 'notes'],
    phi: [],
    required: ['supplierId', 'lines'],
    enums: { status: ['draft', 'approved', 'ordered', 'partially-received', 'received', 'cancelled'] },
    rules: { expectedDate: { type: 'date' }, notes: { maxLength: 1000 }, cancelReason: { maxLength: 500 }, deliveryNote: { maxLength: 100 } },
    defaults: { status: 'draft' },
    transitions: { status: {
        'draft': ['approved', 'cancelled'], 'approved': ['ordered', 'cancelled'], 'ordered': ['partially-received', 'received', 'cancelled'],
        'partially-received': ['received'], 'received': [], 'cancelled': []
    } },
    filters: ['status', 'supplierId'],
    sortField: 'createdAt', sortDir: 'desc',
    roles: { read: STORES, write: STORES },
    lockedWhen: (row) => row.status !== 'draft',
    beforeCreate: async (item, ctx) => {
        const { row: sup } = await ctx.tools.getEntity(ctx.tenantId, SUPPLIER, kit.bareId(item.supplierId)).catch(() => { throw kit.httpError(400, 'Supplier not found'); });
        if (sup.status !== 'active') throw kit.httpError(409, 'This supplier is inactive');
        item.supplierId = sup.supplierId; item.supplierName = sup.name;
        item.lines = await cleanLines(ctx, item.lines, true);
        item.total = r2(item.lines.reduce((s, l) => s + l.lineTotal, 0));
        const n = await ctx.tools.nextNumber(ctx.tenantId, 'PO');
        item.poNumber = `PO-${kit.nowIso().slice(0, 4)}-${String(n).padStart(5, '0')}`;
        item.preparedBy = ctx.actor.email; item.preparedByName = ctx.actor.name;
    },
    beforeUpdate: async (row, patch, ctx) => {
        if ('lines' in patch) { patch.lines = await cleanLines(ctx, patch.lines, true); patch.total = r2(patch.lines.reduce((s, l) => s + l.lineTotal, 0)); }
        if ('supplierId' in patch && !kit.sameId(patch.supplierId, row.supplierId)) {
            const { row: sup } = await ctx.tools.getEntity(ctx.tenantId, SUPPLIER, kit.bareId(patch.supplierId)).catch(() => { throw kit.httpError(400, 'Supplier not found'); });
            patch.supplierId = sup.supplierId; patch.supplierName = sup.name;
        }
    },
    actions: {
        // Spending money needs a second person: an administrator, and not the one who wrote the order.
        approve: { roles: ADMINS, allowWhenLocked: true, handler: async (row, body, ctx) => {
            if (row.status !== 'draft') throw kit.httpError(409, 'Only a draft order can be approved');
            if (row.preparedBy === ctx.actor.email) throw kit.httpError(409, 'The person who prepared an order cannot approve it');
            return { status: 'approved', approvedAt: kit.nowIso(), approvedBy: ctx.actor.email, approvedByName: ctx.actor.name };
        } },
        order: { roles: STORES, allowWhenLocked: true, handler: async (row, body, ctx) => {
            if (row.status !== 'approved') throw kit.httpError(409, 'Only an approved order can be sent to the supplier');
            const sent = await supplierConnector.sendOrder(row).catch(() => ({ status: 'failed' }));
            return { status: 'ordered', orderedAt: kit.nowIso(), orderedBy: ctx.actor.email, sendChannel: sent.status === 'sent' ? 'electronic' : 'manual' };
        } },
        // Count the delivery in. `lines`: [{ itemId, quantity }]. Never more than what is still outstanding.
        receive: { roles: STORES, allowWhenLocked: true, repeatable: true, handler: async (row, body, ctx) => {
            if (!['ordered', 'partially-received'].includes(row.status)) throw kit.httpError(409, 'Only an order that was sent can be received');
            if (!Array.isArray(body.lines) || !body.lines.length) throw kit.httpError(400, 'Say what was delivered (lines)');
            const lines = row.lines.map(l => Object.assign({}, l));
            const plan = [];
            for (const [i, raw] of body.lines.entries()) {
                const line = raw && lines.find(l => kit.sameId(l.itemId, raw.itemId));
                if (!line) throw kit.httpError(400, `Line ${i + 1}: this item is not on the order`);
                const q = qtyOf(raw.quantity, `Line ${i + 1}`);
                const outstanding = line.quantity - (line.receivedQuantity || 0);
                if (q > outstanding) throw kit.httpError(400, `Line ${i + 1}: only ${outstanding} of "${line.itemName}" are still outstanding`);
                if (plan.some(p => p.line === line)) throw kit.httpError(400, `Line ${i + 1}: "${line.itemName}" is listed twice`);
                plan.push({ line, q });
            }
            const counted = [];
            // If the order row cannot be saved afterwards, take the counted stock off the shelf again.
            ctx._undo = async () => { for (const p of counted.splice(0)) await moveStock(ctx, p.line.itemId, -p.q, 'adjustment', { reference: row.poNumber, reason: 'goods receipt could not be saved' }).catch(() => {}); };
            for (const p of plan) {
                await moveStock(ctx, p.line.itemId, p.q, 'receipt', { reference: row.poNumber, reason: body.deliveryNote ? `delivery note ${String(body.deliveryNote).slice(0, 80)}` : null });
                counted.push(p);
                p.line.receivedQuantity = (p.line.receivedQuantity || 0) + p.q;
            }
            const all = lines.every(l => (l.receivedQuantity || 0) >= l.quantity);
            return { lines, status: all ? 'received' : 'partially-received', lastReceivedAt: kit.nowIso(), lastReceivedBy: ctx.actor.email,
                     deliveryNote: body.deliveryNote ? String(body.deliveryNote).slice(0, 100) : (row.deliveryNote || null) };
        } },
        cancel: { roles: STORES, allowWhenLocked: true, handler: async (row, body, ctx) => {
            if (!['draft', 'approved', 'ordered'].includes(row.status)) throw kit.httpError(409, 'An order that has deliveries cannot be cancelled');
            if (kit.isBlank(body.reason)) throw kit.httpError(400, 'reason is required');
            return { status: 'cancelled', cancelReason: String(body.reason), cancelledAt: kit.nowIso(), cancelledBy: ctx.actor.email };
        } }
    }
};

// GET /inventory/summary — the tiles on the screen.
async function summary(ctx) {
    const t = ctx.tools;
    const [items, reqs, pos] = await Promise.all([t.listEntity(ctx.tenantId, ITEM), t.listEntity(ctx.tenantId, REQUISITION), t.listEntity(ctx.tenantId, PO)]);
    const active = items.filter(i => i.status === 'active');
    const seeAll = ctx.actor.groups.some(g => STORES.includes(g) || kit.ADMIN_GROUPS.includes(g));
    const mine = seeAll ? reqs : reqs.filter(r => r.requestedBy === ctx.actor.email);
    return kit.res(200, {
        items:             active.length,
        lowStock:          active.filter(i => (Number(i.onHand) || 0) <= (Number(i.reorderLevel) || 0) && (Number(i.onHand) || 0) > 0).length,
        outOfStock:        active.filter(i => (Number(i.onHand) || 0) === 0).length,
        openRequisitions:  mine.filter(r => ['submitted', 'approved'].includes(r.status)).length,
        openOrders:        seeAll ? pos.filter(p => ['draft', 'approved', 'ordered', 'partially-received'].includes(p.status)).length : 0
    });
}

const entities = { items: ITEM, suppliers: SUPPLIER, requisitions: REQUISITION, 'purchase-orders': PO, movements: MOVEMENT };

exports.handler = kit.createHandler({
    module: 'inventory',
    entities,
    custom: [{ method: 'GET', path: 'summary', roles: REQUESTERS, handler: summary }]
});
exports._entities = entities;        // for unit tests
exports._connector = supplierConnector;
