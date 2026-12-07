'use strict';
/**
 * In-memory stand-ins for the AWS SDK, so module Lambdas can be exercised on
 * a laptop with no AWS account, no network and no cost.
 *
 *   const mock = require('./mock-aws');
 *   mock.install();                       // BEFORE requiring any Lambda
 *   mock.seedTenant('T_a', 'alpha');
 *   const { handler } = require('../../akwadona-cdk/lambda/akwadona-outpatient');
 *
 * What is faked:
 *   DynamoDB   Get / Put / Query / Update against one in-memory table, with the
 *              subset of expression syntax the module kit and helpers use
 *   KMS        GenerateDataKey / Decrypt / GenerateMac — real AES/HMAC maths,
 *              fake key custody (the "wrapped" key is reversible in-process)
 *   SES v2     SendEmail — captured in mock.sentEmails
 *   CloudWatch PutMetricData — ignored
 */
const Module = require('module');
const crypto = require('crypto');

const table = new Map();                 // "PK|SK" -> item
const sentEmails = [];
const kmsCalls = { GenerateDataKey: 0, Decrypt: 0, GenerateMac: 0 };
const k = (PK, SK) => `${PK}|${SK}`;
const clone = (o) => (o === undefined ? o : JSON.parse(JSON.stringify(o)));

// ── Expression evaluation (subset) ───────────────────────────────────────────
function resolver(names, values) {
    const name = (tok) => (tok.startsWith('#') ? (names || {})[tok] : tok);
    const val  = (tok) => (values || {})[tok];
    return { name, val };
}
function evalCondition(expr, item, names, values) {
    if (!expr) return true;
    const { name, val } = resolver(names, values);
    const it = item || {};
    let e = expr;
    // Protect BETWEEN's AND.
    e = e.replace(/(\S+)\s+BETWEEN\s+(:\w+)\s+AND\s+(:\w+)/g, '$1 __BETWEEN__ $2 $3');
    return e.split(/\s+AND\s+/).every(clause => {
        const c = clause.trim();
        let m;
        // "(a OR b)" inside an AND list (2026-11-30, appointments doctor filter).
        if ((m = c.match(/^\((.+)\)$/)) && /\s+OR\s+/.test(m[1])) {
            return m[1].split(/\s+OR\s+/).some(part => evalCondition(part.trim(), it, names, values));
        }
        if ((m = c.match(/^attribute_not_exists\(\s*(\S+?)\s*\)$/))) return it[name(m[1])] === undefined;
        if ((m = c.match(/^attribute_exists\(\s*(\S+?)\s*\)$/)))     return it[name(m[1])] !== undefined;
        if ((m = c.match(/^begins_with\(\s*(\S+?)\s*,\s*(:\w+)\s*\)$/))) return String(it[name(m[1])] || '').startsWith(val(m[2]));
        if ((m = c.match(/^(\S+)\s+__BETWEEN__\s+(:\w+)\s+(:\w+)$/))) { const v = it[name(m[1])]; return v !== undefined && v >= val(m[2]) && v <= val(m[3]); }
        if ((m = c.match(/^(\S+)\s*(=|<>|<=|>=|<|>)\s*(:\w+)$/))) {
            const a = it[name(m[1])], b = val(m[3]);
            switch (m[2]) {
                case '=':  return a === b;
                case '<>': return a !== b;
                case '<=': return a !== undefined && a <= b;
                case '>=': return a !== undefined && a >= b;
                case '<':  return a !== undefined && a < b;
                case '>':  return a !== undefined && a > b;
            }
        }
        throw new Error(`mock-aws: unsupported condition clause: "${c}"`);
    });
}
function conditionalFail() { const e = new Error('The conditional request failed'); e.name = 'ConditionalCheckFailedException'; return e; }

// ── Fake DynamoDB document client ────────────────────────────────────────────
class Cmd { constructor(input) { this.input = input; } }
class GetCommand extends Cmd {}
class PutCommand extends Cmd {}
class QueryCommand extends Cmd {}
class UpdateCommand extends Cmd {}
class DeleteCommand extends Cmd {}
class BatchGetCommand extends Cmd {}
class BatchWriteCommand extends Cmd {}
class ScanCommand extends Cmd {}

