import { ChangeDetectorRef, Component, OnInit, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ButtonModule } from 'primeng/button';
import { InputTextModule } from 'primeng/inputtext';
import { PasswordModule } from 'primeng/password';
import { TextareaModule } from 'primeng/textarea';
import { CheckboxModule } from 'primeng/checkbox';
import { TagModule } from 'primeng/tag';
import { Tabs, TabList, Tab, TabPanels, TabPanel } from 'primeng/tabs';
import { PortalAuthService } from '@/services/portal-auth.service';
import { PortalApiService, PortalApiError } from '@/services/portal-api.service';
import { SignaturePadComponent } from '@/components/signature-pad/signature-pad';

type Screen = 'sign-in' | 'new-password' | 'forgot' | 'reset' | 'home';

/**
 * Patient portal (AKW-FS-03 §16a) — what a PATIENT sees at /portal.
 *
 * It lives outside the staff layout and never uses the staff sign-in, the
 * staff token or the staff HTTP interceptors. Who the patient is comes only
 * from the patient-pool token; the server filters every answer to that one
 * patient. Text from the server is shown with {{ }} only (never as HTML).
 */
@Component({
    selector: 'app-portal',
    standalone: true,
    imports: [CommonModule, FormsModule, ButtonModule, InputTextModule, PasswordModule, TextareaModule, CheckboxModule, TagModule, Tabs, TabList, Tab, TabPanels, TabPanel, SignaturePadComponent],
    template: `
        <div class="min-h-screen" style="background: var(--p-surface-50);">
            <div class="mx-auto p-4" style="max-width: 60rem;">
                <div class="flex items-center justify-between gap-3 mb-4">
                    <h1 class="text-2xl font-semibold m-0"><i class="pi pi-heart mr-2"></i>{{ me?.hospital || 'Patient portal' }}</h1>
                    @if (screen === 'home') {
                        <p-button label="Sign out" icon="pi pi-sign-out" severity="secondary" [text]="true" (onClick)="signOut()"></p-button>
                    }
                </div>

                @if (message) {
                    <div class="p-3 mb-3 rounded border" [class.border-red-300]="messageIsError" [class.border-green-300]="!messageIsError" style="background: var(--p-surface-0);">{{ message }}</div>
                }

                <!-- ── Sign-in screens ─────────────────────────────────────── -->
                @if (screen !== 'home') {
                    <div class="card mx-auto" style="max-width: 26rem;">
                        @switch (screen) {
                            @case ('sign-in') {
                                <h2 class="text-xl mt-0">Sign in</h2>
                                <p class="text-sm text-surface-500">Use the e-mail address the hospital invited. Staff sign in on the staff page, not here.</p>
                                <form class="flex flex-col gap-3" (ngSubmit)="signIn()">
                                    <input pInputText name="email" type="email" autocomplete="username" placeholder="E-mail address" [(ngModel)]="email" required />
                                    <p-password name="password" [(ngModel)]="password" [feedback]="false" [toggleMask]="true" placeholder="Password" autocomplete="current-password" styleClass="w-full" inputStyleClass="w-full"></p-password>
                                    <p-button type="submit" label="Sign in" icon="pi pi-sign-in" [loading]="busy" styleClass="w-full"></p-button>
                                </form>
                                <p-button label="I forgot my password" [link]="true" (onClick)="go('forgot')"></p-button>
                            }
                            @case ('new-password') {
                                <h2 class="text-xl mt-0">Choose your password</h2>
                                <p class="text-sm text-surface-500">At least 12 characters, with upper- and lower-case letters, a digit and a symbol.</p>
                                <form class="flex flex-col gap-3" (ngSubmit)="setNewPassword()">
                                    <p-password name="np1" [(ngModel)]="newPassword" [toggleMask]="true" placeholder="New password" autocomplete="new-password" styleClass="w-full" inputStyleClass="w-full"></p-password>
                                    <p-password name="np2" [(ngModel)]="newPassword2" [feedback]="false" [toggleMask]="true" placeholder="New password again" autocomplete="new-password" styleClass="w-full" inputStyleClass="w-full"></p-password>
                                    <p-button type="submit" label="Save and sign in" [loading]="busy" styleClass="w-full"></p-button>
                                </form>
                            }
                            @case ('forgot') {
                                <h2 class="text-xl mt-0">Forgotten password</h2>
                                <p class="text-sm text-surface-500">We will e-mail a code if this address has a portal account.</p>
                                <form class="flex flex-col gap-3" (ngSubmit)="forgot()">
                                    <input pInputText name="email" type="email" autocomplete="username" placeholder="E-mail address" [(ngModel)]="email" required />
                                    <p-button type="submit" label="Send the code" [loading]="busy" styleClass="w-full"></p-button>
                                </form>
                                <p-button label="Back to sign in" [link]="true" (onClick)="go('sign-in')"></p-button>
                            }
                            @case ('reset') {
                                <h2 class="text-xl mt-0">Enter the code</h2>
                                <form class="flex flex-col gap-3" (ngSubmit)="reset()">
                                    <input pInputText name="code" autocomplete="one-time-code" placeholder="Code from the e-mail" [(ngModel)]="code" maxlength="10" />
                                    <p-password name="np1" [(ngModel)]="newPassword" [toggleMask]="true" placeholder="New password" autocomplete="new-password" styleClass="w-full" inputStyleClass="w-full"></p-password>
                                    <p-password name="np2" [(ngModel)]="newPassword2" [feedback]="false" [toggleMask]="true" placeholder="New password again" autocomplete="new-password" styleClass="w-full" inputStyleClass="w-full"></p-password>
                                    <p-button type="submit" label="Save the new password" [loading]="busy" styleClass="w-full"></p-button>
                                </form>
                                <p-button label="Back to sign in" [link]="true" (onClick)="go('sign-in')"></p-button>
                            }
                        }
                    </div>
                }

                <!-- ── Signed in ───────────────────────────────────────────── -->
                @if (screen === 'home') {
                    <div class="card">
                        <p class="mt-0">Hello{{ me?.name ? ', ' + me.name : '' }}.</p>
                        <p-tabs [value]="tab" (valueChange)="openTab($event)">
                            <p-tablist>
                                <p-tab value="appointments"><i class="pi pi-calendar mr-2"></i>Appointments</p-tab>
                                <p-tab value="results"><i class="pi pi-filter mr-2"></i>Results</p-tab>
                                <p-tab value="bills"><i class="pi pi-receipt mr-2"></i>Bills</p-tab>
                                <p-tab value="forms"><i class="pi pi-file-check mr-2"></i>Forms</p-tab>
                                <p-tab value="me"><i class="pi pi-user mr-2"></i>My details</p-tab>
                            </p-tablist>
                            <p-tabpanels>
                                <!-- Appointments -->
                                <p-tabpanel value="appointments">
                                    <h3 class="text-lg">My appointments</h3>
                                    @for (a of appointments; track $index) {
                                        <div class="p-2 mb-2 rounded border border-surface-200 flex flex-wrap gap-3 items-center">
                                            <strong>{{ a.date }} {{ a.startTime }}</strong><span>{{ a.doctorName }}</span><span class="text-surface-500">{{ a.department }}</span>
                                            <p-tag [value]="a.status" [severity]="a.status === 'scheduled' ? 'info' : 'secondary'"></p-tag>
                                        </div>
                                    } @empty { <p class="text-surface-500">No appointments.</p> }

                                    <h3 class="text-lg mt-4">Ask for an appointment</h3>
                                    <form class="flex flex-col gap-2" style="max-width: 32rem;" (ngSubmit)="requestAppointment()">
                                        <input pInputText name="dept" placeholder="Department or doctor you want to see" maxlength="100" [(ngModel)]="req.department" />
                                        <textarea pTextarea name="reason" rows="3" maxlength="500" placeholder="Why do you need the appointment?" [(ngModel)]="req.reason"></textarea>
                                        <div class="flex gap-2 items-center flex-wrap">
                                            <label class="text-sm">Earliest</label><input pInputText name="from" type="date" [min]="today" [(ngModel)]="req.preferredFrom" />
                                            <label class="text-sm">Latest</label><input pInputText name="to" type="date" [min]="req.preferredFrom || today" [(ngModel)]="req.preferredTo" />
                                        </div>
                                        <p-button type="submit" label="Send the request" icon="pi pi-send" [loading]="busy"></p-button>
                                    </form>
                                    @if (requests.length) {
                                        <h4 class="mt-3">My requests</h4>
                                        @for (r of requests; track r.waitlistId) {
                                            <div class="text-sm mb-1">{{ r.createdAt | date: 'mediumDate' }} — {{ r.department }} —
                                                <p-tag [value]="r.status" severity="secondary"></p-tag>
                                                @if (r.offeredDate) { <span> offered {{ r.offeredDate }} {{ r.offeredStartTime }}</span> }
                                            </div>
                                        }
                                    }
                                </p-tabpanel>

                                <!-- Results -->
                                <p-tabpanel value="results">
                                    <p class="text-sm text-surface-500 mt-0">Results appear here after the laboratory or the radiologist has checked them. Please discuss your results with your doctor.</p>
                                    <h3 class="text-lg">Laboratory</h3>
                                    @for (l of labResults; track l.orderId) {
                                        <div class="p-2 mb-2 rounded border border-surface-200">
                                            <strong>{{ l.testName }}</strong> — {{ l.resultValue ?? l.resultText }} {{ l.unit }}
                                            @if (l.referenceLow !== null && l.referenceLow !== undefined) { <span class="text-surface-500"> (normal {{ l.referenceLow }}–{{ l.referenceHigh }})</span> }
                                            @if (l.flag && l.flag !== 'normal') { <p-tag class="ml-2" [value]="l.flag" severity="warn"></p-tag> }
                                            <div class="text-xs text-surface-500">{{ l.verifiedAt | date: 'medium' }}</div>
                                        </div>
                                    } @empty { <p class="text-surface-500">No laboratory results.</p> }
                                    <h3 class="text-lg mt-4">Imaging</h3>
                                    @for (r of imaging; track r.orderId) {
                                        <div class="p-2 mb-2 rounded border border-surface-200">
                                            <strong>{{ r.procedureName }}</strong> <span class="text-surface-500">{{ r.signedAt | date: 'mediumDate' }}</span>
                                            <div style="white-space: pre-line;" class="mt-1"><em>Conclusion:</em> {{ r.impression }}</div>
                                            <div style="white-space: pre-line;" class="text-sm mt-1">{{ r.findings }}</div>
                                            @for (a of r.addenda; track $index) { <div class="text-sm mt-1"><em>Addendum ({{ a.at | date: 'mediumDate' }}):</em> {{ a.text }}</div> }
                                        </div>
                                    } @empty { <p class="text-surface-500">No imaging reports.</p> }
                                </p-tabpanel>

                                <!-- Bills -->
                                <p-tabpanel value="bills">
                                    @for (i of invoices; track i.invoiceId) {
                                        <div class="p-2 mb-2 rounded border border-surface-200">
                                            <div class="flex flex-wrap gap-3 items-center">
                                                <strong>{{ i.invoiceNumber }}</strong><span>{{ i.issuedAt | date: 'mediumDate' }}</span>
                                                <span>Total {{ i.total | number: '1.2-2' }} {{ i.currency }}</span><span>Still to pay {{ i.balance | number: '1.2-2' }} {{ i.currency }}</span>
                                                <p-tag [value]="i.status" [severity]="i.status === 'paid' ? 'success' : 'warn'"></p-tag>
                                            </div>
                                            @for (l of i.lines; track $index) { <div class="text-sm text-surface-600">{{ l.quantity }} × {{ l.description }} — {{ l.lineTotal | number: '1.2-2' }}</div> }
                                        </div>
                                    } @empty { <p class="text-surface-500">No bills.</p> }
                                    <p class="text-sm text-surface-500">Online payment is not available yet. Please pay at the hospital.</p>
                                </p-tabpanel>

                                <!-- Forms -->
                                <p-tabpanel value="forms">
                                    @for (f of forms; track f.formId) {
                                        <div class="p-3 mb-3 rounded border border-surface-200">
                                            <div class="flex flex-wrap gap-2 items-center mb-2">
                                                <strong>{{ f.templateName }}</strong><span class="text-surface-500">version {{ f.templateVersion }}</span>
                                                <p-tag [value]="f.status" [severity]="f.status === 'pending' ? 'warn' : f.status === 'signed' ? 'success' : 'secondary'"></p-tag>
                                            </div>
                                            <div style="white-space: pre-line; max-height: 18rem; overflow: auto;" class="text-sm p-2 rounded" [style.background]="'var(--p-surface-100)'">{{ f.body }}</div>
                                            @if (f.status === 'pending') {
                                                @if (signing === f.formId) {
                                                    <div class="flex flex-col gap-2 mt-3">
                                                        <div class="flex items-center gap-2"><p-checkbox inputId="rc" [(ngModel)]="sign.readConfirmed" [binary]="true"></p-checkbox><label for="rc">I have read and understood this form.</label></div>
                                                        <input pInputText placeholder="Type your full name" maxlength="150" [(ngModel)]="sign.signerName" />
                                                        <div class="text-sm text-surface-500">Sign below (optional — your typed name is your signature):</div>
                                                        <app-signature-pad (changed)="sign.signatureData = $event"></app-signature-pad>
                                                        <div class="flex gap-2">
                                                            <p-button label="Sign" icon="pi pi-check" [loading]="busy" (onClick)="signForm(f)"></p-button>
                                                            <p-button label="Cancel" severity="secondary" [text]="true" (onClick)="signing = null"></p-button>
                                                        </div>
                                                    </div>
                                                } @else {
                                                    <p-button class="mt-2" label="Read and sign" icon="pi pi-pencil" (onClick)="startSigning(f)"></p-button>
                                                }
                                            }
                                            @if (f.signedAt) { <div class="text-xs text-surface-500 mt-2">Signed by {{ f.signerName }} on {{ f.signedAt | date: 'medium' }}</div> }
                                            @if (f.revokedAt) { <div class="text-xs text-surface-500">Withdrawn on {{ f.revokedAt | date: 'medium' }}</div> }
                                        </div>
                                    } @empty { <p class="text-surface-500">No forms.</p> }
                                </p-tabpanel>

                                <!-- My details -->
                                <p-tabpanel value="me">
                                    @if (me) {
                                        <dl class="grid gap-x-4 gap-y-1" style="grid-template-columns: max-content 1fr;">
                                            <dt class="text-surface-500">Name</dt><dd class="m-0">{{ me.name }}</dd>
                                            <dt class="text-surface-500">Date of birth</dt><dd class="m-0">{{ me.dob }}</dd>
                                            <dt class="text-surface-500">Phone</dt><dd class="m-0">{{ me.phone }}</dd>
                                            <dt class="text-surface-500">E-mail</dt><dd class="m-0">{{ me.email }}</dd>
                                            <dt class="text-surface-500">Emergency contact</dt><dd class="m-0">{{ me.emergencyContactName }} {{ me.emergencyContactRelation ? '(' + me.emergencyContactRelation + ')' : '' }} {{ me.emergencyContactPhone }}</dd>
                                        </dl>
                                        <p class="text-sm text-surface-500">To change these details, please ask the hospital reception.</p>
                                    }
                                </p-tabpanel>
                            </p-tabpanels>
                        </p-tabs>
                    </div>
                }
            </div>
        </div>
    `
})
export class PortalComponent implements OnInit {
    private auth = inject(PortalAuthService);
    private api = inject(PortalApiService);
    private cd = inject(ChangeDetectorRef);

