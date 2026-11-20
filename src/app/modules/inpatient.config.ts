import { ModuleConfig, ModuleLookup, ModuleOption } from '@/components/module-page/module-config';

/**
 * Inpatient module screen (AKW-FS-03 §6b).
 * Back end: akwadona-cdk/lambda/akwadona-inpatient/index.js — keep the two in step.
 */

const opts = (values: string[]): ModuleOption[] => values.map((v) => ({ value: v, label: v.charAt(0).toUpperCase() + v.slice(1).replace(/-/g, ' ') }));
const ADMINS = ['Admin', 'Developers'];
const CLINICAL = ['Doctors', 'Nurses', 'Reception'];
const WARD_STAFF = ['Doctors', 'Nurses'];

/** Beds that can take a patient right now. */
export const FREE_BEDS: ModuleLookup = {
    module: 'inpatient', entity: 'beds', valueKey: 'bedId', filters: { status: 'available' },
    label: (b) => `${b.wardName} — bed ${b.bedNumber}`
};
export const ACTIVE_WARDS: ModuleLookup = { module: 'inpatient', entity: 'wards', valueKey: 'wardId', filters: { status: 'active' }, label: (w) => w.name };
/** Patients who are in a bed right now. Used by Nursing, Emergency and Surgery too. */
export const OPEN_ADMISSIONS: ModuleLookup = {
    module: 'inpatient', entity: 'admissions', valueKey: 'admissionId', filters: { status: 'admitted' },
    label: (a) => `${a.patientName} — ${a.wardName}, bed ${a.bedNumber}`
};