const docClient = {
    async send(cmd) {
        const i = cmd.input;
        if (cmd instanceof GetCommand) return { Item: clone(table.get(k(i.Key.PK, i.Key.SK))) };
        if (cmd instanceof PutCommand) {
            const existing = table.get(k(i.Item.PK, i.Item.SK));
            if (!evalCondition(i.ConditionExpression, existing, i.ExpressionAttributeNames, i.ExpressionAttributeValues)) throw conditionalFail();
            table.set(k(i.Item.PK, i.Item.SK), clone(i.Item));
            return {};
        }
        if (cmd instanceof DeleteCommand) { table.delete(k(i.Key.PK, i.Key.SK)); return {}; }
        if (cmd instanceof QueryCommand) {
            const { name, val } = resolver(i.ExpressionAttributeNames, i.ExpressionAttributeValues);
            const keyClauses = i.KeyConditionExpression.split(/\s+AND\s+/).map(c => {
                let m = c.trim().match(/^(\S+)\s*=\s*(:\w+)$/);
                if (m) return (it) => it[name(m[1])] === val(m[2]);
                m = c.trim().match(/^begins_with\(\s*(\S+?)\s*,\s*(:\w+)\s*\)$/);
                if (m) return (it) => String(it[name(m[1])] || '').startsWith(val(m[2]));
                throw new Error(`mock-aws: unsupported key condition: "${c}"`);
            });
            const items = [...table.values()]
                .filter(it => keyClauses.every(f => f(it)))
                .filter(it => evalCondition(i.FilterExpression, it, i.ExpressionAttributeNames, i.ExpressionAttributeValues));
            if (i.Select === 'COUNT') return { Count: items.length };
            return { Items: clone(items), Count: items.length };
        }
        if (cmd instanceof UpdateCommand) {
            const key = k(i.Key.PK, i.Key.SK);
            const existing = table.get(key);
            if (!evalCondition(i.ConditionExpression, existing, i.ExpressionAttributeNames, i.ExpressionAttributeValues)) throw conditionalFail();
            const it = existing ? clone(existing) : { PK: i.Key.PK, SK: i.Key.SK };
            const { name, val } = resolver(i.ExpressionAttributeNames, i.ExpressionAttributeValues);
            const expr = i.UpdateExpression;
            const add = expr.match(/ADD\s+(\S+)\s+(:\w+)/);
            if (add) it[name(add[1])] = (it[name(add[1])] || 0) + val(add[2]);
            const set = expr.match(/SET\s+(.*?)(?:\s+ADD\s+|$)/s);
            if (set) {
                // split on commas that are not inside parentheses
                const parts = []; let depth = 0, cur = '';
                for (const ch of set[1]) { if (ch === '(') depth++; if (ch === ')') depth--; if (ch === ',' && depth === 0) { parts.push(cur); cur = ''; } else cur += ch; }
                if (cur.trim()) parts.push(cur);
                for (const p of parts) {
                    let m = p.trim().match(/^(\S+)\s*=\s*list_append\(\s*if_not_exists\(\s*(\S+?)\s*,\s*(:\w+)\s*\)\s*,\s*(:\w+)\s*\)$/);
                    if (m) { const base = it[name(m[2])] !== undefined ? it[name(m[2])] : val(m[3]); it[name(m[1])] = base.concat(val(m[4])); continue; }
                    m = p.trim().match(/^(\S+)\s*=\s*(:\w+)$/);
                    if (m) { it[name(m[1])] = val(m[2]); continue; }
                    throw new Error(`mock-aws: unsupported SET clause: "${p.trim()}"`);
                }
            }
            table.set(key, it);
            return { Attributes: clone(it) };
        }
        throw new Error(`mock-aws: unsupported command ${cmd.constructor.name}`);
    }
};

