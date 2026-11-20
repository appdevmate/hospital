import { ChangeDetectorRef, Component, OnInit, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ButtonModule } from 'primeng/button';
import { TagModule } from 'primeng/tag';
import { DialogModule } from 'primeng/dialog';
import { InputTextModule } from 'primeng/inputtext';
import { TextareaModule } from 'primeng/textarea';
import { SelectModule } from 'primeng/select';
import { CheckboxModule } from 'primeng/checkbox';
import { catchError, finalize, of } from 'rxjs';
import { ModuleApiService } from '@/services/module-api.service';
import { HelpersService } from '@/services/helpers-service';
import { AuthService } from '@/services/auth.service';
import { TenantService } from '@/services/tenant.service';

interface InboxItem {
    notificationId: string;
    title: string;
    message: string;
    severity: 'info' | 'warn' | 'danger';
    category: string;
    audience: string;
    createdAt: string;
    read: boolean;
}

interface ReminderSettings {
    remindersEnabled: boolean;
    hoursBefore: number;
    emailEnabled: boolean;
    smsEnabled: boolean;
}

/**
 * Server-side inbox (AKW-FS-03 §14a): announcements from the administrator and
 * notes written by the system (for example "reminder sent to your 10:00
 * patient"). Shown at the top of the Notifications page.
 *
 * Administrators also get two buttons here: send an announcement, and change
 * the appointment-reminder settings.
 */
