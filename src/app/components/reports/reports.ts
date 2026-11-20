import { ChangeDetectorRef, Component, OnInit, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ButtonModule } from 'primeng/button';
import { InputTextModule } from 'primeng/inputtext';
import { Tabs, TabList, Tab, TabPanels, TabPanel } from 'primeng/tabs';
import { finalize } from 'rxjs';
import { ModuleApiService } from '@/services/module-api.service';
import { HelpersService } from '@/services/helpers-service';
import { AuthService } from '@/services/auth.service';

interface Tile { label: string; value: string }
interface Tally { title: string; rows: { name: string; value: string; pct: number }[] }
interface ReportView { tiles: Tile[]; tallies: Tally[]; note?: string }
interface ReportTab { key: 'activity' | 'occupancy' | 'financial' | 'workforce'; label: string; icon: string; groups: string[]; ranged: boolean }

/**
 * Reports (AKW-FS-03 §14b): management figures from the modules.
 *
 * The server sends counts and sums only — never a patient name. This page
 * turns one answer into tiles (single numbers) and small bar lists
 * (a number per status, per day, per ward…), and can save what is on the
 * screen as a CSV file for a spreadsheet.
 */
@Component({
    selector: 'app-reports',
    standalone: true,
    imports: [CommonModule, FormsModule, ButtonModule, InputTextModule, Tabs, TabList, Tab, TabPanels, TabPanel],
    template: `
        <div class="card">
            <div class="flex flex-wrap items-end justify-between gap-3 mb-4">
                <div>
                    <h2 class="text-2xl font-semibold m-0"><i class="pi pi-chart-bar mr-2"></i>Reports</h2>
                    <p class="text-surface-500 mt-1 mb-0">Counts and totals only. No patient is named in any report.</p>
                </div>
                <div class="flex flex-wrap items-end gap-3">
                    <div class="flex flex-col gap-1">
                        <label for="rp-from" class="text-sm text-surface-500">From</label>
                        <input pInputText id="rp-from" type="date" [(ngModel)]="from" [max]="to" />
                    </div>
                    <div class="flex flex-col gap-1">
                        <label for="rp-to" class="text-sm text-surface-500">To</label>
                        <input pInputText id="rp-to" type="date" [(ngModel)]="to" [min]="from" />
                    </div>
                    <p-button icon="pi pi-refresh" label="Show" [loading]="loading" (onClick)="load()"></p-button>
                    <p-button icon="pi pi-download" label="Save as CSV" severity="secondary" [outlined]="true" [disabled]="!view" (onClick)="downloadCsv()"></p-button>
                </div>
            </div>

            @if (!tabs.length) {
                <p class="text-surface-500">Your role has no reports.</p>
            } @else {
                <p-tabs [value]="active" (valueChange)="onTab($event)">
                    <p-tablist>
                        @for (t of tabs; track t.key; let i = $index) {
                            <p-tab [value]="i"><i [class]="t.icon + ' mr-2'"></i>{{ t.label }}</p-tab>
                        }
                    </p-tablist>
                    <p-tabpanels>
                        @for (t of tabs; track t.key; let i = $index) {
                            <p-tabpanel [value]="i">
                                @if (i === active) {
                                    @if (!t.ranged) {
                                        <p class="text-sm text-surface-500 mt-0">This report shows the situation right now; the dates above do not apply.</p>
                                    }
                                    @if (loading) {
                                        <div class="p-6 text-center text-surface-500"><i class="pi pi-spin pi-spinner" style="font-size: 1.5rem;"></i></div>
                                    } @else if (view) {
                                        <div class="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4">
                                            @for (x of view.tiles; track x.label) {
                                                <div class="p-3 rounded-lg border border-surface-200 dark:border-surface-700">
                                                    <div class="text-surface-500 text-sm">{{ x.label }}</div>
                                                    <div class="text-2xl font-semibold mt-1">{{ x.value }}</div>
                                                </div>
                                            }
                                        </div>
                                        <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
                                            @for (tl of view.tallies; track tl.title) {
                                                <div class="p-3 rounded-lg border border-surface-200 dark:border-surface-700">
                                                    <div class="font-semibold mb-2">{{ tl.title }}</div>
                                                    @if (!tl.rows.length) {
                                                        <div class="text-sm text-surface-500">Nothing in this period.</div>
                                                    }
                                                    @for (r of tl.rows; track r.name) {
                                                        <div class="flex items-center gap-2 text-sm mb-1">
                                                            <div style="flex: 0 0 9rem; overflow-wrap: anywhere;">{{ r.name }}</div>
                                                            <div class="flex-1 rounded" style="background: var(--p-surface-200); height: 0.6rem;">
                                                                <div class="rounded" [style.width.%]="r.pct" style="background: var(--p-primary-color); height: 0.6rem;"></div>
                                                            </div>
                                                            <div style="flex: 0 0 5rem; text-align: right;">{{ r.value }}</div>
                                                        </div>
                                                    }
                                                </div>
                                            }
                                        </div>
                                    }
                                }
                            </p-tabpanel>
                        }
                    </p-tabpanels>
                </p-tabs>
            }
        </div>
    `
})
export class ReportsComponent implements OnInit {
    private api = inject(ModuleApiService);
    private helpers = inject(HelpersService);
    private auth = inject(AuthService);
    private cd = inject(ChangeDetectorRef);