export const INPATIENT_CONFIG: ModuleConfig = {
    module: 'inpatient',
    title: 'Inpatient',
    subtitle: 'Wards, beds, admissions, bed transfers and discharge.',
    icon: 'pi pi-building',
    summary: [
        { key: 'beds', label: 'Beds', icon: 'pi pi-th-large' },
        { key: 'occupied', label: 'Occupied', icon: 'pi pi-user' },
        { key: 'available', label: 'Available', icon: 'pi pi-check-circle' },
        { key: 'cleaning', label: 'Being cleaned', icon: 'pi pi-sparkles' },
        { key: 'occupancyPct', label: 'Occupancy %', icon: 'pi pi-chart-pie' }
    ],
    entities: [
        // ── Admissions ───────────────────────────────────────────────────────
        {
            key: 'admissions',
            label: 'Admissions',
            singular: 'Admission',
            icon: 'pi pi-sign-in',
            idField: 'admissionId',
            writeGroups: CLINICAL,
            defaultFilters: { status: 'admitted' },
            lockedWhen: (r) => r.status !== 'admitted',
            emptyMessage: 'No patients match.',
            fields: [
                { key: 'patientId', label: 'Patient', type: 'patient', nameKey: 'patientName', required: true, createOnly: true },
                { key: 'bedId', label: 'Bed', type: 'lookup', lookup: FREE_BEDS, required: true, createOnly: true, hint: 'Only free beds are listed. To move a patient later, use Transfer.' },
                { key: 'admittingDoctorId', label: 'Admitting doctor', type: 'doctor', nameKey: 'admittingDoctorName', defaultToSelfDoctor: true },
                { key: 'admissionType', label: 'Type', type: 'select', options: opts(['elective', 'emergency', 'transfer-in', 'day-case']) },
                { key: 'admittedAt', label: 'Admitted at', type: 'datetime', createOnly: true, hint: 'Leave empty for "now".' },
                { key: 'expectedDischargeDate', label: 'Expected discharge', type: 'date' },
                { key: 'reason', label: 'Reason for admission', type: 'textarea', required: true, maxLength: 2000 },
                { key: 'diagnosis', label: 'Diagnosis', type: 'textarea', maxLength: 2000 },
                { key: 'notes', label: 'Notes', type: 'textarea', maxLength: 3000 }
            ],
            columns: [
                { key: 'patientName', label: 'Patient' },
                { key: 'wardName', label: 'Ward' },
                { key: 'bedNumber', label: 'Bed' },
                { key: 'admittingDoctorName', label: 'Doctor' },
                { key: 'admissionType', label: 'Type', kind: 'tag' },
                { key: 'admittedAt', label: 'Admitted', kind: 'datetime' },
                { key: 'expectedDischargeDate', label: 'Expected out', kind: 'date' },
                { key: 'status', label: 'Status', kind: 'tag' }
            ],
            tagSeverity: { admitted: 'info', discharged: 'success', cancelled: 'secondary', elective: 'secondary', emergency: 'danger', 'transfer-in': 'warn', 'day-case': 'info' },
            filters: [{ key: 'status', label: 'Status', options: opts(['admitted', 'discharged', 'cancelled']) }],
            actions: [
                {
                    name: 'transfer', label: 'Transfer to another bed', icon: 'pi pi-arrow-right-arrow-left', severity: 'info', groups: WARD_STAFF,
                    visible: (r) => r.status === 'admitted',
                    fields: [
                        { key: 'toBedId', label: 'New bed', type: 'lookup', lookup: FREE_BEDS, required: true },
                        { key: 'reason', label: 'Reason', type: 'textarea', maxLength: 500 }
                    ]
                },
                {
                    name: 'discharge', label: 'Discharge', icon: 'pi pi-sign-out', severity: 'success', groups: ['Doctors'],
                    visible: (r) => r.status === 'admitted',
                    fields: [
                        { key: 'dischargeType', label: 'Type of discharge', type: 'select', required: true, options: opts(['routine', 'against-medical-advice', 'transfer-out', 'deceased', 'absconded']) },
                        { key: 'dischargeSummary', label: 'Discharge summary', type: 'textarea', required: true, maxLength: 8000 },
                        { key: 'dischargeInstructions', label: 'Instructions for the patient', type: 'textarea', maxLength: 4000 },
                        { key: 'followUpDate', label: 'Follow-up date', type: 'date', hint: 'If set, the patient is added to the Outpatient follow-up list.' }
                    ]
                },
                {
                    name: 'cancel', label: 'Cancel (entered by mistake)', icon: 'pi pi-times', severity: 'danger', groups: WARD_STAFF,
                    visible: (r) => r.status === 'admitted',
                    fields: [{ key: 'reason', label: 'Reason', type: 'textarea', required: true, maxLength: 500 }]
                }
            ]
        },

        // ── Beds ─────────────────────────────────────────────────────────────
        {
            key: 'beds',
            label: 'Beds',
            singular: 'Bed',
            icon: 'pi pi-th-large',
            idField: 'bedId',
            writeGroups: ADMINS,
            emptyMessage: 'No beds yet. An administrator adds wards first, then beds.',
            fields: [
                { key: 'wardId', label: 'Ward', type: 'lookup', lookup: ACTIVE_WARDS, required: true, createOnly: true },
                { key: 'bedNumber', label: 'Bed number', type: 'text', required: true, maxLength: 20 },
                { key: 'bedType', label: 'Type', type: 'select', options: opts(['standard', 'icu', 'isolation', 'cot', 'bariatric', 'day-care']) },
                { key: 'notes', label: 'Notes', type: 'textarea', maxLength: 500 }
            ],
            columns: [
                { key: 'wardName', label: 'Ward' },
                { key: 'bedNumber', label: 'Bed' },
                { key: 'bedType', label: 'Type', kind: 'tag' },
                { key: 'status', label: 'Status', kind: 'tag' },
                { key: 'patientName', label: 'Patient' },
                { key: 'admittedAt', label: 'Since', kind: 'datetime' }
            ],
            tagSeverity: { available: 'success', occupied: 'info', cleaning: 'warn', maintenance: 'danger' },
            filters: [{ key: 'status', label: 'Status', options: opts(['available', 'occupied', 'cleaning', 'maintenance']) }],
            actions: [
                { name: 'mark-clean', label: 'Cleaning finished', icon: 'pi pi-sparkles', severity: 'success', groups: WARD_STAFF, visible: (r) => r.status === 'cleaning', confirm: 'Is this bed clean and ready for the next patient?' },
                { name: 'maintenance', label: 'Send to maintenance', icon: 'pi pi-wrench', severity: 'warn', groups: WARD_STAFF, visible: (r) => ['available', 'cleaning'].includes(r.status), fields: [{ key: 'reason', label: 'What is wrong', type: 'text', maxLength: 300 }] },
                { name: 'back-in-service', label: 'Back in service', icon: 'pi pi-check', severity: 'success', groups: WARD_STAFF, visible: (r) => r.status === 'maintenance', confirm: 'Put this bed back in service?' },
                { name: 'release', label: 'Free a stuck bed', icon: 'pi pi-unlock', severity: 'danger', groups: ADMINS, visible: (r) => r.status === 'occupied' && !r.patientName, confirm: 'This bed shows "occupied" but no patient is admitted to it. Free it?' }
            ]
        },

        // ── Wards ────────────────────────────────────────────────────────────
        {
            key: 'wards',
            label: 'Wards',
            singular: 'Ward',
            icon: 'pi pi-sitemap',
            idField: 'wardId',
            writeGroups: ADMINS,
            emptyMessage: 'No wards yet.',
            fields: [
                { key: 'name', label: 'Name', type: 'text', required: true, maxLength: 100 },
                { key: 'code', label: 'Short code', type: 'text', maxLength: 20 },
                { key: 'department', label: 'Department', type: 'text', maxLength: 100 },
                { key: 'floor', label: 'Floor', type: 'text', maxLength: 20 },
                { key: 'wardType', label: 'Type', type: 'select', options: opts(['general', 'icu', 'nicu', 'maternity', 'paediatric', 'surgical', 'isolation', 'private', 'day-care']) },
                { key: 'genderPolicy', label: 'For', type: 'select', options: [{ label: 'Anyone', value: 'any' }, { label: 'Men only', value: 'male' }, { label: 'Women only', value: 'female' }] },
                { key: 'status', label: 'Status', type: 'select', options: opts(['active', 'closed']) },
                { key: 'notes', label: 'Notes', type: 'textarea', maxLength: 1000 }
            ],
            columns: [
                { key: 'name', label: 'Ward' },
                { key: 'code', label: 'Code' },
                { key: 'department', label: 'Department' },
                { key: 'floor', label: 'Floor' },
                { key: 'wardType', label: 'Type', kind: 'tag' },
                { key: 'status', label: 'Status', kind: 'tag' }
            ],
            tagSeverity: { active: 'success', closed: 'secondary' }
        },

        // ── Transfer log ─────────────────────────────────────────────────────
        {
            key: 'transfers',
            label: 'Transfer log',
            singular: 'Transfer',
            icon: 'pi pi-history',
            idField: 'transferId',
            readOnly: true,
            emptyMessage: 'No bed moves recorded.',
            fields: [],
            columns: [
                { key: 'patientName', label: 'Patient' },
                { key: 'fromWardName', label: 'From ward' },
                { key: 'fromBedNumber', label: 'From bed' },
                { key: 'toWardName', label: 'To ward' },
                { key: 'toBedNumber', label: 'To bed' },
                { key: 'reason', label: 'Reason' },
                { key: 'transferredAt', label: 'When', kind: 'datetime' },
                { key: 'transferredBy', label: 'By' }
            ]
        }
    ]
};
