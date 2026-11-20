import { ModuleConfig, ModuleLookup, ModuleOption } from '@/components/module-page/module-config';

/**
 * Inventory screen (AKW-FS-03 §10c) — general stock, not medicines.
 * Back end: akwadona-cdk/lambda/akwadona-inventory/index.js — keep the two in step.
 */

const opts = (values: string[]): ModuleOption[] => values.map((v) => ({ value: v, label: v.charAt(0).toUpperCase() + v.slice(1).replace(/-/g, ' ') }));
const ADMINS = ['Admin', 'Developers'];
const STORES = ['Stores'];
const REQUESTERS = ['Stores', 'Nurses', 'Doctors', 'LabTechs', 'Radiologists', 'Pharmacists', 'Reception'];
const CATEGORIES = opts(['medical-supply', 'surgical', 'laboratory', 'radiology', 'office', 'cleaning', 'linen', 'equipment', 'other']);

const ACTIVE_ITEMS: ModuleLookup = { module: 'inventory', entity: 'items', valueKey: 'itemId', filters: { status: 'active' }, label: (i) => `${i.name} (${i.sku}) — ${i.onHand ?? 0} ${i.unit || ''} in stock` };
const ACTIVE_SUPPLIERS: ModuleLookup = { module: 'inventory', entity: 'suppliers', valueKey: 'supplierId', filters: { status: 'active' }, label: (s) => s.name };