// ── Fake KMS (real maths, in-process key custody) ────────────────────────────
class GenerateDataKeyCommand extends Cmd {}
class DecryptCommand extends Cmd {}
class GenerateMacCommand extends Cmd {}
class KMSClient {
    async send(cmd) {
        const i = cmd.input;
        if (cmd instanceof GenerateDataKeyCommand) {
            kmsCalls.GenerateDataKey++;
            const pt = crypto.randomBytes(32);
            return { Plaintext: pt, CiphertextBlob: Buffer.concat([Buffer.from(`wrapped:${i.KeyId}:`), pt]) };
        }
        if (cmd instanceof DecryptCommand) {
            kmsCalls.Decrypt++;
            const blob = Buffer.from(i.CiphertextBlob);
            const prefix = `wrapped:${i.KeyId}:`;
            if (blob.subarray(0, prefix.length).toString() !== prefix) { const e = new Error('wrong key'); e.name = 'IncorrectKeyException'; throw e; }
            return { Plaintext: blob.subarray(prefix.length) };
        }
        if (cmd instanceof GenerateMacCommand) {
            kmsCalls.GenerateMac++;
            return { Mac: crypto.createHmac('sha256', String(i.KeyId)).update(Buffer.from(i.Message)).digest() };
        }
        throw new Error(`mock-aws: unsupported KMS command ${cmd.constructor.name}`);
    }
}

// ── Fake SES v2 + CloudWatch ─────────────────────────────────────────────────
class SendEmailCommand extends Cmd {}
class SESv2Client { async send(cmd) { if (mockState.sesFails) { const e = new Error('rejected'); e.name = 'MessageRejected'; throw e; } sentEmails.push(clone(cmd.input)); return { MessageId: 'mock' }; } }
class PutMetricDataCommand extends Cmd {}
class CloudWatchClient { async send() { return {}; } }
const mockState = { sesFails: false };

// ── Fake Cognito (patient pool admin calls) ──────────────────────────────────
class AdminCreateUserCommand extends Cmd {}
class AdminDisableUserCommand extends Cmd {}
class AdminEnableUserCommand extends Cmd {}
class AdminDeleteUserCommand extends Cmd {}
class ListUsersCommand extends Cmd {}
class AdminSetUserPasswordCommand extends Cmd {}
class AdminAddUserToGroupCommand extends Cmd {}
const cognitoUsers = new Map();          // username -> { enabled, attributes }
const cognitoCalls = [];
class CognitoIdentityProviderClient {
    async send(cmd) {
        const i = cmd.input; cognitoCalls.push({ op: cmd.constructor.name.replace('Command', ''), input: clone(i) });
        if (cmd instanceof AdminCreateUserCommand) {
            if (i.MessageAction === 'RESEND') { if (!cognitoUsers.has(i.Username)) { const e = new Error('no user'); e.name = 'UserNotFoundException'; throw e; } return { User: { Username: i.Username } }; }
            if (cognitoUsers.has(i.Username)) { const e = new Error('exists'); e.name = 'UsernameExistsException'; throw e; }
            cognitoUsers.set(i.Username, { enabled: true, attributes: Object.fromEntries((i.UserAttributes || []).map(a => [a.Name, a.Value])) });
            return { User: { Username: i.Username } };
        }
        if (cmd instanceof AdminDisableUserCommand) { cognitoUsers.get(i.Username).enabled = false; return {}; }
        if (cmd instanceof AdminEnableUserCommand) { cognitoUsers.get(i.Username).enabled = true; return {}; }
        if (cmd instanceof AdminDeleteUserCommand) { cognitoUsers.delete(i.Username); return {}; }
        // 2026-11-30: staff-user creation (operator console).
        if (cmd instanceof ListUsersCommand) {
            const m = /^(\w+) = "(.*)"$/.exec(i.Filter || '');
            const hits = [...cognitoUsers.entries()].filter(([u, v]) => !m || (m[1] === 'username' ? u === m[2] : v.attributes[m[1]] === m[2]));
            return { Users: hits.slice(0, i.Limit || 60).map(([u, v]) => ({ Username: u, Attributes: Object.entries(v.attributes).map(([Name, Value]) => ({ Name, Value })) })) };
        }
        if (cmd instanceof AdminSetUserPasswordCommand) {
            const p = i.Password || '';
            if (p.length < 12 || !/[a-z]/.test(p) || !/[A-Z]/.test(p) || !/\d/.test(p) || !/[^A-Za-z0-9]/.test(p)) { const e = new Error('Password does not conform to policy'); e.name = 'InvalidPasswordException'; throw e; }
            const u = cognitoUsers.get(i.Username); u.password = p; u.permanent = !!i.Permanent; return {};
        }
        if (cmd instanceof AdminAddUserToGroupCommand) { const u = cognitoUsers.get(i.Username); (u.groups = u.groups || []).push(i.GroupName); return {}; }
        throw new Error(`mock-aws: unsupported Cognito command ${cmd.constructor.name}`);
    }
}