    screen: Screen = 'sign-in';
    busy = false;
    message = '';
    messageIsError = false;
    readonly today = new Date().toISOString().slice(0, 10);

    email = '';
    password = '';
    newPassword = '';
    newPassword2 = '';
    code = '';
    private session = '';

    tab = 'appointments';
    me: any = null;
    appointments: any[] = [];
    requests: any[] = [];
    labResults: any[] = [];
    imaging: any[] = [];
    invoices: any[] = [];
    forms: any[] = [];
    req: { department: string; reason: string; preferredFrom: string; preferredTo: string } = { department: '', reason: '', preferredFrom: '', preferredTo: '' };
    signing: string | null = null;
    sign: { readConfirmed: boolean; signerName: string; signatureData: string | null } = { readConfirmed: false, signerName: '', signatureData: null };

    ngOnInit(): void {
        if (this.auth.token) this.enter();
    }

    // ── Sign-in ──────────────────────────────────────────────────────────────
    go(s: Screen): void { this.screen = s; this.say(''); }

    async signIn(): Promise<void> {
        if (!this.email || !this.password) return this.say('Enter your e-mail address and password.', true);
        this.busy = true;
        const r = await this.auth.signIn(this.email, this.password);
        this.busy = false; this.password = '';
        if (r.kind === 'ok') return this.enter();
        if (r.kind === 'new-password') { this.session = r.session; this.go('new-password'); return; }
        this.say(r.message, true);
    }