@Component({
    selector: 'app-inbox-panel',
    standalone: true,
    imports: [CommonModule, FormsModule, ButtonModule, TagModule, DialogModule, InputTextModule, TextareaModule, SelectModule, CheckboxModule],
    template: `
        @if (enabled) {
            <div class="mb-6">
                <div class="flex flex-wrap items-center gap-3 mb-3">
                    <i class="pi pi-envelope" style="color:#6366F1;"></i>
                    <span class="font-semibold">Messages</span>
                    @if (unread > 0) {
                        <p-tag [value]="unread + ' unread'" severity="danger"></p-tag>
                    }
                    <span class="flex-1"></span>
                    @if (unread > 0) {
                        <p-button label="Mark all as read" icon="pi pi-check" [text]="true" size="small" (onClick)="readAll()"></p-button>
                    }
                    @if (isAdmin) {
                        <p-button label="Reminder settings" icon="pi pi-cog" severity="secondary" [outlined]="true" size="small" (onClick)="openSettings()"></p-button>
                        <p-button label="Send announcement" icon="pi pi-megaphone" size="small" (onClick)="openSend()"></p-button>
                    }
                </div>

                @if (!loading && items.length === 0) {
                    <div class="text-surface-500 text-sm">No messages.</div>
                }
                @for (n of items; track n.notificationId) {
                    <div class="flex items-start gap-3 p-3 mb-2 rounded-lg border border-surface-200 dark:border-surface-700" [style.opacity]="n.read ? 0.65 : 1">
                        <i [class]="icon(n)" style="margin-top: 3px;"></i>
                        <div class="flex-1">
                            <div class="font-semibold">{{ n.title }}</div>
                            <div class="text-sm" style="white-space: pre-line;">{{ n.message }}</div>
                            <div class="text-xs text-surface-500 mt-1">{{ n.createdAt | date: 'medium' }} · {{ n.category }}</div>
                        </div>
                        @if (!n.read) {
                            <p-button icon="pi pi-check" [text]="true" [rounded]="true" size="small" ariaLabel="Mark as read" (onClick)="read(n)"></p-button>
                        }
                    </div>
                }
            </div>

            <p-dialog [(visible)]="sendVisible" header="Send announcement" [modal]="true" [style]="{ width: '32rem' }" [breakpoints]="{ '640px': '95vw' }" appendTo="body">
                <div class="flex flex-col gap-4 pt-2">
                    <div class="flex flex-col gap-1">
                        <label class="text-sm font-medium">Who should see it</label>
                        <p-select [options]="AUDIENCES" optionLabel="label" optionValue="value" [(ngModel)]="draft.audience" appendTo="body" styleClass="w-full"></p-select>
                    </div>
                    @if (draft.audience === 'role') {
                        <div class="flex flex-col gap-1">
                            <label class="text-sm font-medium">Role <span class="text-red-500">*</span></label>
                            <p-select [options]="ROLE_GROUPS" [(ngModel)]="draft.roleGroup" placeholder="Select" appendTo="body" styleClass="w-full"></p-select>
                        </div>
                    }
                    @if (draft.audience === 'user') {
                        <div class="flex flex-col gap-1">
                            <label class="text-sm font-medium">Staff e-mail <span class="text-red-500">*</span></label>
                            <input pInputText type="email" [(ngModel)]="draft.recipientEmail" maxlength="254" autocomplete="off" class="w-full" />
                        </div>
                    }
                    <div class="flex flex-col gap-1">
                        <label class="text-sm font-medium">Importance</label>
                        <p-select [options]="SEVERITIES" optionLabel="label" optionValue="value" [(ngModel)]="draft.severity" appendTo="body" styleClass="w-full"></p-select>
                    </div>
                    <div class="flex flex-col gap-1">
                        <label class="text-sm font-medium">Title <span class="text-red-500">*</span></label>
                        <input pInputText [(ngModel)]="draft.title" maxlength="200" autocomplete="off" class="w-full" />
                    </div>
                    <div class="flex flex-col gap-1">
                        <label class="text-sm font-medium">Message <span class="text-red-500">*</span></label>
                        <textarea pTextarea [(ngModel)]="draft.message" rows="4" maxlength="2000" class="w-full"></textarea>
                        <small class="text-surface-500">Do not put patient details in an announcement.</small>
                    </div>
                </div>
                <ng-template pTemplate="footer">
                    <p-button label="Cancel" severity="secondary" [text]="true" (onClick)="sendVisible = false"></p-button>
                    <p-button label="Send" icon="pi pi-send" [loading]="saving" (onClick)="send()"></p-button>
                </ng-template>
            </p-dialog>

            <p-dialog [(visible)]="settingsVisible" header="Appointment reminders" [modal]="true" [style]="{ width: '30rem' }" [breakpoints]="{ '640px': '95vw' }" appendTo="body">
                <div class="flex flex-col gap-4 pt-2">
                    <div class="flex items-center gap-2">
                        <p-checkbox inputId="rs-on" [(ngModel)]="settings.remindersEnabled" [binary]="true"></p-checkbox>
                        <label for="rs-on">Send reminders to patients before an appointment</label>
                    </div>
                    <div class="flex flex-col gap-1">
                        <label for="rs-hours" class="text-sm font-medium">How many hours before</label>
                        <input pInputText id="rs-hours" type="number" min="1" max="168" [(ngModel)]="settings.hoursBefore" class="w-full" />
                        <small class="text-surface-500">Between 1 and 168 (one week).</small>
                    </div>
                    <div class="flex items-center gap-2">
                        <p-checkbox inputId="rs-email" [(ngModel)]="settings.emailEnabled" [binary]="true"></p-checkbox>
                        <label for="rs-email">By e-mail</label>
                    </div>
                    <div class="flex items-center gap-2">
                        <p-checkbox inputId="rs-sms" [(ngModel)]="settings.smsEnabled" [binary]="true"></p-checkbox>
                        <label for="rs-sms">By text message (SMS)</label>
                    </div>
                    <small class="text-surface-500">Text messages are not connected to a provider yet. With this box ticked, each one is logged as "skipped" until the provider is added.</small>
                </div>
                <ng-template pTemplate="footer">
                    <p-button label="Cancel" severity="secondary" [text]="true" (onClick)="settingsVisible = false"></p-button>
                    <p-button label="Save" icon="pi pi-check" [loading]="saving" (onClick)="saveSettings()"></p-button>
                </ng-template>
            </p-dialog>
        }
    `
})
export class InboxPanelComponent implements OnInit {
    private api = inject(ModuleApiService);
    private helpers = inject(HelpersService);
    private auth = inject(AuthService);
    private tenant = inject(TenantService);
    private cd = inject(ChangeDetectorRef);

    readonly AUDIENCES = [
        { label: 'Everyone in the hospital', value: 'all' },
        { label: 'One role', value: 'role' },
        { label: 'One staff member', value: 'user' }
    ];
    readonly ROLE_GROUPS = ['Admin', 'Doctors', 'Nurses', 'Reception', 'Pharmacists', 'LabTechs', 'Radiologists', 'Billing', 'HR'];
    readonly SEVERITIES = [
        { label: 'Information', value: 'info' },
        { label: 'Warning', value: 'warn' },
        { label: 'Urgent', value: 'danger' }
    ];

    enabled = false;
    isAdmin = false;
    loading = true;
    saving = false;
    items: InboxItem[] = [];

