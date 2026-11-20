import { ModuleConfig, ModuleLookup, ModuleOption } from '@/components/module-page/module-config';

/**
 * Billing screen (AKW-FS-03 §13a).
 * Back end: akwadona-cdk/lambda/akwadona-billing/index.js — keep the two in step.
 */

const opts = (values: string[]): ModuleOption[] => values.map((v) => ({ value: v, label: v.charAt(0).toUpperCase() + v.slice(1).replace(/-/g, ' ') }));
const BILLING = ['Billing'];
const CASHIERS = ['Billing', 'Reception'];
const METHODS: ModuleOption[] = [
    { label: 'Cash', value: 'cash' }, { label: 'Card', value: 'card' }, { label: 'Bank transfer', value: 'bank-transfer' },
    { label: 'Cheque', value: 'cheque' }, { label: 'Insurance', value: 'insurance' }, { label: 'Other', value: 'other' }
];
const money = (n: any) => (Number.isFinite(Number(n)) ? Number(n).toFixed(2) : '0.00');

const ACTIVE_PRICES: ModuleLookup = { module: 'billing', entity: 'price-list', valueKey: 'priceItemId', filters: { status: 'active' }, label: (p) => `${p.name} — ${money(p.unitPrice)}` };
/** Invoices that can be claimed or paid. Used by Insurance too. */
export const INVOICES: ModuleLookup = { module: 'billing', entity: 'invoices', valueKey: 'invoiceId', label: (i) => `${i.invoiceNumber || 'draft'} — ${i.patientName} — ${money(i.total)} (${i.status})` };

