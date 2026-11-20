import { ModuleConfig, ModuleLookup, ModuleOption } from '@/components/module-page/module-config';
import { OPEN_ADMISSIONS } from './inpatient.config';

/**
 * Surgery module screen (AKW-FS-03 §6e).
 * Back end: akwadona-cdk/lambda/akwadona-surgery/index.js — keep the two in step.
 */

const opts = (values: string[]): ModuleOption[] => values.map((v) => ({ value: v, label: v.charAt(0).toUpperCase() + v.slice(1).replace(/-/g, ' ') }));
const ADMINS = ['Admin', 'Developers'];
const WARD_STAFF = ['Doctors', 'Nurses'];
const DOCTORS = ['Doctors'];

const ACTIVE_THEATRES: ModuleLookup = { module: 'surgery', entity: 'theatres', valueKey: 'theatreId', filters: { status: 'active' }, label: (t) => t.name };

export const SURGERY_CONFIG: ModuleConfig = {
    module: 'surgery',
    title: 'Surgery',
    subtitle: 'Operating theatres, the operation list, the safety checklist and the operation note.',
    icon: 'pi pi-briefcase',
    summary: [
        { key: 'today', label: 'Operations today', icon: 'pi pi-calendar' },
        { key: 'inProgress', label: 'In progress', icon: 'pi pi-play' },
        { key: 'upcoming', label: 'Upcoming', icon: 'pi pi-calendar-plus' },
        { key: 'toSchedule', label: 'Waiting for a slot', icon: 'pi pi-hourglass' },
        { key: 'noConsent', label: 'Scheduled, no consent', icon: 'pi pi-exclamation-triangle' }
    ],
    entities: [
        // ── Operation list ───────────────────────────────────────────────────
        {
            key: 'cases',
            label: 'Operation list',
            singular: 'Operation',
            icon: 'pi pi-list',
            idField: 'caseId',
            writeGroups: DOCTORS,
            lockedWhen: (r) => ['in-progress', 'completed', 'cancelled'].includes(r.status),
            emptyMessage: 'No operations match.',
            fields: [
                { key: 'patientId', label: 'Patient', type: 'patient', nameKey: 'patientName', required: true, createOnly: true },
                { key: 'procedureName', label: 'Operation', type: 'text', required: true, maxLength: 300 },
                { key: 'procedureCode', label: 'Procedure code', type: 'text', maxLength: 30 },
                { key: 'surgeonId', label: 'Surgeon', type: 'doctor', nameKey: 'surgeonName', required: true, defaultToSelfDoctor: true },
                { key: 'anaesthetistName', label: 'Anaesthetist', type: 'text', maxLength: 150 },
                { key: 'assistantNames', label: 'Assistants', type: 'text', maxLength: 500 },
                { key: 'nurseNames', label: 'Theatre nurses', type: 'text', maxLength: 500 },
                { key: 'priority', label: 'Priority', type: 'select', options: opts(['elective', 'urgent', 'emergency']) },
                { key: 'anaesthesiaType', label: 'Anaesthesia', type: 'select', options: opts(['general', 'regional', 'local', 'sedation', 'none']) },
                { key: 'estimatedMinutes', label: 'Expected length (minutes)', type: 'number', min: 5, max: 1440 },
                { key: 'admissionId', label: 'Ward stay (if admitted)', type: 'lookup', lookup: OPEN_ADMISSIONS },
                { key: 'preOpDiagnosis', label: 'Diagnosis before the operation', type: 'textarea', maxLength: 2000 },
                { key: 'preOpNotes', label: 'Notes before the operation', type: 'textarea', maxLength: 4000 }
            ],
            columns: [
                { key: 'scheduledDate', label: 'Date', kind: 'date' },
                { key: 'startTime', label: 'From' },
                { key: 'endTime', label: 'To' },
                { key: 'theatreName', label: 'Theatre' },
                { key: 'patientName', label: 'Patient' },
                { key: 'procedureName', label: 'Operation' },
                { key: 'surgeonName', label: 'Surgeon' },
                { key: 'priority', label: 'Priority', kind: 'tag' },
                { key: 'consentSigned', label: 'Consent', kind: 'bool' },
                { key: 'status', label: 'Status', kind: 'tag' }
            ],
            tagSeverity: {
                elective: 'secondary', urgent: 'warn', emergency: 'danger',
                requested: 'warn', scheduled: 'info', 'in-progress': 'success', completed: 'success', cancelled: 'secondary', postponed: 'warn'
            },
            filters: [
                { key: 'status', label: 'Status', options: opts(['requested', 'scheduled', 'in-progress', 'completed', 'postponed', 'cancelled']) },
                { key: 'priority', label: 'Priority', options: opts(['elective', 'urgent', 'emergency']) }
            ],
            actions: [
                {
                    name: 'schedule', label: 'Schedule / move', icon: 'pi pi-calendar-plus', severity: 'info', groups: WARD_STAFF,
                    visible: (r) => ['requested', 'postponed', 'scheduled'].includes(r.status),
                    fields: [
                        { key: 'theatreId', label: 'Theatre', type: 'lookup', lookup: ACTIVE_THEATRES, required: true },
                        { key: 'scheduledDate', label: 'Date', type: 'date', required: true },
                        { key: 'startTime', label: 'Start', type: 'time', required: true },
                        { key: 'endTime', label: 'End', type: 'time', required: true, hint: 'The theatre and the surgeon must both be free for the whole time.' }
                    ]
                },
                {
                    name: 'consent', label: 'Consent signed', icon: 'pi pi-file-check', severity: 'success', groups: WARD_STAFF,
                    visible: (r) => !r.consentSigned && ['requested', 'scheduled', 'postponed'].includes(r.status),
                    confirm: 'Has the patient (or guardian) signed the consent form for this operation?'
                },
                {
                    name: 'start', label: 'Start (safety check)', icon: 'pi pi-play', severity: 'success', groups: WARD_STAFF,
                    visible: (r) => r.status === 'scheduled',
                    fields: [
                        { key: 'identityConfirmed', label: 'Patient identity confirmed', type: 'checkbox', required: true },
                        { key: 'siteMarked', label: 'Operation site marked', type: 'checkbox', required: true },
                        { key: 'allergiesChecked', label: 'Allergies checked', type: 'checkbox', required: true }
                    ]
                },
                {
                    name: 'complete', label: 'Finish and write the note', icon: 'pi pi-check', severity: 'success', groups: DOCTORS,
                    visible: (r) => r.status === 'in-progress',
                    fields: [
                        { key: 'operativeNotes', label: 'Operation note', type: 'textarea', required: true, maxLength: 10000 },
                        { key: 'postOpDiagnosis', label: 'Diagnosis after the operation', type: 'textarea', maxLength: 2000 },
                        { key: 'complications', label: 'Complications', type: 'textarea', maxLength: 3000 },
                        { key: 'bloodLossMl', label: 'Blood loss (ml)', type: 'number', min: 0, max: 20000 },
                        { key: 'postOpInstructions', label: 'Instructions for the ward', type: 'textarea', maxLength: 4000 },
                        { key: 'countsCorrect', label: 'Instrument, sponge and needle counts are correct', type: 'checkbox', required: true }
                    ]
                },
                {
                    name: 'postpone', label: 'Postpone', icon: 'pi pi-clock', severity: 'warn', groups: WARD_STAFF,
                    visible: (r) => r.status === 'scheduled',
                    fields: [{ key: 'reason', label: 'Reason', type: 'textarea', required: true, maxLength: 500 }]
                },
                {
                    name: 'cancel', label: 'Cancel', icon: 'pi pi-times', severity: 'danger', groups: DOCTORS,
                    visible: (r) => ['requested', 'scheduled', 'postponed'].includes(r.status),
                    fields: [{ key: 'reason', label: 'Reason', type: 'textarea', required: true, maxLength: 500 }]
                }
            ]
        },

        // ── Theatres ─────────────────────────────────────────────────────────
        {
            key: 'theatres',
            label: 'Theatres',
            singular: 'Theatre',
            icon: 'pi pi-box',
            idField: 'theatreId',
            writeGroups: ADMINS,
            emptyMessage: 'No operating theatres yet. An administrator adds them here.',
            fields: [
                { key: 'name', label: 'Name', type: 'text', required: true, maxLength: 100 },
                { key: 'code', label: 'Short code', type: 'text', maxLength: 20 },
                { key: 'location', label: 'Location', type: 'text', maxLength: 100 },
                { key: 'status', label: 'Status', type: 'select', options: opts(['active', 'closed']) },
                { key: 'notes', label: 'Notes', type: 'textarea', maxLength: 1000 }
            ],
            columns: [
                { key: 'name', label: 'Theatre' },
                { key: 'code', label: 'Code' },
                { key: 'location', label: 'Location' },
                { key: 'status', label: 'Status', kind: 'tag' }
            ],
            tagSeverity: { active: 'success', closed: 'secondary' }
        }
    ]
};
