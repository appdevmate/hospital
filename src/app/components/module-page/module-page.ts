import { ChangeDetectorRef, Component, OnInit, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import { ButtonModule } from 'primeng/button';
import { TagModule } from 'primeng/tag';
import { InputTextModule } from 'primeng/inputtext';
import { TextareaModule } from 'primeng/textarea';
import { SelectModule } from 'primeng/select';
import { TableModule } from 'primeng/table';
import { TooltipModule } from 'primeng/tooltip';
import { DialogModule } from 'primeng/dialog';
import { ConfirmDialogModule } from 'primeng/confirmdialog';
import { CheckboxModule } from 'primeng/checkbox';
import { Tabs, TabList, Tab, TabPanels, TabPanel } from 'primeng/tabs';
import { ConfirmationService } from 'primeng/api';
import { catchError, finalize, of } from 'rxjs';
import { ModuleApiService } from '@/services/module-api.service';
import { SignaturePadComponent } from '@/components/signature-pad/signature-pad';
import { HelpersService } from '@/services/helpers-service';
import { AuthService } from '@/services/auth.service';
import { PatientsService } from '@/services/patients.service';
import { DoctorsService } from '@/services/doctors.service';
import { ModuleAction, ModuleColumn, ModuleConfig, ModuleEntity, ModuleField, ModuleOption } from './module-config';

interface EntityState {
    rows: any[];
    loading: boolean;
    loaded: boolean;
    filters: Record<string, any>;
}

/**
 * Generic screen for a module-kit module (ADR-017).
 *
 * It draws whatever the ModuleConfig in the route data describes: one tab per
 * entity, a table, a create / edit dialog, workflow buttons. All rules
 * (who may do what, which status may follow which) are enforced by the
 * server; this screen only hides buttons that would be refused anyway.
 */
@Component({
    selector: 'app-module-page',
    standalone: true,
    imports: [CommonModule, FormsModule, ButtonModule, TagModule, InputTextModule, TextareaModule, SelectModule, TableModule, TooltipModule, DialogModule, ConfirmDialogModule, CheckboxModule, Tabs, TabList, Tab, TabPanels, TabPanel, SignaturePadComponent],
    providers: [ConfirmationService],
    template: `
        @if (config) {
            <div class="card">
                <div class="flex flex-wrap items-center justify-between gap-3 mb-4">
                    <div>
                        <h2 class="text-2xl font-semibold m-0"><i [class]="config.icon + ' mr-2'"></i>{{ config.title }}</h2>
                        <p class="text-surface-500 mt-1 mb-0">{{ config.subtitle }}</p>
                    </div>
                    <p-button icon="pi pi-refresh" label="Refresh" severity="secondary" [outlined]="true" (onClick)="refreshAll()"></p-button>
                </div>

                @if (config.summary?.length) {
                    <div class="grid grid-cols-2 md:grid-cols-5 gap-3 mb-4">
                        @for (c of config.summary; track c.key) {
                            <div class="p-3 rounded-lg border border-surface-200 dark:border-surface-700">
                                <div class="text-surface-500 text-sm"><i [class]="c.icon + ' mr-1'"></i>{{ c.label }}</div>
                                <div class="text-2xl font-semibold mt-1">{{ summary[c.key] ?? '—' }}</div>
                            </div>
                        }
                    </div>
                }

                <p-tabs [value]="activeTab" (valueChange)="onTabChange($event)">
                    <p-tablist>
                        @for (e of config.entities; track e.key; let i = $index) {
                            <p-tab [value]="i"><i [class]="e.icon + ' mr-2'"></i>{{ e.label }}</p-tab>
                        }
                    </p-tablist>
                    <p-tabpanels>
                        @for (e of config.entities; track e.key; let i = $index) {
                            <p-tabpanel [value]="i">
                                <div class="flex flex-wrap items-end gap-3 mb-3">
                                    @for (f of e.filters || []; track f.key) {
                                        <div class="flex flex-col gap-1">
                                            <label class="text-sm text-surface-500">{{ f.label }}</label>
                                            <p-select [options]="f.options" optionLabel="label" optionValue="value" [(ngModel)]="state[e.key].filters[f.key]" placeholder="Any" [showClear]="true" appendTo="body" (onChange)="load(e)"></p-select>
                                        </div>
                                    }
                                    <span class="flex-1"></span>
                                    @if (canWrite(e)) {
                                        <p-button icon="pi pi-plus" [label]="'New ' + e.singular" (onClick)="openCreate(e)"></p-button>
                                    }
                                </div>

                                <p-table [value]="state[e.key].rows" [loading]="state[e.key].loading" [paginator]="true" [rows]="20" [rowsPerPageOptions]="[20, 50, 100]" responsiveLayout="scroll">
                                    <ng-template pTemplate="header">
                                        <tr>
                                            @for (c of e.columns; track c.key) {
                                                <th [pSortableColumn]="c.key">{{ c.label }} <p-sortIcon [field]="c.key"></p-sortIcon></th>
                                            }
                                            <th style="width: 1%; white-space: nowrap">Actions</th>
                                        </tr>
                                    </ng-template>
                                    <ng-template pTemplate="body" let-row>
                                        <tr>
                                            @for (c of e.columns; track c.key) {
                                                <td>
                                                    @if (c.kind === 'tag') {
                                                        @if (row[c.key]) {
                                                            <p-tag [value]="pretty(row[c.key])" [severity]="tagSeverity(e, row[c.key])"></p-tag>
                                                        }
                                                    } @else {
                                                        {{ cell(row, c) }}
                                                    }
                                                </td>
                                            }
                                            <td style="white-space: nowrap">
                                                <p-button icon="pi pi-eye" severity="secondary" [text]="true" [rounded]="true" pTooltip="View details" tooltipPosition="top" (onClick)="openView(e, row)"></p-button>
                                                @for (a of visibleActions(e, row); track a.name) {
                                                    <p-button [icon]="a.icon" [severity]="a.severity || 'secondary'" [text]="true" [rounded]="true" [pTooltip]="a.label" tooltipPosition="top" (onClick)="runAction(e, row, a)"></p-button>
                                                }
                                                @if (canEdit(e, row)) {
                                                    <p-button icon="pi pi-pencil" [text]="true" [rounded]="true" pTooltip="Edit" tooltipPosition="top" (onClick)="openEdit(e, row)"></p-button>
                                                }
                                                @if (canRemove(e)) {
                                                    <p-button icon="pi pi-trash" severity="danger" [text]="true" [rounded]="true" pTooltip="Delete" tooltipPosition="top" (onClick)="remove(e, row)"></p-button>
                                                }
                                            </td>
                                        </tr>
                                    </ng-template>
                                    <ng-template pTemplate="emptymessage">
                                        <tr>
                                            <td [attr.colspan]="e.columns.length + 1" class="text-center p-4">{{ e.emptyMessage || 'Nothing here yet.' }}</td>
                                        </tr>
                                    </ng-template>
                                </p-table>
                            </p-tabpanel>
                        }
                    </p-tabpanels>
                </p-tabs>
            </div>

            <p-dialog [(visible)]="dialogVisible" [header]="dialogTitle" [modal]="true" [style]="{ width: dialogWide ? '54rem' : '34rem' }" [breakpoints]="{ '900px': '95vw' }" appendTo="body">
                <div class="flex flex-col gap-4 pt-2">
                    @for (f of dialogFields; track f.key) {
                        @if (isShown(f)) {
                            <div class="flex flex-col gap-1">
                                <label [for]="'mf-' + f.key" class="text-sm font-medium">{{ f.label }}@if (f.required) { <span class="text-red-500"> *</span> }</label>
                                @switch (f.type) {
                                    @case ('textarea') {
                                        <textarea pTextarea [id]="'mf-' + f.key" [(ngModel)]="form[f.key]" rows="3" [attr.maxlength]="f.maxLength || 2000" class="w-full"></textarea>
                                    }
                                    @case ('number') {
                                        <input pInputText type="number" [id]="'mf-' + f.key" [(ngModel)]="form[f.key]" [attr.min]="f.min ?? null" [attr.max]="f.max ?? null" [attr.step]="f.step ?? null" class="w-full" />
                                    }
                                    @case ('date') {
                                        <input pInputText type="date" [id]="'mf-' + f.key" [(ngModel)]="form[f.key]" class="w-full" />
                                    }
                                    @case ('time') {
                                        <input pInputText type="time" [id]="'mf-' + f.key" [(ngModel)]="form[f.key]" class="w-full" />
                                    }
                                    @case ('datetime') {
                                        <input pInputText type="datetime-local" [id]="'mf-' + f.key" [(ngModel)]="form[f.key]" class="w-full" />
                                    }
                                    @case ('select') {
                                        <p-select [inputId]="'mf-' + f.key" [options]="f.options || []" optionLabel="label" optionValue="value" [(ngModel)]="form[f.key]" [showClear]="!f.required" placeholder="Select" appendTo="body" styleClass="w-full"></p-select>
                                    }
                                    @case ('patient') {
                                        <p-select [inputId]="'mf-' + f.key" [options]="patientOptions" optionLabel="label" optionValue="value" [(ngModel)]="form[f.key]" [filter]="true" filterBy="label" [showClear]="!f.required" placeholder="Select a patient" appendTo="body" styleClass="w-full" [disabled]="dialogMode === 'edit' && !!f.createOnly"></p-select>
                                    }
                                    @case ('doctor') {
                                        <p-select [inputId]="'mf-' + f.key" [options]="doctorOptions" optionLabel="label" optionValue="value" [(ngModel)]="form[f.key]" [filter]="true" filterBy="label" [showClear]="!f.required" placeholder="Select a doctor" appendTo="body" styleClass="w-full" [disabled]="isDoctorLocked(f) || (dialogMode === 'edit' && !!f.createOnly)"></p-select>
                                    }
                                    @case ('lookup') {
                                        <p-select [inputId]="'mf-' + f.key" [options]="lookupOptions[f.key] || []" optionLabel="label" optionValue="value" [(ngModel)]="form[f.key]" [filter]="true" filterBy="label" [showClear]="!f.required" placeholder="Select" emptyMessage="Nothing to choose from" appendTo="body" styleClass="w-full" [disabled]="dialogMode === 'edit' && !!f.createOnly"></p-select>
                                    }
                                    @case ('checkbox') {
                                        <p-checkbox [inputId]="'mf-' + f.key" [(ngModel)]="form[f.key]" [binary]="true"></p-checkbox>
                                    }
                                    @case ('signature') {
                                        <app-signature-pad (changed)="form[f.key] = $event"></app-signature-pad>
                                    }
                                    @case ('lines') {
                                        <div class="flex flex-col gap-2">
                                            @for (ln of form[f.key] || []; track $index; let li = $index) {
                                                <div class="flex flex-wrap items-end gap-2 p-2 rounded border border-surface-200 dark:border-surface-700">
                                                    @for (lf of f.lineFields || []; track lf.key) {
                                                        <div class="flex flex-col gap-1" [style.flex]="lf.type === 'number' ? '1 1 5rem' : '3 1 11rem'">
                                                            <label class="text-xs text-surface-500">{{ lf.label }}</label>
                                                            @switch (lf.type) {
                                                                @case ('lookup') {
                                                                    <p-select [options]="lookupOptions[f.key + '.' + lf.key] || []" optionLabel="label" optionValue="value" [(ngModel)]="ln[lf.key]" [filter]="true" filterBy="label" [showClear]="true" placeholder="Select" emptyMessage="Nothing to choose from" appendTo="body" styleClass="w-full"></p-select>
                                                                }
                                                                @case ('number') {
                                                                    <input pInputText type="number" [(ngModel)]="ln[lf.key]" [attr.min]="lf.min ?? null" [attr.step]="lf.step ?? null" class="w-full" />
                                                                }
                                                                @default {
                                                                    <input pInputText [(ngModel)]="ln[lf.key]" [attr.maxlength]="lf.maxLength || 200" autocomplete="off" class="w-full" />
                                                                }
                                                            }
                                                        </div>
                                                    }
                                                    <p-button icon="pi pi-times" severity="danger" [text]="true" [rounded]="true" ariaLabel="Remove line" (onClick)="removeLine(f, li)"></p-button>
                                                </div>
                                            }
                                            <div><p-button icon="pi pi-plus" label="Add line" severity="secondary" [outlined]="true" size="small" (onClick)="addLine(f)"></p-button></div>
                                        </div>
                                    }
                                    @default {
                                        <input pInputText [id]="'mf-' + f.key" [(ngModel)]="form[f.key]" [attr.maxlength]="f.maxLength || 200" autocomplete="off" class="w-full" [disabled]="dialogMode === 'edit' && !!f.createOnly" />
                                    }
                                }
                                @if (f.hint) {
                                    <small class="text-surface-500">{{ f.hint }}</small>
                                }
                            </div>
                        }
                    }
                </div>
                <ng-template pTemplate="footer">
                    <p-button label="Cancel" severity="secondary" [text]="true" (onClick)="dialogVisible = false"></p-button>
                    <p-button [label]="dialogMode === 'action' ? 'Confirm' : 'Save'" icon="pi pi-check" [loading]="saving" (onClick)="save()"></p-button>
                </ng-template>
            </p-dialog>

            <p-dialog [(visible)]="viewVisible" [header]="viewTitle" [modal]="true" [style]="{ width: '46rem' }" [breakpoints]="{ '900px': '95vw' }" appendTo="body">
                <div class="flex flex-col gap-3 pt-2">
                    @for (it of viewItems; track it.label) {
                        <div>
                            <div class="text-xs text-surface-500">{{ it.label }}</div>
                            @if (it.rows) {
                                <table class="w-full text-sm" style="border-collapse: collapse;">
                                    <thead>
                                        <tr>
                                            @for (h of it.headers; track h) {
                                                <th class="text-left p-1 border-b border-surface-200 dark:border-surface-700">{{ h }}</th>
                                            }
                                        </tr>
                                    </thead>
                                    <tbody>
                                        @for (rw of it.rows; track $index) {
                                            <tr>
                                                @for (cl of rw; track $index) {
                                                    <td class="p-1 border-b border-surface-200 dark:border-surface-700" style="overflow-wrap: anywhere;">{{ cl }}</td>
                                                }
                                            </tr>
                                        }
                                    </tbody>
                                </table>
                            } @else if (it.image) {
                                <img [src]="it.image" alt="Signature" class="rounded border border-surface-200" style="max-width: 100%; background: #ffffff;" />
                            } @else {
                                <div style="white-space: pre-line; overflow-wrap: anywhere;">{{ it.value }}</div>
                            }
                        </div>
                    }
                </div>
                <ng-template pTemplate="footer">
                    <p-button label="Close" severity="secondary" [text]="true" (onClick)="viewVisible = false"></p-button>
                </ng-template>
            </p-dialog>

            <p-confirmDialog></p-confirmDialog>
        }
    `
})
export class ModulePageComponent implements OnInit {
    private route = inject(ActivatedRoute);
    private api = inject(ModuleApiService);
    private helpers = inject(HelpersService);
    private auth = inject(AuthService);
    private patients = inject(PatientsService);
    private doctors = inject(DoctorsService);
    private confirm = inject(ConfirmationService);
    private cd = inject(ChangeDetectorRef);

    config!: ModuleConfig;
    activeTab = 0;
    state: Record<string, EntityState> = {};
    summary: Record<string, any> = {};

    patientOptions: ModuleOption[] = [];
    doctorOptions: ModuleOption[] = [];
    /** Choices for 'lookup' fields, by field key. Re-read every time a dialog opens (free beds change by the minute). */
    lookupOptions: Record<string, ModuleOption[]> = {};
    private lookupsLoaded = false;

    viewVisible = false;
    viewTitle = '';
    viewItems: { label: string; value?: string; image?: string; headers?: string[]; rows?: string[][] }[] = [];

    dialogVisible = false;
    dialogTitle = '';
    dialogMode: 'create' | 'edit' | 'action' = 'create';
    dialogFields: ModuleField[] = [];
    form: Record<string, any> = {};
    saving = false;
    private dialogEntity: ModuleEntity | null = null;
    private dialogRow: any = null;
    private dialogAction: ModuleAction | null = null;

    ngOnInit(): void {
        const cfg = this.route.snapshot.data['moduleConfig'] as ModuleConfig;
        if (!cfg) return;
        // Tabs the user's role cannot read are left out (the server would answer 403 anyway).
        this.config = { ...cfg, entities: cfg.entities.filter((e) => !e.readGroups || this.auth.inAnyGroup(e.readGroups)) };
        if (!this.config.entities.length) return;
        for (const e of this.config.entities) this.state[e.key] = { rows: [], loading: false, loaded: false, filters: { ...(e.defaultFilters || {}) } };
        this.load(this.config.entities[0]);
        this.loadSummary();
    }

    // ── Loading ──────────────────────────────────────────────────────────────
    onTabChange(value: string | number | undefined): void {
        this.activeTab = Number(value) || 0;
        const e = this.config.entities[this.activeTab];
        if (e && !this.state[e.key].loaded) this.load(e);
    }

    load(e: ModuleEntity): void {
        const st = this.state[e.key];
        st.loading = true;
        this.api
            .list(this.config.module, e.key, st.filters)
            .pipe(finalize(() => { st.loading = false; this.cd.detectChanges(); }))
            .subscribe({
                next: (rows) => { st.rows = Array.isArray(rows) ? rows : []; st.loaded = true; },
                error: (err) => { st.rows = []; this.helpers.notifyApiError(e.label, err, 'Could not load the list.'); }
            });
    }

    loadSummary(): void {
        if (!this.config.summary?.length) return;
        this.api.custom(this.config.module, 'summary').pipe(catchError(() => of({}))).subscribe((s) => { this.summary = s || {}; this.cd.detectChanges(); });
    }

    refreshAll(): void {
        for (const e of this.config.entities) this.state[e.key].loaded = false;
        this.load(this.config.entities[this.activeTab]);
        this.loadSummary();
    }

    private loadLookups(fields: ModuleField[]): void {
        // Plain lookups, and lookups inside line items (stored under "<field>.<lineField>").
        const wanted: { slot: string; f: ModuleField }[] = [];
        for (const f of fields) {
            if (f.type === 'lookup') wanted.push({ slot: f.key, f });
            if (f.type === 'lines') for (const lf of f.lineFields || []) if (lf.type === 'lookup') wanted.push({ slot: `${f.key}.${lf.key}`, f: lf });
        }
        for (const w of wanted) {
            const lk = w.f.lookup;
            if (!lk) continue;
            this.lookupOptions[w.slot] = [];
            this.api.list(lk.module, lk.entity, lk.filters || {}).pipe(catchError(() => of([]))).subscribe((rows) => {
                this.lookupOptions[w.slot] = (Array.isArray(rows) ? rows : []).map((row: any) => ({ label: lk.label(row), value: row[lk.valueKey] }));
                this.cd.detectChanges();
            });
        }
        if (this.lookupsLoaded || !fields.some((f) => f.type === 'patient' || f.type === 'doctor')) return;
        this.lookupsLoaded = true;
        this.patients.getPatientsPage({ pageSize: 200 }).pipe(catchError(() => of({ data: [] }))).subscribe((r: any) => {
            this.patientOptions = (r?.data || r?.items || []).map((p: any) => ({ label: this.titleCase(p.name), value: p.PK }));
            this.cd.detectChanges();
        });
        this.doctors.getDoctorsPage({ pageSize: 200 }).pipe(catchError(() => of({ data: [] }))).subscribe((r: any) => {
            this.doctorOptions = (r?.data || r?.items || []).map((d: any) => ({ label: this.titleCase(d.name), value: d.PK }));
            this.cd.detectChanges();
        });
    }

    // ── Permissions (display only; the server decides) ────────────────────────
    canWrite(e: ModuleEntity): boolean {
        return !e.readOnly && this.auth.inAnyGroup(e.writeGroups);
    }
    canEdit(e: ModuleEntity, row: any): boolean {
        return this.canWrite(e) && !(e.lockedWhen && e.lockedWhen(row));
    }
    canRemove(e: ModuleEntity): boolean {
        if (e.readOnly) return false;
        return this.auth.inAnyGroup(e.removeGroups && e.removeGroups.length ? e.removeGroups : ['__admins_only__']);
    }
    visibleActions(e: ModuleEntity, row: any): ModuleAction[] {
        const mine = this.auth.groups;
        const allowed = (a: ModuleAction) => (a.strict ? (a.groups || []).some((g) => mine.includes(g)) : this.auth.inAnyGroup(a.groups));
        return (e.actions || []).filter((a) => allowed(a) && (!a.visible || a.visible(row)));
    }
    isDoctorLocked(f: ModuleField): boolean {
        return !!f.defaultToSelfDoctor && this.auth.isDoctor;
    }
    isShown(f: ModuleField): boolean {
        return !f.showWhen || f.showWhen(this.form);
    }

    // ── Cells ────────────────────────────────────────────────────────────────
    cell(row: any, c: ModuleColumn): string {
        const v = row?.[c.key];
        if (v === null || v === undefined || v === '') return '—';
        if (c.kind === 'bool') return v === true ? 'Yes' : 'No';
        if (c.kind === 'money') return Number.isFinite(Number(v)) ? Number(v).toFixed(2) : String(v);
        if (c.kind === 'count' || Array.isArray(v)) return Array.isArray(v) ? String(v.length) : String(v);
        if (c.kind === 'datetime') return this.toLocalInput(v).replace('T', ' ') || String(v);
        if (c.kind === 'date') return String(v).slice(0, 10);
        return String(v);
    }
    /** Server time (UTC, ISO) → "YYYY-MM-DDTHH:mm" in the browser's time zone (what a datetime-local input needs). */
    private toLocalInput(v: any): string {
        const d = new Date(v);
        if (Number.isNaN(d.getTime())) return '';
        const p = (n: number) => String(n).padStart(2, '0');
        return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
    }
    pretty(v: any): string {
        return String(v).replace(/[-_]/g, ' ');
    }
    tagSeverity(e: ModuleEntity, v: any): 'success' | 'info' | 'warn' | 'danger' | 'secondary' | 'contrast' {
        return e.tagSeverity?.[String(v)] || 'secondary';
    }
    private titleCase(s: string): string {
        return String(s || '').replace(/\b\w/g, (ch) => ch.toUpperCase());
    }

    // ── Dialogs ──────────────────────────────────────────────────────────────
    openCreate(e: ModuleEntity): void {
        this.dialogEntity = e; this.dialogRow = null; this.dialogAction = null;
        this.dialogMode = 'create';
        this.dialogTitle = `New ${e.singular}`;
        this.dialogFields = e.fields;
        this.form = {};
        for (const f of e.fields) {
            if (f.defaultToSelfDoctor && this.auth.isDoctor && this.auth.current.doctorId) this.form[f.key] = `DOCTOR#${this.auth.current.doctorId}`;
            if (f.type === 'lines') this.form[f.key] = [{}];
        }
        this.loadLookups(e.fields);
        this.dialogVisible = true;
    }

    /** True when the open dialog has line items and needs the wide layout. */
    get dialogWide(): boolean {
        return this.dialogFields.some((f) => f.type === 'lines');
    }
    addLine(f: ModuleField): void {
        if (!Array.isArray(this.form[f.key])) this.form[f.key] = [];
        this.form[f.key].push({});
    }
    removeLine(f: ModuleField, index: number): void {
        this.form[f.key].splice(index, 1);
    }

    // ── Read-only details ────────────────────────────────────────────────────
    /** Shows everything stored on a row — the way to read a closed record (operation note, lab result, invoice lines). */
    openView(e: ModuleEntity, row: any, fromServer = false): void {
        const labels: Record<string, string> = {};
        for (const a of e.actions || []) for (const f of a.fields || []) labels[f.key] = f.label;
        for (const f of e.fields) { labels[f.key] = f.label; if (f.nameKey) labels[f.nameKey] = f.label; }
        for (const c of e.columns) labels[c.key] = c.label;
        const hidden = new Set(['rev', 'lastModifiedBy', 'updatedAt', 'deletedAt', 'viewerUrl', 'EntityType', 'hasSignatureImage', 'templateKey', 'documentHash']);
        const isId = (k: string) => /Id$/.test(k);
        const order = [...e.columns.map((c) => c.key), ...e.fields.map((f) => f.key)];
        const keys = Object.keys(row).filter((k) => !hidden.has(k) && !isId(k));
        keys.sort((a, b) => {
            const ia = order.indexOf(a), ib = order.indexOf(b);
            if (ia !== -1 || ib !== -1) return (ia === -1 ? 9999 : ia) - (ib === -1 ? 9999 : ib);
            return a.localeCompare(b);
        });
        const items: { label: string; value?: string; image?: string; headers?: string[]; rows?: string[][] }[] = [];
        for (const k of keys) {
            const v = row[k];
            if (v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length)) continue;
            const label = labels[k] || this.words(k);
            if (Array.isArray(v) && typeof v[0] === 'object' && v[0] !== null) {
                const cols = [...new Set(v.flatMap((o: any) => Object.keys(o)))].filter((c) => !isId(c));
                items.push({ label, headers: cols.map((c) => this.words(c)), rows: v.map((o: any) => cols.map((c) => this.plain(o[c]))) });
            } else if (typeof v === 'string' && v.startsWith('data:image/png;base64,')) {
                items.push({ label, image: v });               // a drawn signature
            } else {
                items.push({ label, value: this.plain(v) });
            }
        }
        this.viewItems = items;
        this.viewTitle = e.singular;
        this.viewVisible = true;
        // Lists may leave large fields out (a signature picture). Read the one row in full, once.
        if (!fromServer && !e.readOnly && row[e.idField] && row.hasSignatureImage) {
            this.api.get(this.config.module, e.key, row[e.idField]).pipe(catchError(() => of(null))).subscribe((full) => { if (full && this.viewVisible) this.openView(e, full, true); });
        }
    }
    /** "dischargeSummary" → "Discharge summary". */
    private words(key: string): string {
        const s = key.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[-_]/g, ' ').toLowerCase();
        return s.charAt(0).toUpperCase() + s.slice(1);
    }
    private plain(v: any): string {
        if (v === null || v === undefined || v === '') return '—';
        if (v === true) return 'Yes';
        if (v === false) return 'No';
        if (Array.isArray(v)) return v.map((x) => this.plain(x)).join(', ');
        if (typeof v === 'object') return Object.entries(v).map(([k, x]) => `${this.words(k)}: ${this.plain(x)}`).join('\n');
        if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(v)) return this.toLocalInput(v).replace('T', ' ') || v;
        return String(v);
    }

    openEdit(e: ModuleEntity, row: any): void {
        this.dialogEntity = e; this.dialogRow = row; this.dialogAction = null;
        this.dialogMode = 'edit';
        this.dialogTitle = `Edit ${e.singular}`;
        this.dialogFields = e.fields;
        this.form = {};
        for (const f of e.fields) {
            if (f.type === 'lines') this.form[f.key] = Array.isArray(row[f.key]) ? row[f.key].map((l: any) => ({ ...l })) : [{}];
            else this.form[f.key] = f.type === 'datetime' && row[f.key] ? this.toLocalInput(row[f.key]) : (row[f.key] ?? null);
        }
        this.loadLookups(e.fields);
        this.dialogVisible = true;
    }

    runAction(e: ModuleEntity, row: any, a: ModuleAction): void {
        if (a.fields?.length) {
            this.dialogEntity = e; this.dialogRow = row; this.dialogAction = a;
            this.dialogMode = 'action';
            this.dialogTitle = a.label;
            this.dialogFields = a.fields;
            this.form = {};
            for (const f of a.fields) {
                if (f.defaultToSelfDoctor && this.auth.isDoctor && this.auth.current.doctorId) this.form[f.key] = `DOCTOR#${this.auth.current.doctorId}`;
                if (f.type === 'lines') this.form[f.key] = [{}];
            }
            if (a.prefill) Object.assign(this.form, a.prefill(row));
            this.loadLookups(a.fields);
            this.dialogVisible = true;
            return;
        }
        this.confirm.confirm({
            header: a.label,
            message: a.confirm || `${a.label}?`,
            accept: () => this.callAction(e, row, a, {})
        });
    }

    private callAction(e: ModuleEntity, row: any, a: ModuleAction, body: Record<string, any>): void {
        this.saving = true;
        this.api
            .action(this.config.module, e.key, row[e.idField], a.name, body)
            .pipe(finalize(() => { this.saving = false; this.cd.detectChanges(); }))
            .subscribe({
                next: () => { this.dialogVisible = false; this.helpers.notifySuccess(`${a.label} — done`); this.load(e); this.loadSummary(); },
                error: (err) => this.helpers.notifyApiError(a.label, err)
            });
    }

    save(): void {
        const e = this.dialogEntity;
        if (!e || this.saving) return;

        // Same checks the server makes, so the user gets the message without a round trip.
        for (const f of this.dialogFields) {
            if (!this.isShown(f)) continue;
            const v = this.form[f.key];
            if (f.type === 'lines') {
                const problem = this.checkLines(f);
                if (problem) { this.helpers.notifyError('Missing information', problem); return; }
                continue;
            }
            if (f.required && f.type === 'checkbox' && v !== true) {
                this.helpers.notifyError('Confirmation needed', `Please confirm: ${f.label}`);
                return;
            }
            if (f.required && (v === null || v === undefined || String(v).trim() === '')) {
                this.helpers.notifyError('Missing information', `${f.label} is required.`);
                return;
            }
        }

        const body: Record<string, any> = {};
        for (const f of this.dialogFields) {
            if (!this.isShown(f)) continue;
            if (this.dialogMode === 'edit' && f.createOnly) continue;
            if (f.type === 'lines') { body[f.key] = this.cleanLines(f); continue; }
            let v = this.form[f.key];
            if (typeof v === 'string') v = v.trim();
            if (v === '' || v === undefined) v = null;
            if (f.type === 'number' && v !== null) v = Number(v);
            // The input holds local time; the server stores one clock for everyone (UTC).
            if (f.type === 'datetime' && v !== null) { const d = new Date(v); v = Number.isNaN(d.getTime()) ? v : d.toISOString(); }
            if (f.type === 'checkbox') v = v === true;
            if (v === null && this.dialogMode !== 'edit') continue;      // let the server apply its default
            body[f.key] = v;
            if ((f.type === 'patient' || f.type === 'doctor') && f.nameKey) {
                const list = f.type === 'patient' ? this.patientOptions : this.doctorOptions;
                const hit = list.find((o) => o.value === v);
                if (hit) body[f.nameKey] = hit.label;
                else if (v === null) body[f.nameKey] = null;
            }
        }

        if (this.dialogMode === 'action' && this.dialogAction) {
            this.callAction(e, this.dialogRow, this.dialogAction, body);
            return;
        }

        this.saving = true;
        const call = this.dialogMode === 'create'
            ? this.api.create(this.config.module, e.key, body)
            : this.api.update(this.config.module, e.key, this.dialogRow[e.idField], body);
        call.pipe(finalize(() => { this.saving = false; this.cd.detectChanges(); })).subscribe({
            next: () => {
                this.dialogVisible = false;
                this.helpers.notifySuccess(`${e.singular} ${this.dialogMode === 'create' ? 'created' : 'updated'}`);
                this.load(e); this.loadSummary();
            },
            error: (err) => this.helpers.notifyApiError(e.singular, err)
        });
    }

    // ── Line items ───────────────────────────────────────────────────────────
    private blank(v: any): boolean {
        return v === null || v === undefined || String(v).trim() === '';
    }
    /** Lines the user actually filled in, with only the declared inputs, numbers as numbers. */
    private cleanLines(f: ModuleField): Record<string, any>[] {
        const lf = f.lineFields || [];
        return (Array.isArray(this.form[f.key]) ? this.form[f.key] : [])
            .filter((ln: any) => lf.some((x) => !this.blank(ln[x.key])))
            .map((ln: any) => {
                const out: Record<string, any> = {};
                for (const x of lf) {
                    if (this.blank(ln[x.key])) continue;
                    out[x.key] = x.type === 'number' ? Number(ln[x.key]) : (typeof ln[x.key] === 'string' ? ln[x.key].trim() : ln[x.key]);
                }
                return out;
            });
    }
    /** Returns a message for the first problem, or '' when the lines are fine. */
    private checkLines(f: ModuleField): string {
        const lines = this.cleanLines(f);
        if (f.required && !lines.length) return `${f.label}: add at least one line.`;
        for (const [i, ln] of lines.entries()) {
            for (const x of f.lineFields || []) {
                if (x.required && this.blank(ln[x.key])) return `${f.label}, line ${i + 1}: ${x.label} is required.`;
                if (x.type === 'number' && !this.blank(ln[x.key]) && !Number.isFinite(ln[x.key])) return `${f.label}, line ${i + 1}: ${x.label} must be a number.`;
            }
        }
        return '';
    }

    remove(e: ModuleEntity, row: any): void {
        this.confirm.confirm({
            header: `Delete ${e.singular}`,
            message: `Delete this ${e.singular.toLowerCase()}? It is kept in the audit trail.`,
            accept: () => this.api.remove(this.config.module, e.key, row[e.idField]).subscribe({
                next: () => { this.helpers.notifySuccess(`${e.singular} deleted`); this.load(e); this.loadSummary(); },
                error: (err) => this.helpers.notifyApiError(e.singular, err)
            })
        });
    }
}
