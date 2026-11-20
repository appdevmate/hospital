const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
const { DynamoDBDocumentClient, UpdateCommand, GetCommand, PutCommand } = require('@aws-sdk/lib-dynamodb');
// Step 2g — per-tenant rate limit.
const throttle = require('./throttle');

const client = new DynamoDBClient({ region: 'us-east-1' });
const dynamo = DynamoDBDocumentClient.from(client);
const TABLE = 'Hospital';

// ── Tenant enforcement (Step 2d) ─────────────────────────────────────────────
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

// ── Idempotency (Phase D) ────────────────────────────────────────────────────
// R-30 fix (2026-11-21): the replay memory is kept per hospital, checked against the caller's
// hospital, and encrypted with the hospital key — see idempotency.js.
const idem = require('./idempotency');
function getClientRequestId(event) { return idem.requestKey(event); }
async function checkIdempotency(cid) { return idem.check(cid); }
async function storeIdempotency(cid, response) { return idem.store(cid, response); }

exports.handler = async (event) => {
    if (event && event._warmup) return { ok: true, warmed: true };

    let tenantId;
    try { tenantId = getTenant(event); }
    catch (e) { return { statusCode: e.statusCode || 403, body: JSON.stringify({ message: e.message }) }; }
  // Step 2g — per-tenant throttle.
  {
    const __role = (event.requestContext?.authorizer?.jwt?.claims || {}).role || 'tenant_user';
    const __tid = (typeof tenantId !== 'undefined') ? tenantId : (event.requestContext?.authorizer?.jwt?.claims || {}).tenantId;
    const __limitResponse = await throttle.precheck(event, { tenantId: __tid, role: __role });
    if (__limitResponse) return __limitResponse;
  }


    const cid = getClientRequestId(event);
    const cached = await checkIdempotency(cid);
    if (cached) return cached;

    try {
        const encodedPatientID = event.pathParameters.patientID;
        const encodedPaymentID = event.pathParameters.paymentID;

        const patientID = decodeURIComponent(encodedPatientID);
        const paymentID = decodeURIComponent(encodedPaymentID);

        const deletedAt = new Date().toISOString(); // current timestamp

        const params = {
            TableName: 'Hospital',
            Key: {
                PK: `PATIENT#${patientID}`,
                SK: `PAYMENT#${paymentID}`
            },
            UpdateExpression: 'SET deletedAt = :deletedAt',
            ExpressionAttributeNames: { '#__tid': 'tenantId' },
            ExpressionAttributeValues: {
                ':deletedAt': deletedAt,
                ':__tid': tenantId
            },
            // Step 2d — tenant boundary enforced at the DB level.
            ConditionExpression: 'attribute_exists(PK) AND #__tid = :__tid'
        };

        await dynamo.send(new UpdateCommand(params));

        const response = {
            statusCode: 200,
            body: JSON.stringify({
                message: `Payment ${paymentID} for patient ${patientID} soft-deleted.`,
                deletedAt
            })
        };
        await storeIdempotency(cid, response);
        return response;
    } catch (error) {
        return {
            statusCode: 500,
            body: JSON.stringify({
                message: "Failed to soft-delete payment",
                error: error.message
            })
        };
    }
};
// hash-bust 2026-06-21T14:28:24.0064697+03:00