    private readonly ALL: ReportTab[] = [
        { key: 'activity', label: 'Activity', icon: 'pi pi-chart-line', groups: ['Doctors', 'Nurses'], ranged: true },
        { key: 'occupancy', label: 'Beds now', icon: 'pi pi-building', groups: ['Doctors', 'Nurses'], ranged: false },
        { key: 'financial', label: 'Money', icon: 'pi pi-wallet', groups: ['Billing'], ranged: true },
        { key: 'workforce', label: 'Staff now', icon: 'pi pi-id-card', groups: ['HR'], ranged: false }
    ];

    tabs: ReportTab[] = [];
    active = 0;
    from = this.isoDay(-30);
    to = this.isoDay(0);
    loading = false;
    view: ReportView | null = null;

    ngOnInit(): void {
        this.tabs = this.ALL.filter((t) => this.auth.inAnyGroup(t.groups));
        if (this.tabs.length) this.load();
    }

    onTab(v: string | number | undefined): void {
        this.active = Number(v) || 0;
        this.load();
    }

    load(): void {
        const tab = this.tabs[this.active];
        if (!tab) return;
        if (tab.ranged && this.from > this.to) { this.helpers.notifyError('Reports', '"From" must not be after "To".'); return; }
        this.loading = true; this.view = null;
        this.api
            .customQuery<any>('reports', tab.key, tab.ranged ? { from: this.from, to: this.to } : {})
            .pipe(finalize(() => { this.loading = false; this.cd.detectChanges(); }))
            .subscribe({
                next: (d) => { this.view = this.build(tab.key, d || {}); },
                error: (err) => this.helpers.notifyApiError('Reports', err, 'The report could not be loaded.')
            });
    }

