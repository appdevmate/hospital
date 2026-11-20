/**
 * Akwadona — Module Kit (MASTER COPY, 2026-11-20).
 *
 * Synced into each module Lambda folder by `scripts/sync-shared-helpers.js`
 * so the Lambda can `require('./module-kit')`. Do NOT edit per-Lambda copies.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * What this is
 * ─────────────────────────────────────────────────────────────────────────────
 * Every hospital module (outpatient, inpatient, nursing, laboratory, …) needs
 * the same plumbing: read the tenant from the JWT, rate-limit, check the
 * caller's role, validate the body, encrypt PHI, write the row, write an
 * audit row, and never show one hospital another hospital's data.
 *
 * Instead of re-writing that in every Lambda (and getting it subtly wrong in
 * one of them), a module DECLARES its entities and business rules, and this
 * kit runs them. Real-life picture: a hospital has one admissions desk with
 * one checklist; each department only supplies its own form.
 *
 * A module Lambda looks like:
 *
 *   const kit = require('./module-kit');
 *   exports.handler = kit.createHandler({
 *       module: 'outpatient',                 // URL prefix: /outpatient/...
 *       entities: { 'referrals': { ...definition... } },
 *       custom:   [ { method: 'GET', path: 'summary', roles: [...], handler } ],
 *       scheduled: async (event, tools) => { ... }   // optional EventBridge job
 *   });
 *
 * Routes the kit serves for every entity (API Gateway route: /<module>/{proxy+}):
 *   GET    /<module>/<entity>                 list (tenant-scoped, filterable)
 *   POST   /<module>/<entity>                 create
 *   GET    /<module>/<entity>/<id>            read one
 *   PATCH  /<module>/<entity>/<id>            update
 *   DELETE /<module>/<entity>/<id>            soft delete
 *   POST   /<module>/<entity>/<id>/<action>   named business action
 *
 * Security rules enforced here, once, for every module:
 *   - tenantId / groups / doctorId come ONLY from the verified JWT claims.
 *   - Lists are a Query on tenant-entityType-index — never a Scan.
 *   - By-id reads compare row.tenantId to the caller's and return 404 (not
 *     403) on mismatch — no existence oracle across hospitals.
 *   - Writes carry a DynamoDB condition on tenantId (atomic guard).
 *   - Fields listed in `phi` are AES-256-GCM encrypted with the tenant's KMS
 *     key before they reach DynamoDB; they are never used in a filter.
 *   - Every mutation writes an AUDIT row with encrypted before/after.
 *   - No CORS headers (API Gateway owns them). Errors never leak internals.
 */
'use strict';

const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
const {
    DynamoDBDocumentClient, PutCommand, GetCommand, QueryCommand, UpdateCommand
} = require('@aws-sdk/lib-dynamodb');
const { randomUUID } = require('crypto');
const throttle = require('./throttle');
const { encryptItem, decryptItem, decryptItems, computeHmac } = require('./crypto');

const REGION     = process.env.AWS_REGION || 'us-east-1';
const TABLE_NAME = process.env.TABLE_NAME || 'Hospital';
const TENANT_GSI = 'tenant-entityType-index';
const LIST_MAX_ROWS = 5000;          // safety valve per list call
const ADMIN_GROUPS  = ['Admin', 'Developers'];
const ADMINS_ONLY   = ['__admins_only__'];   // a group nobody is in: only the implicit Admin/Developers pass

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({ region: REGION }), {
    marshallOptions: { removeUndefinedValues: true }
});

