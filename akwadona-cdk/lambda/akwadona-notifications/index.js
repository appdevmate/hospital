'use strict';
// ─────────────────────────────────────────────────────────────────────────────
// akwadona-notifications — Notifications and Communication module.
// Route: /notifications/{proxy+}   +   EventBridge schedule (every 15 minutes).
//
// What it does (AKW-FS-03 §14a):
//   inbox        in-app notifications addressed to one user, one role, one
//                doctor, or everyone in the hospital; per-user read state
//   send         an administrator posts an announcement
//   settings     per-hospital reminder settings (on/off, hours before)
//   reminders    log of appointment reminders (sent / failed / skipped)
//   scheduled    the reminder job: e-mails the patient before an appointment
//                and drops an in-app note for the doctor
//
// Channels:
//   in-app  — implemented (rows in the Hospital table)
//   e-mail  — implemented through Amazon SES (identity akwadona.com)
//   SMS     — CONNECTOR STUB (sendSms below). Returns "skipped" until an SMS
//             provider is wired in; nothing else changes when it is.
//
// PHI rule: a reminder e-mail carries the hospital name, date and time ONLY —
// never the doctor's specialty, the complaint, or any clinical detail (an
// e-mail inbox is outside our control).
// ─────────────────────────────────────────────────────────────────────────────
const kit = require('./module-kit');
const { QueryCommand, GetCommand, UpdateCommand, PutCommand } = require('@aws-sdk/lib-dynamodb');

const FROM_ADDRESS     = process.env.REMINDER_FROM || 'Akwadona <noreply@akwadona.com>';
const UTC_OFFSET_MIN   = parseInt(process.env.TENANT_UTC_OFFSET_MINUTES || '180', 10);   // Qatar = UTC+3
const DEFAULT_SETTINGS = Object.freeze({ remindersEnabled: true, hoursBefore: 24, emailEnabled: true, smsEnabled: false });
const NOTIFICATION_TTL_DAYS = 90;
const MAX_READERS = 500;

const ALL_STAFF = ['Doctors', 'Nurses', 'Reception', 'Pharmacists', 'LabTechs', 'Radiologists', 'Billing', 'HR', 'Stores'];
const ROLE_GROUPS = ['Admin', 'Developers'].concat(ALL_STAFF);

// ── Entities ─────────────────────────────────────────────────────────────────
const NOTIFICATION = {
    label: 'Notification', entityType: 'NOTIFICATION', prefix: 'NOTIF', idField: 'notificationId', dataClass: 'PHI',
    fields: ['audience', 'roleGroup', 'doctorId', 'recipientHash', 'title', 'message', 'severity', 'category', 'link'],
    phi: ['title', 'message'],
    required: ['audience', 'title', 'message'],
    enums: { audience: ['all', 'role', 'user', 'doctor'], severity: ['info', 'warn', 'danger'],
             category: ['announcement', 'appointment', 'reminder', 'referral', 'lab', 'pharmacy', 'system'] },
    rules: { title: { maxLength: 200 }, message: { maxLength: 2000 }, link: { maxLength: 300 } },
    sortField: 'createdAt', sortDir: 'desc'
};
const REMINDER_LOG = {
    label: 'Reminder', entityType: 'REMINDER_LOG', prefix: 'REMINDER', idField: 'reminderId', dataClass: 'SYSTEM',
    fields: ['appointmentId', 'patientId', 'channel', 'status', 'detail', 'appointmentDate', 'appointmentTime'],
    phi: [],
    filters: ['status', 'channel', 'appointmentId', 'patientId'],
    dateField: 'appointmentDate', sortField: 'createdAt', sortDir: 'desc',
    roles: { read: [] }                    // read gate applied in the entity map below (admin only)
};