const STUBS = {
    '@aws-sdk/client-dynamodb': { DynamoDBClient: class {} },
    '@aws-sdk/lib-dynamodb': { DynamoDBDocumentClient: { from: () => docClient }, GetCommand, PutCommand, QueryCommand, UpdateCommand, DeleteCommand, BatchGetCommand, BatchWriteCommand, ScanCommand },
    '@aws-sdk/client-kms': { KMSClient, GenerateDataKeyCommand, DecryptCommand, GenerateMacCommand },
    '@aws-sdk/client-sesv2': { SESv2Client, SendEmailCommand },
    '@aws-sdk/client-cloudwatch': { CloudWatchClient, PutMetricDataCommand },
    '@aws-sdk/client-cognito-identity-provider': { CognitoIdentityProviderClient, AdminCreateUserCommand, AdminDisableUserCommand, AdminEnableUserCommand, AdminDeleteUserCommand, ListUsersCommand, AdminSetUserPasswordCommand, AdminAddUserToGroupCommand }
};

let installed = false;
function install() {
    if (installed) return;
    const orig = Module._load;
    Module._load = function (request, ...rest) { return STUBS[request] || orig.call(this, request, ...rest); };
    installed = true;
}

// ── Test fixtures ────────────────────────────────────────────────────────────
function seedTenant(tenantId, slug, extra) {
    table.set(k(`TENANT#${slug}`, 'PROFILE'), Object.assign({
        PK: `TENANT#${slug}`, SK: 'PROFILE', EntityType: 'TENANT', tenantId, slug, displayName: `${slug} hospital`,
        plan: 'enterprise', status: 'active',
        kmsKeyArn: `arn:mock:kms:data:${tenantId}`, kmsHmacKeyArn: `arn:mock:kms:hmac:${tenantId}`
    }, extra || {}));
}
function put(item) { table.set(k(item.PK, item.SK), clone(item)); }
function get(PK, SK) { return clone(table.get(k(PK, SK || 'PROFILE'))); }
function all(entityType) { return [...table.values()].filter(i => !entityType || i.EntityType === entityType).map(clone); }
function reset() { table.clear(); sentEmails.length = 0; mockState.sesFails = false; cognitoUsers.clear(); cognitoCalls.length = 0; Object.keys(kmsCalls).forEach(x => (kmsCalls[x] = 0)); }

/** Build an API Gateway HTTP API v2 event with verified-JWT claims. */
function event(method, path, opts) {
    const o = opts || {};
    const claims = Object.assign({
        email: 'admin@example.test', name: 'Test Admin', tenantId: 'T_a', role: 'tenant_user', 'cognito:groups': ['Admin']
    }, o.claims || {});
    const [rawPath, qs] = path.split('?');
    const query = {};
    if (qs) for (const p of qs.split('&')) { const [a, b] = p.split('='); query[decodeURIComponent(a)] = decodeURIComponent(b || ''); }
    return {
        rawPath, queryStringParameters: Object.keys(query).length ? query : undefined,
        headers: Object.assign({}, o.headers || {}),
        body: o.body === undefined ? undefined : (typeof o.body === 'string' ? o.body : JSON.stringify(o.body)),
        requestContext: { http: { method, sourceIp: '203.0.113.9' }, authorizer: { jwt: { claims } } }
    };
}

module.exports = { install, seedTenant, put, get, all, reset, event, sentEmails, kmsCalls, mockState, table, cognitoUsers, cognitoCalls };