    async setNewPassword(): Promise<void> {
        if (this.newPassword !== this.newPassword2) return this.say('The two passwords are not the same.', true);
        this.busy = true;
        const r = await this.auth.setNewPassword(this.email, this.session, this.newPassword);
        this.busy = false; this.newPassword = this.newPassword2 = '';
        if (r.kind === 'ok') return this.enter();
        this.say(r.kind === 'error' ? r.message : 'Please try again.', true);
    }

    async forgot(): Promise<void> {
        if (!this.email) return this.say('Enter your e-mail address.', true);
        this.busy = true;
        await this.auth.forgotPassword(this.email);
        this.busy = false;
        this.go('reset');
        this.say('If this address has a portal account, a code is on its way.');
    }

    async reset(): Promise<void> {
        if (this.newPassword !== this.newPassword2) return this.say('The two passwords are not the same.', true);
        this.busy = true;
        const err = await this.auth.confirmForgotPassword(this.email, this.code, this.newPassword);
        this.busy = false; this.newPassword = this.newPassword2 = this.code = '';
        if (err) return this.say(err, true);
        this.go('sign-in');
        this.say('Your password has been changed. Please sign in.');
    }

    signOut(): void {
        this.auth.signOut();
        this.me = null; this.appointments = this.requests = this.labResults = this.imaging = this.invoices = this.forms = [];
        this.go('sign-in');
    }

