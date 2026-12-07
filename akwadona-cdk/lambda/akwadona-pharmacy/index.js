const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
const {
    DynamoDBDocumentClient,
    PutCommand, GetCommand, QueryCommand,
    UpdateCommand, DeleteCommand, ScanCommand
} = require('@aws-sdk/lib-dynamodb');
const { randomUUID } = require('crypto');
// Step 2g — per-tenant rate limit.
const throttle = require('./throttle');
// Step 2d-4 — per-row tenant enforcement.
const { assertRowTenant, mergeTenantCondition } = require('./tenant-guard');

const REGION     = 'us-east-1';
const TABLE_NAME = 'Hospital';
const client     = new DynamoDBClient({ region: REGION });
const db         = DynamoDBDocumentClient.from(client);

// ── Tenant enforcement (Step 2d) ─────────────────────────────────────────────
// Pharmacy data (medications, inventory, dispenses, POs) is tenant-scoped.
// Same opaque tenantId from the signed JWT as every other Lambda.
function getTenant(event) {
  const claims = (event && event.requestContext && event.requestContext.authorizer
                  && (event.requestContext.authorizer.jwt
                      ? event.requestContext.authorizer.jwt.claims
                      : event.requestContext.authorizer.claims))
              || {};
  const tenantId = claims.tenantId || claims['custom:tenantId'];
  if (!tenantId || tenantId === 'UNASSIGNED') {
    const e = new Error('Tenant not assigned for this user');
    e.statusCode = 403;
    throw e;
  }
  return tenantId;
}

// ── Helpers ──────────────────────────────────────────────────────────────────
// CORS headers are injected by API Gateway HTTP API's corsPreflight
// allow-list (see akwadona-cdk-stack.ts). Do NOT echo wildcard CORS headers
// here — they would override the allow-list and re-open every origin.
function res(statusCode, body) {
    return {
        statusCode,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
    };
}
function err(code, msg) { return res(code, { error: msg, message: msg }); }

// ── Idempotency (Phase D) ────────────────────────────────────────────────────
// Frontend attaches X-Client-Request-Id to every mutating call. Replays of the
// same id return the cached response so offline-queue replays don't double-write.
// 24h TTL via the table's `expiresAt` attribute.
// R-30 fix (2026-11-21): the replay memory is kept per hospital, checked against the caller's
// hospital, and encrypted with the hospital key — see idempotency.js.
const idem = require('./idempotency');
function getClientRequestId(event) { return idem.requestKey(event); }
async function checkIdempotency(cid) { return idem.check(cid); }
async function storeIdempotency(cid, response) { return idem.store(cid, response); }

function getClaims(event) {
    return event.requestContext?.authorizer?.jwt?.claims
        || event.requestContext?.authorizer?.claims || {};
}

function getActor(event) {
    const claims = getClaims(event);
    const email = (claims.email || claims.username || 'unknown').toLowerCase().trim();
    return {
        email,
        name: claims.name || email
    };
}




function getUserGroups(event) {
    const claims = getClaims(event);
    const groups = claims['cognito:groups'] || '';
    if (Array.isArray(groups)) return groups;
    // API GW JWT authorizer wraps groups in square brackets: "[Pharmacists]" or "[A, B]"
    let str = String(groups).trim().replace(/^\[/, '').replace(/\]$/, '');
    if (!str) return [];
    if (str.includes(',')) return str.split(',').map(g => g.trim()).filter(Boolean);
    return str.split(' ').map(g => g.trim()).filter(Boolean);
}

function isAdmin(event) {
    return getUserGroups(event).some(g => ['admin','Admin','developer','Developer','Developers'].includes(g));
}

function isPharmacist(event) {
    return getUserGroups(event).some(g => ['pharmacist','Pharmacist','Pharmacists'].includes(g));
}

function canAccessPharmacy(event) {
    // Pharmacy module is restricted to the Pharmacists role only.
    return isPharmacist(event);
}

// Days until date
function daysUntil(dateStr) {
    if (!dateStr) return null;
    const diff = new Date(dateStr) - new Date();
    return Math.ceil(diff / (1000 * 60 * 60 * 24));
}

// Check if medication name/generic contains any patient allergy keyword
function checkAllergies(medicationName, genericName, patientAllergies) {
    const allergies = normaliseAllergies(patientAllergies);
    if (allergies.length === 0) return [];
    const medStr = `${medicationName} ${genericName || ''}`.toLowerCase();
    const warnings = [];
    for (const allergy of allergies) {
        if (allergy && medStr.includes(allergy.toLowerCase())) {
            warnings.push(`Patient has known allergy to: ${allergy}`);
        }
    }
    return warnings;
}

/**
 * 2026-11-30 PATIENT-SAFETY FIX — allergies are encrypted patient data. They
 * were read WITHOUT decryption, so the check compared the medicine name with
 * ciphertext and could never warn. This reads the patient row, verifies the
 * hospital, decrypts ONLY the allergies field and returns a clean list.
 * Note: this is a name match (e.g. "penicillin" in "Penicillin V"); it does not
 * know drug classes (penicillin → amoxicillin). A drug-allergy class database
 * is the follow-up for full clinical decision support.
 */
