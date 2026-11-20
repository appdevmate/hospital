import { ModuleConfig, ModuleLookup, ModuleOption } from '@/components/module-page/module-config';
import { OPEN_ADMISSIONS } from './inpatient.config';

/**
 * Radiology screen (AKW-FS-03 §10b).
 * Back end: akwadona-cdk/lambda/akwadona-radiology/index.js — keep the two in step.
 */

const opts = (values: string[]): ModuleOption[] => values.map((v) => ({ value: v, label: v.charAt(0).toUpperCase() + v.slice(1).replace(/-/g, ' ') }));
const RAD = ['Radiologists'];
const DOCTORS = ['Doctors'];
const BOOKING = ['Radiologists', 'Reception'];
const MODALITIES: ModuleOption[] = [
    { label: 'X-ray', value: 'xray' }, { label: 'CT scan', value: 'ct' }, { label: 'MRI', value: 'mri' }, { label: 'Ultrasound', value: 'ultrasound' },
    { label: 'Mammography', value: 'mammography' }, { label: 'Fluoroscopy', value: 'fluoroscopy' }, { label: 'Nuclear medicine', value: 'nuclear' }, { label: 'Other', value: 'other' }
];

const ACTIVE_PROCEDURES: ModuleLookup = { module: 'radiology', entity: 'procedures', valueKey: 'procedureId', filters: { status: 'active' }, label: (p) => `${p.name} (${p.code})` };