export const BILLING_CONFIG: ModuleConfig = {
    module: 'billing',
    title: 'Billing',
    subtitle: 'Price list, invoices, payments, refunds and what each patient still owes.',
    icon: 'pi pi-receipt',
    summary: [
        { key: 'drafts', label: 'Drafts', icon: 'pi pi-file-edit' },
        { key: 'unpaidInvoices', label: 'Unpaid invoices', icon: 'pi pi-file' },
        { key: 'outstanding', label: 'Owed to the hospital', icon: 'pi pi-wallet' },
        { key: 'overdue', label: 'Overdue', icon: 'pi pi-exclamation-circle' },
        { key: 'receivedToday', label: 'Received today', icon: 'pi pi-arrow-down' },
        { key: 'refundedToday', label: 'Refunded today', icon: 'pi pi-arrow-up' }
    ],
    entities: [
        // ── Invoices ─────────────────────────────────────────────────────────
        {
            key: 'invoices',
            label: 'Invoices',
            singular: 'Invoice',
            icon: 'pi pi-file',
            idField: 'invoiceId',
            writeGroups: BILLING,
            lockedWhen: (r) => r.status !== 'draft',
            emptyMessage: 'No invoices match.',
            fields: [
                { key: 'patientId', label: 'Patient', type: 'patient', nameKey: 'patientName', required: true, createOnly: true },
                {
                    key: 'lines', label: 'Lines', type: 'lines', required: true,
                    hint: 'Choose an item from the price list (its price is used), or type a description and a price for something not on the list.',
                    lineFields: [
                        { key: 'priceItemId', label: 'Price-list item', type: 'lookup', lookup: ACTIVE_PRICES },
                        { key: 'description', label: 'or description', type: 'text', maxLength: 200 },
                        { key: 'quantity', label: 'Qty', type: 'number', min: 1, step: 1 },
                        { key: 'unitPrice', label: 'Price', type: 'number', min: 0, step: 0.01 }
                    ]
                },
                { key: 'discountAmount', label: 'Discount (amount)', type: 'number', min: 0, step: 0.01 },
                { key: 'discountReason', label: 'Reason for the discount', type: 'text', maxLength: 300, showWhen: (f) => Number(f['discountAmount']) > 0 },
                { key: 'dueDate', label: 'Due date', type: 'date', hint: 'Leave empty for 30 days after the invoice is issued.' },
                { key: 'notes', label: 'Notes', type: 'textarea', maxLength: 2000 }
            ],
            columns: [
                { key: 'invoiceNumber', label: 'Number' },
                { key: 'patientName', label: 'Patient' },
                { key: 'lines', label: 'Lines', kind: 'count' },
                { key: 'total', label: 'Total', kind: 'money' },
                { key: 'paidAmount', label: 'Paid', kind: 'money' },
                { key: 'balance', label: 'Balance', kind: 'money' },
                { key: 'dueDate', label: 'Due', kind: 'date' },
                { key: 'status', label: 'Status', kind: 'tag' }
            ],
            tagSeverity: { draft: 'secondary', issued: 'warn', 'partially-paid': 'info', paid: 'success', void: 'secondary' },
            filters: [{ key: 'status', label: 'Status', options: opts(['draft', 'issued', 'partially-paid', 'paid', 'void']) }],
            actions: [
                { name: 'issue', label: 'Issue the invoice', icon: 'pi pi-send', severity: 'info', groups: BILLING, visible: (r) => r.status === 'draft', confirm: 'Issue this invoice? It gets its number and can no longer be edited.' },
                {
                    name: 'pay', label: 'Take a payment', icon: 'pi pi-wallet', severity: 'success', groups: CASHIERS,
                    visible: (r) => ['issued', 'partially-paid'].includes(r.status),
                    prefill: (r) => ({ amount: r.balance, method: 'cash' }),
                    fields: [
                        { key: 'amount', label: 'Amount', type: 'number', required: true, min: 0.01, step: 0.01 },
                        { key: 'method', label: 'Paid by', type: 'select', required: true, options: METHODS },
                        { key: 'reference', label: 'Slip / authorisation / transfer number', type: 'text', maxLength: 100, hint: 'Never type a card number here.' }
                    ]
                },
                {
                    name: 'refund', label: 'Refund', icon: 'pi pi-undo', severity: 'warn', groups: BILLING,
                    visible: (r) => ['partially-paid', 'paid'].includes(r.status),
                    fields: [
                        { key: 'amount', label: 'Amount', type: 'number', required: true, min: 0.01, step: 0.01, hint: 'A large refund needs an administrator.' },
                        { key: 'method', label: 'Refunded by', type: 'select', options: METHODS },
                        { key: 'reason', label: 'Reason', type: 'textarea', required: true, maxLength: 500 },
                        { key: 'reference', label: 'Reference', type: 'text', maxLength: 100 }
                    ]
                },
                { name: 'void', label: 'Void the invoice', icon: 'pi pi-ban', severity: 'danger', groups: BILLING, visible: (r) => ['draft', 'issued'].includes(r.status), fields: [{ key: 'reason', label: 'Reason', type: 'textarea', required: true, maxLength: 500 }] }
            ]
        },

        // ── Balances ─────────────────────────────────────────────────────────
        {
            key: 'balances',
            label: 'Patient balances',
            singular: 'Balance',
            icon: 'pi pi-users',
            idField: 'patientId',
            readOnly: true,
            emptyMessage: 'Nobody owes anything.',
            fields: [],
            columns: [
                { key: 'patientName', label: 'Patient' },
                { key: 'invoices', label: 'Unpaid invoices' },
                { key: 'outstanding', label: 'Owes', kind: 'money' },
                { key: 'overdue', label: 'Of which overdue', kind: 'money' },
                { key: 'oldestDueDate', label: 'Oldest due date', kind: 'date' },
                { key: 'currency', label: 'Currency' }
            ]
        },

        // ── Payments ─────────────────────────────────────────────────────────
        {
            key: 'payments',
            label: 'Payments',
            singular: 'Payment',
            icon: 'pi pi-arrow-down',
            idField: 'paymentId',
            readOnly: true,
            emptyMessage: 'No payments yet.',
            fields: [],
            columns: [
                { key: 'receivedAt', label: 'When', kind: 'datetime' },
                { key: 'receiptNumber', label: 'Receipt' },
                { key: 'invoiceNumber', label: 'Invoice' },
                { key: 'patientName', label: 'Patient' },
                { key: 'amount', label: 'Amount', kind: 'money' },
                { key: 'method', label: 'Paid by', kind: 'tag' },
                { key: 'reference', label: 'Reference' },
                { key: 'receivedByName', label: 'Taken by' }
            ],
            filters: [{ key: 'method', label: 'Paid by', options: METHODS }]
        },

        // ── Refunds ──────────────────────────────────────────────────────────
        {
            key: 'refunds',
            label: 'Refunds',
            singular: 'Refund',
            icon: 'pi pi-arrow-up',
            idField: 'refundId',
            readGroups: BILLING,
            readOnly: true,
            emptyMessage: 'No refunds.',
            fields: [],
            columns: [
                { key: 'refundedAt', label: 'When', kind: 'datetime' },
                { key: 'invoiceNumber', label: 'Invoice' },
                { key: 'patientName', label: 'Patient' },
                { key: 'amount', label: 'Amount', kind: 'money' },
                { key: 'method', label: 'By', kind: 'tag' },
                { key: 'reason', label: 'Reason' },
                { key: 'refundedByName', label: 'Done by' }
            ]
        },

        // ── Price list ───────────────────────────────────────────────────────
        {
            key: 'price-list',
            label: 'Price list',
            singular: 'Price',
            icon: 'pi pi-tags',
            idField: 'priceItemId',
            writeGroups: BILLING,
            emptyMessage: 'The price list is empty.',
            fields: [
                { key: 'code', label: 'Code', type: 'text', required: true, maxLength: 30 },
                { key: 'name', label: 'Name', type: 'text', required: true, maxLength: 200 },
                { key: 'category', label: 'Group', type: 'select', options: opts(['consultation', 'laboratory', 'radiology', 'procedure', 'surgery', 'bed-day', 'pharmacy', 'supply', 'other']) },
                { key: 'unitPrice', label: 'Price', type: 'number', required: true, min: 0, step: 0.01 },
                { key: 'taxPercent', label: 'Tax %', type: 'number', min: 0, max: 100, step: 0.01 },
                { key: 'status', label: 'Status', type: 'select', options: opts(['active', 'inactive']) }
            ],
            columns: [
                { key: 'code', label: 'Code' },
                { key: 'name', label: 'Name' },
                { key: 'category', label: 'Group', kind: 'tag' },
                { key: 'unitPrice', label: 'Price', kind: 'money' },
                { key: 'taxPercent', label: 'Tax %' },
                { key: 'currency', label: 'Currency' },
                { key: 'status', label: 'Status', kind: 'tag' }
            ],
            tagSeverity: { active: 'success', inactive: 'secondary' },
            filters: [{ key: 'category', label: 'Group', options: opts(['consultation', 'laboratory', 'radiology', 'procedure', 'surgery', 'bed-day', 'pharmacy', 'supply', 'other']) }]
        }
    ]
};