// ── Channel connectors ───────────────────────────────────────────────────────
let _ses = null;
async function sendEmail(to, subject, text) {
    // Lazy-load so unit tests and cold starts that never e-mail don't pay for the client.
    const { SESv2Client, SendEmailCommand } = require('@aws-sdk/client-sesv2');
    if (!_ses) _ses = new SESv2Client({ region: process.env.SES_REGION || process.env.AWS_REGION || 'us-east-1' });
    await _ses.send(new SendEmailCommand({
        FromEmailAddress: FROM_ADDRESS,
        Destination: { ToAddresses: [to] },
        Content: { Simple: { Subject: { Data: subject, Charset: 'UTF-8' }, Body: { Text: { Data: text, Charset: 'UTF-8' } } } }
    }));
    return { status: 'sent' };
}
/** SMS CONNECTOR STUB — replace the body with the provider call (SNS, Twilio, a local gateway). */
async function sendSms(/* phone, text */) {
    return { status: 'skipped', detail: 'no SMS connector configured' };
}

// ── Helpers ──────────────────────────────────────────────────────────────────
async function myHash(ctx) {
    try { return await ctx.tools.computeHmac(ctx.actor.email, ctx.tenantId); } catch (_) { return null; }
}
function addressedTo(row, actor, hash) {
    switch (row.audience) {
        case 'all':    return true;
        case 'role':   return actor.groups.includes(row.roleGroup);
        case 'doctor': return !!actor.doctorId && kit.sameId(row.doctorId, actor.doctorId);
        case 'user':   return !!hash && row.recipientHash === hash;
        default:       return false;
    }
}
function inboxView(row, hash) {
    const v = kit.publicView(row);
    v.read = !!hash && Array.isArray(row.readBy) && row.readBy.includes(hash);
    delete v.readBy; delete v.recipientHash;
    return v;
}
async function createNotification(tools, tenantId, actor, data) {
    const id = tools.randomUUID(); const now = tools.nowIso();
    const item = Object.assign({ severity: 'info', category: 'system' }, data, {
        PK: `${NOTIFICATION.prefix}#${id}`, SK: 'PROFILE', EntityType: NOTIFICATION.entityType, tenantId,
        notificationId: id, dataClass: 'PHI', readBy: [],
        createdAt: now, updatedAt: now, createdBy: actor.email, lastModifiedBy: actor.email,
        expiresAt: Math.floor(Date.now() / 1000) + NOTIFICATION_TTL_DAYS * 86400
    });
    await tools.putEntity(tenantId, NOTIFICATION, item, null, true);
    return item;
}
async function getSettings(tools, tenantId) {
    const r = await tools.ddb.send(new GetCommand({ TableName: tools.TABLE_NAME, Key: { PK: `NOTIFSETTINGS#${tenantId}`, SK: 'PROFILE' } }));
    const row = r.Item && r.Item.tenantId === tenantId ? r.Item : {};
    return {
        remindersEnabled: row.remindersEnabled !== undefined ? !!row.remindersEnabled : DEFAULT_SETTINGS.remindersEnabled,
        hoursBefore:      Number.isFinite(row.hoursBefore) ? row.hoursBefore : DEFAULT_SETTINGS.hoursBefore,
        emailEnabled:     row.emailEnabled !== undefined ? !!row.emailEnabled : DEFAULT_SETTINGS.emailEnabled,
        smsEnabled:       row.smsEnabled !== undefined ? !!row.smsEnabled : DEFAULT_SETTINGS.smsEnabled
    };
}

