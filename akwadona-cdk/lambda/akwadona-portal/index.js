'use strict';
// ─────────────────────────────────────────────────────────────────────────────
// akwadona-portal — the patient portal. Behaviour: AKW-FS-03 §16a.
//
// One Lambda, two doors, two different keys:
//
//   /portal-admin/…   STAFF door.   Staff user pool. Front desk invites a patient,
//                     switches an account off or on. Built on the module kit.
//   /portal/…         PATIENT door. A SEPARATE patient user pool (ADR-019).
//                     A patient reads their OWN appointments, results, bills and
//                     forms, asks for an appointment, signs a form.
//
// Real-life picture: a hospital has a staff entrance (badge) and a visitors'
// entrance (visitor pass). A visitor pass never opens the staff door, and a
// staff badge is not what lets you into a patient's room as "the patient".
//
// Why a patient can only ever see their own data:
//   • who they are comes from the signed token only: `custom:tenantId` and
//     `custom:patientId`, written by the hospital at invitation and NOT
//     changeable by the patient (the app client has no write access to them);
//   • every read is filtered by those two values — there is no id in the URL
//     that could be changed to someone else's (except a form id, which is
//     checked against the same two values);
//   • the token must come from the patient pool (`iss` is checked here as
//     well as by API Gateway), and the account must not be switched off.
// ─────────────────────────────────────────────────────────────────────────────
const crypto = require('crypto');
const kit = require('./module-kit');
const throttle = require('./throttle');
const { GetCommand } = require('@aws-sdk/lib-dynamodb');

const PATIENT_POOL_ID = process.env.PATIENT_POOL_ID || '';
const DESK = ['Reception'];                                   // + Admin/Developers implicitly
const MAX_OPEN_REQUESTS = 3;

// ── Views of rows owned by other modules (keep each `phi` a subset of the owner's list) ──
const PATIENT = { label: 'Patient', entityType: 'PATIENT', prefix: 'PATIENT', idField: 'patientId',
    phi: ['name', 'dob', 'phone', 'email', 'emergencyContactName', 'emergencyContactPhone', 'emergencyContactRelation'] };
const APPOINTMENT = { label: 'Appointment', entityType: 'APPOINTMENT', prefix: 'APPOINTMENT', idField: 'appointmentId', phi: [] };           // complaint and notes are NOT decrypted
const WAITLIST = { label: 'Request', entityType: 'WAITLIST', prefix: 'WAITLIST', idField: 'waitlistId', phi: ['patientName', 'reason', 'notes', 'contactPhone'] };
const LAB = { label: 'Result', entityType: 'LAB_ORDER', prefix: 'LABORDER', idField: 'orderId', phi: ['testName', 'resultValue', 'resultText', 'flag'] };
const RAD = { label: 'Report', entityType: 'RAD_ORDER', prefix: 'RADORDER', idField: 'orderId', phi: ['procedureName', 'findings', 'impression', 'addenda'] };
const INVOICE = { label: 'Invoice', entityType: 'BILL', prefix: 'BILL', idField: 'invoiceId', phi: ['lines'] };
const FORM = { label: 'Form', entityType: 'SIGNED_FORM', prefix: 'SIGNEDFORM', idField: 'formId',
    phi: ['patientName', 'signerName', 'signatureData', 'notes', 'declineReason', 'revokeReason'] };
const TENANT_INDEX = 'EntityType-index';

// ── Cognito (patient pool) — loaded only when an invitation is sent ──────────
let _idp = null;
function idp() {
    const sdk = require('@aws-sdk/client-cognito-identity-provider');
    if (!_idp) _idp = new sdk.CognitoIdentityProviderClient({ region: process.env.AWS_REGION || 'us-east-1' });
    return { client: _idp, sdk };
}
const maskEmail = (e) => { const [u, d] = String(e).split('@'); return `${u.slice(0, 1)}${'*'.repeat(Math.max(2, Math.min(6, u.length - 1)))}@${d}`; };

