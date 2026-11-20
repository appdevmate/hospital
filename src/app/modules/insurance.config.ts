import { ModuleConfig, ModuleLookup, ModuleOption } from '@/components/module-page/module-config';
import { INVOICES } from './billing.config';

/**
 * Insurance screen (AKW-FS-03 §13b).
 * Back end: akwadona-cdk/lambda/akwadona-insurance/index.js — keep the two in step.
 */

const opts = (values: string[]): ModuleOption[] => values.map((v) => ({ value: v, label: v.charAt(0).toUpperCase() + v.slice(1).replace(/-/g, ' ') }));
const BILLING = ['Billing'];
const DESK = ['Billing', 'Reception'];
const CLINICAL_AND_BILLING = ['Billing', 'Doctors'];

const ACTIVE_PAYERS: ModuleLookup = { module: 'insurance', entity: 'payers', valueKey: 'payerId', filters: { status: 'active' }, label: (p) => p.name };
const ACTIVE_POLICIES: ModuleLookup = { module: 'insurance', entity: 'policies', valueKey: 'policyId', filters: { status: 'active' }, label: (p) => `${p.patientName} — ${p.payerName}${p.planName ? ' (' + p.planName + ')' : ''}` };
const PREAUTHS: ModuleLookup = { module: 'insurance', entity: 'preauths', valueKey: 'preauthId', label: (p) => `${p.patientName} — ${p.authorizationNumber || 'no number yet'} (${p.status})` };