// ── Custom routes ────────────────────────────────────────────────────────────
// GET /notifications/inbox?unread=true
async function inbox(ctx) {
    const hash = await myHash(ctx);
    let rows = await ctx.tools.listEntity(ctx.tenantId, NOTIFICATION);
    rows = rows.filter(r => addressedTo(r, ctx.actor, hash));
    rows.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    let out = rows.map(r => inboxView(r, hash));
    if (ctx.query.unread === 'true') out = out.filter(n => !n.read);
    return kit.res(200, out.slice(0, 200));
}
// GET /notifications/unread-count
async function unreadCount(ctx) {
    const hash = await myHash(ctx);
    const rows = await ctx.tools.listEntity(ctx.tenantId, NOTIFICATION);
    const n = rows.filter(r => addressedTo(r, ctx.actor, hash) && !(Array.isArray(r.readBy) && r.readBy.includes(hash))).length;
    return kit.res(200, { unread: n });
}
async function markRead(ctx, ids) {
    const hash = await myHash(ctx);
    if (!hash) return kit.err(500, 'Could not resolve the current user');
    let updated = 0;
    for (const id of ids) {
        let found;
        try { found = await ctx.tools.getEntity(ctx.tenantId, NOTIFICATION, id); } catch (_) { continue; }
        const row = found.row;
        if (!addressedTo(row, ctx.actor, hash)) continue;                 // not yours → silently ignored (no oracle)
        const readBy = Array.isArray(row.readBy) ? row.readBy : [];
        if (readBy.includes(hash) || readBy.length >= MAX_READERS) continue;
        // Atomic append; the tenant condition guards against a cross-tenant id.
        await ctx.tools.ddb.send(new UpdateCommand({
            TableName: ctx.tools.TABLE_NAME, Key: { PK: `${NOTIFICATION.prefix}#${id}`, SK: 'PROFILE' },
            UpdateExpression: 'SET #rb = list_append(if_not_exists(#rb, :empty), :h), #u = :now',
            ConditionExpression: '#tid = :tid',
            ExpressionAttributeNames: { '#rb': 'readBy', '#u': 'updatedAt', '#tid': 'tenantId' },
            ExpressionAttributeValues: { ':empty': [], ':h': [hash], ':now': kit.nowIso(), ':tid': ctx.tenantId }
        }));
        updated++;
    }
    return kit.res(200, { updated });
}
// POST /notifications/inbox/:id/read
const readOne = (ctx) => markRead(ctx, [ctx.params.id]);
// POST /notifications/read-all
async function readAll(ctx) {
    const hash = await myHash(ctx);
    const rows = await ctx.tools.listEntity(ctx.tenantId, NOTIFICATION);
    const ids = rows.filter(r => addressedTo(r, ctx.actor, hash) && !(Array.isArray(r.readBy) && r.readBy.includes(hash)))
        .slice(0, 100).map(r => r.notificationId);
    return markRead(ctx, ids);
}
// POST /notifications/send   (Admin / Developers)
async function send(ctx) {
    const b = ctx.tools.parseBody(ctx.event);
    const data = { audience: b.audience, title: b.title, message: b.message, severity: b.severity || 'info', category: 'announcement', link: b.link || null };
    if (!['all', 'role', 'user'].includes(data.audience)) return kit.err(400, 'audience must be one of: all, role, user');
    if (kit.isBlank(data.title) || kit.isBlank(data.message)) return kit.err(400, 'title and message are required');
    if (String(data.title).length > 200 || String(data.message).length > 2000) return kit.err(400, 'title or message is too long');
    if (!['info', 'warn', 'danger'].includes(data.severity)) return kit.err(400, 'severity must be one of: info, warn, danger');
    // Only an in-app path is allowed as a link (no external URL, no script) — stops phishing through announcements.
    if (data.link !== null && !/^\/[A-Za-z0-9/_-]{0,200}$/.test(String(data.link))) return kit.err(400, 'link must be an in-app path such as /appointments');
    if (data.audience === 'role') {
        if (!ROLE_GROUPS.includes(b.roleGroup)) return kit.err(400, `roleGroup must be one of: ${ROLE_GROUPS.join(', ')}`);
        data.roleGroup = b.roleGroup;
    }
    if (data.audience === 'user') {
        if (kit.isBlank(b.recipientEmail)) return kit.err(400, 'recipientEmail is required for audience "user"');
        data.recipientHash = await ctx.tools.computeHmac(String(b.recipientEmail), ctx.tenantId);   // the e-mail itself is never stored
    }
    const item = await createNotification(ctx.tools, ctx.tenantId, ctx.actor, data);
    await ctx.tools.writeAudit('SEND_NOTIFICATION', 'NOTIFICATION', item.notificationId, ctx.actor, null, { audience: data.audience, roleGroup: data.roleGroup || null, title: data.title }, ctx.tenantId);
    return kit.res(201, inboxView(item, null));
}
// GET /notifications/settings
async function settingsGet(ctx) { return kit.res(200, await getSettings(ctx.tools, ctx.tenantId)); }
// PATCH /notifications/settings   (Admin / Developers)
async function settingsPatch(ctx) {
    const b = ctx.tools.parseBody(ctx.event);
    const cur = await getSettings(ctx.tools, ctx.tenantId);
    const next = Object.assign({}, cur);
    for (const k of ['remindersEnabled', 'emailEnabled', 'smsEnabled']) if (k in b) next[k] = !!b[k];
    if ('hoursBefore' in b) {
        const n = Number(b.hoursBefore);
        if (!Number.isFinite(n) || n < 1 || n > 168) return kit.err(400, 'hoursBefore must be between 1 and 168');
        next.hoursBefore = Math.round(n);
    }
    const now = kit.nowIso();
    await ctx.tools.ddb.send(new PutCommand({
        TableName: ctx.tools.TABLE_NAME,
        Item: Object.assign({ PK: `NOTIFSETTINGS#${ctx.tenantId}`, SK: 'PROFILE', EntityType: 'NOTIFICATION_SETTINGS', tenantId: ctx.tenantId,
            dataClass: 'SYSTEM', createdAt: now, updatedAt: now, lastModifiedBy: ctx.actor.email }, next)
    }));
    await ctx.tools.writeAudit('UPDATE_NOTIFICATION_SETTINGS', 'NOTIFICATION_SETTINGS', ctx.tenantId, ctx.actor, cur, next, ctx.tenantId);
    return kit.res(200, next);
}

