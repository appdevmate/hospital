import { ModuleConfig, ModuleLookup, ModuleOption } from '@/components/module-page/module-config';
import { OPEN_ADMISSIONS } from './inpatient.config';

/**
 * Laboratory screen (AKW-FS-03 §10a).
 * Back end: akwadona-cdk/lambda/akwadona-laboratory/index.js — keep the two in step.
 */

const opts = (values: string[]): ModuleOption[] => values.map((v) => ({ value: v, label: v.charAt(0).toUpperCase() + v.slice(1).replace(/-/g, ' ') }));
const LAB = ['LabTechs'];
const DOCTORS = ['Doctors'];
const COLLECTORS = ['Nurses', 'LabTechs', 'Doctors'];

const ACTIVE_TESTS: ModuleLookup = { module: 'laboratory', entity: 'tests', valueKey: 'testId', filters: { status: 'active' }, label: (t) => `${t.name} (${t.code})` };

export const LABORATORY_CONFIG: ModuleConfig = {
    module: 'laboratory',
    title: 'Laboratory',
    subtitle: 'Test orders, sample tracking, results and second-person verification.',
    icon: 'pi pi-filter',
    summary: [
        { key: 'toCollect', label: 'Samples to take', icon: 'pi pi-inbox' },
        { key: 'inLab', label: 'In the lab', icon: 'pi pi-cog' },
        { key: 'toVerify', label: 'Waiting for verification', icon: 'pi pi-check-square' },
        { key: 'statPending', label: 'STAT not finished', icon: 'pi pi-bolt' },
        { key: 'criticalUnseen', label: 'Critical, not acknowledged', icon: 'pi pi-exclamation-triangle' }
    ],
    entities: [
        // ── Orders ───────────────────────────────────────────────────────────
        {
            key: 'orders',
            label: 'Orders and results',
            singular: 'Lab order',
            icon: 'pi pi-list',
            idField: 'orderId',
            writeGroups: DOCTORS,
            lockedWhen: (r) => r.status !== 'ordered',
            emptyMessage: 'No lab orders match.',
            fields: [
                { key: 'patientId', label: 'Patient', type: 'patient', nameKey: 'patientName', required: true, createOnly: true },
                { key: 'testId', label: 'Test', type: 'lookup', lookup: ACTIVE_TESTS, required: true, createOnly: true },
                { key: 'orderingDoctorId', label: 'Ordering doctor', type: 'doctor', nameKey: 'orderingDoctorName', defaultToSelfDoctor: true },
                { key: 'priority', label: 'Priority', type: 'select', options: [{ label: 'Routine', value: 'routine' }, { label: 'Urgent', value: 'urgent' }, { label: 'STAT (at once)', value: 'stat' }] },
                { key: 'admissionId', label: 'Ward stay (if admitted)', type: 'lookup', lookup: OPEN_ADMISSIONS },
                { key: 'clinicalNotes', label: 'Clinical notes for the lab', type: 'textarea', maxLength: 1000 }
            ],
            columns: [
                { key: 'priority', label: 'Priority', kind: 'tag' },
                { key: 'patientName', label: 'Patient' },
                { key: 'testName', label: 'Test' },
                { key: 'status', label: 'Status', kind: 'tag' },
                { key: 'resultValue', label: 'Result' },
                { key: 'unit', label: 'Unit' },
                { key: 'flag', label: 'Flag', kind: 'tag' },
                { key: 'orderingDoctorName', label: 'Doctor' },
                { key: 'orderedAt', label: 'Ordered', kind: 'datetime' }
            ],
            tagSeverity: {
                routine: 'secondary', urgent: 'warn', stat: 'danger',
                ordered: 'warn', collected: 'info', 'in-progress': 'info', resulted: 'warn', verified: 'success', recollect: 'danger', cancelled: 'secondary',
                normal: 'success', low: 'warn', high: 'warn', abnormal: 'warn', 'critical-low': 'danger', 'critical-high': 'danger'
            },
            filters: [
                { key: 'status', label: 'Status', options: opts(['ordered', 'collected', 'in-progress', 'resulted', 'verified', 'recollect', 'cancelled']) },
                { key: 'priority', label: 'Priority', options: opts(['routine', 'urgent', 'stat']) },
                { key: 'critical', label: 'Show', options: [{ label: 'Critical only', value: 'true' }] }
            ],
            actions: [
                { name: 'collect', label: 'Sample taken', icon: 'pi pi-inbox', severity: 'info', groups: COLLECTORS, visible: (r) => ['ordered', 'recollect'].includes(r.status), fields: [{ key: 'specimenBarcode', label: 'Tube label / barcode', type: 'text', maxLength: 60, hint: 'Letters, digits, dot, dash and underscore only.' }] },
                { name: 'receive', label: 'Received in the lab', icon: 'pi pi-download', severity: 'info', groups: LAB, visible: (r) => r.status === 'collected', confirm: 'Is the sample in the lab and fit to use?' },
                { name: 'reject', label: 'Reject the sample', icon: 'pi pi-ban', severity: 'danger', groups: LAB, visible: (r) => ['collected', 'in-progress'].includes(r.status), fields: [{ key: 'reason', label: 'What is wrong with the sample', type: 'textarea', required: true, maxLength: 500 }] },
                {
                    name: 'result', label: 'Enter the result', icon: 'pi pi-pencil', severity: 'success', groups: LAB,
                    visible: (r) => ['in-progress', 'resulted'].includes(r.status),
                    prefill: (r) => ({ resultValue: r.resultValue ?? null, resultText: r.resultText ?? null, resultComment: null, _resultType: r.resultType }),
                    fields: [
                        { key: 'resultValue', label: 'Result (number)', type: 'number', step: 0.01, showWhen: (f) => f['_resultType'] !== 'text' },
                        { key: 'resultText', label: 'Result (text)', type: 'textarea', maxLength: 4000, showWhen: (f) => f['_resultType'] === 'text' },
                        { key: 'abnormal', label: 'This result is abnormal', type: 'checkbox', showWhen: (f) => f['_resultType'] === 'text' },
                        { key: 'resultComment', label: 'Comment', type: 'textarea', maxLength: 2000 }
                    ]
                },
                { name: 'verify', label: 'Verify and release', icon: 'pi pi-check-square', severity: 'success', groups: LAB, strict: true, visible: (r) => r.status === 'resulted', confirm: 'Release this result to the doctor? It cannot be changed afterwards. (You cannot verify a result you typed yourself.)' },
                { name: 'send-back', label: 'Send back to the bench', icon: 'pi pi-undo', severity: 'warn', groups: LAB, strict: true, visible: (r) => r.status === 'resulted', fields: [{ key: 'reason', label: 'What needs to be checked', type: 'textarea', required: true, maxLength: 500 }] },
                { name: 'acknowledge', label: 'I have seen this critical result', icon: 'pi pi-eye', severity: 'danger', groups: DOCTORS, visible: (r) => r.status === 'verified' && r.critical === true && !r.acknowledgedAt, confirm: 'Confirm that you have seen this critical result?' },
                { name: 'cancel', label: 'Cancel the order', icon: 'pi pi-times', severity: 'danger', groups: DOCTORS, visible: (r) => ['ordered', 'recollect'].includes(r.status), fields: [{ key: 'reason', label: 'Reason', type: 'textarea', required: true, maxLength: 500 }] }
            ]
        },

        // ── Catalogue ────────────────────────────────────────────────────────
        {
            key: 'tests',
            label: 'Test catalogue',
            singular: 'Lab test',
            icon: 'pi pi-book',
            idField: 'testId',
            writeGroups: LAB,
            emptyMessage: 'No tests yet. The laboratory adds them here.',
            fields: [
                { key: 'name', label: 'Name', type: 'text', required: true, maxLength: 150 },
                { key: 'code', label: 'Code', type: 'text', required: true, maxLength: 30 },
                { key: 'category', label: 'Section', type: 'select', options: opts(['haematology', 'biochemistry', 'microbiology', 'immunology', 'urinalysis', 'coagulation', 'other']) },
                { key: 'specimenType', label: 'Sample', type: 'select', options: opts(['blood', 'urine', 'stool', 'swab', 'sputum', 'csf', 'tissue', 'other']) },
                { key: 'resultType', label: 'Result is a', type: 'select', options: [{ label: 'Number', value: 'numeric' }, { label: 'Text', value: 'text' }] },
                { key: 'unit', label: 'Unit', type: 'text', maxLength: 30, showWhen: (f) => f['resultType'] !== 'text' },
                { key: 'referenceLow', label: 'Normal from', type: 'number', step: 0.01, showWhen: (f) => f['resultType'] !== 'text' },
                { key: 'referenceHigh', label: 'Normal to', type: 'number', step: 0.01, showWhen: (f) => f['resultType'] !== 'text' },
                { key: 'criticalLow', label: 'Critical at or below', type: 'number', step: 0.01, showWhen: (f) => f['resultType'] !== 'text', hint: 'A verified result at or beyond a critical limit alerts the ordering doctor.' },
                { key: 'criticalHigh', label: 'Critical at or above', type: 'number', step: 0.01, showWhen: (f) => f['resultType'] !== 'text' },
                { key: 'referenceText', label: 'Normal result (text)', type: 'text', maxLength: 300, showWhen: (f) => f['resultType'] === 'text' },
                { key: 'turnaroundHours', label: 'Usual time to result (hours)', type: 'number', min: 0, max: 720 },
                { key: 'price', label: 'Price', type: 'number', min: 0, step: 0.01 },
                { key: 'status', label: 'Status', type: 'select', options: opts(['active', 'inactive']) }
            ],
            columns: [
                { key: 'name', label: 'Test' },
                { key: 'code', label: 'Code' },
                { key: 'category', label: 'Section', kind: 'tag' },
                { key: 'specimenType', label: 'Sample' },
                { key: 'unit', label: 'Unit' },
                { key: 'referenceLow', label: 'Normal from' },
                { key: 'referenceHigh', label: 'Normal to' },
                { key: 'price', label: 'Price', kind: 'money' },
                { key: 'status', label: 'Status', kind: 'tag' }
            ],
            tagSeverity: { active: 'success', inactive: 'secondary' }
        }
    ]
};
