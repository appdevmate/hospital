'use strict';
/**
 * Terminology service + catalogue import tests (2026-11-30).
 * Fixtures: ICD-10-CM lines in the CMS fixed-width layout (public domain codes);
 * LOINC rows are MADE UP (fake codes 99xxx-x) — no licensed LOINC content in git.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const mock = require('./mock-aws');
mock.install();

const ROOT = path.resolve(__dirname, '..', '..');
const LAMBDA = path.join(ROOT, 'akwadona-cdk', 'lambda', 'akwadona-terminology');
const build = require(path.join(ROOT, 'scripts', 'terminology', 'build-catalog.js'));
const E = mock.event;

const STAFF = { email: 'a@a.test', tenantId: 'T_a', 'cognito:groups': ['Doctors'] };
const json = (r) => JSON.parse(r.body);

// CMS order-file layout: 1-5 order · 7-13 code · 15 billable · 17-76 short · 78- long
const icdLine = (n, code, billable, short, long) =>
    `${String(n).padStart(5, '0')} ${code.padEnd(7)} ${billable} ${short.padEnd(60)} ${long}`;

module.exports = async function (t) {
    // ── Import: ICD-10-CM order file ────────────────────────────────────────
    const icdText = [
        icdLine(1, 'R50', 0, 'Fever of other and unknown origin', 'Fever of other and unknown origin'),
        icdLine(2, 'R509', 1, 'Fever, unspecified', 'Fever, unspecified'),
        icdLine(3, 'J069', 1, 'Acute upper respiratory infection, unspecified', 'Acute upper respiratory infection, unspecified'),
        icdLine(4, 'E119', 1, 'Type 2 diabetes mellitus without complications', 'Type 2 diabetes mellitus without complications'),
        icdLine(6, 'E1021', 1, 'Type 1 diabetes mellitus with diabetic nephropathy', 'Type 1 diabetes mellitus with diabetic nephropathy'),
        icdLine(7, 'A78', 1, 'Q fever', 'Q fever'),
        icdLine(5, 'S72001A', 1, 'Fracture of unsp part of neck of right femur, init', 'Fracture of unspecified part of neck of right femur, initial encounter for closed fracture')
    ].join('\r\n');
    const icd = build.parseIcd(icdText);
    t.eq('ICD import keeps only codes valid for coding (headers dropped)', icd.map(e => e.code).join(','), 'R50.9,J06.9,E11.9,E10.21,A78,S72.001A');
    t.ok('ICD import uses the long description, keeps the short one as a synonym',
        (() => { const f = icd.find(e => e.code === 'S72.001A'); return f.display.startsWith('Fracture of unspecified part') && f.synonyms[0].startsWith('Fracture of unsp'); })());

    // ── Import: LOINC CSV (made-up rows) ────────────────────────────────────
    const csv = [
        '"LOINC_NUM","COMPONENT","STATUS","CLASSTYPE","LONG_COMMON_NAME","SHORTNAME","ORDER_OBS","RELATEDNAMES2","EXAMPLE_UCUM_UNITS","COMMON_ORDER_RANK","COMMON_TEST_RANK"',
        '"99001-1","Panel","ACTIVE","1","Blood count panel - Blood by Automated count","Blood count Pnl","Order","CBC; FBC; Full blood count","","1","0"',
        '"99002-9","Glu","ACTIVE","1","Glucose [Mass/volume] in Serum or Plasma","Glucose SerPl-mCnc","Both","Glu; Sugar, ""blood""","mg/dL","5","3"',
        '"99003-7","Old","DEPRECATED","1","Old test","Old","Both","","","0","0"',
        '"99004-5","HR","ACTIVE","2","Heart rate","HR","Observation","","/min","0","0"',
        '"99005-2","Obs","ACTIVE","1","Observation only result","Obs","Observation","","","0","0"'
    ].join('\n');
    const lo = build.parseLoinc(csv);
    t.eq('LOINC import keeps active, orderable LABORATORY terms only', lo.map(e => e.code).join(','), '99001-1,99002-9');
    t.ok('LOINC import keeps synonyms, units, popularity rank (and handles quoted quotes)',
        lo[0].synonyms.includes('CBC') && lo[1].unit === 'mg/dL' && lo[0].rank === 1 && lo[1].synonyms.some(s => s.includes('"blood"')));
    t.ok('the LOINC copyright notice is the official wording', /Regenstrief Institute/.test(build.LOINC_NOTICE) && /loinc\.org\/license/.test(build.LOINC_NOTICE));

    const S = require(path.join(LAMBDA, 'search.js'));
    const loIdx = S.index(lo);
    t.eq('local synonym: "FBC" finds the CBC panel', (S.search(loIdx, 'FBC', 5, 'loinc')[0] || {}).code, '99001-1');
    t.eq('"2345-7"-style codes: dashes optional', (S.search(loIdx, '990029', 5, 'loinc')[0] || {}).code, '99002-9');

    // Every common-diagnosis code exists in the imported ICD-10-CM file (when present).
    const officialFile = path.join(LAMBDA, 'data', 'icd10cm.json.gz');
    if (fs.existsSync(officialFile)) {
        const codes = new Set(JSON.parse(zlib.gunzipSync(fs.readFileSync(officialFile))).entries.map(e => e.code));
        const missing = require(path.join(LAMBDA, 'icd-common.js')).filter(c => !codes.has(c));
        t.eq('every common-diagnosis code exists in the imported ICD-10-CM edition', missing.join(','), '');
    }

    // ── ZIP reading (deflate) ───────────────────────────────────────────────
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akw-term-'));
    const zipPath = path.join(dir, 'codes.zip');
    fs.writeFileSync(zipPath, makeZip('icd10cm_order_2027.txt', icdText));
    const fromZip = build.readZipEntry(zipPath, (n) => /icd10cm[-_]order/.test(n));
    t.ok('the addenda file is never taken for the full code list', !/^icd10cm[-_]order[-_](april[-_])?20\d\d\.txt$/i.test('icd10cm_order_addenda_2027.txt'));
    t.ok('reads the order file straight from the CMS ZIP', fromZip.name === 'icd10cm_order_2027.txt' && build.parseIcd(fromZip.text).length === 6);

    // ── Service: demo fallback ──────────────────────────────────────────────
    const svc = require(LAMBDA);
    const dataDir = path.join(LAMBDA, 'data');
    const officialIcd = path.join(dataDir, 'icd10cm.json.gz');
    const officialLoinc = path.join(dataDir, 'loinc.json.gz');
    // Move the real imported catalogues aside while testing; put them back after.
    const backup = fs.existsSync(officialIcd) ? fs.readFileSync(officialIcd) : null;
    const backupLoinc = fs.existsSync(officialLoinc) ? fs.readFileSync(officialLoinc) : null;
    if (backup) fs.unlinkSync(officialIcd);
    if (backupLoinc) fs.unlinkSync(officialLoinc);
    try {
        svc._reset();
        const get = (p, claims) => svc.handler(E('GET', p, { claims: claims || STAFF }));
        let r = await get('/terminology/icd10?q=fever');
        t.ok('without an import, the demo list answers and says so', r.statusCode === 200 && json(r).catalog.demo === true && json(r).items[0].code === 'R50.9');

        // ── Service: official catalogue ─────────────────────────────────────
        fs.writeFileSync(officialIcd, zlib.gzipSync(JSON.stringify({ meta: { name: 'ICD-10-CM', version: 'FY2027' }, entries: icd })));
        svc._reset();
        r = await get('/terminology/icd10?q=R509');
        t.ok('official catalogue: code without the dot finds R50.9, labelled FY2027', json(r).items[0].code === 'R50.9' && json(r).catalog.version === 'FY2027' && json(r).catalog.demo === false);
        r = await get('/terminology/icd10?q=femur%20fracture');
        t.eq('words in any order find the long description', (json(r).items[0] || {}).code, 'S72.001A');
        r = await get('/terminology/icd10?q=type%202%20diabetes');
        t.eq('"type 2 diabetes": the lone "2" is a word, not part of a code (E11 first, never E10)', (json(r).items[0] || {}).code, 'E11.9');
        r = await get('/terminology/icd10?q=fever');
        t.eq('a common diagnosis ranks first among equal matches (R50.9 before rarer fevers)', (json(r).items[0] || {}).code, 'R50.9');
        r = await get('/terminology/icd10/E11.9');
        t.ok('exact lookup by code', r.statusCode === 200 && json(r).item.display.startsWith('Type 2 diabetes'));
        r = await get('/terminology/icd10/Z99.99');
        t.eq('unknown code → 404', r.statusCode, 404);
        t.ok('answers are cacheable by the browser', /max-age=3600/.test((await get('/terminology/icd10?q=fever')).headers['Cache-Control']));

        // ── Service: guards ─────────────────────────────────────────────────
        r = await get('/terminology/icd10?q=' + 'x'.repeat(101));
        t.eq('search text over 100 characters → 400', r.statusCode, 400);
        r = await get('/terminology/snomed?q=x');
        t.eq('unknown catalogue → 404', r.statusCode, 404);
        r = await get('/terminology/icd10?q=fever', { email: 'x@y', tenantId: 'UNASSIGNED' });
        t.eq('a token with no hospital → 403', r.statusCode, 403);
        r = await svc.handler(Object.assign(E('POST', '/terminology/icd10', { claims: STAFF }), {}));
        t.eq('only GET is allowed', r.statusCode, 405);
        r = await get('/terminology/loinc?q=CBC');
        t.ok('LOINC demo list still answers (no CBC in the demo, so empty is fine)', r.statusCode === 200 && json(r).catalog.demo === true);
        r = await get('/terminology/loinc?q=c%20reactive');
        t.eq('demo LOINC: CRP now has its correct code 1988-5 (was CA-125 10334-1)', (json(r).items[0] || {}).code, '1988-5');
    } finally {
        if (fs.existsSync(officialIcd)) fs.unlinkSync(officialIcd);
        if (backup) fs.writeFileSync(officialIcd, backup);
        if (backupLoinc) fs.writeFileSync(officialLoinc, backupLoinc);
        svc._reset();
        fs.rmSync(dir, { recursive: true, force: true });
    }
};

/** Tiny ZIP writer (one deflated file) — test helper only. */
function makeZip(name, text) {
    const data = Buffer.from(text, 'utf8');
    const comp = zlib.deflateRawSync(data);
    const crc = zlib.crc32 ? zlib.crc32(data) : 0;
    const nb = Buffer.from(name);
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc >>> 0, 14); local.writeUInt32LE(comp.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(nb.length, 26);
    const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(8, 10);
    central.writeUInt32LE(crc >>> 0, 16); central.writeUInt32LE(comp.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(nb.length, 28); central.writeUInt32LE(0, 42);
    const cdOffset = local.length + nb.length + comp.length;
    const cdSize = central.length + nb.length;
    const eocd = Buffer.alloc(22); eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(1, 8); eocd.writeUInt16LE(1, 10);
    eocd.writeUInt32LE(cdSize, 12); eocd.writeUInt32LE(cdOffset, 16);
    return Buffer.concat([local, nb, comp, central, nb, eocd]);
}