// ── Scheduled reminder job ───────────────────────────────────────────────────
/** Appointment date/time are hospital-local strings. Convert to a UTC epoch. */
function appointmentStartUtc(appt) {
    if (!appt.date || !appt.startTime) return NaN;
    const local = Date.parse(`${appt.date}T${String(appt.startTime).slice(0, 5)}:00Z`);
    return Number.isNaN(local) ? NaN : local - UTC_OFFSET_MIN * 60000;
}
function localDate(offsetDays) {
    return new Date(Date.now() + UTC_OFFSET_MIN * 60000 + (offsetDays || 0) * 86400000).toISOString().slice(0, 10);
}

async function remindTenant(tools, tenant, stats) {
    const tenantId = tenant.tenantId;
    const settings = await getSettings(tools, tenantId);
    if (!settings.remindersEnabled) return;
    const windowMs = settings.hoursBefore * 3600000;
    const lastDay = localDate(Math.ceil(settings.hoursBefore / 24));
    const systemActor = { email: 'system@akwadona', name: 'Reminder job', ip: 'scheduler' };

    let lastKey;
    do {
        const r = await tools.ddb.send(new QueryCommand({
            TableName: tools.TABLE_NAME, IndexName: 'tenant-entityType-index',
            KeyConditionExpression: 'tenantId = :tid AND EntityType = :et',
            FilterExpression: '#d BETWEEN :d1 AND :d2 AND #s = :sched AND attribute_not_exists(reminderSentAt)',
            ExpressionAttributeNames: { '#d': 'date', '#s': 'status' },
            ExpressionAttributeValues: { ':tid': tenantId, ':et': 'APPOINTMENT', ':d1': localDate(0), ':d2': lastDay, ':sched': 'scheduled' },
            ExclusiveStartKey: lastKey
        }));
        for (const appt of (r.Items || [])) {
            const startsIn = appointmentStartUtc(appt) - Date.now();
            if (!(startsIn > 0 && startsIn <= windowMs)) continue;
            stats.due++;

            // Claim first (conditional write) so two overlapping runs can never both send.
            try {
                await tools.ddb.send(new UpdateCommand({
                    TableName: tools.TABLE_NAME, Key: { PK: appt.PK, SK: appt.SK },
                    UpdateExpression: 'SET reminderSentAt = :now',
                    ConditionExpression: 'attribute_not_exists(reminderSentAt) AND tenantId = :tid',
                    ExpressionAttributeValues: { ':now': tools.nowIso(), ':tid': tenantId }
                }));
            } catch (_) { continue; }

            const apptId = String(appt.PK || '').replace(/^APPOINTMENT#/, '');
            const log = async (channel, status, detail) => {
                const id = tools.randomUUID(); const now = tools.nowIso();
                await tools.putEntity(tenantId, REMINDER_LOG, {
                    PK: `${REMINDER_LOG.prefix}#${id}`, SK: 'PROFILE', EntityType: REMINDER_LOG.entityType, tenantId, reminderId: id,
                    appointmentId: apptId, patientId: appt.patientId || null, channel, status, detail: detail || null,
                    appointmentDate: appt.date, appointmentTime: appt.startTime, dataClass: 'SYSTEM',
                    createdAt: now, updatedAt: now, expiresAt: Math.floor(Date.now() / 1000) + 365 * 86400
                }, null, true).catch(() => {});
            };

            // Patient contact details live (encrypted) on the patient row.
            let email = null, phone = null;
            try {
                const pk = String(appt.patientId || '').startsWith('PATIENT#') ? appt.patientId : `PATIENT#${appt.patientId}`;
                const p = await tools.ddb.send(new GetCommand({ TableName: tools.TABLE_NAME, Key: { PK: pk, SK: 'PROFILE' } }));
                if (p.Item && p.Item.tenantId === tenantId) {
                    await tools.decryptRow(p.Item, ['email', 'phone'], tenantId);
                    email = p.Item.email || null; phone = p.Item.phone || null;
                }
            } catch (e) { console.error('reminder: patient lookup failed', { message: e && e.message }); }

            const hospital = tenant.displayName || tenant.name || 'your hospital';
            const text = `This is a reminder of your appointment at ${hospital} on ${appt.date} at ${String(appt.startTime).slice(0, 5)}.\n\n`
                + 'If you cannot attend, please contact the hospital to reschedule.\n\nThis is an automated message; please do not reply.';

            if (settings.emailEnabled) {
                if (email && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
                    try { await sendEmail(email, `Appointment reminder — ${hospital}`, text); stats.emailed++; await log('email', 'sent'); }
                    catch (e) { stats.failed++; await log('email', 'failed', String(e && e.name || 'error').slice(0, 100)); }
                } else { await log('email', 'skipped', 'patient has no e-mail address'); }
            }
            if (settings.smsEnabled) {
                const s = await sendSms(phone, text).catch(() => ({ status: 'failed' }));
                await log('sms', s.status, s.detail);
            }
            // In-app note for the doctor.
            if (appt.doctorId) {
                await createNotification(tools, tenantId, systemActor, {
                    audience: 'doctor', doctorId: appt.doctorId, category: 'reminder', severity: 'info',
                    title: 'Upcoming appointment', message: `${appt.patientName || 'A patient'} — ${appt.date} at ${String(appt.startTime).slice(0, 5)}`,
                    link: '/appointments'
                }).catch(() => {});
            }
        }
        lastKey = r.LastEvaluatedKey;
    } while (lastKey);
}

async function scheduled(event, tools) {
    const stats = { tenants: 0, due: 0, emailed: 0, failed: 0 };
    const t = await tools.ddb.send(new QueryCommand({
        TableName: tools.TABLE_NAME, IndexName: 'EntityType-index',
        KeyConditionExpression: 'EntityType = :t', ExpressionAttributeValues: { ':t': 'TENANT' }
    }));
    for (const tenant of (t.Items || [])) {
        if (!tenant.tenantId || tenant.status === 'suspended') continue;
        stats.tenants++;
        try { await remindTenant(tools, tenant, stats); }
        catch (e) { console.error('reminder job: tenant failed', { tenantId: tenant.tenantId, message: e && e.message }); }
    }
    console.log('reminder job done', stats);
    return Object.assign({ ok: true }, stats);
}

const ADMIN_ONLY = ['__nobody__'];          // only Admin/Developers pass (implicit admin override in the kit)

exports.handler = kit.createHandler({
    module: 'notifications',
    entities: { reminders: Object.assign({}, REMINDER_LOG, { readOnly: true, roles: { read: ADMIN_ONLY } }) },
    custom: [
        { method: 'GET',   path: 'inbox',           handler: inbox },
        { method: 'GET',   path: 'unread-count',    handler: unreadCount },
        { method: 'POST',  path: 'inbox/:id/read',  handler: readOne },
        { method: 'POST',  path: 'read-all',        handler: readAll },
        { method: 'POST',  path: 'send',            roles: ADMIN_ONLY, handler: send },
        { method: 'GET',   path: 'settings',        roles: ADMIN_ONLY, handler: settingsGet },
        { method: 'PATCH', path: 'settings',        roles: ADMIN_ONLY, handler: settingsPatch }
    ],
    scheduled
});
exports._internals = { appointmentStartUtc, addressedTo, NOTIFICATION, REMINDER_LOG };