// ═════════════════════════ STAFF DOOR: /portal-admin ═════════════════════════
// The account id IS the patient id, so "one account per patient" is guaranteed by the key itself.
const ACCOUNT = {
    label: 'Portal account', entityType: 'PORTAL_ACCOUNT', prefix: 'PORTALACC', idField: 'accountId', dataClass: 'PII',
    fields: ['patientId'],
    phi: ['patientName', 'cognitoUsername'],                   // the login name can be the e-mail address — keep it encrypted
    required: ['patientId'],
    enums: { status: ['invited', 'active', 'disabled'] },
    defaults: { status: 'invited' },
    immutable: ['patientId'],
    transitions: { status: { invited: ['active', 'disabled'], active: ['disabled'], disabled: ['active', 'invited'] } },
    filters: ['status', 'patientId'],
    sortField: 'createdAt', sortDir: 'desc',
    roles: { read: DESK, write: DESK },
    lockedWhen: () => true,                                    // nothing to edit: an account is invited, switched off, switched on
    beforeCreate: async (item, ctx) => {
        if (!PATIENT_POOL_ID) throw kit.httpError(503, 'The patient portal is not configured on this platform');
        const t = ctx.tools;
        const pid = kit.bareId(item.patientId);
        const { row: p } = await t.getEntity(ctx.tenantId, PATIENT, pid).catch(() => { throw kit.httpError(400, 'Patient not found'); });
        const email = String(p.email || '').trim().toLowerCase();
        if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw kit.httpError(400, 'This patient has no e-mail address on file. Add one on the patient record first.');
        const already = await t.getEntity(ctx.tenantId, ACCOUNT, pid).then(() => true).catch(() => false);
        if (already) throw kit.httpError(409, 'This patient already has a portal account');
        // Same key for every invitation of this patient → a second invitation is also refused by the database itself.
        item.PK = `${ACCOUNT.prefix}#${pid}`; item.accountId = pid; item.patientId = pid;
        item.patientName = p.name || null; item.emailMasked = maskEmail(email);
        const { client, sdk } = idp();
        try {
            const r = await client.send(new sdk.AdminCreateUserCommand({
                UserPoolId: PATIENT_POOL_ID, Username: email, DesiredDeliveryMediums: ['EMAIL'],
                UserAttributes: [
                    { Name: 'email', Value: email }, { Name: 'email_verified', Value: 'true' },
                    { Name: 'custom:tenantId', Value: ctx.tenantId }, { Name: 'custom:patientId', Value: pid }
                ]
            }));
            item.cognitoUsername = (r && r.User && r.User.Username) || email;
        } catch (e) {
            if (e && e.name === 'UsernameExistsException') throw kit.httpError(409, 'This e-mail address already has a portal account');
            console.error('portal invite failed', { name: e && e.name });
            throw kit.httpError(502, 'The invitation could not be sent. Try again later.');
        }
        item.invitedBy = ctx.actor.email; item.invitedAt = kit.nowIso();
    },
    beforeDelete: async () => { throw kit.httpError(409, 'A portal account is not deleted. Switch it off instead.'); },
    // If the row could not be written, take the login away again (no orphan login without a record).
    rollbackCreate: async (item) => {
        const { client, sdk } = idp();
        await client.send(new sdk.AdminDeleteUserCommand({ UserPoolId: PATIENT_POOL_ID, Username: item.cognitoUsername }));
    },
    actions: {
        disable: { roles: DESK, allowWhenLocked: true, handler: async (row, body, ctx) => {
            if (row.status === 'disabled') throw kit.httpError(409, 'This account is already switched off');
            const { client, sdk } = idp();
            await client.send(new sdk.AdminDisableUserCommand({ UserPoolId: PATIENT_POOL_ID, Username: row.cognitoUsername }));
            return { status: 'disabled', statusBefore: row.status, disabledAt: kit.nowIso(), disabledBy: ctx.actor.email, disableReason: body.reason ? String(body.reason).slice(0, 300) : null };
        } },
        enable: { roles: DESK, allowWhenLocked: true, handler: async (row, body, ctx) => {
            if (row.status !== 'disabled') throw kit.httpError(409, 'This account is not switched off');
            const { client, sdk } = idp();
            await client.send(new sdk.AdminEnableUserCommand({ UserPoolId: PATIENT_POOL_ID, Username: row.cognitoUsername }));
            return { status: row.statusBefore === 'active' ? 'active' : 'invited', enabledAt: kit.nowIso(), enabledBy: ctx.actor.email };
        } },
        // Send the invitation e-mail again (the first temporary password has expired).
        resend: { roles: DESK, allowWhenLocked: true, repeatable: true, handler: async (row, body, ctx) => {
            if (row.status !== 'invited') throw kit.httpError(409, 'The patient has already signed in');
            const { client, sdk } = idp();
            await client.send(new sdk.AdminCreateUserCommand({ UserPoolId: PATIENT_POOL_ID, Username: row.cognitoUsername, MessageAction: 'RESEND', DesiredDeliveryMediums: ['EMAIL'] }));
            return { invitedAt: kit.nowIso(), invitedBy: ctx.actor.email };
        } }
    }
};
const staffHandler = kit.createHandler({ module: 'portal-admin', entities: { accounts: ACCOUNT } });