// ── Small helpers ────────────────────────────────────────────────────────────
function res(statusCode, body) {
    return { statusCode, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
}
function err(statusCode, message, extra) {
    return res(statusCode, Object.assign({ error: message, message }, extra || {}));
}
function httpError(statusCode, message) {
    const e = new Error(message); e.statusCode = statusCode; return e;
}
const nowIso = () => new Date().toISOString();
const isBlank = (v) => v === undefined || v === null || v === '';
/** Ids travel either bare ("<uuid>") or as a row PK ("DOCTOR#<uuid>"). Compare the bare form. */
const bareId = (v) => (v === undefined || v === null) ? '' : String(v).replace(/^[A-Z_]+#/, '');
const sameId = (a, b) => !!bareId(a) && bareId(a) === bareId(b);

function claimsOf(event) {
    return (event && event.requestContext && event.requestContext.authorizer
        && (event.requestContext.authorizer.jwt
            ? event.requestContext.authorizer.jwt.claims
            : event.requestContext.authorizer.claims)) || {};
}
function groupsOf(claims) {
    const raw = claims['cognito:groups'] || '';
    return Array.isArray(raw) ? raw
        : String(raw).trim().replace(/^\[/, '').replace(/\]$/, '').split(/[,\s]+/).filter(Boolean);
}
function actorOf(event) {
    const c = claimsOf(event);
    return {
        email:    String(c.email || c['cognito:username'] || c.username || 'unknown').toLowerCase().trim(),
        name:     c.name || c.email || 'unknown',
        groups:   groupsOf(c),
        role:     c.role || 'tenant_user',
        doctorId: c.doctorId || null,
        ip:       (event.requestContext && event.requestContext.http && event.requestContext.http.sourceIp) || 'unknown'
    };
}
function tenantOf(event) {
    const c = claimsOf(event);
    const tenantId = c.tenantId || c['custom:tenantId'];
    if (!tenantId || tenantId === 'UNASSIGNED' || tenantId === 'OPERATOR') {
        throw httpError(403, 'Tenant not assigned for this user');
    }
    return tenantId;
}
/** True when the actor is in one of `allowed` groups. Admin/Developers always pass unless `strict`. */
function hasRole(actor, allowed, strict) {
    if (!allowed || !allowed.length) return true;
    if (!strict && actor.groups.some(g => ADMIN_GROUPS.includes(g))) return true;
    return actor.groups.some(g => allowed.includes(g));
}
function parseBody(event) {
    if (!event.body) return {};
    try {
        const raw = event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString('utf8') : event.body;
        const b = JSON.parse(raw);
        if (!b || typeof b !== 'object' || Array.isArray(b)) throw new Error('not an object');
        return b;
    } catch (_) { throw httpError(400, 'Invalid JSON body'); }
}

// ── Idempotency (24 h) ───────────────────────────────────────────────────────
function clientRequestId(event) {
    const h = event.headers || {};
    return h['x-client-request-id'] || h['X-Client-Request-Id'] || null;
}
async function idempotencyGet(cid, tenantId) {
    if (!cid) return null;
    try {
        const r = await ddb.send(new GetCommand({ TableName: TABLE_NAME, Key: { PK: `IDEMP#${tenantId}#${cid}`, SK: 'PROFILE' } }));
        if (r.Item && r.Item.tenantId === tenantId && r.Item.response) {
            await decryptItem(r.Item, ['response'], tenantId);
            return JSON.parse(r.Item.response);
        }
    } catch (_) { /* best effort */ }
    return null;
}
async function idempotencyPut(cid, tenantId, response) {
    if (!cid) return;
    try {
        const now = nowIso();
        const item = {
            PK: `IDEMP#${tenantId}#${cid}`, SK: 'PROFILE', EntityType: 'IDEMPOTENCY', tenantId,
            response: JSON.stringify(response), dataClass: 'PHI',
            createdAt: now, updatedAt: now, expiresAt: Math.floor(Date.now() / 1000) + 86400
        };
        // The remembered answer contains the row in clear text — encrypt it like the row itself.
        await encryptItem(item, ['response'], tenantId);
        await ddb.send(new PutCommand({ TableName: TABLE_NAME, Item: item }));
    } catch (_) { /* best effort */ }
}

// ── Audit ────────────────────────────────────────────────────────────────────
async function writeAudit(action, entityType, entityId, actor, before, after, tenantId) {
    try {
        const now = nowIso(); const auditId = randomUUID();
        const item = {
            PK: `AUDIT#${now.slice(0, 10)}`, SK: `AUDIT#${now}#${auditId}`, auditId,
            EntityType: 'AUDIT', tenantId, action, entityType, entityId,
            actorEmail: actor.email, actorName: actor.name, ipAddress: actor.ip, timestamp: now,
            dataClass: 'AUDIT', createdAt: now, updatedAt: now,
            before: before ? JSON.stringify(before) : null,
            after:  after  ? JSON.stringify(after)  : null
        };
        await encryptItem(item, ['before', 'after'], tenantId);
        await ddb.send(new PutCommand({ TableName: TABLE_NAME, Item: item }));
    } catch (e) {
        console.error('audit write failed', { action, entityType, message: e && e.message });
    }
}

// ── Encryption wrappers (objects/arrays survive the round trip) ──────────────
const JSON_MARK = '\u0001json:';
function packForEncrypt(item, phi) {
    for (const f of phi) {
        const v = item[f];
        if (v !== undefined && v !== null && typeof v !== 'string') item[f] = JSON_MARK + JSON.stringify(v);
    }
}
function unpackAfterDecrypt(item, phi) {
    for (const f of phi) {
        const v = item[f];
        if (typeof v === 'string' && v.startsWith(JSON_MARK)) {
            try { item[f] = JSON.parse(v.slice(JSON_MARK.length)); } catch (_) { /* leave */ }
        }
    }
    return item;
}
async function encryptRow(item, phi, tenantId) {
    if (!phi || !phi.length) return item;
    packForEncrypt(item, phi);
    return encryptItem(item, phi, tenantId);
}
async function decryptRow(item, phi, tenantId) {
    if (!item || !phi || !phi.length) return item;
    await decryptItem(item, phi, tenantId);
    return unpackAfterDecrypt(item, phi);
}
async function decryptRows(items, phi, tenantId) {
    if (!items.length || !phi || !phi.length) return items;
    await decryptItems(items, phi, tenantId);
    items.forEach(it => unpackAfterDecrypt(it, phi));
    return items;
}

// ── Data access ──────────────────────────────────────────────────────────────
function isDeleted(row) {
    const v = row && row.deletedAt;
    return !(v === undefined || v === null || v === '' || v === 'null');
}

/** All rows of one EntityType for one tenant (decrypted). Never a Scan. */
async function listEntity(tenantId, def, opts) {
    const o = opts || {};
    const rows = []; let lastKey;
    do {
        const r = await ddb.send(new QueryCommand({
            TableName: TABLE_NAME, IndexName: TENANT_GSI,
            KeyConditionExpression: '#tid = :tid AND #et = :et',
            ExpressionAttributeNames: { '#tid': 'tenantId', '#et': 'EntityType' },
            ExpressionAttributeValues: { ':tid': tenantId, ':et': def.entityType },
            ExclusiveStartKey: lastKey
        }));
        for (const it of (r.Items || [])) rows.push(it);
        lastKey = r.LastEvaluatedKey;
    } while (lastKey && rows.length < LIST_MAX_ROWS);
    const live = o.includeDeleted ? rows : rows.filter(r => !isDeleted(r));
    await decryptRows(live, def.phi || [], tenantId);
    return live;
}

/** One row by id, tenant-checked (404 on miss or foreign tenant), decrypted. Returns { row, dek }. */
async function getEntity(tenantId, def, id) {
    const r = await ddb.send(new GetCommand({ TableName: TABLE_NAME, Key: { PK: `${def.prefix}#${id}`, SK: 'PROFILE' } }));
    const row = r.Item;
    if (!row || row.tenantId !== tenantId || isDeleted(row)) throw httpError(404, `${def.label || 'Record'} not found`);
    const dek = row._kms_dek || null;         // keep so an update re-uses the row's data key
    await decryptRow(row, def.phi || [], tenantId);
    return { row, dek };
}

/**
 * Write a full row. `dek` (from getEntity) makes the update re-use the existing data key.
 *
 * `guard` (updates only) is the row exactly as it was READ. The write then succeeds only if
 * nobody changed the row in between (its `rev` counter is still the same). Real-life picture:
 * two clerks open the same paper file; the second one to hand it back is told "this file
 * changed while you had it — look again", instead of silently wiping the first clerk's work.
 */
async function putEntity(tenantId, def, item, dek, isNew, guard) {
    const toStore = Object.assign({}, item);
    delete toStore._kms_dek; delete toStore._kms_v;
    if (dek) toStore._kms_dek = dek;
    if (isNew) { if (toStore.rev === undefined) toStore.rev = 1; }
    else if (guard) toStore.rev = (Number(guard.rev) || 0) + 1;
    await encryptRow(toStore, def.phi || [], tenantId);
    const params = { TableName: TABLE_NAME, Item: toStore };
    if (isNew) {
        params.ConditionExpression = 'attribute_not_exists(PK)';
    } else {
        params.ConditionExpression = '#tenantId = :__t';
        params.ExpressionAttributeNames = { '#tenantId': 'tenantId' };
        params.ExpressionAttributeValues = { ':__t': tenantId };
        if (guard) {
            params.ExpressionAttributeNames['#rev'] = 'rev';
            if (guard.rev === undefined || guard.rev === null) params.ConditionExpression += ' AND attribute_not_exists(#rev)';
            else { params.ConditionExpression += ' AND #rev = :__rev'; params.ExpressionAttributeValues[':__rev'] = guard.rev; }
        }
    }
    try { await ddb.send(new PutCommand(params)); }
    catch (e) {
        if (e && e.name === 'ConditionalCheckFailedException') {
            if (isNew) throw httpError(409, 'Already exists');
            throw guard ? httpError(409, 'This record was changed by someone else a moment ago. Reload and try again.') : httpError(404, 'Not found');
        }
        throw e;
    }
}

/**
 * Change PLAIN (not encrypted) attributes of one row atomically, guarded by
 * the tenant and by the expected current value of one attribute.
 *
 *   await setPlain(tenantId, 'BED#123', { status: 'occupied', currentAdmissionId: id }, 'status', 'available')
 *
 * Returns true when the row was changed, false when the guard did not hold
 * (someone else got there first, or the row belongs to another hospital).
 * Never use it for a field listed in an entity's `phi`.
 */
async function setPlain(tenantId, pk, patch, guardField, guardValue) {
    const names = { '#tenantId': 'tenantId', '#rev': 'rev' }; const values = { ':__t': tenantId, ':__one': 1 };
    const sets = [];
    const all = Object.assign({}, patch, { updatedAt: nowIso() });
    Object.keys(all).forEach((k, i) => { names[`#f${i}`] = k; values[`:v${i}`] = all[k] === undefined ? null : all[k]; sets.push(`#f${i} = :v${i}`); });
    let cond = '#tenantId = :__t';
    if (guardField) { names['#g'] = guardField; values[':g'] = guardValue; cond += ' AND #g = :g'; }
    try {
        await ddb.send(new UpdateCommand({
            TableName: TABLE_NAME, Key: { PK: pk, SK: 'PROFILE' },
            // ADD bumps the row's revision so a full-row write that read the old state is refused (see putEntity).
            UpdateExpression: `SET ${sets.join(', ')} ADD #rev :__one`, ConditionExpression: cond,
            ExpressionAttributeNames: names, ExpressionAttributeValues: values
        }));
        return true;
    } catch (e) {
        if (e && e.name === 'ConditionalCheckFailedException') return false;
        throw e;
    }
}

/**
 * Next number in a per-hospital series (invoice numbers, purchase-order numbers).
 * Atomic: two callers never get the same number. Numbers are never re-used, so a
 * gap can appear if the caller fails after taking one — that is normal for invoices.
 */
async function nextNumber(tenantId, series) {
    const r = await ddb.send(new UpdateCommand({
        TableName: TABLE_NAME, Key: { PK: `COUNTER#${series}#${tenantId}`, SK: 'PROFILE' },
        UpdateExpression: 'SET #tenantId = :t, #et = :et, #dc = :dc, #u = :now ADD #n :one',
        ExpressionAttributeNames: { '#tenantId': 'tenantId', '#et': 'EntityType', '#dc': 'dataClass', '#u': 'updatedAt', '#n': 'value' },
        ExpressionAttributeValues: { ':t': tenantId, ':et': 'COUNTER', ':dc': 'SYSTEM', ':now': nowIso(), ':one': 1 },
        ReturnValues: 'ALL_NEW'
    }));
    return Number(r.Attributes.value);
}

/**
 * Drop a message into the staff inbox (rows read by akwadona-notifications).
 * `data`: { audience: 'all'|'role'|'doctor', roleGroup?, doctorId?, title, message, severity?, category?, link? }.
 * Title and message are encrypted. Best effort: a failed notification never fails the clinical action.
 */
const NOTIFICATION_REF = { label: 'Notification', entityType: 'NOTIFICATION', prefix: 'NOTIF', idField: 'notificationId', phi: ['title', 'message'] };
async function notify(tenantId, actor, data) {
    try {
        const id = randomUUID(); const now = nowIso();
        await putEntity(tenantId, NOTIFICATION_REF, Object.assign({ severity: 'info', category: 'system' }, data, {
            PK: `${NOTIFICATION_REF.prefix}#${id}`, SK: 'PROFILE', EntityType: NOTIFICATION_REF.entityType, tenantId,
            notificationId: id, dataClass: 'PHI', readBy: [],
            createdAt: now, updatedAt: now, createdBy: actor.email, lastModifiedBy: actor.email,
            expiresAt: Math.floor(Date.now() / 1000) + 90 * 86400
        }), null, true);
    } catch (e) { console.error('notify failed', { message: e && e.message }); }
}

/** Client-safe view of a row: drops storage internals. */
function publicView(row) {
    const out = Object.assign({}, row);
    delete out.PK; delete out.SK; delete out._kms_dek; delete out._kms_v;
    delete out.tenantId; delete out.dataClass; delete out.expiresAt; delete out.rev;
    return out;
}

// ── Validation ───────────────────────────────────────────────────────────────
function validate(def, data, isCreate, existing) {
    const errors = [];
    if (isCreate) {
        for (const f of (def.required || [])) if (isBlank(data[f])) errors.push(`${f} is required`);
    } else {
        for (const f of (def.required || [])) if (f in data && isBlank(data[f])) errors.push(`${f} cannot be empty`);
    }
    for (const [f, allowed] of Object.entries(def.enums || {})) {
        if (!isBlank(data[f]) && !allowed.includes(data[f])) errors.push(`${f} must be one of: ${allowed.join(', ')}`);
    }
    for (const [f, rule] of Object.entries(def.rules || {})) {
        const v = data[f]; if (isBlank(v)) continue;
        if (rule.type === 'number') {
            const n = Number(v);
            if (!Number.isFinite(n)) errors.push(`${f} must be a number`);
            else {
                if (rule.min !== undefined && n < rule.min) errors.push(`${f} must be at least ${rule.min}`);
                if (rule.max !== undefined && n > rule.max) errors.push(`${f} must be at most ${rule.max}`);
            }
        }
        if (rule.type === 'boolean' && typeof v !== 'boolean') errors.push(`${f} must be true or false`);
        if (rule.type === 'integer' && !Number.isInteger(Number(v))) errors.push(`${f} must be a whole number`);
        if (rule.type === 'integer') {
            const n = Number(v);
            if (rule.min !== undefined && n < rule.min) errors.push(`${f} must be at least ${rule.min}`);
            if (rule.max !== undefined && n > rule.max) errors.push(`${f} must be at most ${rule.max}`);
        }
        if (rule.type === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(String(v))) errors.push(`${f} must be a date (YYYY-MM-DD)`);
        if (rule.type === 'time' && !/^\d{2}:\d{2}$/.test(String(v))) errors.push(`${f} must be a time (HH:MM)`);
        if (rule.type === 'datetime' && Number.isNaN(Date.parse(String(v)))) errors.push(`${f} must be a date-time`);
        if (rule.maxLength && String(v).length > rule.maxLength) errors.push(`${f} is too long (max ${rule.maxLength})`);
        if (rule.pattern && !rule.pattern.test(String(v))) errors.push(`${f} has an invalid format`);
    }
    // Status transitions: { status: { from: [to, ...] } }
    if (!isCreate && existing) {
        for (const [f, map] of Object.entries(def.transitions || {})) {
            if (f in data && data[f] !== existing[f]) {
                const allowed = map[existing[f]] || [];
                if (!allowed.includes(data[f])) errors.push(`${f} cannot change from "${existing[f]}" to "${data[f]}"`);
            }
        }
    }
    return errors;
}

/** After validation: numbers that arrived as text ("37.5") are stored as numbers. */
function coerce(def, data) {
    for (const [f, rule] of Object.entries(def.rules || {})) {
        if ((rule.type === 'number' || rule.type === 'integer') && !isBlank(data[f])) data[f] = Number(data[f]);
    }
    return data;
}

/** Keep only fields the entity declares. Unknown keys from the client are dropped (mass-assignment guard). */
function pick(def, data) {
    const allowed = new Set(def.fields || []);
    const out = {};
    for (const k of Object.keys(data)) if (allowed.has(k)) out[k] = data[k];
    return out;
}

function applyFilters(rows, def, qp) {
    let out = rows;
    for (const f of (def.filters || [])) {
        const want = qp[f];
        if (isBlank(want)) continue;
        out = /Id$/.test(f)
            ? out.filter(r => sameId(r[f], want))            // ids may be bare or PK-prefixed
            : out.filter(r => String(r[f] === undefined || r[f] === null ? '' : r[f]) === String(want));
    }
    if (!isBlank(qp.from) && def.dateField) out = out.filter(r => String(r[def.dateField] || '') >= qp.from);
    if (!isBlank(qp.to)   && def.dateField) out = out.filter(r => String(r[def.dateField] || '') <= qp.to);
    if (!isBlank(qp.q)) {
        const needle = String(qp.q).toLowerCase();
        const cols = def.searchFields || [];
        if (cols.length) out = out.filter(r => cols.some(c => String(r[c] || '').toLowerCase().includes(needle)));
    }
    if (typeof def.sort === 'function') return out.sort(def.sort);
    const sortField = def.sortField || 'createdAt';
    const dir = def.sortDir === 'asc' ? 1 : -1;
    out.sort((a, b) => (String(a[sortField] || '') < String(b[sortField] || '') ? -1 : String(a[sortField] || '') > String(b[sortField] || '') ? 1 : 0) * dir);
    return out;
}

/** What the caller gets back: storage internals removed, then the entity's own `view` (field-level redaction by role). */
function outView(def, row, ctx) {
    const v = publicView(row);
    return def.view ? def.view(v, ctx) : v;
}

// ── Generic entity operations ────────────────────────────────────────────────
async function opList(ctx, def) {
    if (!hasRole(ctx.actor, def.roles && def.roles.read)) return err(403, 'Forbidden');
    let rows = await listEntity(ctx.tenantId, def);
    if (def.scope) rows = rows.filter(r => def.scope(r, ctx));
    if (def.afterList) rows = await def.afterList(rows, ctx);      // e.g. join a display field from another entity
    rows = applyFilters(rows, def, ctx.query);
    return res(200, rows.map(r => outView(def, r, ctx)));
}

async function opGet(ctx, def, id) {
    if (!hasRole(ctx.actor, def.roles && def.roles.read)) return err(403, 'Forbidden');
    const { row } = await getEntity(ctx.tenantId, def, id);
    if (def.scope && !def.scope(row, ctx)) return err(404, `${def.label || 'Record'} not found`);
    if (def.afterList) await def.afterList([row], ctx);            // same display-only attributes as in the list
    return res(200, outView(def, row, ctx));
}

async function opCreate(ctx, def) {
    if (!hasRole(ctx.actor, def.roles && def.roles.write)) return err(403, 'Forbidden');
    const cid = clientRequestId(ctx.event);
    const cached = await idempotencyGet(cid, ctx.tenantId);
    if (cached) return cached;

    const data = pick(def, parseBody(ctx.event));
    const defaults = typeof def.defaults === 'function' ? def.defaults(ctx) : (def.defaults || {});
    const merged = Object.assign({}, defaults, data);
    // A workflow field (one with transitions) always starts at its default
    // state. The caller cannot create a row that is already "completed" and
    // so skip the workflow. An entity may widen this with initialStates.
    for (const f of Object.keys(def.transitions || {})) {
        const allowed = (def.initialStates && def.initialStates[f]) || (defaults[f] !== undefined ? [defaults[f]] : null);
        if (allowed && !allowed.includes(merged[f])) merged[f] = defaults[f] !== undefined ? defaults[f] : allowed[0];
    }
    const errors = validate(def, merged, true, null);
    if (errors.length) return err(400, errors.join(' | '));
    coerce(def, merged);

    const id = randomUUID(); const now = nowIso();
    const item = Object.assign({}, merged, {
        PK: `${def.prefix}#${id}`, SK: 'PROFILE', EntityType: def.entityType, tenantId: ctx.tenantId,
        [def.idField]: id, dataClass: def.dataClass || 'PHI',
        createdAt: now, updatedAt: now, createdBy: ctx.actor.email, lastModifiedBy: ctx.actor.email
    });
    if (def.beforeCreate) await def.beforeCreate(item, ctx);
    try { await putEntity(ctx.tenantId, def, item, null, true); }
    catch (e) {
        // beforeCreate may have reserved something (a bed, a slot). Give it back.
        if (def.rollbackCreate) await def.rollbackCreate(item, ctx).catch(x => console.error('rollbackCreate failed', x && x.message));
        throw e;
    }
    await writeAudit(`CREATE_${def.entityType}`, def.entityType, id, ctx.actor, null, publicView(item), ctx.tenantId);
    if (def.afterWrite) await def.afterWrite(item, null, ctx).catch(e => console.error('afterWrite failed', e && e.message));
    const response = res(201, outView(def, item, ctx));
    await idempotencyPut(cid, ctx.tenantId, response);
    return response;
}

async function opUpdate(ctx, def, id, patchOverride, auditAction, skipTransitions, preloaded) {
    if (!patchOverride && !hasRole(ctx.actor, def.roles && def.roles.write)) return err(403, 'Forbidden');
    // An action hands over the row it based its decision on, so the write is guarded against that exact version.
    const { row, dek } = preloaded || await getEntity(ctx.tenantId, def, id);
    if (def.scope && !def.scope(row, ctx)) return err(404, `${def.label || 'Record'} not found`);
    const before = publicView(row);

    const patch = patchOverride || pick(def, parseBody(ctx.event));
    // `immutable` binds the CLIENT. A server-side action (patchOverride) may still change the field —
    // e.g. bedId is immutable for PATCH but the transfer action moves the patient.
    if (!patchOverride) for (const f of (def.immutable || [])) delete patch[f];
    if (def.lockedWhen && def.lockedWhen(row) && !patchOverride) return err(409, `${def.label || 'Record'} is closed and cannot be changed`);
    const errors = validate(def, patch, false, skipTransitions ? null : row);
    if (errors.length) return err(patchOverride ? 409 : 400, errors.join(' | '));
    coerce(def, patch);
    if (def.beforeUpdate && !patchOverride) await def.beforeUpdate(row, patch, ctx);

    const merged = Object.assign({}, row, patch, { updatedAt: nowIso(), lastModifiedBy: ctx.actor.email });
    await putEntity(ctx.tenantId, def, merged, dek, false, row);
    await writeAudit(auditAction || `UPDATE_${def.entityType}`, def.entityType, id, ctx.actor, before, publicView(merged), ctx.tenantId);
    if (def.afterWrite) await def.afterWrite(merged, row, ctx).catch(e => console.error('afterWrite failed', e && e.message));
    return res(200, outView(def, merged, ctx));
}

async function opDelete(ctx, def, id) {
    // Delete is for administrators unless the entity names other groups in roles.remove.
    const allowed = (def.roles && def.roles.remove) || ADMINS_ONLY;
    if (!hasRole(ctx.actor, allowed)) return err(403, 'Forbidden');
    const { row, dek } = await getEntity(ctx.tenantId, def, id);
    if (def.scope && !def.scope(row, ctx)) return err(404, `${def.label || 'Record'} not found`);
    if (def.beforeDelete) await def.beforeDelete(row, ctx);
    const merged = Object.assign({}, row, { deletedAt: nowIso(), deletedBy: ctx.actor.email, updatedAt: nowIso(), lastModifiedBy: ctx.actor.email });
    await putEntity(ctx.tenantId, def, merged, dek, false, row);
    await writeAudit(`DELETE_${def.entityType}`, def.entityType, id, ctx.actor, publicView(row), null, ctx.tenantId);
    return res(200, { deleted: true, [def.idField]: id });
}

async function opAction(ctx, def, id, actionName) {
    const action = (def.actions || {})[actionName];
    if (!action) return err(404, `Unknown action: ${actionName}`);
    if (!hasRole(ctx.actor, action.roles || (def.roles && def.roles.write), action.strict)) return err(403, 'Forbidden');
    // A replayed request (double click, offline queue) gets the first answer back instead of acting twice.
    const cid = clientRequestId(ctx.event);
    const cached = await idempotencyGet(cid, ctx.tenantId);
    if (cached) return cached;
    const loaded = await getEntity(ctx.tenantId, def, id);
    const row = loaded.row;
    const asRead = Object.assign({}, row);                       // handlers get a copy; the original is what we guard against
    if (def.scope && !def.scope(row, ctx)) return err(404, `${def.label || 'Record'} not found`);
    // A closed row stays closed for actions too, unless the action says it is the one that works on it
    // (e.g. "complete" on an operation that is in progress).
    if (def.lockedWhen && def.lockedWhen(row) && !action.allowWhenLocked) return err(409, `${def.label || 'Record'} is closed and cannot be changed`);
    const body = parseBody(ctx.event);
    const patch = await action.handler(asRead, body, ctx);       // returns the patch to apply (or throws httpError)
    if (!patch || typeof patch !== 'object') {
        // The handler did its own atomic write (e.g. a stock movement). Answer with the row as it is now.
        const fresh = (await getEntity(ctx.tenantId, def, id)).row;
        if (def.afterList) await def.afterList([fresh], ctx);
        const done = res(200, outView(def, fresh, ctx));
        await idempotencyPut(cid, ctx.tenantId, done);
        return done;
    }
    // Pressing the same workflow button twice must not rewrite who did it and when.
    if (!action.repeatable) {
        for (const f of Object.keys(def.transitions || {})) {
            if (f in patch && patch[f] === row[f]) return err(409, `${def.label || 'Record'} is already "${row[f]}"`);
        }
    }
    // If the handler already changed something else (took a bed, moved stock) it leaves ctx._undo;
    // when the write of this row is then refused, that side effect is taken back.
    let result;
    try { result = await opUpdate(ctx, def, id, patch, `${actionName.toUpperCase().replace(/-/g, '_')}_${def.entityType}`, !!action.skipTransitions, loaded); }
    catch (e) {
        if (typeof ctx._undo === 'function') await ctx._undo().catch(x => console.error('undo failed', x && x.message));
        throw e;
    }
    if (result.statusCode >= 400) {
        if (typeof ctx._undo === 'function') await ctx._undo().catch(x => console.error('undo failed', x && x.message));
    } else {
        await idempotencyPut(cid, ctx.tenantId, result);
    }
    return result;
}

// ── Handler factory ──────────────────────────────────────────────────────────
function createHandler(spec) {
    const tools = {
        ddb, TABLE_NAME, res, err, httpError, nowIso, isBlank, bareId, sameId, hasRole, randomUUID, parseBody,
        listEntity, getEntity, putEntity, publicView, writeAudit, computeHmac,
        encryptRow, decryptRow, decryptRows, setPlain, nextNumber, notify,
        entity: (name) => spec.entities[name]
    };

    return async function handler(event) {
        if (event && event._warmup) return { ok: true, warmed: true };

        // EventBridge schedule (no JWT, no tenant) — only the module's own job runs.
        if (event && (event.source === 'aws.events' || event._scheduled)) {
            if (!spec.scheduled) return { ok: true, skipped: true };
            try { return await spec.scheduled(event, tools); }
            catch (e) { console.error(`${spec.module} scheduled job failed`, { message: e && e.message }); return { ok: false }; }
        }

        try {
            const method = (event.requestContext && event.requestContext.http && event.requestContext.http.method) || event.httpMethod || '';
            if (method === 'OPTIONS') return res(200, {});

            const tenantId = tenantOf(event);
            const actor = actorOf(event);
            const limited = await throttle.precheck(event, { tenantId, role: actor.role });
            if (limited) return limited;

            // Path after /<module>/
            const rawPath = String(event.rawPath || event.path || '');
            const idx = rawPath.indexOf(`/${spec.module}`);
            const tail = idx >= 0 ? rawPath.slice(idx + spec.module.length + 1) : '';
            const seg = tail.split('/').filter(Boolean).map(s => { try { return decodeURIComponent(s); } catch (_) { return s; } });
            if (seg.some(s => s.length > 200 || /[\u0000-\u001f]/.test(s))) return err(400, 'Invalid path');

            const ctx = { event, method, tenantId, actor, query: event.queryStringParameters || {}, tools, seg };

            // Custom routes first (exact match on method + path template).
            for (const c of (spec.custom || [])) {
                if (c.method !== method) continue;
                const parts = c.path.split('/').filter(Boolean);
                if (parts.length !== seg.length) continue;
                const params = {}; let ok = true;
                for (let i = 0; i < parts.length; i++) {
                    if (parts[i].startsWith(':')) params[parts[i].slice(1)] = seg[i];
                    else if (parts[i] !== seg[i]) { ok = false; break; }
                }
                if (!ok) continue;
                if (!hasRole(actor, c.roles, c.strict)) return err(403, 'Forbidden');
                return await c.handler(Object.assign({ params }, ctx));
            }

            const def = spec.entities && spec.entities[seg[0]];
            if (!def) return err(404, 'Not found');
            if (def.readOnly && method !== 'GET') return err(405, 'This resource is read-only');
            if (seg.length === 1 && method === 'GET')    return await opList(ctx, def);
            if (seg.length === 1 && method === 'POST')   return await opCreate(ctx, def);
            if (seg.length === 2 && method === 'GET')    return await opGet(ctx, def, seg[1]);
            if (seg.length === 2 && method === 'PATCH')  return await opUpdate(ctx, def, seg[1]);
            if (seg.length === 2 && method === 'DELETE') return await opDelete(ctx, def, seg[1]);
            if (seg.length === 3 && method === 'POST')   return await opAction(ctx, def, seg[1], seg[2]);
            return err(404, 'Not found');
        } catch (e) {
            if (e && e.statusCode && e.statusCode < 500) return err(e.statusCode, e.message);
            console.error(`${spec.module} handler error`, { name: e && e.name, message: e && e.message });
            return err(500, 'Internal Server Error');
        }
    };
}

module.exports = {
    createHandler, res, err, httpError, hasRole, nowIso, isBlank, bareId, sameId, ddb, TABLE_NAME,
    listEntity, getEntity, putEntity, publicView, writeAudit, setPlain, nextNumber, notify,
    encryptRow, decryptRow, decryptRows, actorOf, tenantOf, claimsOf, ADMIN_GROUPS, ADMINS_ONLY
};