    // ── Signed in ────────────────────────────────────────────────────────────
    private async enter(): Promise<void> {
        this.screen = 'home'; this.say('');
        try { this.me = await this.api.get('me'); } catch (e) { return this.fail(e); }
        await this.openTab(this.tab);
    }

    async openTab(v: string | number | undefined): Promise<void> {
        this.tab = String(v || 'appointments');
        try {
            if (this.tab === 'appointments') {
                [this.appointments, this.requests] = await Promise.all([this.api.get<any[]>('appointments'), this.api.get<any[]>('appointment-requests')]);
            } else if (this.tab === 'results') {
                [this.labResults, this.imaging] = await Promise.all([this.api.get<any[]>('lab-results'), this.api.get<any[]>('imaging-reports')]);
            } else if (this.tab === 'bills') {
                this.invoices = await this.api.get<any[]>('invoices');
            } else if (this.tab === 'forms') {
                this.forms = await this.api.get<any[]>('forms');
            }
        } catch (e) { this.fail(e); }
        this.cd.detectChanges();
    }

    async requestAppointment(): Promise<void> {
        if (!this.req.department.trim() || !this.req.reason.trim()) return this.say('Please fill in the department and the reason.', true);
        this.busy = true;
        try {
            await this.api.post('appointment-requests', {
                department: this.req.department.trim(), reason: this.req.reason.trim(),
                preferredFrom: this.req.preferredFrom || null, preferredTo: this.req.preferredTo || null
            });
            this.req = { department: '', reason: '', preferredFrom: '', preferredTo: '' };
            this.say('Your request has been sent. The hospital will contact you.');
            await this.openTab('appointments');
        } catch (e) { this.fail(e); }
        this.busy = false; this.cd.detectChanges();
    }

    startSigning(f: any): void {
        this.signing = f.formId;
        this.sign = { readConfirmed: false, signerName: this.me?.name || '', signatureData: null };
    }

    async signForm(f: any): Promise<void> {
        if (!this.sign.readConfirmed) return this.say('Please tick "I have read and understood this form".', true);
        if (this.sign.signerName.trim().length < 3) return this.say('Please type your full name.', true);
        this.busy = true;
        try {
            await this.api.post(`forms/${encodeURIComponent(f.formId)}/sign`, {
                readConfirmed: true, signerName: this.sign.signerName.trim(), signatureData: this.sign.signatureData || undefined
            });
            this.signing = null;
            this.say('Thank you. The form is signed.');
            await this.openTab('forms');
        } catch (e) { this.fail(e); }
        this.busy = false; this.cd.detectChanges();
    }

    private fail(e: any): void {
        if (e instanceof PortalApiError && e.status === 401) { this.signOut(); this.say('Please sign in again.', true); return; }
        this.say(e?.message || 'Something went wrong. Please try again.', true);
    }

    private say(text: string, isError = false): void {
        this.message = text; this.messageIsError = isError;
        this.cd.detectChanges();
    }
}