// ═════════════════════════ PATIENT DOOR: /portal ═════════════════════════════
/** KEEP IDENTICAL to formHash() in akwadona-forms/index.js. */
function formHash(f) {
    return crypto.createHash('sha256').update([
        f.templateKey, f.templateVersion, f.body, kit.bareId(f.patientId), f.signerName, f.signerRelation, f.signatureMethod, f.signedAt, f.signatureData || f.paperReference || ''
    ].join('\u001f')).digest('hex');
}
const pickFields = (row, keys) => keys.reduce((o, k) => { if (row[k] !== undefined) o[k] = row[k]; return o; }, {});
/** Results a patient may read: released, and — if critical — already seen by a doctor (so the doctor speaks first). */
const released = (r, doneStatus) => r.status === doneStatus && (r.critical !== true || !!r.acknowledgedAt);

async function patientHandler(event) {
    const http = (event.requestContext && event.requestContext.http) || {};
    const method = http.method || '';
    if (method === 'OPTIONS') return kit.res(200, {});
    const claims = kit.claimsOf(event);
    // The token must be an ID token of the PATIENT pool. (API Gateway checks this too; we do not rely on one lock.)
    if (!PATIENT_POOL_ID || !String(claims.iss || '').endsWith(`/${PATIENT_POOL_ID}`) || claims.token_use !== 'id') return kit.err(403, 'Forbidden');
    const tenantId = claims['custom:tenantId'];
    const patientId = kit.bareId(claims['custom:patientId']);
    if (!tenantId || !patientId || tenantId === 'UNASSIGNED' || tenantId === 'OPERATOR') return kit.err(403, 'Forbidden');
    const limited = await throttle.precheck(event, { tenantId, role: 'patient' });
    if (limited) return limited;

    const t = { ddb: kit.ddb, listEntity: kit.listEntity, getEntity: kit.getEntity, putEntity: kit.putEntity, setPlain: kit.setPlain };
    // The account must exist and be switched on (a token issued before it was switched off is refused here).
    let account;
    try { account = (await t.getEntity(tenantId, ACCOUNT, patientId)).row; } catch (_) { return kit.err(403, 'Forbidden'); }
    if (account.status === 'disabled') return kit.err(403, 'This portal account is switched off. Please contact the hospital.');
    let me;
    try { me = (await t.getEntity(tenantId, PATIENT, patientId)).row; } catch (_) { return kit.err(403, 'Forbidden'); }
    const actor = { email: `patient:${patientId}`, name: 'Patient (portal)', ip: http.sourceIp || 'unknown' };
    if (account.status === 'invited') await t.setPlain(tenantId, `${ACCOUNT.prefix}#${patientId}`, { status: 'active', firstSeenAt: kit.nowIso() }, 'status', 'invited');

    const rawPath = String(event.rawPath || '');
    const seg = rawPath.slice(rawPath.indexOf('/portal') + '/portal'.length).split('/').filter(Boolean);
    const route = `${method} ${seg.join('/')}`;
    const mine = async (def) => (await t.listEntity(tenantId, def)).filter(r => kit.sameId(r.patientId, patientId));
    const audit = (action, what, count) => kit.writeAudit(action, what, patientId, actor, null, { count }, tenantId);

    if (route === 'GET me') {
        return kit.res(200, Object.assign(pickFields(me, ['name', 'dob', 'gender', 'phone', 'email', 'emergencyContactName', 'emergencyContactPhone', 'emergencyContactRelation']), { hospital: await hospitalName(tenantId) }));
    }
    if (route === 'GET appointments') {
        const rows = (await mine(APPOINTMENT)).map(a => pickFields(a, ['date', 'startTime', 'endTime', 'doctorName', 'department', 'type', 'status']));
        rows.sort((a, b) => (String(b.date) + String(b.startTime)).localeCompare(String(a.date) + String(a.startTime)));
        return kit.res(200, rows);
    }
    if (route === 'GET appointment-requests') {
        return kit.res(200, (await mine(WAITLIST)).filter(w => w.source === 'portal').map(w => pickFields(w, ['waitlistId', 'department', 'preferredFrom', 'preferredTo', 'reason', 'status', 'offeredDate', 'offeredStartTime', 'createdAt'])));
    }
    if (route === 'POST appointment-requests') {
        const b = parse(event);
        const dateOk = (d) => kit.isBlank(d) || /^\d{4}-\d{2}-\d{2}$/.test(String(d));
        if (kit.isBlank(b.department) || String(b.department).length > 100) return kit.err(400, 'department is required');
        if (kit.isBlank(b.reason) || String(b.reason).length > 500) return kit.err(400, 'reason is required (at most 500 characters)');
        if (!dateOk(b.preferredFrom) || !dateOk(b.preferredTo)) return kit.err(400, 'Dates must be YYYY-MM-DD');
        if (b.preferredFrom && b.preferredFrom < kit.nowIso().slice(0, 10)) return kit.err(400, 'preferredFrom is in the past');
        if (b.preferredFrom && b.preferredTo && b.preferredTo < b.preferredFrom) return kit.err(400, 'preferredTo cannot be before preferredFrom');
        const open = (await mine(WAITLIST)).filter(w => w.source === 'portal' && ['waiting', 'offered'].includes(w.status));
        if (open.length >= MAX_OPEN_REQUESTS) return kit.err(429, `You already have ${MAX_OPEN_REQUESTS} open requests. Please wait for the hospital to answer.`);
        const id = crypto.randomUUID(); const ts = kit.nowIso();
        await t.putEntity(tenantId, WAITLIST, {
            PK: `${WAITLIST.prefix}#${id}`, SK: 'PROFILE', EntityType: WAITLIST.entityType, tenantId, waitlistId: id, dataClass: 'PHI',
            patientId: `PATIENT#${patientId}`, patientName: me.name || null, department: String(b.department).trim(), reason: String(b.reason).trim(),
            preferredFrom: b.preferredFrom || null, preferredTo: b.preferredTo || null, contactPhone: me.phone || null,
            priority: 'routine', status: 'waiting', source: 'portal', createdAt: ts, updatedAt: ts, createdBy: actor.email, lastModifiedBy: actor.email
        }, null, true);
        await audit('PORTAL_REQUEST_APPOINTMENT', 'WAITLIST', 1);
        return kit.res(201, { waitlistId: id, status: 'waiting' });
    }
    if (route === 'GET lab-results') {
        const rows = (await mine(LAB)).filter(r => released(r, 'verified'))
            .map(r => pickFields(r, ['orderId', 'testName', 'resultValue', 'resultText', 'unit', 'referenceLow', 'referenceHigh', 'referenceText', 'flag', 'orderedAt', 'verifiedAt']));
        rows.sort((a, b) => String(b.verifiedAt).localeCompare(String(a.verifiedAt)));
        await audit('PORTAL_VIEW_LAB_RESULTS', 'LAB_ORDER', rows.length);
        return kit.res(200, rows);
    }
    if (route === 'GET imaging-reports') {
        const rows = (await mine(RAD)).filter(r => released(r, 'final'))
            .map(r => Object.assign(pickFields(r, ['orderId', 'accessionNumber', 'procedureName', 'modality', 'findings', 'impression', 'signedAt']), { addenda: (r.addenda || []).map(a => ({ text: a.text, at: a.at })) }));
        rows.sort((a, b) => String(b.signedAt).localeCompare(String(a.signedAt)));
        await audit('PORTAL_VIEW_IMAGING_REPORTS', 'RAD_ORDER', rows.length);
        return kit.res(200, rows);
    }
    if (route === 'GET invoices') {
        const rows = (await mine(INVOICE)).filter(i => ['issued', 'partially-paid', 'paid'].includes(i.status)).map(i => Object.assign(
            pickFields(i, ['invoiceId', 'invoiceNumber', 'issuedAt', 'dueDate', 'currency', 'total', 'paidAmount', 'refundedAmount', 'balance', 'status']),
            { lines: (i.lines || []).map(l => ({ description: l.description, quantity: l.quantity, lineTotal: l.lineTotal })) }));
        rows.sort((a, b) => String(b.issuedAt).localeCompare(String(a.issuedAt)));
        return kit.res(200, rows);
    }
    if (route === 'GET forms') {
        const rows = (await mine(FORM)).filter(f => f.status !== 'declined')
            .map(f => pickFields(f, ['formId', 'templateName', 'templateVersion', 'category', 'language', 'body', 'status', 'signerName', 'signerRelation', 'signedAt', 'revokedAt', 'createdAt']));
        rows.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
        return kit.res(200, rows);
    }
    if (method === 'POST' && seg.length === 3 && seg[0] === 'forms' && seg[2] === 'sign') {
        let found;
        try { found = await t.getEntity(tenantId, FORM, seg[1]); } catch (_) { return kit.err(404, 'Form not found'); }
        const row = found.row;
        if (!kit.sameId(row.patientId, patientId)) return kit.err(404, 'Form not found');           // someone else's form looks exactly like a missing one
        const b = parse(event);
        if (row.status !== 'pending') return kit.err(409, `This form is already ${row.status}`);
        if (b.readConfirmed !== true) return kit.err(400, 'Please confirm that you have read and understood the form');
        if (kit.isBlank(b.signerName) || String(b.signerName).trim().length < 3) return kit.err(400, 'Please type your full name');
        const patch = { status: 'signed', signerName: String(b.signerName).trim().slice(0, 150), signerRelation: 'self', signatureMethod: 'typed', signatureData: null, paperReference: null,
                        signedAt: kit.nowIso(), signedVia: 'portal', witnessEmail: null, witnessName: null, witnessIp: actor.ip };
        if (!kit.isBlank(b.signatureData)) {
            const data = String(b.signatureData);
            if (!/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(data) || data.length > 150000) return kit.err(400, 'The signature image is not valid');
            patch.signatureMethod = 'drawn'; patch.signatureData = data;
        }
        const merged = Object.assign({}, row, patch, { updatedAt: kit.nowIso(), lastModifiedBy: actor.email });
        merged.documentHash = formHash(merged);
        await t.putEntity(tenantId, FORM, merged, found.dek, false, row);       // guarded: two taps sign once
        await kit.writeAudit('PORTAL_SIGN_FORM', 'SIGNED_FORM', row.formId, actor, { status: 'pending' }, { status: 'signed', documentHash: merged.documentHash }, tenantId);
        return kit.res(200, pickFields(merged, ['formId', 'templateName', 'templateVersion', 'status', 'signerName', 'signedAt']));
    }
    return kit.err(404, 'Not found');
}

