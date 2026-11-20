import { ModuleConfig, ModuleOption } from '@/components/module-page/module-config';

/**
 * Patient-portal accounts — the STAFF side (AKW-FS-03 §16a).
 * Back end: akwadona-cdk/lambda/akwadona-portal/index.js (the /portal-admin door).
 * The patient side is src/app/components/portal/.
 */

const opts = (values: string[]): ModuleOption[] => values.map((v) => ({ value: v, label: v.charAt(0).toUpperCase() + v.slice(1).replace(/-/g, ' ') }));
const DESK = ['Reception'];

export const PORTAL_ADMIN_CONFIG: ModuleConfig = {
    module: 'portal-admin',
    title: 'Patient portal accounts',
    subtitle: 'Invite a patient to the portal, or switch an account off and on. Patients sign in at /portal.',
    icon: 'pi pi-globe',
    entities: [
        {
            key: 'accounts',
            label: 'Accounts',
            singular: 'Portal account',
            icon: 'pi pi-user',
            idField: 'accountId',
            writeGroups: DESK,
            lockedWhen: () => true,
            emptyMessage: 'No patient has been invited yet.',
            fields: [
                { key: 'patientId', label: 'Patient', type: 'patient', required: true, hint: 'The patient must have an e-mail address on file. An invitation with a temporary password is sent to it.' }
            ],
            columns: [
                { key: 'patientName', label: 'Patient' },
                { key: 'emailMasked', label: 'E-mail' },
                { key: 'status', label: 'Status', kind: 'tag' },
                { key: 'invitedAt', label: 'Invited', kind: 'datetime' },
                { key: 'firstSeenAt', label: 'First sign-in', kind: 'datetime' },
                { key: 'invitedBy', label: 'Invited by' }
            ],
            tagSeverity: { invited: 'warn', active: 'success', disabled: 'secondary' },
            filters: [{ key: 'status', label: 'Status', options: opts(['invited', 'active', 'disabled']) }],
            actions: [
                { name: 'resend', label: 'Send the invitation again', icon: 'pi pi-envelope', severity: 'info', groups: DESK, visible: (r) => r.status === 'invited', confirm: 'Send a new invitation e-mail with a new temporary password?' },
                { name: 'disable', label: 'Switch off', icon: 'pi pi-lock', severity: 'danger', groups: DESK, visible: (r) => r.status !== 'disabled', fields: [{ key: 'reason', label: 'Reason', type: 'text', maxLength: 300 }] },
                { name: 'enable', label: 'Switch on', icon: 'pi pi-lock-open', severity: 'success', groups: DESK, visible: (r) => r.status === 'disabled', confirm: 'Let this patient sign in again?' }
            ]
        }
    ]
};