export const RADIOLOGY_CONFIG: ModuleConfig = {
    module: 'radiology',
    title: 'Radiology',
    subtitle: 'Imaging orders, booking, safety checks, reports and sign-off.',
    icon: 'pi pi-image',
    summary: [
        { key: 'toSchedule', label: 'To book', icon: 'pi pi-calendar-plus' },
        { key: 'today', label: 'Booked today', icon: 'pi pi-calendar' },
        { key: 'toReport', label: 'Waiting for a report', icon: 'pi pi-pencil' },
        { key: 'toSign', label: 'Waiting for signature', icon: 'pi pi-check-square' },
        { key: 'criticalUnseen', label: 'Critical, not acknowledged', icon: 'pi pi-exclamation-triangle' }
    ],
    entities: [
        // ── Orders ───────────────────────────────────────────────────────────
        {
            key: 'orders',
            label: 'Orders and reports',
            singular: 'Imaging order',
            icon: 'pi pi-list',
            idField: 'orderId',
            writeGroups: DOCTORS,
            lockedWhen: (r) => !['ordered', 'scheduled'].includes(r.status),
            emptyMessage: 'No imaging orders match.',
            fields: [
                { key: 'patientId', label: 'Patient', type: 'patient', nameKey: 'patientName', required: true, createOnly: true },
                { key: 'procedureId', label: 'Study', type: 'lookup', lookup: ACTIVE_PROCEDURES, required: true, createOnly: true },
                { key: 'orderingDoctorId', label: 'Ordering doctor', type: 'doctor', nameKey: 'orderingDoctorName', defaultToSelfDoctor: true },
                { key: 'priority', label: 'Priority', type: 'select', options: [{ label: 'Routine', value: 'routine' }, { label: 'Urgent', value: 'urgent' }, { label: 'STAT (at once)', value: 'stat' }] },
                { key: 'clinicalIndication', label: 'Why is this study needed', type: 'textarea', required: true, maxLength: 2000 },
                { key: 'pregnancyStatus', label: 'Pregnancy', type: 'select', hint: 'Must be answered for X-ray, CT, mammography, fluoroscopy and nuclear medicine (they use radiation).', options: [
                    { label: 'Does not apply', value: 'not-applicable' }, { label: 'Not pregnant', value: 'not-pregnant' }, { label: 'Pregnant', value: 'pregnant' }, { label: 'Not known', value: 'unknown' }] },
                { key: 'pregnancyOverrideReason', label: 'Why the study must go ahead', type: 'textarea', maxLength: 500, showWhen: (f) => ['pregnant', 'unknown'].includes(f['pregnancyStatus']) },
                { key: 'contrastAllergyChecked', label: 'Contrast allergy has been checked', type: 'checkbox', hint: 'Needed for studies that use contrast.' },
                { key: 'admissionId', label: 'Ward stay (if admitted)', type: 'lookup', lookup: OPEN_ADMISSIONS }
            ],
            columns: [
                { key: 'priority', label: 'Priority', kind: 'tag' },
                { key: 'accessionNumber', label: 'Accession no.' },
                { key: 'patientName', label: 'Patient' },
                { key: 'procedureName', label: 'Study' },
                { key: 'modality', label: 'Machine', kind: 'tag' },
                { key: 'scheduledDate', label: 'Date', kind: 'date' },
                { key: 'startTime', label: 'Time' },
                { key: 'status', label: 'Status', kind: 'tag' },
                { key: 'critical', label: 'Critical', kind: 'bool' },
                { key: 'orderingDoctorName', label: 'Doctor' }
            ],
            tagSeverity: {
                routine: 'secondary', urgent: 'warn', stat: 'danger',
                ordered: 'warn', scheduled: 'info', 'in-progress': 'info', performed: 'warn', reported: 'warn', final: 'success', cancelled: 'secondary',
                xray: 'secondary', ct: 'secondary', mri: 'secondary', ultrasound: 'secondary', mammography: 'secondary', fluoroscopy: 'secondary', nuclear: 'secondary', other: 'secondary'
            },
            filters: [
                { key: 'status', label: 'Status', options: opts(['ordered', 'scheduled', 'in-progress', 'performed', 'reported', 'final', 'cancelled']) },
                { key: 'modality', label: 'Machine', options: MODALITIES },
                { key: 'critical', label: 'Show', options: [{ label: 'Critical only', value: 'true' }] }
            ],
            actions: [
                {
                    name: 'schedule', label: 'Book / move the slot', icon: 'pi pi-calendar-plus', severity: 'info', groups: BOOKING,
                    visible: (r) => ['ordered', 'scheduled'].includes(r.status),
                    prefill: (r) => ({ scheduledDate: r.scheduledDate ?? null, startTime: r.startTime ?? null, room: r.room ?? null }),
                    fields: [
                        { key: 'scheduledDate', label: 'Date', type: 'date', required: true },
                        { key: 'startTime', label: 'Time', type: 'time', required: true },
                        { key: 'room', label: 'Room / machine', type: 'text', maxLength: 50 }
                    ]
                },
                {
                    name: 'start', label: 'Start (safety check)', icon: 'pi pi-play', severity: 'success', groups: RAD,
                    visible: (r) => ['ordered', 'scheduled'].includes(r.status),
                    prefill: (r) => ({ _ionising: ['xray', 'ct', 'fluoroscopy', 'nuclear', 'mammography'].includes(r.modality), _contrast: r.usesContrast === true }),
                    fields: [
                        { key: 'identityConfirmed', label: 'Patient identity confirmed', type: 'checkbox', required: true },
                        { key: 'pregnancyConfirmed', label: 'Pregnancy question asked again at the machine', type: 'checkbox', required: true, showWhen: (f) => f['_ionising'] === true },
                        { key: 'contrastChecked', label: 'Contrast allergy and kidney function checked', type: 'checkbox', required: true, showWhen: (f) => f['_contrast'] === true }
                    ]
                },
                { name: 'perform', label: 'Pictures taken', icon: 'pi pi-camera', severity: 'success', groups: RAD, visible: (r) => r.status === 'in-progress', fields: [{ key: 'technicianNotes', label: 'Technologist notes', type: 'textarea', maxLength: 1000 }] },
                {
                    name: 'report', label: 'Write / edit the report', icon: 'pi pi-pencil', severity: 'success', groups: RAD,
                    visible: (r) => ['performed', 'reported'].includes(r.status),
                    prefill: (r) => ({ findings: r.findings ?? null, impression: r.impression ?? null, critical: r.critical === true }),
                    fields: [
                        { key: 'findings', label: 'Findings', type: 'textarea', required: true, maxLength: 10000 },
                        { key: 'impression', label: 'Impression (conclusion)', type: 'textarea', required: true, maxLength: 4000 },
                        { key: 'critical', label: 'Critical finding — alert the ordering doctor when signed', type: 'checkbox' }
                    ]
                },
                { name: 'sign', label: 'Sign the report', icon: 'pi pi-check-square', severity: 'success', groups: RAD, strict: true, visible: (r) => r.status === 'reported', confirm: 'Sign this report? A signed report cannot be changed — only an addendum can be added.' },
                {
                    name: 'addendum', label: 'Add an addendum', icon: 'pi pi-plus', severity: 'info', groups: RAD, strict: true,
                    visible: (r) => r.status === 'final',
                    fields: [
                        { key: 'text', label: 'Addendum', type: 'textarea', required: true, maxLength: 4000 },
                        { key: 'critical', label: 'This makes the report critical', type: 'checkbox' }
                    ]
                },
                { name: 'acknowledge', label: 'I have read this critical report', icon: 'pi pi-eye', severity: 'danger', groups: DOCTORS, visible: (r) => r.status === 'final' && r.critical === true && !r.acknowledgedAt, confirm: 'Confirm that you have read this critical report?' },
                { name: 'cancel', label: 'Cancel the order', icon: 'pi pi-times', severity: 'danger', groups: ['Doctors', 'Radiologists'], visible: (r) => ['ordered', 'scheduled'].includes(r.status), fields: [{ key: 'reason', label: 'Reason', type: 'textarea', required: true, maxLength: 500 }] }
            ]
        },

        // ── Catalogue ────────────────────────────────────────────────────────
        {
            key: 'procedures',
            label: 'Study catalogue',
            singular: 'Imaging study',
            icon: 'pi pi-book',
            idField: 'procedureId',
            writeGroups: RAD,
            emptyMessage: 'No studies yet. Radiology adds them here.',
            fields: [
                { key: 'name', label: 'Name', type: 'text', required: true, maxLength: 150 },
                { key: 'code', label: 'Code', type: 'text', required: true, maxLength: 30 },
                { key: 'modality', label: 'Machine', type: 'select', required: true, options: MODALITIES },
                { key: 'bodyPart', label: 'Body part', type: 'text', maxLength: 100 },
                { key: 'usesContrast', label: 'Uses contrast', type: 'checkbox' },
                { key: 'preparation', label: 'How the patient prepares', type: 'textarea', maxLength: 1000 },
                { key: 'durationMinutes', label: 'Usual length (minutes)', type: 'number', min: 1, max: 600 },
                { key: 'price', label: 'Price', type: 'number', min: 0, step: 0.01 },
                { key: 'status', label: 'Status', type: 'select', options: opts(['active', 'inactive']) }
            ],
            columns: [
                { key: 'name', label: 'Study' },
                { key: 'code', label: 'Code' },
                { key: 'modality', label: 'Machine', kind: 'tag' },
                { key: 'bodyPart', label: 'Body part' },
                { key: 'usesContrast', label: 'Contrast', kind: 'bool' },
                { key: 'price', label: 'Price', kind: 'money' },
                { key: 'status', label: 'Status', kind: 'tag' }
            ],
            tagSeverity: { active: 'success', inactive: 'secondary' }
        }
    ]
};
