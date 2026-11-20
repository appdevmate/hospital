import { ModuleConfig, ModuleField, ModuleOption } from '@/components/module-page/module-config';
import { ACTIVE_WARDS, OPEN_ADMISSIONS } from './inpatient.config';

/**
 * Nursing module screen (AKW-FS-03 §6c).
 * Back end: akwadona-cdk/lambda/akwadona-nursing/index.js — keep the two in step.
 */

const opts = (values: string[]): ModuleOption[] => values.map((v) => ({ value: v, label: v.charAt(0).toUpperCase() + v.slice(1).replace(/-/g, ' ') }));
const WARD_STAFF = ['Doctors', 'Nurses'];
const NURSES = ['Nurses'];
const SHIFTS = opts(['day', 'evening', 'night']);

/** Every bedside record is for an admitted patient, or for a patient picked by name (clinic, emergency room). */
const WHO: ModuleField[] = [
    { key: 'admissionId', label: 'Patient on a ward', type: 'lookup', lookup: OPEN_ADMISSIONS, createOnly: true, hint: 'Choose this for an admitted patient — ward and bed are filled in for you.' },
    { key: 'patientId', label: 'Patient who is not admitted', type: 'patient', nameKey: 'patientName', createOnly: true, showWhen: (f) => !f['admissionId'] }
];