export const INSURANCE_CONFIG: ModuleConfig = {
    module: 'insurance',
    title: 'Insurance',
    subtitle: 'Payers, patient policies, eligibility checks, pre-authorisations and claims.',
    icon: 'pi pi-shield',
    summary: [
        { key: 'activePolicies', label: 'Policies in force', icon: 'pi pi-id-card' },
        { key: 'preauthsWaiting', label: 'Pre-auths waiting', icon: 'pi pi-hourglass' },
        { key: 'claimsToSubmit', label: 'Claims to send', icon: 'pi pi-send' },
        { key: 'claimsWaiting', label: 'Claims waiting', icon: 'pi pi-clock' },
        { key: 'claimsDenied', label: 'Claims denied', icon: 'pi pi-ban' },
        { key: 'amountWaiting', label: 'Amount waiting', icon: 'pi pi-wallet' }
    ],
    entities: [
        // ── Claims ───────────────────────────────────────────────────────────
        {
            key: 'claims',
            label: 'Claims',
            singular: 'Claim',
            icon: 'pi pi-file-export',
            idField: 'claimId',
            readGroups: DESK,
            writeGroups: BILLING,
            lockedWhen: (r) => r.status !== 'draft',
            emptyMessage: 'No claims match.',
            fields: [
                { key: 'policyId', label: 'Policy', type: 'lookup', lookup: ACTIVE_POLICIES, required: true, createOnly: true },
                { key: 'invoiceId', label: 'Invoice', type: 'lookup', lookup: INVOICES, required: true, createOnly: true, hint: 'The invoice must be issued and belong to the same patient.' },
                { key: 'preauthId', label: 'Pre-authorisation (if any)', type: 'lookup', lookup: PREAUTHS, createOnly: true },
                { key: 'claimedAmount', label: 'Amount claimed', type: 'number', min: 0, step: 0.01, hint: 'Leave empty to claim the covered share: (invoice total − co-payment) × cover %.' },
                { key: 'notes', label: 'Notes', type: 'textarea', maxLength: 2000 }
            ],
            columns: [
                { key: 'patientName', label: 'Patient' },
                { key: 'payerName', label: 'Payer' },
                { key: 'invoiceNumber', label: 'Invoice' },
                { key: 'claimedAmount', label: 'Claimed', kind: 'money' },
                { key: 'paidAmount', label: 'Paid by payer', kind: 'money' },
                { key: 'patientShare', label: 'Patient share', kind: 'money' },
                { key: 'payerReference', label: 'Payer reference' },
                { key: 'status', label: 'Status', kind: 'tag' }
            ],
            tagSeverity: { draft: 'secondary', submitted: 'warn', paid: 'success', 'partially-paid': 'info', denied: 'danger', cancelled: 'secondary' },
            filters: [{ key: 'status', label: 'Status', options: opts(['draft', 'submitted', 'paid', 'partially-paid', 'denied', 'cancelled']) }],
            actions: [
                { name: 'submit', label: 'Mark as sent to the payer', icon: 'pi pi-send', severity: 'info', groups: BILLING, visible: (r) => ['draft', 'denied'].includes(r.status), fields: [{ key: 'payerReference', label: 'Payer reference number', type: 'text', maxLength: 100, hint: 'There is no electronic link to the payer yet: send the claim on the payer portal, then record its number here.' }] },
                {
                    name: 'record-payment', label: 'Payer has paid', icon: 'pi pi-wallet', severity: 'success', groups: BILLING,
                    visible: (r) => r.status === 'submitted',
                    prefill: (r) => ({ paidAmount: r.claimedAmount }),
                    fields: [
                        { key: 'paidAmount', label: 'Amount the payer paid', type: 'number', required: true, min: 0.01, step: 0.01 },
                        { key: 'remittanceReference', label: 'Remittance reference', type: 'text', maxLength: 100, hint: 'Then take the same amount on the invoice in Billing, paid by "Insurance".' }
                    ]
                },
                { name: 'deny', label: 'Payer has denied', icon: 'pi pi-ban', severity: 'danger', groups: BILLING, visible: (r) => r.status === 'submitted', fields: [
                    { key: 'reason', label: 'Reason given by the payer', type: 'textarea', required: true, maxLength: 1000 },
                    { key: 'denialCode', label: 'Denial code', type: 'text', maxLength: 50 }] },
                { name: 'cancel', label: 'Cancel the claim', icon: 'pi pi-times', severity: 'danger', groups: BILLING, visible: (r) => ['draft', 'submitted', 'denied'].includes(r.status), confirm: 'Cancel this claim?' }
            ]
        },

        // ── Pre-authorisations ───────────────────────────────────────────────
        {
            key: 'preauths',
            label: 'Pre-authorisations',
            singular: 'Pre-authorisation',
            icon: 'pi pi-verified',
            idField: 'preauthId',
            writeGroups: CLINICAL_AND_BILLING,
            lockedWhen: (r) => r.status !== 'draft',
            emptyMessage: 'No pre-authorisation requests match.',
            fields: [
                { key: 'policyId', label: 'Policy', type: 'lookup', lookup: ACTIVE_POLICIES, required: true, createOnly: true },
                { key: 'serviceDescription', label: 'What is planned', type: 'textarea', required: true, maxLength: 2000 },
                { key: 'diagnosis', label: 'Diagnosis', type: 'textarea', maxLength: 1000 },
                { key: 'estimatedAmount', label: 'Estimated cost', type: 'number', required: true, min: 0, step: 0.01 },
                { key: 'plannedDate', label: 'Planned date', type: 'date' },
                { key: 'notes', label: 'Notes', type: 'textarea', maxLength: 2000 }
            ],
            columns: [
                { key: 'patientName', label: 'Patient' },
                { key: 'payerName', label: 'Payer' },
                { key: 'serviceDescription', label: 'Planned' },
                { key: 'estimatedAmount', label: 'Asked', kind: 'money' },
                { key: 'approvedAmount', label: 'Approved', kind: 'money' },
                { key: 'authorizationNumber', label: 'Authorisation no.' },
                { key: 'validUntil', label: 'Valid until', kind: 'date' },
                { key: 'status', label: 'Status', kind: 'tag' }
            ],
            tagSeverity: { draft: 'secondary', submitted: 'warn', approved: 'success', 'partially-approved': 'info', denied: 'danger', cancelled: 'secondary', expired: 'secondary' },
            filters: [{ key: 'status', label: 'Status', options: opts(['draft', 'submitted', 'approved', 'partially-approved', 'denied', 'cancelled', 'expired']) }],
            actions: [
                { name: 'submit', label: 'Mark as sent to the payer', icon: 'pi pi-send', severity: 'info', groups: BILLING, visible: (r) => r.status === 'draft', fields: [{ key: 'payerReference', label: 'Payer reference number', type: 'text', maxLength: 100, hint: 'There is no electronic link to the payer yet: send the request on the payer portal, then record its number here.' }] },
                {
                    name: 'approve', label: 'Payer has approved', icon: 'pi pi-check', severity: 'success', groups: BILLING,
                    visible: (r) => r.status === 'submitted',
                    prefill: (r) => ({ approvedAmount: r.estimatedAmount }),
                    fields: [
                        { key: 'approvedAmount', label: 'Approved amount', type: 'number', required: true, min: 0.01, step: 0.01 },
                        { key: 'authorizationNumber', label: 'Authorisation number', type: 'text', required: true, maxLength: 100 },
                        { key: 'validUntil', label: 'Valid until', type: 'date' }
                    ]
                },
                { name: 'deny', label: 'Payer has denied', icon: 'pi pi-ban', severity: 'danger', groups: BILLING, visible: (r) => r.status === 'submitted', fields: [{ key: 'reason', label: 'Reason given by the payer', type: 'textarea', required: true, maxLength: 1000 }] },
                { name: 'cancel', label: 'Cancel the request', icon: 'pi pi-times', severity: 'danger', groups: CLINICAL_AND_BILLING, visible: (r) => ['draft', 'submitted'].includes(r.status), confirm: 'Cancel this pre-authorisation request?' }
            ]
        },

        // ── Eligibility ──────────────────────────────────────────────────────
        {
            key: 'eligibility',
            label: 'Eligibility checks',
            singular: 'Eligibility check',
            icon: 'pi pi-search',
            idField: 'checkId',
            writeGroups: DESK,
            lockedWhen: () => true,
            emptyMessage: 'No checks yet.',
            fields: [
                { key: 'policyId', label: 'Policy', type: 'lookup', lookup: ACTIVE_POLICIES, required: true },
                { key: 'serviceDate', label: 'Date of the visit', type: 'date', hint: 'Leave empty for today. The answer comes from the dates on the policy — there is no live link to the payer yet.' },
                { key: 'notes', label: 'Notes', type: 'text', maxLength: 500 }
            ],
            columns: [
                { key: 'checkedAt', label: 'Checked', kind: 'datetime' },
                { key: 'patientName', label: 'Patient' },
                { key: 'payerName', label: 'Payer' },
                { key: 'serviceDate', label: 'Visit date', kind: 'date' },
                { key: 'result', label: 'Answer', kind: 'tag' },
                { key: 'reason', label: 'Why not' },
                { key: 'coveragePercent', label: 'Cover %' },
                { key: 'copayAmount', label: 'Co-payment', kind: 'money' },
                { key: 'payerConfirmation', label: 'Payer link', kind: 'tag' }
            ],
            tagSeverity: { eligible: 'success', 'not-eligible': 'danger', 'not-connected': 'secondary', confirmed: 'success' }
        },

        // ── Policies ─────────────────────────────────────────────────────────
        {
            key: 'policies',
            label: 'Patient policies',
            singular: 'Policy',
            icon: 'pi pi-id-card',
            idField: 'policyId',
            writeGroups: DESK,
            emptyMessage: 'No policies recorded.',
            fields: [
                { key: 'patientId', label: 'Patient', type: 'patient', nameKey: 'patientName', required: true, createOnly: true },
                { key: 'payerId', label: 'Payer', type: 'lookup', lookup: ACTIVE_PAYERS, required: true },
                { key: 'memberId', label: 'Member number (on the card)', type: 'text', required: true, maxLength: 60 },
                { key: 'planName', label: 'Plan', type: 'text', maxLength: 150 },
                { key: 'priority', label: 'This policy is', type: 'select', options: [{ label: 'Primary', value: 'primary' }, { label: 'Secondary', value: 'secondary' }] },
                { key: 'coveragePercent', label: 'Cover %', type: 'number', min: 0, max: 100, step: 1 },
                { key: 'copayAmount', label: 'Co-payment per visit', type: 'number', min: 0, step: 0.01 },
                { key: 'annualLimit', label: 'Yearly limit', type: 'number', min: 0, step: 0.01 },
                { key: 'validFrom', label: 'Valid from', type: 'date', required: true },
                { key: 'validTo', label: 'Valid to', type: 'date' },
                { key: 'status', label: 'Status', type: 'select', options: opts(['active', 'inactive']) },
                { key: 'notes', label: 'Notes', type: 'textarea', maxLength: 1000 }
            ],
            columns: [
                { key: 'patientName', label: 'Patient' },
                { key: 'payerName', label: 'Payer' },
                { key: 'planName', label: 'Plan' },
                { key: 'memberId', label: 'Member no.' },
                { key: 'coveragePercent', label: 'Cover %' },
                { key: 'copayAmount', label: 'Co-payment', kind: 'money' },
                { key: 'validFrom', label: 'From', kind: 'date' },
                { key: 'validTo', label: 'To', kind: 'date' },
                { key: 'status', label: 'Status', kind: 'tag' }
            ],
            tagSeverity: { active: 'success', inactive: 'secondary' }
        },

        // ── Payers ───────────────────────────────────────────────────────────
        {
            key: 'payers',
            label: 'Payers',
            singular: 'Payer',
            icon: 'pi pi-building',
            idField: 'payerId',
            writeGroups: BILLING,
            emptyMessage: 'No insurance companies recorded.',
            fields: [
                { key: 'name', label: 'Name', type: 'text', required: true, maxLength: 150 },
                { key: 'code', label: 'Code', type: 'text', maxLength: 30 },
                { key: 'payerType', label: 'Kind', type: 'select', options: [{ label: 'Private insurer', value: 'private' }, { label: 'Government', value: 'government' }, { label: 'Third-party administrator', value: 'tpa' }, { label: 'Self-funded employer', value: 'self-funded' }, { label: 'Other', value: 'other' }] },
                { key: 'claimChannel', label: 'Claims are sent by', type: 'select', options: [{ label: 'Payer portal', value: 'portal' }, { label: 'E-mail', value: 'email' }, { label: 'Electronic link (EDI)', value: 'edi' }, { label: 'Paper', value: 'paper' }] },
                { key: 'contactEmail', label: 'Contact e-mail', type: 'text', maxLength: 254 },
                { key: 'contactPhone', label: 'Contact phone', type: 'text', maxLength: 20 },
                { key: 'status', label: 'Status', type: 'select', options: opts(['active', 'inactive']) },
                { key: 'notes', label: 'Notes', type: 'textarea', maxLength: 1000 }
            ],
            columns: [
                { key: 'name', label: 'Payer' },
                { key: 'code', label: 'Code' },
                { key: 'payerType', label: 'Kind', kind: 'tag' },
                { key: 'claimChannel', label: 'Claims by', kind: 'tag' },
                { key: 'contactEmail', label: 'E-mail' },
                { key: 'status', label: 'Status', kind: 'tag' }
            ],
            tagSeverity: { active: 'success', inactive: 'secondary' }
        }
    ]
};
