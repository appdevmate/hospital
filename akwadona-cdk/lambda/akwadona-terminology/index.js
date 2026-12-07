'use strict';
/**
 * Akwadona — clinical terminology service (2026-11-30).
 *
 *   GET /terminology/icd10?q=fever&limit=20     search ICD-10-CM diagnoses
 *   GET /terminology/loinc?q=cbc&limit=20       search LOINC orderable lab tests
 *   GET /terminology/icd10/R50.9                look one code up (exact)
 *
 * Data: data/icd10cm.json.gz and data/loinc.json.gz, built from the OFFICIAL
 * files by scripts/terminology/build-catalog.js (see that file for sources and
 * licences). If they are missing, the small built-in demo lists are used and
 * every answer says `demo: true`, so the screen can label it.
 *
 * No patient data passes through here: the query is a clinical term. Staff JWT
 * required (API Gateway authorizer). Answers are cacheable for an hour.
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { index, search, bare } = require('./search');

const CATALOGS = {
    icd10: { file: 'icd10cm.json.gz', demo: 'demo-icd10.json' },
    loinc: { file: 'loinc.json.gz',   demo: 'demo-loinc.json' }
};

const cache = {};
function load(name) {
    if (cache[name]) return cache[name];
    const def = CATALOGS[name];
    const official = path.join(__dirname, 'data', def.file);
    let doc;
    if (fs.existsSync(official)) {
        doc = JSON.parse(zlib.gunzipSync(fs.readFileSync(official)).toString('utf8'));
    } else {
        doc = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', def.demo), 'utf8'));
    }
    const entries = doc.entries || [];
    // Common diagnoses rank first among equally good matches (icd-common.js).
    if (name === 'icd10') {
        const common = new Map(require('./icd-common').map((c, i) => [c, i + 1]));
        for (const e of entries) if (!e.rank && common.has(e.code)) e.rank = common.get(e.code);
    }
    const byCode = new Map(entries.map((e) => [bare(e.code), e]));
    cache[name] = { meta: doc.meta || {}, entries, idx: index(entries), byCode };
    return cache[name];
}

const HEADERS = { 'Content-Type': 'application/json', 'Cache-Control': 'private, max-age=3600' };
const res = (statusCode, body, headers) => ({ statusCode, headers: Object.assign({}, HEADERS, headers || {}), body: JSON.stringify(body) });
const err = (statusCode, message) => res(statusCode, { error: message }, { 'Cache-Control': 'no-store' });

function claimsOf(event) {
    const a = (event && event.requestContext && event.requestContext.authorizer) || {};
    return (a.jwt ? a.jwt.claims : a.claims) || {};
}

exports.handler = async (event) => {
    const method = (event.requestContext && event.requestContext.http && event.requestContext.http.method) || event.httpMethod;
    if (method === 'OPTIONS') return res(204, {});
    if (method !== 'GET') return err(405, 'Method not allowed');

    // Staff only: a verified token with a hospital or the operator role.
    const c = claimsOf(event);
    const tenantId = c.tenantId || c['custom:tenantId'];
    if (!(tenantId && tenantId !== 'UNASSIGNED') && c.role !== 'operator') return err(403, 'Forbidden');

    const parts = String(event.rawPath || event.path || '').split('/').filter(Boolean);   // terminology, icd10, [code]
    const name = parts[1];
    if (!CATALOGS[name]) return err(404, 'Unknown catalogue. Use icd10 or loinc.');
    const cat = load(name);
    const meta = Object.assign({ catalog: name, demo: false }, cat.meta);

    if (parts[2]) {
        const code = decodeURIComponent(parts[2]);
        if (code.length > 20) return err(400, 'Code too long');
        const hit = cat.byCode.get(bare(code));
        return hit ? res(200, { catalog: meta, item: hit }) : err(404, 'Code not found in ' + (meta.name || name));
    }

    const qs = event.queryStringParameters || {};
    const q = String(qs.q || '');
    if (q.length > 100) return err(400, 'Search text too long (max 100 characters)');
    const items = search(cat.idx, q, qs.limit, name);
    return res(200, { catalog: meta, items });
};

// For tests.
exports._reset = () => { for (const k of Object.keys(cache)) delete cache[k]; };
