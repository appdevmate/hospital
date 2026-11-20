import { ModuleConfig, ModuleField, ModuleOption } from '@/components/module-page/module-config';
import { OPEN_ADMISSIONS } from './inpatient.config';

/**
 * Emergency room screen (AKW-FS-03 §6d).
 * Back end: akwadona-cdk/lambda/akwadona-emergency/index.js — keep the two in step.
 */

const opts = (values: string[]): ModuleOption[] => values.map((v) => ({ value: v, label: v.charAt(0).toUpperCase() + v.slice(1).replace(/-/g, ' ') }));
const CLINICAL = ['Doctors', 'Nurses', 'Reception'];
const WARD_STAFF = ['Doctors', 'Nurses'];
const ACTIVE = ['waiting', 'triaged', 'in-treatment', 'observation'];
const isActive = (r: any) => ACTIVE.includes(r.status);

const TRIAGE_LEVELS: ModuleOption[] = [
    { value: 1, label: '1 — Resuscitation (life at risk now)' },
    { value: 2, label: '2 — Emergent (within 10 minutes)' },
    { value: 3, label: '3 — Urgent (within 30 minutes)' },
    { value: 4, label: '4 — Less urgent (within 1 hour)' },
    { value: 5, label: '5 — Non-urgent (within 2 hours)' }
];

const TRIAGE_VITALS: ModuleField[] = [
    { key: 'temperatureC', label: 'Temperature (°C)', type: 'number', min: 30, max: 45, step: 0.1 },
    { key: 'pulse', label: 'Pulse (beats / min)', type: 'number', min: 20, max: 250 },
    { key: 'respiratoryRate', label: 'Breathing rate (breaths / min)', type: 'number', min: 4, max: 80 },
    { key: 'systolic', label: 'Blood pressure — upper (mmHg)', type: 'number', min: 40, max: 300 },
    { key: 'diastolic', label: 'Blood pressure — lower (mmHg)', type: 'number', min: 20, max: 200 },
    { key: 'spo2', label: 'Oxygen saturation (%)', type: 'number', min: 50, max: 100 },
    { key: 'painScore', label: 'Pain (0 = none, 10 = worst)', type: 'number', min: 0, max: 10 }
];