export const NURSING_CONFIG: ModuleConfig = {
    module: 'nursing',
    title: 'Nursing',
    subtitle: 'Vital signs, medication rounds, nursing notes, care plans and shift handover.',
    icon: 'pi pi-heart',
    summary: [
        { key: 'vitalsAlerts24h', label: 'Vitals alerts (24 h)', icon: 'pi pi-exclamation-triangle' },
        { key: 'dosesDueNow', label: 'Doses due now', icon: 'pi pi-clock' },
        { key: 'dosesOverdue', label: 'Doses overdue', icon: 'pi pi-exclamation-circle' },
        { key: 'activeCarePlans', label: 'Active care plans', icon: 'pi pi-list-check' },
        { key: 'handoversToRead', label: 'Handovers to read', icon: 'pi pi-inbox' }
    ],
    entities: [
        // ── Vital signs ──────────────────────────────────────────────────────
        {
            key: 'vitals',
            label: 'Vital signs',
            singular: 'Vital-signs record',
            icon: 'pi pi-wave-pulse',
            idField: 'vitalsId',
            writeGroups: WARD_STAFF,
            lockedWhen: () => true,                       // append-only: a wrong entry is corrected by a new one
            emptyMessage: 'No vital signs recorded.',
            fields: [
                ...WHO,
                { key: 'recordedAt', label: 'Measured at', type: 'datetime', hint: 'Leave empty for "now".' },
                { key: 'temperatureC', label: 'Temperature (°C)', type: 'number', min: 30, max: 45, step: 0.1 },
                { key: 'pulse', label: 'Pulse (beats / min)', type: 'number', min: 20, max: 250 },
                { key: 'respiratoryRate', label: 'Breathing rate (breaths / min)', type: 'number', min: 4, max: 80 },
                { key: 'systolic', label: 'Blood pressure — upper (mmHg)', type: 'number', min: 40, max: 300 },
                { key: 'diastolic', label: 'Blood pressure — lower (mmHg)', type: 'number', min: 20, max: 200 },
                { key: 'spo2', label: 'Oxygen saturation (%)', type: 'number', min: 50, max: 100 },
                { key: 'onOxygen', label: 'Patient is on oxygen', type: 'checkbox' },
                { key: 'painScore', label: 'Pain (0 = none, 10 = worst)', type: 'number', min: 0, max: 10 },
                { key: 'glucoseMmol', label: 'Blood glucose (mmol/L)', type: 'number', min: 1, max: 50, step: 0.1 },
                { key: 'weightKg', label: 'Weight (kg)', type: 'number', min: 0.3, max: 400, step: 0.1 },
                { key: 'consciousness', label: 'Responds to', type: 'select', options: [{ label: 'Alert', value: 'alert' }, { label: 'Voice only', value: 'voice' }, { label: 'Pain only', value: 'pain' }, { label: 'Unresponsive', value: 'unresponsive' }] },
                { key: 'notes', label: 'Notes', type: 'textarea', maxLength: 1000 }
            ],
            columns: [
                { key: 'recordedAt', label: 'When', kind: 'datetime' },
                { key: 'patientName', label: 'Patient' },
                { key: 'bedNumber', label: 'Bed' },
                { key: 'temperatureC', label: '°C' },
                { key: 'pulse', label: 'Pulse' },
                { key: 'respiratoryRate', label: 'Breaths' },
                { key: 'systolic', label: 'BP upper' },
                { key: 'diastolic', label: 'BP lower' },
                { key: 'spo2', label: 'O₂ %' },
                { key: 'alertReasons', label: 'Look again at' },
                { key: 'recordedByName', label: 'By' }
            ],
            filters: [{ key: 'alert', label: 'Show', options: [{ label: 'Alerts only', value: 'true' }] }]
        },

        // ── Medication administration ────────────────────────────────────────
        {
            key: 'mar',
            label: 'Medication round',
            singular: 'Dose',
            icon: 'pi pi-clock',
            idField: 'doseId',
            writeGroups: WARD_STAFF,
            defaultFilters: { status: 'scheduled' },
            lockedWhen: (r) => r.status !== 'scheduled',
            emptyMessage: 'No doses match.',
            fields: [
                ...WHO,
                { key: 'medicationName', label: 'Medicine', type: 'text', required: true, maxLength: 200 },
                { key: 'dose', label: 'Dose', type: 'text', required: true, maxLength: 100, hint: 'For example: 500 mg' },
                { key: 'route', label: 'How it is given', type: 'select', required: true, options: [
                    { label: 'By mouth (oral)', value: 'oral' }, { label: 'Into a vein (IV)', value: 'iv' }, { label: 'Into a muscle (IM)', value: 'im' },
                    { label: 'Under the skin (SC)', value: 'sc' }, { label: 'On the skin (topical)', value: 'topical' }, { label: 'Inhaled', value: 'inhaled' },
                    { label: 'Rectal', value: 'rectal' }, { label: 'Under the tongue', value: 'sublingual' }, { label: 'Other', value: 'other' }] },
                { key: 'frequency', label: 'How often', type: 'text', maxLength: 100, hint: 'For example: every 8 hours' },
                { key: 'scheduledAt', label: 'Due at', type: 'datetime', required: true },
                { key: 'notes', label: 'Notes', type: 'textarea', maxLength: 1000 }
            ],
            columns: [
                { key: 'scheduledAt', label: 'Due', kind: 'datetime' },
                { key: 'patientName', label: 'Patient' },
                { key: 'bedNumber', label: 'Bed' },
                { key: 'medicationName', label: 'Medicine' },
                { key: 'dose', label: 'Dose' },
                { key: 'route', label: 'Route', kind: 'tag' },
                { key: 'status', label: 'Status', kind: 'tag' },
                { key: 'givenByName', label: 'Given by' },
                { key: 'givenAt', label: 'Given at', kind: 'datetime' }
            ],
            tagSeverity: { scheduled: 'warn', given: 'success', held: 'info', refused: 'danger', missed: 'danger' },
            filters: [{ key: 'status', label: 'Status', options: opts(['scheduled', 'given', 'held', 'refused', 'missed']) }],
            actions: [
                { name: 'give', label: 'Given', icon: 'pi pi-check', severity: 'success', groups: WARD_STAFF, visible: (r) => r.status === 'scheduled', confirm: 'Right patient, right medicine, right dose, right route, right time — and you gave it?' },
                { name: 'hold', label: 'Hold', icon: 'pi pi-pause', severity: 'info', groups: WARD_STAFF, visible: (r) => r.status === 'scheduled', fields: [{ key: 'reason', label: 'Why is the dose held', type: 'textarea', required: true, maxLength: 500 }] },
                { name: 'refuse', label: 'Patient refused', icon: 'pi pi-ban', severity: 'danger', groups: WARD_STAFF, visible: (r) => r.status === 'scheduled', fields: [{ key: 'reason', label: 'What the patient said', type: 'textarea', required: true, maxLength: 500 }] },
                { name: 'missed', label: 'Missed', icon: 'pi pi-times', severity: 'danger', groups: WARD_STAFF, visible: (r) => r.status === 'scheduled', fields: [{ key: 'reason', label: 'Why it was missed', type: 'textarea', maxLength: 500 }] }
            ]
        },

        // ── Nursing notes ────────────────────────────────────────────────────
        {
            key: 'notes',
            label: 'Nursing notes',
            singular: 'Nursing note',
            icon: 'pi pi-pencil',
            idField: 'noteId',
            writeGroups: NURSES,
            lockedWhen: () => true,                       // append-only
            emptyMessage: 'No notes yet.',
            fields: [
                ...WHO,
                { key: 'noteType', label: 'Kind of note', type: 'select', options: opts(['assessment', 'progress', 'incident', 'education', 'other']) },
                { key: 'shift', label: 'Shift', type: 'select', options: SHIFTS },
                { key: 'note', label: 'Note', type: 'textarea', required: true, maxLength: 5000 }
            ],
            columns: [
                { key: 'recordedAt', label: 'When', kind: 'datetime' },
                { key: 'patientName', label: 'Patient' },
                { key: 'bedNumber', label: 'Bed' },
                { key: 'noteType', label: 'Kind', kind: 'tag' },
                { key: 'shift', label: 'Shift' },
                { key: 'note', label: 'Note' },
                { key: 'recordedByName', label: 'By' }
            ],
            tagSeverity: { incident: 'danger', assessment: 'info', progress: 'secondary', education: 'success', other: 'secondary' },
            filters: [{ key: 'noteType', label: 'Kind', options: opts(['assessment', 'progress', 'incident', 'education', 'other']) }]
        },

        // ── Care plans ───────────────────────────────────────────────────────
        {
            key: 'care-plans',
            label: 'Care plans',
            singular: 'Care plan',
            icon: 'pi pi-list-check',
            idField: 'carePlanId',
            writeGroups: WARD_STAFF,
            defaultFilters: { status: 'active' },
            lockedWhen: (r) => r.status !== 'active',
            emptyMessage: 'No care plans match.',
            fields: [
                ...WHO,
                { key: 'problem', label: 'Problem', type: 'textarea', required: true, maxLength: 1000, hint: 'For example: risk of falls' },
                { key: 'goal', label: 'Goal', type: 'textarea', required: true, maxLength: 1000 },
                { key: 'interventions', label: 'What we will do', type: 'textarea', maxLength: 4000 },
                { key: 'reviewDate', label: 'Review on', type: 'date' }
            ],
            columns: [
                { key: 'patientName', label: 'Patient' },
                { key: 'bedNumber', label: 'Bed' },
                { key: 'problem', label: 'Problem' },
                { key: 'goal', label: 'Goal' },
                { key: 'reviewDate', label: 'Review', kind: 'date' },
                { key: 'status', label: 'Status', kind: 'tag' }
            ],
            tagSeverity: { active: 'info', resolved: 'success', discontinued: 'secondary' },
            filters: [{ key: 'status', label: 'Status', options: opts(['active', 'resolved', 'discontinued']) }],
            actions: [
                { name: 'resolve', label: 'Goal reached', icon: 'pi pi-check', severity: 'success', groups: WARD_STAFF, visible: (r) => r.status === 'active', fields: [{ key: 'outcome', label: 'Outcome', type: 'textarea', maxLength: 2000 }] },
                { name: 'discontinue', label: 'Stop this plan', icon: 'pi pi-times', severity: 'danger', groups: WARD_STAFF, visible: (r) => r.status === 'active', fields: [{ key: 'reason', label: 'Why', type: 'textarea', required: true, maxLength: 500 }] }
            ]
        },

        // ── Shift handover ───────────────────────────────────────────────────
        {
            key: 'handovers',
            label: 'Shift handover',
            singular: 'Handover',
            icon: 'pi pi-sync',
            idField: 'handoverId',
            writeGroups: NURSES,
            lockedWhen: (r) => r.status !== 'draft',
            emptyMessage: 'No handover reports.',
            fields: [
                { key: 'wardId', label: 'Ward', type: 'lookup', lookup: ACTIVE_WARDS, required: true, createOnly: true },
                { key: 'shiftDate', label: 'Date', type: 'date', required: true },
                { key: 'fromShift', label: 'Shift going off', type: 'select', required: true, options: SHIFTS },
                { key: 'toShift', label: 'Shift coming on', type: 'select', required: true, options: SHIFTS },
                { key: 'summary', label: 'Summary of the shift', type: 'textarea', required: true, maxLength: 6000 },
                { key: 'concerns', label: 'Patients to watch', type: 'textarea', maxLength: 3000 },
                { key: 'pendingTasks', label: 'Still to do', type: 'textarea', maxLength: 3000 }
            ],
            columns: [
                { key: 'shiftDate', label: 'Date', kind: 'date' },
                { key: 'wardName', label: 'Ward' },
                { key: 'fromShift', label: 'From' },
                { key: 'toShift', label: 'To' },
                { key: 'authorName', label: 'Written by' },
                { key: 'status', label: 'Status', kind: 'tag' },
                { key: 'acknowledgedByName', label: 'Read by' }
            ],
            tagSeverity: { draft: 'secondary', submitted: 'warn', acknowledged: 'success' },
            filters: [{ key: 'status', label: 'Status', options: opts(['draft', 'submitted', 'acknowledged']) }],
            actions: [
                { name: 'submit', label: 'Hand over', icon: 'pi pi-send', severity: 'info', groups: NURSES, visible: (r) => r.status === 'draft', confirm: 'Hand this report over? The text cannot be changed afterwards.' },
                { name: 'acknowledge', label: 'I have read it', icon: 'pi pi-check', severity: 'success', groups: NURSES, strict: true, visible: (r) => r.status === 'submitted', confirm: 'Confirm that you have read this handover?' }
            ]
        }
    ]
};
