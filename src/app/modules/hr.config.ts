import { ModuleConfig, ModuleLookup, ModuleOption } from '@/components/module-page/module-config';

/**
 * Staff / HR screen (AKW-FS-03 §15a).
 * Back end: akwadona-cdk/lambda/akwadona-hr/index.js — keep the two in step.
 */

const opts = (values: string[]): ModuleOption[] => values.map((v) => ({ value: v, label: v.charAt(0).toUpperCase() + v.slice(1).replace(/-/g, ' ') }));
const HR = ['HR'];
const SHIFTS = opts(['day', 'evening', 'night']);
const STATE_COLOURS = { valid: 'success', expiring: 'warn', expired: 'danger', none: 'secondary' } as const;

const ACTIVE_STAFF: ModuleLookup = { module: 'hr', entity: 'staff', valueKey: 'staffId', filters: { status: 'active' }, label: (s) => `${s.fullName} (${s.employeeNumber})` };
const ALL_STAFF: ModuleLookup = { module: 'hr', entity: 'staff', valueKey: 'staffId', label: (s) => `${s.fullName} (${s.employeeNumber})` };

export const HR_CONFIG: ModuleConfig = {
    module: 'hr',
    title: 'Staff',
    subtitle: 'Staff files, leave, the duty roster, and licence and training dates. No salary data is kept here.',
    icon: 'pi pi-id-card',
    summary: [
        { key: 'activeStaff', label: 'Active staff', icon: 'pi pi-users' },
        { key: 'onLeaveToday', label: 'On leave today', icon: 'pi pi-calendar-times' },
        { key: 'leaveToDecide', label: 'Leave to decide', icon: 'pi pi-inbox' },
        { key: 'licencesExpiring', label: 'Licences running out', icon: 'pi pi-exclamation-circle' },
        { key: 'licencesExpired', label: 'Licences expired', icon: 'pi pi-times-circle' },
        { key: 'trainingExpiring', label: 'Training to renew', icon: 'pi pi-book' }
    ],
    entities: [
        // ── Staff files ──────────────────────────────────────────────────────
        {
            key: 'staff',
            label: 'Staff files',
            singular: 'Staff member',
            icon: 'pi pi-users',
            idField: 'staffId',
            readGroups: HR,
            writeGroups: HR,
            emptyMessage: 'No staff files yet.',
            fields: [
                { key: 'fullName', label: 'Full name', type: 'text', required: true, maxLength: 150 },
                { key: 'employeeNumber', label: 'Employee number', type: 'text', required: true, createOnly: true, maxLength: 30, hint: 'Letters, digits, dot, dash and underscore. Cannot be changed later.' },
                { key: 'staffType', label: 'Kind of staff', type: 'select', required: true, options: opts(['doctor', 'nurse', 'technician', 'pharmacist', 'administrative', 'support', 'other']) },
                { key: 'jobTitle', label: 'Job title', type: 'text', maxLength: 100 },
                { key: 'department', label: 'Department', type: 'text', maxLength: 100 },
                { key: 'doctorId', label: 'Doctor record (for doctors)', type: 'doctor', showWhen: (f) => f['staffType'] === 'doctor', hint: 'Links leave to the appointment and theatre calendars.' },
                { key: 'email', label: 'E-mail', type: 'text', maxLength: 254 },
                { key: 'phone', label: 'Phone', type: 'text', maxLength: 20 },
                { key: 'hireDate', label: 'Started on', type: 'date' },
                { key: 'contractType', label: 'Contract', type: 'select', options: opts(['full-time', 'part-time', 'contract', 'locum']) },
                { key: 'contractEndDate', label: 'Contract ends', type: 'date' },
                { key: 'licenseNumber', label: 'Professional licence number', type: 'text', maxLength: 60 },
                { key: 'licenseExpiry', label: 'Licence valid until', type: 'date', hint: 'A person whose licence has run out cannot be put on the roster.' },
                { key: 'emergencyContactName', label: 'Emergency contact', type: 'text', maxLength: 150 },
                { key: 'emergencyContactPhone', label: 'Emergency contact phone', type: 'text', maxLength: 20 },
                { key: 'address', label: 'Address', type: 'textarea', maxLength: 500 },
                { key: 'notes', label: 'Notes', type: 'textarea', maxLength: 2000 }
            ],
            columns: [
                { key: 'employeeNumber', label: 'No.' },
                { key: 'fullName', label: 'Name' },
                { key: 'staffType', label: 'Kind', kind: 'tag' },
                { key: 'jobTitle', label: 'Job title' },
                { key: 'department', label: 'Department' },
                { key: 'licenseExpiry', label: 'Licence until', kind: 'date' },
                { key: 'licenceState', label: 'Licence', kind: 'tag' },
                { key: 'onLeaveToday', label: 'On leave', kind: 'bool' },
                { key: 'status', label: 'Status', kind: 'tag' }
            ],
            tagSeverity: { ...STATE_COLOURS, active: 'success', suspended: 'warn', terminated: 'secondary' },
            filters: [
                { key: 'status', label: 'Status', options: opts(['active', 'suspended', 'terminated']) },
                { key: 'staffType', label: 'Kind', options: opts(['doctor', 'nurse', 'technician', 'pharmacist', 'administrative', 'support', 'other']) },
                { key: 'licenceState', label: 'Licence', options: [{ label: 'Running out (60 days)', value: 'expiring' }, { label: 'Expired', value: 'expired' }] }
            ],
            actions: [
                { name: 'suspend', label: 'Suspend', icon: 'pi pi-pause', severity: 'warn', groups: HR, visible: (r) => r.status === 'active', fields: [{ key: 'reason', label: 'Reason', type: 'textarea', required: true, maxLength: 500 }] },
                { name: 'terminate', label: 'End employment', icon: 'pi pi-sign-out', severity: 'danger', groups: HR, visible: (r) => r.status !== 'terminated', fields: [
                    { key: 'lastWorkingDay', label: 'Last working day', type: 'date', required: true },
                    { key: 'reason', label: 'Reason', type: 'textarea', required: true, maxLength: 500 }] },
                { name: 'reinstate', label: 'Reinstate', icon: 'pi pi-undo', severity: 'success', groups: HR, visible: (r) => r.status !== 'active', confirm: 'Make this person active again?' }
            ]
        },

        // ── Leave ────────────────────────────────────────────────────────────
        {
            key: 'leave',
            label: 'Leave',
            singular: 'Leave request',
            icon: 'pi pi-calendar-times',
            idField: 'leaveId',
            readGroups: HR,
            writeGroups: HR,
            lockedWhen: (r) => r.status !== 'pending',
            emptyMessage: 'No leave requests.',
            fields: [
                { key: 'staffId', label: 'Staff member', type: 'lookup', lookup: ACTIVE_STAFF, required: true, createOnly: true },
                { key: 'fromDate', label: 'First day', type: 'date', required: true },
                { key: 'toDate', label: 'Last day', type: 'date', required: true },
                { key: 'leaveType', label: 'Kind of leave', type: 'select', options: opts(['annual', 'sick', 'maternity', 'unpaid', 'study', 'emergency', 'other']) },
                { key: 'notes', label: 'Notes', type: 'textarea', maxLength: 1000 }
            ],
            columns: [
                { key: 'staffName', label: 'Name' },
                { key: 'department', label: 'Department' },
                { key: 'fromDate', label: 'From', kind: 'date' },
                { key: 'toDate', label: 'To', kind: 'date' },
                { key: 'days', label: 'Days' },
                { key: 'leaveType', label: 'Kind', kind: 'tag' },
                { key: 'status', label: 'Status', kind: 'tag' }
            ],
            tagSeverity: { pending: 'warn', approved: 'success', rejected: 'danger', cancelled: 'secondary' },
            filters: [{ key: 'status', label: 'Status', options: opts(['pending', 'approved', 'rejected', 'cancelled']) }],
            actions: [
                { name: 'approve', label: 'Approve', icon: 'pi pi-check', severity: 'success', groups: HR, visible: (r) => r.status === 'pending', confirm: 'Approve this leave? For a doctor it also blocks appointments and operations on these days.' },
                { name: 'reject', label: 'Reject', icon: 'pi pi-ban', severity: 'danger', groups: HR, visible: (r) => r.status === 'pending', fields: [{ key: 'reason', label: 'Reason', type: 'textarea', required: true, maxLength: 500 }] },
                { name: 'cancel', label: 'Cancel', icon: 'pi pi-times', severity: 'danger', groups: HR, visible: (r) => ['pending', 'approved'].includes(r.status), confirm: 'Cancel this leave?' }
            ]
        },

        // ── Roster ───────────────────────────────────────────────────────────
        {
            key: 'shifts',
            label: 'Duty roster',
            singular: 'Shift',
            icon: 'pi pi-table',
            idField: 'shiftId',
            writeGroups: HR,
            removeGroups: HR,
            emptyMessage: 'No shifts planned.',
            fields: [
                { key: 'staffId', label: 'Staff member', type: 'lookup', lookup: ACTIVE_STAFF, required: true, createOnly: true },
                { key: 'shiftDate', label: 'Date', type: 'date', required: true },
                { key: 'shift', label: 'Shift', type: 'select', required: true, options: SHIFTS },
                { key: 'location', label: 'Ward / department', type: 'text', maxLength: 100 },
                { key: 'notes', label: 'Notes', type: 'text', maxLength: 500 }
            ],
            columns: [
                { key: 'shiftDate', label: 'Date', kind: 'date' },
                { key: 'shift', label: 'Shift', kind: 'tag' },
                { key: 'staffName', label: 'Name' },
                { key: 'location', label: 'Where' },
                { key: 'notes', label: 'Notes' }
            ],
            tagSeverity: { day: 'info', evening: 'warn', night: 'contrast' },
            filters: [{ key: 'shift', label: 'Shift', options: SHIFTS }]
        },

        // ── Training ─────────────────────────────────────────────────────────
        {
            key: 'training',
            label: 'Training and certificates',
            singular: 'Training record',
            icon: 'pi pi-book',
            idField: 'trainingId',
            readGroups: HR,
            writeGroups: HR,
            emptyMessage: 'No training recorded.',
            fields: [
                { key: 'staffId', label: 'Staff member', type: 'lookup', lookup: ALL_STAFF, required: true, createOnly: true },
                { key: 'courseName', label: 'Course', type: 'text', required: true, maxLength: 200, hint: 'For example: Basic life support' },
                { key: 'provider', label: 'Given by', type: 'text', maxLength: 150 },
                { key: 'completedOn', label: 'Completed on', type: 'date', required: true },
                { key: 'expiresOn', label: 'Valid until', type: 'date' },
                { key: 'certificateRef', label: 'Certificate number', type: 'text', maxLength: 100 },
                { key: 'notes', label: 'Notes', type: 'textarea', maxLength: 1000 }
            ],
            columns: [
                { key: 'staffName', label: 'Name' },
                { key: 'courseName', label: 'Course' },
                { key: 'completedOn', label: 'Completed', kind: 'date' },
                { key: 'expiresOn', label: 'Valid until', kind: 'date' },
                { key: 'state', label: 'State', kind: 'tag' }
            ],
            tagSeverity: { ...STATE_COLOURS },
            filters: [{ key: 'state', label: 'State', options: [{ label: 'Running out (60 days)', value: 'expiring' }, { label: 'Expired', value: 'expired' }] }]
        }
    ]
};
