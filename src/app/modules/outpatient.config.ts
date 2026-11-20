import { ModuleConfig, ModuleOption } from '@/components/module-page/module-config';

/**
 * Outpatient module screen (AKW-FS-03 §6a).
 * Back end: akwadona-cdk/lambda/akwadona-outpatient/index.js — keep the two in step.
 */

const opts = (values: string[]): ModuleOption[] => values.map((v) => ({ value: v, label: v.charAt(0).toUpperCase() + v.slice(1).replace(/-/g, ' ') }));
const ADMINS = ['Admin', 'Developers'];
const FRONT_DESK = ['Doctors', 'Nurses', 'Reception'];

export const OUTPATIENT_CONFIG: ModuleConfig = {
    module: 'outpatient',
    title: 'Outpatient',
    subtitle: 'Waiting list, referrals, follow-up visits and doctor leave.',
    icon: 'pi pi-users',
    summary: [
        { key: 'waiting', label: 'Waiting', icon: 'pi pi-hourglass' },
        { key: 'offered', label: 'Slot offered', icon: 'pi pi-send' },
        { key: 'referralsOpen', label: 'Open referrals', icon: 'pi pi-share-alt' },
        { key: 'followUpsDue', label: 'Follow-ups due', icon: 'pi pi-exclamation-circle' },
        { key: 'followUpsUpcoming', label: 'Follow-ups upcoming', icon: 'pi pi-calendar' }
    ],
    entities: [
        // ── Waiting list ─────────────────────────────────────────────────────
        {
            key: 'waiting-list',
            label: 'Waiting list',
            singular: 'Waiting-list entry',
            icon: 'pi pi-hourglass',
            idField: 'waitlistId',
            writeGroups: FRONT_DESK,
            lockedWhen: (r) => ['booked', 'cancelled'].includes(r.status),
            emptyMessage: 'Nobody is waiting.',
            fields: [
                { key: 'patientId', label: 'Patient', type: 'patient', nameKey: 'patientName', required: true, createOnly: true },
                { key: 'doctorId', label: 'Doctor', type: 'doctor', nameKey: 'doctorName', hint: 'Choose a doctor, a department, or both.' },
                { key: 'department', label: 'Department', type: 'text', maxLength: 100 },
                { key: 'priority', label: 'Priority', type: 'select', options: opts(['routine', 'urgent']) },
                { key: 'preferredFrom', label: 'Earliest date', type: 'date' },
                { key: 'preferredTo', label: 'Latest date', type: 'date' },
                { key: 'contactPhone', label: 'Contact phone', type: 'text', maxLength: 20 },
                { key: 'reason', label: 'Reason', type: 'textarea', maxLength: 500 },
                { key: 'notes', label: 'Notes', type: 'textarea', maxLength: 2000 }
            ],
            columns: [
                { key: 'patientName', label: 'Patient' },
                { key: 'doctorName', label: 'Doctor' },
                { key: 'department', label: 'Department' },
                { key: 'priority', label: 'Priority', kind: 'tag' },
                { key: 'status', label: 'Status', kind: 'tag' },
                { key: 'offeredDate', label: 'Offered date', kind: 'date' },
                { key: 'createdAt', label: 'Added', kind: 'datetime' }
            ],
            tagSeverity: { routine: 'secondary', urgent: 'danger', waiting: 'warn', offered: 'info', booked: 'success', cancelled: 'secondary', expired: 'secondary' },
            filters: [
                { key: 'status', label: 'Status', options: opts(['waiting', 'offered', 'booked', 'cancelled', 'expired']) },
                { key: 'priority', label: 'Priority', options: opts(['routine', 'urgent']) }
            ],
            actions: [
                {
                    name: 'offer', label: 'Offer a slot', icon: 'pi pi-send', severity: 'info', groups: FRONT_DESK,
                    visible: (r) => ['waiting', 'offered'].includes(r.status),
                    fields: [
                        { key: 'offeredDate', label: 'Date', type: 'date', required: true },
                        { key: 'offeredStartTime', label: 'Start time', type: 'time', required: true },
                        { key: 'offeredEndTime', label: 'End time', type: 'time' }
                    ]
                },
                {
                    name: 'book', label: 'Mark as booked', icon: 'pi pi-check', severity: 'success', groups: FRONT_DESK,
                    visible: (r) => ['waiting', 'offered'].includes(r.status),
                    fields: [{ key: 'appointmentId', label: 'Appointment number', type: 'text', required: true, hint: 'Create the appointment on the Appointments page first, then enter its number here.' }]
                },
                {
                    name: 'cancel', label: 'Cancel entry', icon: 'pi pi-times', severity: 'danger', groups: FRONT_DESK,
                    visible: (r) => ['waiting', 'offered'].includes(r.status),
                    fields: [{ key: 'reason', label: 'Reason', type: 'textarea', maxLength: 500 }]
                }
            ]
        },

        // ── Referrals ────────────────────────────────────────────────────────
        {
            key: 'referrals',
            label: 'Referrals',
            singular: 'Referral',
            icon: 'pi pi-share-alt',
            idField: 'referralId',
            writeGroups: ['Doctors'],
            lockedWhen: (r) => ['completed', 'cancelled', 'declined'].includes(r.status),
            emptyMessage: 'No referrals.',
            fields: [
                { key: 'patientId', label: 'Patient', type: 'patient', nameKey: 'patientName', required: true, createOnly: true },
                { key: 'fromDoctorId', label: 'Referring doctor', type: 'doctor', nameKey: 'fromDoctorName', createOnly: true, defaultToSelfDoctor: true },
                { key: 'referralType', label: 'Type', type: 'select', options: opts(['internal', 'external']), hint: 'Internal = inside this hospital. External = another facility.' },
                { key: 'toDoctorId', label: 'To doctor', type: 'doctor', nameKey: 'toDoctorName', showWhen: (f) => f['referralType'] !== 'external' },
                { key: 'toDepartment', label: 'To department', type: 'text', maxLength: 100, showWhen: (f) => f['referralType'] !== 'external' },
                { key: 'externalFacility', label: 'External facility', type: 'text', maxLength: 200, required: true, showWhen: (f) => f['referralType'] === 'external' },
                { key: 'urgency', label: 'Urgency', type: 'select', options: opts(['routine', 'urgent', 'emergency']) },
                { key: 'reason', label: 'Reason for referral', type: 'textarea', required: true, maxLength: 1000 },
                { key: 'clinicalSummary', label: 'Clinical summary', type: 'textarea', maxLength: 5000 },
                { key: 'notes', label: 'Notes', type: 'textarea', maxLength: 2000 }
            ],
            columns: [
                { key: 'patientName', label: 'Patient' },
                { key: 'fromDoctorName', label: 'From' },
                { key: 'toDoctorName', label: 'To doctor' },
                { key: 'toDepartment', label: 'To department' },
                { key: 'externalFacility', label: 'External facility' },
                { key: 'urgency', label: 'Urgency', kind: 'tag' },
                { key: 'status', label: 'Status', kind: 'tag' },
                { key: 'createdAt', label: 'Created', kind: 'datetime' }
            ],
            tagSeverity: { routine: 'secondary', urgent: 'warn', emergency: 'danger', draft: 'secondary', sent: 'info', accepted: 'success', declined: 'danger', completed: 'success', cancelled: 'secondary' },
            filters: [
                { key: 'status', label: 'Status', options: opts(['draft', 'sent', 'accepted', 'declined', 'completed', 'cancelled']) },
                { key: 'urgency', label: 'Urgency', options: opts(['routine', 'urgent', 'emergency']) }
            ],
            actions: [
                { name: 'send', label: 'Send', icon: 'pi pi-send', severity: 'info', groups: ['Doctors'], visible: (r) => r.status === 'draft', confirm: 'Send this referral to the receiving doctor or department?' },
                { name: 'accept', label: 'Accept', icon: 'pi pi-check', severity: 'success', groups: ['Doctors'], visible: (r) => r.status === 'sent', fields: [{ key: 'responseNotes', label: 'Reply to the referring doctor', type: 'textarea', maxLength: 2000 }] },
                { name: 'decline', label: 'Decline', icon: 'pi pi-ban', severity: 'danger', groups: ['Doctors'], visible: (r) => r.status === 'sent', fields: [{ key: 'responseNotes', label: 'Reason for declining', type: 'textarea', required: true, maxLength: 2000 }] },
                { name: 'complete', label: 'Complete', icon: 'pi pi-flag', severity: 'success', groups: ['Doctors'], visible: (r) => r.status === 'accepted', fields: [{ key: 'responseNotes', label: 'Outcome', type: 'textarea', maxLength: 2000 }] },
                { name: 'cancel', label: 'Cancel', icon: 'pi pi-times', severity: 'danger', groups: ['Doctors'], visible: (r) => ['draft', 'sent', 'accepted'].includes(r.status), confirm: 'Cancel this referral?' }
            ]
        },

        // ── Follow-ups ───────────────────────────────────────────────────────
        {
            key: 'follow-ups',
            label: 'Follow-ups',
            singular: 'Follow-up',
            icon: 'pi pi-replay',
            idField: 'followUpId',
            writeGroups: FRONT_DESK,
            lockedWhen: (r) => ['completed', 'cancelled'].includes(r.status),
            emptyMessage: 'No follow-up visits planned.',
            fields: [
                { key: 'patientId', label: 'Patient', type: 'patient', nameKey: 'patientName', required: true, createOnly: true },
                { key: 'doctorId', label: 'Doctor', type: 'doctor', nameKey: 'doctorName', defaultToSelfDoctor: true },
                { key: 'dueDate', label: 'Due date', type: 'date', required: true },
                { key: 'reason', label: 'Reason', type: 'textarea', required: true, maxLength: 1000 },
                { key: 'instructions', label: 'Instructions for the patient', type: 'textarea', maxLength: 3000 }
            ],
            columns: [
                { key: 'patientName', label: 'Patient' },
                { key: 'doctorName', label: 'Doctor' },
                { key: 'dueDate', label: 'Due', kind: 'date' },
                { key: 'reason', label: 'Reason' },
                { key: 'status', label: 'Status', kind: 'tag' }
            ],
            tagSeverity: { pending: 'warn', scheduled: 'info', completed: 'success', missed: 'danger', cancelled: 'secondary' },
            filters: [{ key: 'status', label: 'Status', options: opts(['pending', 'scheduled', 'completed', 'missed', 'cancelled']) }],
            actions: [
                {
                    name: 'schedule', label: 'Mark as scheduled', icon: 'pi pi-calendar-plus', severity: 'info', groups: FRONT_DESK,
                    visible: (r) => ['pending', 'missed'].includes(r.status),
                    fields: [{ key: 'appointmentId', label: 'Appointment number', type: 'text', required: true, hint: 'Create the appointment on the Appointments page first, then enter its number here.' }]
                },
                { name: 'complete', label: 'Complete', icon: 'pi pi-check', severity: 'success', groups: FRONT_DESK, visible: (r) => ['pending', 'scheduled'].includes(r.status), fields: [{ key: 'outcome', label: 'Outcome', type: 'textarea', maxLength: 3000 }] },
                { name: 'missed', label: 'Patient did not come', icon: 'pi pi-user-minus', severity: 'warn', groups: FRONT_DESK, visible: (r) => ['pending', 'scheduled'].includes(r.status), confirm: 'Mark this follow-up as missed?' },
                { name: 'cancel', label: 'Cancel', icon: 'pi pi-times', severity: 'danger', groups: FRONT_DESK, visible: (r) => ['pending', 'scheduled', 'missed'].includes(r.status), confirm: 'Cancel this follow-up?' }
            ]
        },

        // ── Doctor leave ─────────────────────────────────────────────────────
        {
            key: 'doctor-leave',
            label: 'Doctor leave',
            singular: 'Leave request',
            icon: 'pi pi-calendar-times',
            idField: 'leaveId',
            writeGroups: ['Doctors'],
            lockedWhen: (r) => r.status !== 'pending',
            emptyMessage: 'No leave recorded.',
            fields: [
                { key: 'doctorId', label: 'Doctor', type: 'doctor', nameKey: 'doctorName', required: true, createOnly: true, defaultToSelfDoctor: true },
                { key: 'fromDate', label: 'First day', type: 'date', required: true },
                { key: 'toDate', label: 'Last day', type: 'date', required: true },
                { key: 'leaveType', label: 'Type', type: 'select', options: opts(['annual', 'sick', 'conference', 'emergency', 'other']) },
                { key: 'notes', label: 'Notes', type: 'textarea', maxLength: 1000 }
            ],
            columns: [
                { key: 'doctorName', label: 'Doctor' },
                { key: 'fromDate', label: 'From', kind: 'date' },
                { key: 'toDate', label: 'To', kind: 'date' },
                { key: 'leaveType', label: 'Type', kind: 'tag' },
                { key: 'status', label: 'Status', kind: 'tag' }
            ],
            tagSeverity: { pending: 'warn', approved: 'success', rejected: 'danger', cancelled: 'secondary' },
            filters: [{ key: 'status', label: 'Status', options: opts(['pending', 'approved', 'rejected', 'cancelled']) }],
            actions: [
                { name: 'approve', label: 'Approve', icon: 'pi pi-check', severity: 'success', groups: ADMINS, visible: (r) => r.status === 'pending', confirm: 'Approve this leave? New appointments on these days will be refused.' },
                { name: 'reject', label: 'Reject', icon: 'pi pi-ban', severity: 'danger', groups: ADMINS, visible: (r) => r.status === 'pending', confirm: 'Reject this leave request?' },
                { name: 'cancel', label: 'Cancel leave', icon: 'pi pi-times', severity: 'danger', groups: ['Doctors'], visible: (r) => ['pending', 'approved'].includes(r.status), confirm: 'Cancel this leave?' }
            ]
        }
    ]
};