    sendVisible = false;
    draft: { audience: string; roleGroup: string | null; recipientEmail: string; severity: string; title: string; message: string } = this.emptyDraft();

    settingsVisible = false;
    settings: ReminderSettings = { remindersEnabled: true, hoursBefore: 24, emailEnabled: true, smsEnabled: false };

    get unread(): number {
        return this.items.filter((n) => !n.read).length;
    }

    ngOnInit(): void {
        // The platform operator has no hospital, so no inbox.
        this.enabled = !this.tenant.isOperator;
        this.isAdmin = this.auth.isAdmin || this.auth.isDeveloper;
        if (this.enabled) this.load();
    }

    load(): void {
        this.loading = true;
        this.api
            .custom<InboxItem[]>('notifications', 'inbox')
            .pipe(catchError(() => of([] as InboxItem[])), finalize(() => { this.loading = false; this.cd.detectChanges(); }))
            .subscribe((rows) => (this.items = Array.isArray(rows) ? rows : []));
    }

    icon(n: InboxItem): string {
        if (n.severity === 'danger') return 'pi pi-exclamation-triangle text-red-500';
        if (n.severity === 'warn') return 'pi pi-exclamation-circle text-amber-500';
        return 'pi pi-info-circle text-blue-500';
    }

    read(n: InboxItem): void {
        this.api.customPost('notifications', `inbox/${n.notificationId}/read`).subscribe({
            next: () => { n.read = true; this.cd.detectChanges(); },
            error: (err) => this.helpers.notifyApiError('Messages', err)
        });
    }

    readAll(): void {
        this.api.customPost('notifications', 'read-all').subscribe({
            next: () => this.load(),
            error: (err) => this.helpers.notifyApiError('Messages', err)
        });
    }

    // ── Send announcement (administrators) ───────────────────────────────────
    private emptyDraft() {
        return { audience: 'all', roleGroup: null as string | null, recipientEmail: '', severity: 'info', title: '', message: '' };
    }

    openSend(): void {
        this.draft = this.emptyDraft();
        this.sendVisible = true;
    }

    send(): void {
        const d = this.draft;
        if (!d.title.trim() || !d.message.trim()) { this.helpers.notifyError('Missing information', 'Title and message are required.'); return; }
        if (d.audience === 'role' && !d.roleGroup) { this.helpers.notifyError('Missing information', 'Choose a role.'); return; }
        if (d.audience === 'user' && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(d.recipientEmail.trim())) { this.helpers.notifyError('Missing information', 'Enter a valid staff e-mail.'); return; }

        const body: Record<string, any> = { audience: d.audience, severity: d.severity, title: d.title.trim(), message: d.message.trim() };
        if (d.audience === 'role') body['roleGroup'] = d.roleGroup;
        if (d.audience === 'user') body['recipientEmail'] = d.recipientEmail.trim().toLowerCase();

        this.saving = true;
        this.api
            .customPost('notifications', 'send', body)
            .pipe(finalize(() => { this.saving = false; this.cd.detectChanges(); }))
            .subscribe({
                next: () => { this.sendVisible = false; this.helpers.notifySuccess('Announcement sent'); this.load(); },
                error: (err) => this.helpers.notifyApiError('Announcement', err)
            });
    }

    // ── Reminder settings (administrators) ───────────────────────────────────
    openSettings(): void {
        this.api.custom<ReminderSettings>('notifications', 'settings').subscribe({
            next: (s) => { this.settings = { ...this.settings, ...s }; this.settingsVisible = true; this.cd.detectChanges(); },
            error: (err) => this.helpers.notifyApiError('Reminder settings', err)
        });
    }

    saveSettings(): void {
        const hours = Number(this.settings.hoursBefore);
        if (!Number.isFinite(hours) || hours < 1 || hours > 168) { this.helpers.notifyError('Reminder settings', 'Hours must be between 1 and 168.'); return; }
        this.saving = true;
        this.api
            .customPatch<ReminderSettings>('notifications', 'settings', { ...this.settings, hoursBefore: hours })
            .pipe(finalize(() => { this.saving = false; this.cd.detectChanges(); }))
            .subscribe({
                next: (s) => { this.settings = { ...this.settings, ...s }; this.settingsVisible = false; this.helpers.notifySuccess('Reminder settings saved'); },
                error: (err) => this.helpers.notifyApiError('Reminder settings', err)
            });
    }
}
