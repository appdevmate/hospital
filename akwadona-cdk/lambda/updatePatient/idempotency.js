/**
 * Akwadona — replay memory for the older (pre-module-kit) Lambdas.
 * MASTER COPY. Synced into each Lambda folder by scripts/sync-shared-helpers.js.
 *
 * R-30 fix, 2026-11-21. Same three rules as the module kit (ADR-017):
 *
 *   1. The memory is kept PER HOSPITAL: key IDEMP#<tenantId>#<request-id>.
 *      The hospital comes from the verified login token, never from the request.
 *   2. On read, the stored hospital is compared with the caller's hospital.
 *   3. The remembered answer can contain patient data, so it is ENCRYPTED with
 *      that hospital's key (crypto.js). If it cannot be encrypted, it is NOT
 *      stored at all: the request still succeeds, it just has no replay
 *      protection that one time. Patient data never sits here in clear text.
 *
 * Real-life picture: a cloakroom ticket. Before, the ticket number alone gave
 * you the coat. Now the ticket only works at the cloakroom of your own
 * hospital, and the coat is in a locked bag only that hospital can open.
 *
 * How a Lambda uses it (its three small helpers just pass through):
 *
 *   const idem = require('./idempotency');
 *   function getClientRequestId(event) { return idem.requestKey(event); }
 *   async function checkIdempotency(key) { return idem.check(key); }
 *   async function storeIdempotency(key, response) { return idem.store(key, response); }
 *
 * Reference data (departments, specialisations) holds no patient data and is
 * also changed by the platform operator, who has no hospital key: those
 * Lambdas call store(key, response, { plain: true }).
 */
'use strict';

const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
const { DynamoDBDocumentClient, GetCommand, PutCommand } = require('@aws-sdk/lib-dynamodb');

const TABLE = process.env.TABLE_NAME || 'Hospital';
const TTL_SECONDS = 86400;                                  // 24 hours
const SAFE_ID = /^[A-Za-z0-9._:-]{8,128}$/;                 // what a browser-made UUID looks like; anything else is ignored
const SEP = '#';

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({ region: process.env.AWS_REGION || 'us-east-1' }), {
    marshallOptions: { removeUndefinedValues: true }
});

// crypto.js is only needed for encrypted answers; reference-data Lambdas do not ship it.
let _crypto;
function cryptoLib() {
    if (_crypto === undefined) { try { _crypto = require('./crypto'); } catch (_) { _crypto = null; } }
    return _crypto;
}

function claimsOf(event) {
    const a = (event && event.requestContext && event.requestContext.authorizer) || {};
    return (a.jwt ? a.jwt.claims : a.claims) || {};
}

/**
 * "<tenantId>#<request-id>", or null when there is no usable request id or no hospital.
 * The platform operator (tenantId OPERATOR) gets its own space, separate from every hospital.
 */
function requestKey(event) {
    const h = (event && event.headers) || {};
    const id = h['x-client-request-id'] || h['X-Client-Request-Id'];
    if (!id || !SAFE_ID.test(String(id))) return null;
    const c = claimsOf(event);
    const tenantId = c.tenantId || c['custom:tenantId'] || (c.role === 'operator' ? 'OPERATOR' : null);
    if (!tenantId || tenantId === 'UNASSIGNED' || String(tenantId).includes(SEP)) return null;
    return `${tenantId}${SEP}${id}`;
}

const tenantOfKey = (key) => String(key).slice(0, String(key).indexOf(SEP));

/** The remembered answer for this hospital + request id, or null. */
async function check(key) {
    if (!key) return null;
    const tenantId = tenantOfKey(key);
    try {
        const r = await ddb.send(new GetCommand({ TableName: TABLE, Key: { PK: `IDEMP#${key}`, SK: 'PROFILE' } }));
        const it = r.Item;
        if (!it || !it.response || it.tenantId !== tenantId) return null;
        if (it.expiresAt && it.expiresAt < Math.floor(Date.now() / 1000)) return null;   // DynamoDB removes expired rows late
        if (it._kms_dek) {
            const c = cryptoLib();
            if (!c) return null;
            await c.decryptItem(it, ['response'], tenantId);
        }
        return JSON.parse(it.response);
    } catch (e) {
        console.error('idempotency read skipped', { name: e && e.name });
        return null;
    }
}

/** Remember `response` for 24 h. Encrypted unless { plain: true }. Never throws. */
async function store(key, response, opts) {
    if (!key) return;
    const tenantId = tenantOfKey(key);
    const plain = !!(opts && opts.plain);
    const now = new Date().toISOString();
    const item = {
        PK: `IDEMP#${key}`, SK: 'PROFILE', EntityType: 'IDEMPOTENCY', tenantId,
        response: JSON.stringify(response), dataClass: plain ? 'SYSTEM' : 'PHI',
        createdAt: now, updatedAt: now, expiresAt: Math.floor(Date.now() / 1000) + TTL_SECONDS
    };
    try {
        if (!plain) {
            const c = cryptoLib();
            if (!c) { console.error('idempotency store skipped: crypto.js missing'); return; }
            await c.encryptItem(item, ['response'], tenantId);
        }
        await ddb.send(new PutCommand({ TableName: TABLE, Item: item }));
    } catch (e) {
        // Could not encrypt or write: keep nothing rather than keep it in clear text.
        console.error('idempotency store skipped', { name: e && e.name });
    }
}

module.exports = { requestKey, check, store };