function parse(event) {
    if (!event.body) return {};
    try { const b = JSON.parse(event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString('utf8') : event.body); if (b && typeof b === 'object' && !Array.isArray(b)) return b; } catch (_) { /* fall through */ }
    throw kit.httpError(400, 'Invalid JSON body');
}
async function hospitalName(tenantId) {
    try {
        const { QueryCommand } = require('@aws-sdk/lib-dynamodb');
        const r = await kit.ddb.send(new QueryCommand({ TableName: kit.TABLE_NAME, IndexName: TENANT_INDEX, KeyConditionExpression: 'EntityType = :t', ExpressionAttributeValues: { ':t': 'TENANT' } }));
        const row = (r.Items || []).find(x => x.tenantId === tenantId);
        return (row && (row.displayName || row.name)) || null;
    } catch (_) { return null; }
}

// ── One entry point, two doors ───────────────────────────────────────────────
exports.handler = async (event) => {
    if (event && event._warmup) return { ok: true, warmed: true };
    const path = String((event && event.rawPath) || '');
    if (/\/portal-admin(\/|$)/.test(path)) {
        // Staff door: a patient token must never get through, whatever route table is in front.
        if (PATIENT_POOL_ID && String(kit.claimsOf(event).iss || '').endsWith(`/${PATIENT_POOL_ID}`)) return kit.err(403, 'Forbidden');
        return staffHandler(event);
    }
    try { return await patientHandler(event); }
    catch (e) {
        if (e && e.statusCode && e.statusCode < 500) return kit.err(e.statusCode, e.message);
        console.error('portal handler error', { name: e && e.name, message: e && e.message });
        return kit.err(500, 'Internal Server Error');
    }
};
exports._entities = { accounts: ACCOUNT };       // for unit tests
exports._formHash = formHash;