    // ── Turn one server answer into tiles and bar lists ──────────────────────
    private build(key: ReportTab['key'], d: any): ReportView {
        const n = (v: any) => (v === null || v === undefined ? '—' : String(v));
        const money = (v: any) => (Number.isFinite(Number(v)) ? `${Number(v).toFixed(2)}${d.currency ? ' ' + d.currency : ''}` : '—');
        const tally = (title: string, obj: Record<string, number> | undefined, asMoney = false): Tally => {
            const entries = Object.entries(obj || {}).sort((a, b) => b[1] - a[1]);
            const max = Math.max(1, ...entries.map((e) => Number(e[1]) || 0));
            return { title, rows: entries.map(([name, value]) => ({ name: this.words(name), value: asMoney ? Number(value).toFixed(2) : String(value), pct: Math.round(((Number(value) || 0) / max) * 100) })) };
        };
        const perDay = (title: string, list: { date: string; count: number }[] | undefined): Tally => {
            const rows = (list || []).filter((x) => x.count > 0);
            const max = Math.max(1, ...rows.map((x) => x.count));
            return { title, rows: rows.map((x) => ({ name: x.date, value: String(x.count), pct: Math.round((x.count / max) * 100) })) };
        };

        if (key === 'activity') {
            return {
                tiles: [
                    { label: 'New patients', value: n(d.newPatients) },
                    { label: 'Appointments', value: n(d.appointments?.total) },
                    { label: 'Admissions', value: n(d.inpatient?.admissions) },
                    { label: 'Discharges', value: n(d.inpatient?.discharges) },
                    { label: 'Average stay (days)', value: n(d.inpatient?.averageStayDays) },
                    { label: 'Emergency visits', value: n(d.emergency?.visits) },
                    { label: 'Minutes to a doctor (median)', value: n(d.emergency?.medianMinutesToDoctor) },
                    { label: 'Left without being seen', value: n(d.emergency?.leftWithoutBeingSeen) },
                    { label: 'Operations', value: n(d.surgery?.scheduled) },
                    { label: 'Lab orders', value: n(d.laboratory?.orders) },
                    { label: 'Hours to a lab result (average)', value: n(d.laboratory?.averageHoursToResult) },
                    { label: 'Imaging orders', value: n(d.radiology?.orders) },
                    { label: 'Hours to an imaging report (average)', value: n(d.radiology?.averageHoursToReport) },
                    { label: 'Critical lab results', value: n(d.laboratory?.critical) },
                    { label: 'Critical imaging reports', value: n(d.radiology?.critical) }
                ],
                tallies: [
                    tally('Appointments by status', d.appointments?.byStatus),
                    perDay('Appointments per day', d.appointments?.perDay),
                    tally('Admissions by type', d.inpatient?.byType),
                    tally('Discharges by type', d.inpatient?.byDischargeType),
                    tally('Emergency visits by triage level', d.emergency?.byTriageLevel),
                    tally('Emergency visits by outcome', d.emergency?.byOutcome),
                    perDay('Emergency visits per day', d.emergency?.perDay),
                    tally('Operations by status', d.surgery?.byStatus),
                    tally('Lab orders by status', d.laboratory?.byStatus),
                    tally('Imaging orders by machine', d.radiology?.byMachine)
                ]
            };
        }
        if (key === 'occupancy') {
            const wards: Record<string, number> = {};
            for (const w of d.wards || []) wards[`${w.name} (${w.occupied}/${w.beds})`] = w.occupancyPct;
            return {
                tiles: [
                    { label: 'Beds', value: n(d.beds) }, { label: 'Occupied', value: n(d.occupied) }, { label: 'Available', value: n(d.available) },
                    { label: 'Being cleaned', value: n(d.cleaning) }, { label: 'In maintenance', value: n(d.maintenance) },
                    { label: 'Occupancy %', value: n(d.occupancyPct) }, { label: 'Patients in bed', value: n(d.patientsInBed) }, { label: 'Longest stay (days)', value: n(d.longestStayDays) }
                ],
                tallies: [tally('Occupancy % by ward', wards)]
            };
        }
        if (key === 'financial') {
            return {
                tiles: [
                    { label: 'Invoices issued', value: n(d.invoicesIssued) }, { label: 'Invoiced', value: money(d.invoiced) }, { label: 'Discounts given', value: money(d.discounts) },
                    { label: 'Received', value: money(d.received) }, { label: 'Refunded', value: money(d.refunded) }, { label: 'Net received', value: money(d.netReceived) },
                    { label: 'Owed now', value: money(d.owedNow) }, { label: 'Overdue now', value: money(d.overdueNow) }, { label: 'Invoices voided', value: n(d.voided) },
                    { label: 'Insurance claims', value: n(d.insurance?.claims) }, { label: 'Claimed from payers', value: money(d.insurance?.claimed) },
                    { label: 'Paid by payers', value: money(d.insurance?.paidByPayers) }, { label: 'Waiting at payers', value: money(d.insurance?.waiting) }
                ],
                tallies: [tally('Invoiced by group', d.invoicedByGroup, true), tally('Received by method', d.receivedByMethod, true), tally('Claims by status', d.insurance?.byStatus)]
            };
        }
        return {
            tiles: [
                { label: 'Active staff', value: n(d.activeStaff) }, { label: 'Suspended', value: n(d.suspended) }, { label: 'On leave today', value: n(d.onLeaveToday) },
                { label: 'Leave waiting for a decision', value: n(d.leaveWaitingForDecision) }, { label: 'Licences expired', value: n(d.licencesExpired) },
                { label: 'Licences ending in 60 days', value: n(d.licencesExpiringIn60Days) }, { label: 'Contracts ending in 60 days', value: n(d.contractsEndingIn60Days) }
            ],
            tallies: [tally('Staff by kind', d.byType), tally('Staff by contract', d.byContract), tally('Staff by department', d.byDepartment)]
        };
    }

    // ── CSV (what is on the screen) ──────────────────────────────────────────
    downloadCsv(): void {
        const tab = this.tabs[this.active];
        if (!this.view || !tab) return;
        // A cell that starts with = + - @ could run as a formula in a spreadsheet: put an apostrophe in front.
        const cell = (v: string) => { const s = /^[=+\-@]/.test(v) ? `'${v}` : v; return `"${s.replace(/"/g, '""')}"`; };
        const lines: string[] = [[cell('Report'), cell(tab.label)].join(',')];
        if (tab.ranged) lines.push([cell('Period'), cell(`${this.from} to ${this.to}`)].join(','));
        lines.push('');
        for (const t of this.view.tiles) lines.push([cell(t.label), cell(t.value)].join(','));
        for (const tl of this.view.tallies) {
            lines.push('', cell(tl.title));
            for (const r of tl.rows) lines.push([cell(r.name), cell(r.value)].join(','));
        }
        const blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url; a.download = `akwadona-${tab.key}-${this.to}.csv`;
        a.click();
        URL.revokeObjectURL(url);
    }

    private words(key: string): string {
        const s = String(key).replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[-_]/g, ' ');
        return s.charAt(0).toUpperCase() + s.slice(1);
    }
    private isoDay(offset: number): string {
        return new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
    }
}