export const INVENTORY_CONFIG: ModuleConfig = {
    module: 'inventory',
    title: 'Inventory',
    subtitle: 'Store-room stock, department requests, purchase orders and the stock ledger. Medicines are in Pharmacy.',
    icon: 'pi pi-warehouse',
    summary: [
        { key: 'items', label: 'Stock items', icon: 'pi pi-box' },
        { key: 'lowStock', label: 'Running low', icon: 'pi pi-exclamation-circle' },
        { key: 'outOfStock', label: 'Out of stock', icon: 'pi pi-times-circle' },
        { key: 'openRequisitions', label: 'Open requests', icon: 'pi pi-inbox' },
        { key: 'openOrders', label: 'Open purchase orders', icon: 'pi pi-truck' }
    ],
    entities: [
        // ── Stock ────────────────────────────────────────────────────────────
        {
            key: 'items',
            label: 'Stock',
            singular: 'Stock item',
            icon: 'pi pi-box',
            idField: 'itemId',
            writeGroups: STORES,
            emptyMessage: 'No stock items yet.',
            fields: [
                { key: 'name', label: 'Name', type: 'text', required: true, maxLength: 150 },
                { key: 'sku', label: 'Stock code (SKU)', type: 'text', required: true, createOnly: true, maxLength: 40, hint: 'Letters, digits, dot, dash and underscore only. Cannot be changed later.' },
                { key: 'category', label: 'Group', type: 'select', options: CATEGORIES },
                { key: 'unit', label: 'Counted in', type: 'text', maxLength: 30, hint: 'For example: each, box, pack' },
                { key: 'reorderLevel', label: 'Re-order when the shelf falls to', type: 'number', min: 0, step: 1 },
                { key: 'reorderQuantity', label: 'Usual order size', type: 'number', min: 0, step: 1 },
                { key: 'unitCost', label: 'Cost of one', type: 'number', min: 0, step: 0.01 },
                { key: 'location', label: 'Shelf / room', type: 'text', maxLength: 100 },
                { key: 'status', label: 'Status', type: 'select', options: opts(['active', 'inactive']) },
                { key: 'notes', label: 'Notes', type: 'textarea', maxLength: 1000 }
            ],
            columns: [
                { key: 'name', label: 'Item' },
                { key: 'sku', label: 'SKU' },
                { key: 'category', label: 'Group', kind: 'tag' },
                { key: 'onHand', label: 'On the shelf' },
                { key: 'unit', label: 'Unit' },
                { key: 'reorderLevel', label: 'Re-order at' },
                { key: 'low', label: 'Low', kind: 'bool' },
                { key: 'location', label: 'Where' },
                { key: 'status', label: 'Status', kind: 'tag' }
            ],
            tagSeverity: { active: 'success', inactive: 'secondary' },
            filters: [
                { key: 'category', label: 'Group', options: CATEGORIES },
                { key: 'low', label: 'Show', options: [{ label: 'Running low only', value: 'true' }] }
            ],
            actions: [
                { name: 'issue', label: 'Issue to a department', icon: 'pi pi-arrow-up-right', severity: 'info', groups: STORES, visible: (r) => r.status === 'active', fields: [
                    { key: 'quantity', label: 'Quantity', type: 'number', required: true, min: 1, step: 1 },
                    { key: 'department', label: 'Department', type: 'text', required: true, maxLength: 100 },
                    { key: 'reason', label: 'Note', type: 'text', maxLength: 300 }] },
                { name: 'receive', label: 'Receive without an order', icon: 'pi pi-arrow-down-left', severity: 'success', groups: STORES, visible: (r) => r.status === 'active', fields: [
                    { key: 'quantity', label: 'Quantity', type: 'number', required: true, min: 1, step: 1 },
                    { key: 'reason', label: 'Where it came from', type: 'text', required: true, maxLength: 300, hint: 'For deliveries against a purchase order, use Receive on the order instead.' },
                    { key: 'reference', label: 'Reference', type: 'text', maxLength: 100 }] },
                { name: 'write-off', label: 'Write off', icon: 'pi pi-trash', severity: 'warn', groups: STORES, visible: (r) => Number(r.onHand) > 0, fields: [
                    { key: 'quantity', label: 'Quantity', type: 'number', required: true, min: 1, step: 1 },
                    { key: 'reason', label: 'Reason (broken, expired, lost…)', type: 'text', required: true, maxLength: 300 }] },
                { name: 'adjust', label: 'Correct after a stock count', icon: 'pi pi-sliders-h', severity: 'danger', groups: ADMINS, prefill: (r) => ({ countedQuantity: r.onHand }), fields: [
                    { key: 'countedQuantity', label: 'Quantity counted', type: 'number', required: true, min: 0, step: 1 },
                    { key: 'reason', label: 'Reason', type: 'text', required: true, maxLength: 300 }] }
            ]
        },

        // ── Requisitions ─────────────────────────────────────────────────────
        {
            key: 'requisitions',
            label: 'Department requests',
            singular: 'Request',
            icon: 'pi pi-inbox',
            idField: 'requisitionId',
            writeGroups: REQUESTERS,
            lockedWhen: (r) => r.status !== 'submitted',
            emptyMessage: 'No requests.',
            fields: [
                { key: 'department', label: 'Department', type: 'text', required: true, maxLength: 100 },
                { key: 'lines', label: 'What is needed', type: 'lines', required: true, lineFields: [
                    { key: 'itemId', label: 'Item', type: 'lookup', lookup: ACTIVE_ITEMS, required: true },
                    { key: 'quantity', label: 'Qty', type: 'number', required: true, min: 1, step: 1 }] },
                { key: 'neededBy', label: 'Needed by', type: 'date' },
                { key: 'notes', label: 'Notes', type: 'textarea', maxLength: 1000 }
            ],
            columns: [
                { key: 'createdAt', label: 'Asked', kind: 'datetime' },
                { key: 'department', label: 'Department' },
                { key: 'requestedByName', label: 'By' },
                { key: 'lines', label: 'Lines', kind: 'count' },
                { key: 'neededBy', label: 'Needed by', kind: 'date' },
                { key: 'status', label: 'Status', kind: 'tag' }
            ],
            tagSeverity: { submitted: 'warn', approved: 'info', fulfilled: 'success', rejected: 'danger', cancelled: 'secondary' },
            filters: [{ key: 'status', label: 'Status', options: opts(['submitted', 'approved', 'fulfilled', 'rejected', 'cancelled']) }],
            actions: [
                { name: 'approve', label: 'Approve', icon: 'pi pi-check', severity: 'success', groups: STORES, visible: (r) => r.status === 'submitted', confirm: 'Approve this request?' },
                { name: 'reject', label: 'Reject', icon: 'pi pi-ban', severity: 'danger', groups: STORES, visible: (r) => r.status === 'submitted', fields: [{ key: 'reason', label: 'Reason', type: 'textarea', required: true, maxLength: 500 }] },
                { name: 'fulfil', label: 'Hand over the stock', icon: 'pi pi-box', severity: 'success', groups: STORES, visible: (r) => r.status === 'approved', confirm: 'Hand over every line? If one shelf is short, nothing is issued.' },
                { name: 'cancel', label: 'Cancel', icon: 'pi pi-times', severity: 'danger', groups: REQUESTERS, visible: (r) => ['submitted', 'approved'].includes(r.status), confirm: 'Cancel this request?' }
            ]
        },

        // ── Purchase orders ──────────────────────────────────────────────────
        {
            key: 'purchase-orders',
            label: 'Purchase orders',
            singular: 'Purchase order',
            icon: 'pi pi-truck',
            idField: 'poId',
            readGroups: STORES,
            writeGroups: STORES,
            lockedWhen: (r) => r.status !== 'draft',
            emptyMessage: 'No purchase orders.',
            fields: [
                { key: 'supplierId', label: 'Supplier', type: 'lookup', lookup: ACTIVE_SUPPLIERS, required: true },
                { key: 'lines', label: 'What to order', type: 'lines', required: true, lineFields: [
                    { key: 'itemId', label: 'Item', type: 'lookup', lookup: ACTIVE_ITEMS, required: true },
                    { key: 'quantity', label: 'Qty', type: 'number', required: true, min: 1, step: 1 },
                    { key: 'unitCost', label: 'Cost of one', type: 'number', min: 0, step: 0.01 }] },
                { key: 'expectedDate', label: 'Expected delivery', type: 'date' },
                { key: 'notes', label: 'Notes', type: 'textarea', maxLength: 1000 }
            ],
            columns: [
                { key: 'poNumber', label: 'Number' },
                { key: 'supplierName', label: 'Supplier' },
                { key: 'lines', label: 'Lines', kind: 'count' },
                { key: 'total', label: 'Total', kind: 'money' },
                { key: 'expectedDate', label: 'Expected', kind: 'date' },
                { key: 'preparedByName', label: 'Prepared by' },
                { key: 'status', label: 'Status', kind: 'tag' }
            ],
            tagSeverity: { draft: 'secondary', approved: 'info', ordered: 'warn', 'partially-received': 'warn', received: 'success', cancelled: 'secondary' },
            filters: [{ key: 'status', label: 'Status', options: opts(['draft', 'approved', 'ordered', 'partially-received', 'received', 'cancelled']) }],
            actions: [
                { name: 'approve', label: 'Approve the spending', icon: 'pi pi-check', severity: 'success', groups: ADMINS, visible: (r) => r.status === 'draft', confirm: 'Approve this purchase order? (The person who prepared it cannot approve it.)' },
                { name: 'order', label: 'Mark as sent to the supplier', icon: 'pi pi-send', severity: 'info', groups: STORES, visible: (r) => r.status === 'approved', confirm: 'There is no electronic link to suppliers yet. Have you sent this order to the supplier yourself?' },
                {
                    name: 'receive', label: 'Receive a delivery', icon: 'pi pi-arrow-down-left', severity: 'success', groups: STORES,
                    visible: (r) => ['ordered', 'partially-received'].includes(r.status),
                    // Start with everything that is still outstanding; the storekeeper lowers the numbers to what really arrived.
                    prefill: (r) => ({ lines: (r.lines || []).filter((l: any) => l.quantity > (l.receivedQuantity || 0)).map((l: any) => ({ itemId: l.itemId, quantity: l.quantity - (l.receivedQuantity || 0) })) }),
                    fields: [
                        { key: 'lines', label: 'What arrived', type: 'lines', required: true, lineFields: [
                            { key: 'itemId', label: 'Item', type: 'lookup', lookup: ACTIVE_ITEMS, required: true },
                            { key: 'quantity', label: 'Qty counted', type: 'number', required: true, min: 1, step: 1 }] },
                        { key: 'deliveryNote', label: 'Delivery note number', type: 'text', maxLength: 100 }
                    ]
                },
                { name: 'cancel', label: 'Cancel the order', icon: 'pi pi-times', severity: 'danger', groups: STORES, visible: (r) => ['draft', 'approved', 'ordered'].includes(r.status), fields: [{ key: 'reason', label: 'Reason', type: 'textarea', required: true, maxLength: 500 }] }
            ]
        },

        // ── Suppliers ────────────────────────────────────────────────────────
        {
            key: 'suppliers',
            label: 'Suppliers',
            singular: 'Supplier',
            icon: 'pi pi-building',
            idField: 'supplierId',
            readGroups: STORES,
            writeGroups: STORES,
            emptyMessage: 'No suppliers recorded.',
            fields: [
                { key: 'name', label: 'Name', type: 'text', required: true, maxLength: 150 },
                { key: 'contactName', label: 'Contact person', type: 'text', maxLength: 150 },
                { key: 'email', label: 'E-mail', type: 'text', maxLength: 254 },
                { key: 'phone', label: 'Phone', type: 'text', maxLength: 20 },
                { key: 'address', label: 'Address', type: 'textarea', maxLength: 500 },
                { key: 'paymentTerms', label: 'Payment terms', type: 'text', maxLength: 100, hint: 'For example: 30 days' },
                { key: 'status', label: 'Status', type: 'select', options: opts(['active', 'inactive']) },
                { key: 'notes', label: 'Notes', type: 'textarea', maxLength: 1000 }
            ],
            columns: [
                { key: 'name', label: 'Supplier' },
                { key: 'contactName', label: 'Contact' },
                { key: 'email', label: 'E-mail' },
                { key: 'phone', label: 'Phone' },
                { key: 'paymentTerms', label: 'Terms' },
                { key: 'status', label: 'Status', kind: 'tag' }
            ],
            tagSeverity: { active: 'success', inactive: 'secondary' }
        },

        // ── Ledger ───────────────────────────────────────────────────────────
        {
            key: 'movements',
            label: 'Stock ledger',
            singular: 'Stock movement',
            icon: 'pi pi-history',
            idField: 'movementId',
            readGroups: STORES,
            readOnly: true,
            emptyMessage: 'No stock movements yet.',
            fields: [],
            columns: [
                { key: 'at', label: 'When', kind: 'datetime' },
                { key: 'itemName', label: 'Item' },
                { key: 'movementType', label: 'Kind', kind: 'tag' },
                { key: 'quantity', label: 'Change' },
                { key: 'balanceAfter', label: 'Shelf after' },
                { key: 'department', label: 'Department' },
                { key: 'reference', label: 'Reference' },
                { key: 'reason', label: 'Note' },
                { key: 'byName', label: 'By' }
            ],
            tagSeverity: { receipt: 'success', issue: 'info', adjustment: 'warn', 'write-off': 'danger', return: 'secondary' },
            filters: [{ key: 'movementType', label: 'Kind', options: opts(['receipt', 'issue', 'adjustment', 'write-off', 'return']) }]
        }
    ]
};