const { decryptItem } = require('./crypto');
async function getPatientAllergies(patientId, tenantId) {
    if (!patientId) return [];
    const pk = 'PATIENT#' + String(patientId).replace(/^PATIENT#/, '');
    const r = await db.send(new GetCommand({ TableName: TABLE_NAME, Key: { PK: pk, SK: 'PROFILE' } }));
    if (!r.Item || r.Item.tenantId !== tenantId) return [];
    await decryptItem(r.Item, ['allergies'], tenantId);
    return normaliseAllergies(r.Item.allergies);
}
function normaliseAllergies(v) {
    if (v === null || v === undefined || v === '') return [];
    let list = v;
    if (typeof v === 'string') {
        const t = v.trim();
        if (/^\[/.test(t)) { try { list = JSON.parse(t); } catch (_) { list = [t]; } }   // rows saved as JSON text
        else list = t.split(/[,;\n]+/);
    }
    if (!Array.isArray(list)) list = [list];
    return list
        .map((a) => String(a && typeof a === 'object' ? (a.name || a.allergen || a.substance || '') : a).trim())
        .filter((a) => a && !/^(none|nil|nkda|nka|no known( drug)? allergies|n\/a)$/i.test(a));
}

// ── Handler ──────────────────────────────────────────────────────────────────
exports.handler = async (event) => {
    if (event && event._warmup) return { ok: true, warmed: true };
    const method = event.requestContext?.http?.method || event.httpMethod;
    const path   = event.rawPath || event.path || '';
    const qs     = event.queryStringParameters || {};
    const params = event.pathParameters || {};

    if (method === 'OPTIONS') return res(200, {});
    if (!canAccessPharmacy(event)) return err(403, 'Access denied: pharmacy staff only');

    // ── Tenant enforcement (Step 2d) — boundary check; per-row stamping is
    // applied via FilterExpressions in every Query and ConditionExpression
    // on every write below. ─────────────────────────────────────────────────
    let tenantId;
    try { tenantId = getTenant(event); }
    catch (e) { return err(e.statusCode || 403, e.message); }

    // Step 2g — per-tenant throttle (skipped for operator role + warmup + OPTIONS).
    {
        const role = (event.requestContext?.authorizer?.jwt?.claims || {}).role || 'tenant_user';
        const limitResponse = await throttle.precheck(event, { tenantId, role });
        if (limitResponse) return limitResponse;
    }

    // Step 2d-4 — wrap routing so tenant-guard 404s reach the client cleanly.
    try {

    // ══════════════════════════════════════════════════════════════════════════
    // MEDICATION CATALOG
    // ══════════════════════════════════════════════════════════════════════════

    // GET /pharmacy/medications
    if (method === 'GET' && path.endsWith('/medications') && !params.medId) {
        // Step 2d-4 — scope by tenantId.
        const result = await db.send(new QueryCommand({
            TableName:                 TABLE_NAME,
            IndexName:                 'EntityType-index',
            KeyConditionExpression:    'EntityType = :et',
            FilterExpression:          'tenantId = :tnt',
            ExpressionAttributeValues: { ':et': 'MEDICATION', ':tnt': tenantId }
        }));
        const meds = (result.Items || []).sort((a,b) => (a.name||'').localeCompare(b.name||''));
        return res(200, meds);
    }

    // POST /pharmacy/medications
    if (method === 'POST' && path.endsWith('/medications')) {
        if (!isAdmin(event) && !isPharmacist(event)) return err(403, 'Only admins or pharmacists can add medications to the catalog');
        const cid = getClientRequestId(event);
        const cachedResp = await checkIdempotency(cid);
        if (cachedResp) return cachedResp;
        const body = JSON.parse(event.body || '{}');
        if (!body.name)     return err(400, 'Medication name is required');
        if (!body.category) return err(400, 'Category is required');

        const id  = randomUUID();
        const now = new Date().toISOString();
        const med = {
            PK:                `MED#${id}`,
            SK:                'PROFILE',
            EntityType:        'MEDICATION',
            tenantId, // Step 2d-4
            medId:             id,
            name:              body.name.trim(),
            genericName:       body.genericName?.trim() || null,
            category:          body.category.trim(),
            form:              body.form     || null,   // tablet, capsule, injection, syrup, etc.
            strength:          body.strength || null,   // e.g. 500mg
            unit: body.unit || null,   // e.g. mg, ml
            packUnit:          body.packUnit || null, // e.g. box, strip, vial
            manufacturer:      body.manufacturer || null,
            description:       body.description  || null,
            requiresPrescription: body.requiresPrescription !== false,
            reorderPoint:      body.reorderPoint || 10,   // min stock before alert
            createdAt:         now,
            // Avoid updatedAt: null — fails dataClass-index GSI validation (S required).
            updatedAt:         now
        };

        await db.send(new PutCommand({ TableName: TABLE_NAME, Item: med }));

        // Create inventory record
        const inventory = {
            PK:          `MED#${id}`,
            SK:          'INVENTORY',
            EntityType:  'INVENTORY',
            tenantId, // Step 2d-4
            medId:       id,
            medName:     med.name,
            stockQty:    0,
            reservedQty: 0,
            unit: body.unit || null,
            packUnit:    body.packUnit || null,
            location:    body.location    || null,
            batchNumber: null,
            expiryDate:  null,
            lastUpdated: now,
            adjustments: []
        };
        await db.send(new PutCommand({ TableName: TABLE_NAME, Item: inventory }));

        const response = res(201, { medication: med, inventory });
        await storeIdempotency(cid, response);
        return response;
    }

    // PATCH /pharmacy/medications/{medId}
    if (method === 'PATCH' && path.includes('/medications/') && params.medId && !path.includes('/inventory')) {
        if (!isAdmin(event) && !isPharmacist(event)) return err(403, 'Only admins or pharmacists can update the medication catalog');
        const cid = getClientRequestId(event);
        const cachedResp = await checkIdempotency(cid);
        if (cachedResp) return cachedResp;
        const body  = JSON.parse(event.body || '{}');
        const medId = params.medId;
        const now   = new Date().toISOString();

        const allowed = ['name','genericName','category','form','strength','unit','packUnit','manufacturer','description','requiresPrescription','reorderPoint'];
        const expParts = ['#updatedAt = :ua'];
        const names    = { '#updatedAt': 'updatedAt' };
        const values   = { ':ua': now };

        allowed.forEach(f => {
            if (body[f] !== undefined) {
                expParts.push(`#${f} = :${f}`);
                names[`#${f}`]  = f;
                values[`:${f}`] = body[f];
            }
        });

        // Step 2d-4 — atomic tenant guard with existence check.
        const guardedMed = mergeTenantCondition(
            { ConditionExpression: 'attribute_exists(PK)' },
            tenantId
        );
        try {
            await db.send(new UpdateCommand({
                TableName:                 TABLE_NAME,
                Key:                       { PK: `MED#${medId}`, SK: 'PROFILE' },
                UpdateExpression:          `SET ${expParts.join(', ')}`,
                ExpressionAttributeNames:  { ...names, ...guardedMed.ExpressionAttributeNames },
                ExpressionAttributeValues: { ...values, ...guardedMed.ExpressionAttributeValues },
                ConditionExpression:       guardedMed.ConditionExpression
            }));
        } catch (e) {
            if (e.name === 'ConditionalCheckFailedException') return err(404, 'Medication not found');
            throw e;
        }

        const updated = await db.send(new GetCommand({ TableName: TABLE_NAME, Key: { PK: `MED#${medId}`, SK: 'PROFILE' } }));
        assertRowTenant(updated.Item, tenantId, { notFoundMessage: 'Medication not found' });
        const response = res(200, updated.Item);
        await storeIdempotency(cid, response);
        return response;
    }

    // DELETE /pharmacy/medications/{medId}
    if (method === 'DELETE' && path.includes('/medications/') && params.medId) {
        if (!isAdmin(event) && !isPharmacist(event)) return err(403, 'Only admins or pharmacists can delete medications');
        const cid = getClientRequestId(event);
        const cachedResp = await checkIdempotency(cid);
        if (cachedResp) return cachedResp;
        const medId = params.medId;

        // Check stock before delete — and verify the inventory row is ours.
        const inv = await db.send(new GetCommand({ TableName: TABLE_NAME, Key: { PK: `MED#${medId}`, SK: 'INVENTORY' } }));
        if (!inv.Item) return err(404, 'Medication not found');
        assertRowTenant(inv.Item, tenantId, { notFoundMessage: 'Medication not found' });
        if (inv.Item.stockQty > 0) return err(409, `Cannot delete medication with ${inv.Item.stockQty} units in stock. Adjust stock to 0 first.`);

        // Step 2d-4 — atomic tenant guards on both deletes.
        const guardedDel = mergeTenantCondition(null, tenantId);
        try {
            await db.send(new DeleteCommand({
                TableName: TABLE_NAME,
                Key: { PK: `MED#${medId}`, SK: 'PROFILE' },
                ExpressionAttributeNames:  guardedDel.ExpressionAttributeNames,
                ExpressionAttributeValues: guardedDel.ExpressionAttributeValues,
                ConditionExpression:       guardedDel.ConditionExpression
            }));
            await db.send(new DeleteCommand({
                TableName: TABLE_NAME,
                Key: { PK: `MED#${medId}`, SK: 'INVENTORY' },
                ExpressionAttributeNames:  guardedDel.ExpressionAttributeNames,
                ExpressionAttributeValues: guardedDel.ExpressionAttributeValues,
                ConditionExpression:       guardedDel.ConditionExpression
            }));
        } catch (e) {
            if (e.name === 'ConditionalCheckFailedException') return err(404, 'Medication not found');
            throw e;
        }
        const response = res(200, { message: 'Medication deleted', medId });
        await storeIdempotency(cid, response);
        return response;
    }

    // ══════════════════════════════════════════════════════════════════════════
    // INVENTORY
    // ══════════════════════════════════════════════════════════════════════════

    // GET /pharmacy/inventory
    if (method === 'GET' && path.endsWith('/inventory')) {
        // Step 2d-4 — scope by tenantId.
        const result = await db.send(new QueryCommand({
            TableName:                 TABLE_NAME,
            IndexName:                 'EntityType-index',
            KeyConditionExpression:    'EntityType = :et',
            FilterExpression:          'tenantId = :tnt',
            ExpressionAttributeValues: { ':et': 'INVENTORY', ':tnt': tenantId }
        }));

        // Fetch reorder points from medication profiles. Drop cross-tenant
        // strays silently (defence in depth).
        const items = await Promise.all((result.Items || []).map(async inv => {
            const med = await db.send(new GetCommand({ TableName: TABLE_NAME, Key: { PK: `MED#${inv.medId}`, SK: 'PROFILE' } }));
            if (med.Item && med.Item.tenantId !== tenantId) med.Item = null;
            const reorderPoint = med.Item?.reorderPoint || 10;
            const daysToExpiry = daysUntil(inv.expiryDate);
            return {
                ...inv,
                reorderPoint,
                isLowStock:     inv.stockQty <= reorderPoint,
                isExpiringSoon: daysToExpiry !== null && daysToExpiry <= 30 && daysToExpiry > 0,
                isExpired:      daysToExpiry !== null && daysToExpiry <= 0,
                daysToExpiry,
                category:       med.Item?.category || null,
                form:           med.Item?.form     || null,
                strength:       med.Item?.strength || null,
                genericName:    med.Item?.genericName || null,
                packUnit:       med.Item?.packUnit    || null
            };
        }));

        return res(200, items.sort((a,b) => (a.medName||'').localeCompare(b.medName||'')));
    }

    // PATCH /pharmacy/inventory/{medId} — adjust stock
    if (method === 'PATCH' && path.includes('/inventory/') && params.medId) {
        const cid = getClientRequestId(event);
        const cachedResp = await checkIdempotency(cid);
        if (cachedResp) return cachedResp;
        const body   = JSON.parse(event.body || '{}');
        const medId  = params.medId;
        const actor  = getActor(event);
        const now    = new Date().toISOString();

        if (!body.adjustmentType) return err(400, 'adjustmentType is required: received | returned | expired | damaged | correction');
        if (body.quantity === undefined || body.quantity === null) return err(400, 'quantity is required');

        const validTypes = ['received','returned','expired','damaged','correction'];
        if (!validTypes.includes(body.adjustmentType)) return err(400, `adjustmentType must be one of: ${validTypes.join(', ')}`);

        const inv = await db.send(new GetCommand({ TableName: TABLE_NAME, Key: { PK: `MED#${medId}`, SK: 'INVENTORY' } }));
        if (!inv.Item) return err(404, 'Inventory record not found');
        // Step 2d-4 — tenant guard.
        assertRowTenant(inv.Item, tenantId, { notFoundMessage: 'Inventory record not found' });

        // For deductions, quantity should be negative
        const delta = body.adjustmentType === 'correction' ? body.quantity : Math.abs(body.quantity) * (['expired','damaged'].includes(body.adjustmentType) ? -1 : 1);
        const newQty = Math.max(0, (inv.Item.stockQty || 0) + delta);

        const adjustment = {
            id:             randomUUID(),
            type:           body.adjustmentType,
            quantity:       body.quantity,
            delta,
            newQty,
            reason:         body.reason  || null,
            batchNumber:    body.batchNumber || inv.Item.batchNumber || null,
            expiryDate:     body.expiryDate  || null,
            actorEmail:     actor.email,
            actorName:      actor.name,
            timestamp:      now
        };

        const updateExp  = ['#stockQty = :qty', '#lastUpdated = :lu', '#adjustments = list_append(if_not_exists(#adjustments, :empty), :adj)'];
        const updateNames  = { '#stockQty': 'stockQty', '#lastUpdated': 'lastUpdated', '#adjustments': 'adjustments' };
        const updateValues = { ':qty': newQty, ':lu': now, ':adj': [adjustment], ':empty': [] };

        if (body.expiryDate) { updateExp.push('#expiryDate = :ed');  updateNames['#expiryDate']  = 'expiryDate';  updateValues[':ed']  = body.expiryDate; }
        if (body.batchNumber){ updateExp.push('#batchNumber = :bn'); updateNames['#batchNumber'] = 'batchNumber'; updateValues[':bn']  = body.batchNumber; }
        if (body.location)   { updateExp.push('#location = :loc');   updateNames['#location']    = 'location';   updateValues[':loc'] = body.location; }

        // Step 2d-4 — atomic tenant guard.
        const guardedInv = mergeTenantCondition(null, tenantId);
        try {
            await db.send(new UpdateCommand({
                TableName:                 TABLE_NAME,
                Key:                       { PK: `MED#${medId}`, SK: 'INVENTORY' },
                UpdateExpression:          `SET ${updateExp.join(', ')}`,
                ExpressionAttributeNames:  { ...updateNames, ...guardedInv.ExpressionAttributeNames },
                ExpressionAttributeValues: { ...updateValues, ...guardedInv.ExpressionAttributeValues },
                ConditionExpression:       guardedInv.ConditionExpression
            }));
        } catch (e) {
            if (e.name === 'ConditionalCheckFailedException') return err(404, 'Inventory record not found');
            throw e;
        }

        const response = res(200, { message: 'Stock updated', adjustment, newQty });
        await storeIdempotency(cid, response);
        return response;
    }

    // ══════════════════════════════════════════════════════════════════════════
    // PRESCRIPTIONS QUEUE — pending prescriptions from examinations
    // ══════════════════════════════════════════════════════════════════════════

    // GET /pharmacy/prescriptions
    if (method === 'GET' && path.endsWith('/prescriptions')) {
        const status = qs.status || 'ordered'; // ordered | dispensed | cancelled

        // Step 2d-4 — only this tenant's exams.
        const result = await db.send(new QueryCommand({
            TableName:                 TABLE_NAME,
            IndexName:                 'EntityType-index',
            KeyConditionExpression:    'EntityType = :et',
            FilterExpression:          'tenantId = :tnt',
            ExpressionAttributeValues: { ':et': 'EXAMINATION', ':tnt': tenantId }
        }));

        const pending = [];
        for (const exam of (result.Items || [])) {
            const rxs = (exam.prescriptions || []).filter(rx => rx.status === status);
            if (rxs.length === 0) continue;

            // Fetch patient allergies — silently skip if patient belongs to
            // another tenant (defensive; should not happen).
            let patientAllergies = [];
            try { patientAllergies = await getPatientAllergies(exam.patientId, tenantId); }
            catch (e) { console.error('allergy lookup failed', { name: e && e.name }); }

            rxs.forEach(rx => {
                const allergyWarnings = checkAllergies(rx.medication, '', patientAllergies);
                pending.push({
                    examId:          exam.examId,
                    examDate:        exam.date,
                    patientId:       exam.patientId,
                    patientName:     exam.patientName,
                    doctorName:      exam.doctorName,
                    prescription:    rx,
                    allergyWarnings,
                    hasAllergyAlert: allergyWarnings.length > 0
                });
            });
        }

        // Sort by date descending
        // 2026-11-30: a record without a date must not crash the whole queue.
        pending.sort((a, b) => String(b.examDate || '').localeCompare(String(a.examDate || '')));
        return res(200, pending);
    }

    // ══════════════════════════════════════════════════════════════════════════
    // DISPENSE
    // ══════════════════════════════════════════════════════════════════════════

    // POST /pharmacy/dispense
    if (method === 'POST' && path.endsWith('/dispense')) {
        // Idempotency (Phase D)
        const cid = getClientRequestId(event);
        const cachedResp = await checkIdempotency(cid);
        if (cachedResp) return cachedResp;

        const body  = JSON.parse(event.body || '{}');
        const actor = getActor(event);
        const now   = new Date().toISOString();

        if (!body.examId)         return err(400, 'examId is required');
        if (!body.prescriptionId) return err(400, 'prescriptionId is required');
        if (!body.medId)          return err(400, 'medId is required — select the inventory medication');
        if (!body.quantityDispensed) return err(400, 'quantityDispensed is required');

        // Get exam and find prescription. Step 2d-4 — exam must be ours.
        const exam = await db.send(new GetCommand({ TableName: TABLE_NAME, Key: { PK: `EXAM#${body.examId}`, SK: 'PROFILE' } }));
        if (!exam.Item) return err(404, 'Examination not found');
        assertRowTenant(exam.Item, tenantId, { notFoundMessage: 'Examination not found' });

        const rxIndex = (exam.Item.prescriptions || []).findIndex(rx => rx.id === body.prescriptionId);
        if (rxIndex === -1) return err(404, 'Prescription not found in this examination');

        const rx = exam.Item.prescriptions[rxIndex];
        if (rx.status === 'dispensed') return err(409, 'This prescription has already been dispensed');
        if (rx.status === 'cancelled') return err(409, 'This prescription has been cancelled');

        // Check inventory. Step 2d-4 — inventory row must be ours.
        const inv = await db.send(new GetCommand({ TableName: TABLE_NAME, Key: { PK: `MED#${body.medId}`, SK: 'INVENTORY' } }));
        if (!inv.Item) return err(404, 'Medication not found in inventory');
        assertRowTenant(inv.Item, tenantId, { notFoundMessage: 'Medication not found in inventory' });
        if (inv.Item.stockQty < body.quantityDispensed) {
            return err(409, `Insufficient stock. Available: ${inv.Item.stockQty}, Requested: ${body.quantityDispensed}`);
        }

        // Allergy check. 2026-11-30: fails CLOSED — if the check cannot run, nothing
        // is dispensed (it used to skip silently and dispense unchecked).
        let allergyWarnings = [];
        try {
            const allergies = await getPatientAllergies(exam.Item.patientId, tenantId);
            const med = await db.send(new GetCommand({ TableName: TABLE_NAME, Key: { PK: `MED#${body.medId}`, SK: 'PROFILE' } }));
            const medOk = med.Item && med.Item.tenantId === tenantId;
            // Check against the catalogue names AND what the doctor prescribed.
            allergyWarnings = checkAllergies(
                [medOk ? med.Item.name : '', inv.Item.medName, rx.medication].filter(Boolean).join(' '),
                medOk ? med.Item.genericName : '', allergies);
        } catch (e) {
            console.error('allergy check failed', { name: e && e.name });
            return err(503, 'The allergy check could not run, so nothing was dispensed. Please try again.');
        }

        // If allergy warning and override not confirmed — return warning for frontend to show
        if (allergyWarnings.length > 0 && !body.allergyOverrideConfirmed) {
            return res(200, { requiresAllergyConfirmation: true, allergyWarnings, message: 'Allergy alert — confirm override to proceed' });
        }

        // #4/#9 — overriding an allergy requires the doctor-approved document.
        if (allergyWarnings.length > 0 && body.allergyOverrideConfirmed && !body.approvalDocumentKey) {
            return err(400, 'A doctor-approved document is required to override the allergy and dispense.');
        }

        // Create dispense record
const dispenseId = randomUUID();
const dispensedByEmail = body.dispensedByEmail || actor.email;
const dispensedByName  = body.dispensedByName  || actor.name;

const dispense = {
    PK:                  `DISPENSE#${dispenseId}`,
    SK:                  'PROFILE',
    EntityType:          'DISPENSE',
    tenantId, // Step 2d-4
    dispenseId,
    examId:              body.examId,
    prescriptionId:      body.prescriptionId,
    patientId:           exam.Item.patientId,
    patientName:         exam.Item.patientName,
    doctorName:          exam.Item.doctorName,
    medId:               body.medId,
    medName:             inv.Item.medName,
    quantityDispensed:   body.quantityDispensed,
    unit: inv.Item.unit,
    packUnit:            inv.Item.packUnit || null,
    batchNumber:         inv.Item.batchNumber || null,
    expiryDate:          inv.Item.expiryDate  || null,
    notes:               body.notes           || null,
    allergyWarnings:     allergyWarnings,
    allergyOverridden:   allergyWarnings.length > 0 && body.allergyOverrideConfirmed,
    approvalDocumentKey:  body.approvalDocumentKey  || null,
    approvalDocumentName: body.approvalDocumentName || null,
    dispensedBy:         dispensedByEmail,
    dispensedByName:     dispensedByName,
    dispensedAt:         now,
    prescription: {
        medication: rx.medication,
        dose:       rx.dose,
        frequency:  rx.frequency,
        route:      rx.route,
        duration:   rx.duration
    }
};

        await db.send(new PutCommand({ TableName: TABLE_NAME, Item: dispense }));

        // Deduct stock
        const newQty = inv.Item.stockQty - body.quantityDispensed;
        const adjustment = {
            id: randomUUID(), type: 'dispensed',
            quantity: body.quantityDispensed, delta: -body.quantityDispensed, newQty,
            reason: `Dispensed for ${exam.Item.patientName} — Exam ${body.examId}`,
            actorEmail: actor.email, actorName: actor.name, timestamp: now, dispenseId
        };
        // Step 2d-4 — atomic tenant guards on both follow-up writes.
        {
            const g = mergeTenantCondition(null, tenantId);
            await db.send(new UpdateCommand({
                TableName: TABLE_NAME,
                Key: { PK: `MED#${body.medId}`, SK: 'INVENTORY' },
                UpdateExpression: 'SET #qty = :qty, #lu = :lu, #adj = list_append(if_not_exists(#adj, :empty), :a)',
                ExpressionAttributeNames: { '#qty': 'stockQty', '#lu': 'lastUpdated', '#adj': 'adjustments', ...g.ExpressionAttributeNames },
                ExpressionAttributeValues: { ':qty': newQty, ':lu': now, ':a': [adjustment], ':empty': [], ...g.ExpressionAttributeValues },
                ConditionExpression: g.ConditionExpression
            }));
        }

        // Update prescription status on exam to 'dispensed'
        const updatedPrescriptions = [...exam.Item.prescriptions];
        updatedPrescriptions[rxIndex] = { ...rx, status: 'dispensed', dispensedAt: now, dispenseId };
        {
            const g = mergeTenantCondition(null, tenantId);
            await db.send(new UpdateCommand({
                TableName: TABLE_NAME,
                Key: { PK: `EXAM#${body.examId}`, SK: 'PROFILE' },
                UpdateExpression: 'SET prescriptions = :rx, updatedAt = :ua',
                ExpressionAttributeNames: g.ExpressionAttributeNames,
                ExpressionAttributeValues: { ':rx': updatedPrescriptions, ':ua': now, ...g.ExpressionAttributeValues },
                ConditionExpression: g.ConditionExpression
            }));
        }

        const response = res(201, { dispense, newStock: newQty, allergyWarnings });
        await storeIdempotency(cid, response);
        return response;
    }

    // GET /pharmacy/dispense
    if (method === 'GET' && path.endsWith('/dispense')) {
        const patientId = qs.patientId;
        // Step 2d-4 — always tenant-scope; optionally also filter by patient.
        const filter = patientId ? 'tenantId = :tnt AND patientId = :pid' : 'tenantId = :tnt';
        const values = patientId
            ? { ':et': 'DISPENSE', ':tnt': tenantId, ':pid': patientId }
            : { ':et': 'DISPENSE', ':tnt': tenantId };
        const result = await db.send(new QueryCommand({
            TableName: TABLE_NAME,
            IndexName: 'EntityType-index',
            KeyConditionExpression: 'EntityType = :et',
            FilterExpression: filter,
            ExpressionAttributeValues: values
        }));
        const items = (result.Items || []).sort((a,b) => b.dispensedAt.localeCompare(a.dispensedAt));
        return res(200, items);
    }

    // ══════════════════════════════════════════════════════════════════════════
    // PURCHASE ORDERS
    // ══════════════════════════════════════════════════════════════════════════

    // GET /pharmacy/purchase-orders
    if (method === 'GET' && path.endsWith('/purchase-orders')) {
        // Step 2d-4 — tenant scope.
        const result = await db.send(new QueryCommand({
            TableName: TABLE_NAME,
            IndexName: 'EntityType-index',
            KeyConditionExpression: 'EntityType = :et',
            FilterExpression: 'tenantId = :tnt',
            ExpressionAttributeValues: { ':et': 'PURCHASE_ORDER', ':tnt': tenantId }
        }));
        const items = (result.Items || []).sort((a,b) => b.createdAt.localeCompare(a.createdAt));
        return res(200, items);
    }

    // POST /pharmacy/purchase-orders
    if (method === 'POST' && path.endsWith('/purchase-orders')) {
        const cid = getClientRequestId(event);
        const cachedResp = await checkIdempotency(cid);
        if (cachedResp) return cachedResp;
        const body  = JSON.parse(event.body || '{}');
        const actor = getActor(event);
        const now   = new Date().toISOString();

        if (!body.items || !Array.isArray(body.items) || body.items.length === 0)
            return err(400, 'items array is required and must not be empty');

        for (const item of body.items) {
            if (!item.medId)    return err(400, 'Each item must have a medId');
            if (!item.medName)  return err(400, 'Each item must have a medName');
            if (!item.quantity) return err(400, 'Each item must have a quantity');
            if (!item.unitCost) return err(400, 'Each item must have a unitCost');
        }

        const id = randomUUID();
        const poItems = body.items.map(item => ({
            ...item,
            id:        randomUUID(),
            totalCost: item.quantity * item.unitCost,
            received:  0
        }));

        const totalCost = poItems.reduce((sum, i) => sum + i.totalCost, 0);

        const po = {
            PK:           `PO#${id}`,
            SK:           'PROFILE',
            EntityType:   'PURCHASE_ORDER',
            tenantId, // Step 2d-4
            poId:         id,
            poNumber:     `PO-${Date.now()}`,
            status:       'draft',   // draft | submitted | ordered | partially_received | received | cancelled
            supplier:     body.supplier     || null,
            notes:        body.notes        || null,
            expectedDate: body.expectedDate || null,
            items:        poItems,
            totalCost,
            currency:     body.currency || 'QAR',
            createdBy:    actor.email,
            createdByName:actor.name,
            createdAt:    now,
            // Avoid updatedAt: null — fails dataClass-index GSI validation (S required).
            // (submittedAt/orderedAt/receivedAt may stay null — they're not GSI keys.)
            updatedAt:    now,
            submittedAt:  null,
            orderedAt:    null,
            receivedAt:   null
        };

        await db.send(new PutCommand({ TableName: TABLE_NAME, Item: po }));
        const response = res(201, po);
        await storeIdempotency(cid, response);
        return response;
    }

    // PATCH /pharmacy/purchase-orders/{poId}
    if (method === 'PATCH' && path.includes('/purchase-orders/') && params.poId) {
        const cid = getClientRequestId(event);
        const cachedResp = await checkIdempotency(cid);
        if (cachedResp) return cachedResp;
        const body  = JSON.parse(event.body || '{}');
        const poId  = params.poId;
        const actor = getActor(event);
        const now   = new Date().toISOString();

        const existing = await db.send(new GetCommand({ TableName: TABLE_NAME, Key: { PK: `PO#${poId}`, SK: 'PROFILE' } }));
        if (!existing.Item) return err(404, 'Purchase order not found');
        // Step 2d-4 — tenant guard.
        assertRowTenant(existing.Item, tenantId, { notFoundMessage: 'Purchase order not found' });
        const po = existing.Item;

        const validTransitions = {
            draft:               ['submitted','cancelled'],
            submitted:           ['ordered','cancelled'],
            ordered:             ['partially_received','received','cancelled'],
            partially_received:  ['received','cancelled']
        };

        if (body.status && body.status !== po.status) {
            const allowed = validTransitions[po.status] || [];
            if (!allowed.includes(body.status)) {
                return err(409, `Cannot transition from ${po.status} to ${body.status}`);
            }
        }

        const expParts = ['#updatedAt = :ua'];
        const names    = { '#updatedAt': 'updatedAt' };
        const values   = { ':ua': now };

        const updatable = ['status','supplier','notes','expectedDate','items','currency'];
        updatable.forEach(f => {
            if (body[f] !== undefined) {
                expParts.push(`#${f} = :${f}`);
                names[`#${f}`]  = f;
                values[`:${f}`] = body[f];
            }
        });

        // Timestamp fields per status
        if (body.status === 'submitted')          { expParts.push('#submittedAt = :sa'); names['#submittedAt'] = 'submittedAt'; values[':sa'] = now; }
        if (body.status === 'ordered')            { expParts.push('#orderedAt = :oa');   names['#orderedAt']   = 'orderedAt';   values[':oa'] = now; }
        if (body.status === 'received')           { expParts.push('#receivedAt = :ra');  names['#receivedAt']  = 'receivedAt';  values[':ra'] = now; }

        // Step 2d-4 — atomic tenant guard on PO write.
        {
            const g = mergeTenantCondition(null, tenantId);
            await db.send(new UpdateCommand({
                TableName:                 TABLE_NAME,
                Key:                       { PK: `PO#${poId}`, SK: 'PROFILE' },
                UpdateExpression:          `SET ${expParts.join(', ')}`,
                ExpressionAttributeNames:  { ...names, ...g.ExpressionAttributeNames },
                ExpressionAttributeValues: { ...values, ...g.ExpressionAttributeValues },
                ConditionExpression:       g.ConditionExpression
            }));
        }

        // If status = received, auto-update inventory for each item.
        if (body.status === 'received' && body.items) {
            for (const item of body.items) {
                if (!item.medId || !item.received) continue;
                const inv = await db.send(new GetCommand({ TableName: TABLE_NAME, Key: { PK: `MED#${item.medId}`, SK: 'INVENTORY' } }));
                if (!inv.Item) continue;
                if (inv.Item.tenantId !== tenantId) continue; // Step 2d-4 skip cross-tenant
                const newQty = (inv.Item.stockQty || 0) + item.received;
                const adjustment = {
                    id: randomUUID(), type: 'received',
                    quantity: item.received, delta: item.received, newQty,
                    reason: `Received from PO ${po.poNumber}`,
                    batchNumber: item.batchNumber || null,
                    expiryDate:  item.expiryDate  || null,
                    actorEmail: actor.email, actorName: actor.name, timestamp: now, poId
                };
                const g = mergeTenantCondition(null, tenantId);
                await db.send(new UpdateCommand({
                    TableName: TABLE_NAME,
                    Key: { PK: `MED#${item.medId}`, SK: 'INVENTORY' },
                    UpdateExpression: 'SET #qty = :qty, #lu = :lu, #adj = list_append(if_not_exists(#adj, :empty), :a), #batch = :batch, #expiry = :expiry',
                    ExpressionAttributeNames: { '#qty': 'stockQty', '#lu': 'lastUpdated', '#adj': 'adjustments', '#batch': 'batchNumber', '#expiry': 'expiryDate', ...g.ExpressionAttributeNames },
                    ExpressionAttributeValues: { ':qty': newQty, ':lu': now, ':a': [adjustment], ':empty': [], ':batch': item.batchNumber || inv.Item.batchNumber || null, ':expiry': item.expiryDate || inv.Item.expiryDate || null, ...g.ExpressionAttributeValues },
                    ConditionExpression: g.ConditionExpression
                }));
            }
        }

        const updated = await db.send(new GetCommand({ TableName: TABLE_NAME, Key: { PK: `PO#${poId}`, SK: 'PROFILE' } }));
        assertRowTenant(updated.Item, tenantId, { notFoundMessage: 'Purchase order not found' });
        const response = res(200, updated.Item);
        await storeIdempotency(cid, response);
        return response;
    }

    // ══════════════════════════════════════════════════════════════════════════
    // ALERTS
    // ══════════════════════════════════════════════════════════════════════════

    // GET /pharmacy/alerts
    if (method === 'GET' && path.endsWith('/alerts')) {
        // Step 2d-4 — only this tenant's inventory.
        const invResult = await db.send(new QueryCommand({
            TableName: TABLE_NAME,
            IndexName: 'EntityType-index',
            KeyConditionExpression: 'EntityType = :et',
            FilterExpression: 'tenantId = :tnt',
            ExpressionAttributeValues: { ':et': 'INVENTORY', ':tnt': tenantId }
        }));

        const alerts = [];
        for (const inv of (invResult.Items || [])) {
            const med = await db.send(new GetCommand({ TableName: TABLE_NAME, Key: { PK: `MED#${inv.medId}`, SK: 'PROFILE' } }));
            if (med.Item && med.Item.tenantId !== tenantId) med.Item = null; // skip cross-tenant
            const reorderPoint = med.Item?.reorderPoint || 10;
            const daysToExpiry = daysUntil(inv.expiryDate);

            if (inv.stockQty === 0) {
                alerts.push({ type: 'out_of_stock', severity: 'critical', medId: inv.medId, medName: inv.medName, stockQty: inv.stockQty, reorderPoint, message: `${inv.medName} is out of stock` });
            } else if (inv.stockQty <= reorderPoint) {
                alerts.push({ type: 'low_stock', severity: 'warning', medId: inv.medId, medName: inv.medName, stockQty: inv.stockQty, reorderPoint, message: `${inv.medName} is below reorder point (${inv.stockQty} remaining, reorder at ${reorderPoint})` });
            }

            if (daysToExpiry !== null && daysToExpiry <= 0) {
                alerts.push({ type: 'expired', severity: 'critical', medId: inv.medId, medName: inv.medName, expiryDate: inv.expiryDate, daysToExpiry, message: `${inv.medName} has expired (${inv.expiryDate})` });
            } else if (daysToExpiry !== null && daysToExpiry <= 30) {
                alerts.push({ type: 'expiring_soon', severity: 'warning', medId: inv.medId, medName: inv.medName, expiryDate: inv.expiryDate, daysToExpiry, message: `${inv.medName} expires in ${daysToExpiry} days (${inv.expiryDate})` });
            }
        }

        alerts.sort((a,b) => (a.severity === 'critical' ? -1 : 1));
        return res(200, { count: alerts.length, alerts });
    }

    return err(400, 'Unknown pharmacy route');
    } catch (e) {
        if (e && e.statusCode === 404) {
            if (e.crossTenantAttempt) {
                console.warn('cross-tenant attempt', { path, by: event.requestContext?.authorizer?.jwt?.claims?.email });
            }
            return err(404, e.message || 'Not found');
        }
        console.error('akwadona-pharmacy error:', e);
        return err(500, e.message || 'Internal error');
    }
};// hash-bust 2026-06-21T13:57:58.1016493+03:00
// hash-bust 2026-06-21T14:07:44.7504132+03:00
// hash-bust 2026-06-21T14:14:23.7665133+03:00
// hash-bust 2026-06-21T14:28:24.0064697+03:00
// hash-bust 2d-4 2026-06-22T10:12:07.3705068+03:00
// hash-bust phase1 2026-06-23T12:29:38.1273700+03:00
