import { ModuleConfig, ModuleLookup, ModuleOption } from '@/components/module-page/module-config';

/**
 * Forms and consent screen (AKW-FS-03 §12a).
 * Back end: akwadona-cdk/lambda/akwadona-forms/index.js — keep the two in step.
 */

const opts = (values: string[]): ModuleOption[] => values.map((v) => ({ value: v, label: v.charAt(0).toUpperCase() + v.slice(1).replace(/-/g, ' ') }));
const ADMINS = ['Admin', 'Developers'];
const CLINICAL = ['Doctors', 'Nurses', 'Reception'];
const LANGUAGES: ModuleOption[] = [
    { label: 'English', value: 'en' }, { label: 'Arabic', value: 'ar' }, { label: 'French', value: 'fr' },
    { label: 'Spanish', value: 'es' }, { label: 'German', value: 'de' }, { label: 'Dutch', value: 'nl' }
];
const CATEGORIES = opts(['consent', 'admission', 'discharge', 'privacy', 'financial', 'other']);

const PUBLISHED_TEMPLATES: ModuleLookup = { module: 'forms', entity: 'templates', valueKey: 'templateId', filters: { status: 'published' }, label: (t) => `${t.name} (version ${t.version}, ${t.language})` };

export const FORMS_CONFIG: ModuleConfig = {
    module: 'forms',
    title: 'Forms and consent',
    subtitle: 'Approved wording, forms prepared for patients, signatures and withdrawals.',
    icon: 'pi pi-file-check',
    summary: [
        { key: 'templatesInUse', label: 'Templates in use', icon: 'pi pi-book' },
        { key: 'templateDrafts', label: 'Template drafts', icon: 'pi pi-file-edit' },
        { key: 'waitingToSign', label: 'Waiting for signature', icon: 'pi pi-hourglass' },
        { key: 'signedToday', label: 'Signed today', icon: 'pi pi-check' },
        { key: 'revoked', label: 'Withdrawn', icon: 'pi pi-undo' }
    ],
    entities: [
        // ── Forms for patients ───────────────────────────────────────────────
        {
            key: 'signed',
            label: 'Patient forms',
            singular: 'Form',
            icon: 'pi pi-file-check',
            idField: 'formId',
            writeGroups: CLINICAL,
            lockedWhen: (r) => r.status !== 'pending',
            emptyMessage: 'No forms prepared.',
            fields: [
                { key: 'patientId', label: 'Patient', type: 'patient', nameKey: 'patientName', required: true, createOnly: true },
                { key: 'templateId', label: 'Form', type: 'lookup', lookup: PUBLISHED_TEMPLATES, required: true, createOnly: true, hint: 'The patient gets a copy of the wording as it is today.' },
                { key: 'relatedType', label: 'This form is for', type: 'select', options: opts(['surgery', 'admission', 'procedure', 'radiology', 'other']) },
                { key: 'relatedId', label: 'Reference (operation, stay…)', type: 'text', maxLength: 100 },
                { key: 'notes', label: 'Notes', type: 'textarea', maxLength: 1000 }
            ],
            columns: [
                { key: 'patientName', label: 'Patient' },
                { key: 'templateName', label: 'Form' },
                { key: 'templateVersion', label: 'Version' },
                { key: 'status', label: 'Status', kind: 'tag' },
                { key: 'signerName', label: 'Signed by' },
                { key: 'signedAt', label: 'Signed', kind: 'datetime' },
                { key: 'signedVia', label: 'Where', kind: 'tag' },
                { key: 'witnessName', label: 'Witness' }
            ],
            tagSeverity: { pending: 'warn', signed: 'success', declined: 'danger', revoked: 'secondary', staff: 'info', portal: 'info' },
            filters: [{ key: 'status', label: 'Status', options: opts(['pending', 'signed', 'declined', 'revoked']) }],
            actions: [
                {
                    name: 'sign', label: 'Sign', icon: 'pi pi-pencil', severity: 'success', groups: CLINICAL,
                    visible: (r) => r.status === 'pending',
                    prefill: () => ({ signerRelation: 'self', signatureMethod: 'drawn' }),
                    fields: [
                        { key: 'signerName', label: 'Full name of the person signing', type: 'text', required: true, maxLength: 150 },
                        { key: 'signerRelation', label: 'Who is signing', type: 'select', required: true, options: [
                            { label: 'The patient', value: 'self' }, { label: 'Parent or guardian', value: 'guardian' }, { label: 'Next of kin', value: 'next-of-kin' }, { label: 'Legal representative', value: 'legal-representative' }] },
                        { key: 'signatureMethod', label: 'How', type: 'select', required: true, options: [
                            { label: 'Signs on this screen', value: 'drawn' }, { label: 'Types the name (no drawing)', value: 'typed' }, { label: 'Signed on paper (scan is in Documents)', value: 'paper' }] },
                        { key: 'signatureData', label: 'Signature', type: 'signature', required: true, showWhen: (f) => f['signatureMethod'] === 'drawn' },
                        { key: 'paperReference', label: 'Reference of the scanned paper', type: 'text', required: true, maxLength: 200, showWhen: (f) => f['signatureMethod'] === 'paper' },
                        { key: 'readConfirmed', label: 'The form was read (or read out) and understood, and questions were answered', type: 'checkbox', required: true }
                    ]
                },
                { name: 'decline', label: 'Patient declines', icon: 'pi pi-ban', severity: 'danger', groups: CLINICAL, visible: (r) => r.status === 'pending', fields: [{ key: 'reason', label: 'Reason', type: 'textarea', required: true, maxLength: 500 }] },
                { name: 'revoke', label: 'Consent withdrawn', icon: 'pi pi-undo', severity: 'warn', groups: CLINICAL, visible: (r) => r.status === 'signed', fields: [{ key: 'reason', label: 'What the patient said', type: 'textarea', required: true, maxLength: 500 }] }
            ]
        },

        // ── Templates ────────────────────────────────────────────────────────
        {
            key: 'templates',
            label: 'Templates',
            singular: 'Template',
            icon: 'pi pi-book',
            idField: 'templateId',
            writeGroups: ADMINS,
            lockedWhen: (r) => r.status !== 'draft',
            emptyMessage: 'No templates yet. An administrator writes them here.',
            fields: [
                { key: 'name', label: 'Name', type: 'text', required: true, maxLength: 200 },
                { key: 'category', label: 'Kind', type: 'select', options: CATEGORIES },
                { key: 'language', label: 'Language', type: 'select', options: LANGUAGES },
                { key: 'body', label: 'Wording', type: 'textarea', required: true, maxLength: 20000, hint: 'Once published, wording is never edited — a new version is made instead.' }
            ],
            columns: [
                { key: 'name', label: 'Name' },
                { key: 'version', label: 'Version' },
                { key: 'category', label: 'Kind', kind: 'tag' },
                { key: 'language', label: 'Language' },
                { key: 'status', label: 'Status', kind: 'tag' },
                { key: 'publishedAt', label: 'Published', kind: 'datetime' }
            ],
            tagSeverity: { draft: 'warn', published: 'success', retired: 'secondary' },
            filters: [{ key: 'status', label: 'Status', options: opts(['draft', 'published', 'retired']) }, { key: 'category', label: 'Kind', options: CATEGORIES }],
            actions: [
                { name: 'publish', label: 'Publish', icon: 'pi pi-send', severity: 'success', groups: ADMINS, visible: (r) => r.status === 'draft', confirm: 'Publish this wording? The version in use now is retired, and this one can no longer be edited.' },
                { name: 'new-version', label: 'Start a new version', icon: 'pi pi-copy', severity: 'info', groups: ADMINS, visible: (r) => r.status !== 'draft', confirm: 'Make a draft copy of this wording as the next version?' },
                { name: 'retire', label: 'Retire', icon: 'pi pi-ban', severity: 'danger', groups: ADMINS, visible: (r) => r.status === 'published', confirm: 'Retire this template? It can no longer be given to patients. Forms already signed stay as they are.' }
            ]
        }
    ]
};