export const EMERGENCY_CONFIG: ModuleConfig = {
    module: 'emergency',
    title: 'Emergency',
    subtitle: 'Arrivals, triage, treatment and outcome. Sickest patients are listed first.',
    icon: 'pi pi-bolt',
    summary: [
        { key: 'waiting', label: 'Waiting for triage', icon: 'pi pi-hourglass' },
        { key: 'triaged', label: 'Waiting for a doctor', icon: 'pi pi-user-plus' },
        { key: 'inTreatment', label: 'In treatment', icon: 'pi pi-heart' },
        { key: 'observation', label: 'In observation', icon: 'pi pi-eye' },
        { key: 'critical', label: 'Level 1–2 now', icon: 'pi pi-exclamation-triangle' },
        { key: 'longestWaitMinutes', label: 'Longest wait (min)', icon: 'pi pi-stopwatch' }
    ],
    entities: [
        {
            key: 'visits',
            label: 'Emergency board',
            singular: 'Emergency visit',
            icon: 'pi pi-bolt',
            idField: 'visitId',
            writeGroups: CLINICAL,
            lockedWhen: (r) => !isActive(r),
            emptyMessage: 'The emergency room is empty.',
            fields: [
                { key: 'patientId', label: 'Registered patient', type: 'patient', nameKey: 'patientName', hint: 'Leave empty if the patient is not registered yet or cannot be identified.' },
                { key: 'patientName', label: 'Name or description', type: 'text', required: true, maxLength: 200, showWhen: (f) => !f['patientId'], hint: 'For example: unknown man, about 40, blue jacket' },
                { key: 'arrivalMode', label: 'Arrived by', type: 'select', options: opts(['walk-in', 'ambulance', 'referral', 'police', 'other']) },
                { key: 'chiefComplaint', label: 'Main complaint', type: 'textarea', required: true, maxLength: 1000 },
                { key: 'contactPhone', label: 'Contact phone', type: 'text', maxLength: 20 },
                { key: 'notes', label: 'Notes', type: 'textarea', maxLength: 3000 }
            ],
            columns: [
                { key: 'triageLevel', label: 'Triage', kind: 'tag' },
                { key: 'patientName', label: 'Patient' },
                { key: 'chiefComplaint', label: 'Complaint' },
                { key: 'arrivalAt', label: 'Arrived', kind: 'datetime' },
                { key: 'waitingMinutes', label: 'Waited (min)' },
                { key: 'overTarget', label: 'Over target', kind: 'bool' },
                { key: 'status', label: 'Status', kind: 'tag' },
                { key: 'doctorName', label: 'Doctor' },
                { key: 'bay', label: 'Bay' }
            ],
            tagSeverity: {
                '1': 'danger', '2': 'danger', '3': 'warn', '4': 'info', '5': 'secondary',
                waiting: 'warn', triaged: 'info', 'in-treatment': 'success', observation: 'info',
                discharged: 'secondary', admitted: 'secondary', transferred: 'secondary', deceased: 'contrast', 'left-without-being-seen': 'secondary'
            },
            filters: [
                { key: 'status', label: 'Status', options: opts(['waiting', 'triaged', 'in-treatment', 'observation', 'discharged', 'admitted', 'transferred', 'deceased', 'left-without-being-seen']) },
                { key: 'triageLevel', label: 'Triage level', options: [1, 2, 3, 4, 5].map((n) => ({ label: String(n), value: String(n) })) }
            ],
            actions: [
                {
                    name: 'triage', label: 'Triage', icon: 'pi pi-sort-amount-up', severity: 'warn', groups: WARD_STAFF,
                    visible: (r) => ['waiting', 'triaged'].includes(r.status),
                    fields: [
                        { key: 'triageLevel', label: 'Urgency level', type: 'select', required: true, options: TRIAGE_LEVELS },
                        { key: 'triageNotes', label: 'Triage notes', type: 'textarea', maxLength: 2000 },
                        ...TRIAGE_VITALS
                    ]
                },
                {
                    name: 'assign', label: 'Doctor takes the patient', icon: 'pi pi-user-plus', severity: 'success', groups: WARD_STAFF,
                    visible: (r) => isActive(r),
                    fields: [
                        { key: 'doctorId', label: 'Doctor', type: 'doctor', nameKey: 'doctorName', required: true, defaultToSelfDoctor: true },
                        { key: 'bay', label: 'Bay / room', type: 'text', maxLength: 30 }
                    ]
                },
                { name: 'observe', label: 'Move to observation', icon: 'pi pi-eye', severity: 'info', groups: WARD_STAFF, visible: (r) => r.status === 'in-treatment', confirm: 'Move this patient to observation?' },
                { name: 'resume', label: 'Back to treatment', icon: 'pi pi-undo', severity: 'info', groups: WARD_STAFF, visible: (r) => r.status === 'observation', confirm: 'Move this patient back to treatment?' },
                {
                    name: 'dispose', label: 'Close the visit', icon: 'pi pi-flag', severity: 'success', groups: ['Doctors'],
                    visible: (r) => ['in-treatment', 'observation'].includes(r.status),
                    fields: [
                        { key: 'disposition', label: 'Outcome', type: 'select', required: true, options: [
                            { label: 'Sent home', value: 'discharged' }, { label: 'Admitted to a ward', value: 'admitted' },
                            { label: 'Transferred to another hospital', value: 'transferred' }, { label: 'Died', value: 'deceased' }] },
                        { key: 'admissionId', label: 'Admission', type: 'lookup', lookup: OPEN_ADMISSIONS, showWhen: (f) => f['disposition'] === 'admitted', hint: 'Admit the patient on the Inpatient page first, then choose the stay here.' },
                        { key: 'dispositionNotes', label: 'Summary and advice', type: 'textarea', required: true, maxLength: 4000 }
                    ]
                },
                {
                    name: 'left', label: 'Left without being seen', icon: 'pi pi-user-minus', severity: 'danger', groups: CLINICAL,
                    visible: (r) => ['waiting', 'triaged'].includes(r.status),
                    fields: [{ key: 'dispositionNotes', label: 'What happened', type: 'textarea', maxLength: 1000 }]
                }
            ]
        }
    ]
};
