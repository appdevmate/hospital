/**
 * Types for the generic module page (ADR-017).
 *
 * A hospital module on the screen = one ModuleConfig object. The generic
 * ModulePageComponent reads it and draws the tabs, tables, forms and action
 * buttons. The matching back end is one module-kit Lambda that serves
 * /<module>/<entity> — see akwadona-cdk/lambda/_shared/module-kit.js.
 *
 * To add a module: write a config file in src/app/modules/, add a route in
 * app.routes.ts with `data: { moduleConfig: YOUR_CONFIG }`, add a menu entry.
 */

export type ModuleFieldType = 'text' | 'textarea' | 'number' | 'date' | 'time' | 'datetime' | 'select' | 'patient' | 'doctor' | 'checkbox' | 'lookup' | 'lines' | 'signature';

/** Where a 'lookup' field gets its choices: a list call on a module-kit entity (e.g. free beds, open admissions). */
export interface ModuleLookup {
    module: string;
    entity: string;
    /** Attribute of the row that becomes the field value (usually the id). */
    valueKey: string;
    /** Text shown for one choice. */
    label: (row: any) => string;
    /** Query parameters for the list call, e.g. { status: 'available' }. */
    filters?: Record<string, string>;
}

export interface ModuleOption {
    label: string;
    value: string | number | boolean;
}

export interface ModuleField {
    /** Attribute name sent to / received from the API. */
    key: string;
    label: string;
    type: ModuleFieldType;
    required?: boolean;
    options?: ModuleOption[];
    /** For 'patient' / 'doctor' pickers: the attribute that stores the display name. */
    nameKey?: string;
    maxLength?: number;
    min?: number;
    max?: number;
    hint?: string;
    /** Shown in the form only when this returns true (e.g. depends on another field). */
    showWhen?: (form: Record<string, any>) => boolean;
    /** Not editable after the row is created. */
    createOnly?: boolean;
    /** For doctors: pre-fill with the signed-in doctor's id and lock it. */
    defaultToSelfDoctor?: boolean;
    /** For type 'lookup'. */
    lookup?: ModuleLookup;
    /** For type 'number': step of the input (0.1 for a temperature). */
    step?: number;
    /** For type 'lines' (invoice lines, order lines): the inputs of one line. Supported types: lookup, number, text. */
    lineFields?: ModuleField[];
}

export interface ModuleColumn {
    key: string;
    label: string;
    /** 'tag' draws a coloured status label; 'date' / 'datetime' format the value (datetime in the browser's time zone); 'bool' shows Yes / No. */
    kind?: 'text' | 'tag' | 'date' | 'datetime' | 'bool' | 'money' | 'count';
}

export interface ModuleAction {
    /** Path segment: POST /<module>/<entity>/<id>/<name> */
    name: string;
    label: string;
    icon: string;
    severity?: 'success' | 'info' | 'warn' | 'danger' | 'secondary' | 'contrast' | 'help';
    /** Button is drawn only when this returns true for the row. */
    visible?: (row: any) => boolean;
    /** Extra inputs to collect before calling the action. */
    fields?: ModuleField[];
    /** Starting values for those inputs, worked out from the row (e.g. the lines still outstanding on an order). */
    prefill?: (row: any) => Record<string, any>;
    /** Question shown in the confirm box when the action has no fields. */
    confirm?: string;
    /** Cognito groups allowed to see the button. Admin and Developers always can. Empty = everyone. */
    groups?: string[];
    /** True when even an administrator must be in one of `groups` (the server rule is marked strict). */
    strict?: boolean;
}

export interface ModuleEntity {
    /** Path segment: /<module>/<key> */
    key: string;
    /** Tab title. */
    label: string;
    /** Singular name used in dialogs and messages. */
    singular: string;
    icon: string;
    idField: string;
    fields: ModuleField[];
    columns: ModuleColumn[];
    /** Value → PrimeNG tag colour, for columns of kind 'tag'. */
    tagSeverity?: Record<string, 'success' | 'info' | 'warn' | 'danger' | 'secondary' | 'contrast'>;
    /** Filter values applied when the page opens, e.g. { status: 'admitted' }. The user can clear them. */
    defaultFilters?: Record<string, string>;
    /** Drop-down filters above the table. Sent to the API as query parameters. */
    filters?: { key: string; label: string; options: ModuleOption[] }[];
    actions?: ModuleAction[];
    /** Cognito groups that may open this tab at all. Admin and Developers always can. Missing = everyone who can open the page. */
    readGroups?: string[];
    /** Cognito groups that may create / edit. Admin and Developers always can. Empty or missing = everyone. */
    writeGroups?: string[];
    /** Cognito groups that may delete. Missing = Admin and Developers only. */
    removeGroups?: string[];
    /** Rows in these states cannot be edited. */
    lockedWhen?: (row: any) => boolean;
    /** Read-only list (no New / Edit / Delete buttons). */
    readOnly?: boolean;
    emptyMessage?: string;
}

export interface ModuleSummaryCard {
    /** Attribute in the GET /<module>/summary answer. */
    key: string;
    label: string;
    icon: string;
}

export interface ModuleConfig {
    /** First path segment of the API, e.g. 'outpatient'. */
    module: string;
    title: string;
    subtitle: string;
    icon: string;
    entities: ModuleEntity[];
    summary?: ModuleSummaryCard[];
}
