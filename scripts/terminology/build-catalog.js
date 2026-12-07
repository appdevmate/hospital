#!/usr/bin/env node
'use strict';
/**
 * Build the clinical code catalogues for the terminology service (2026-11-30).
 *
 *   node scripts/terminology/build-catalog.js --icd  <icd10cm zip or order .txt>
 *                                             [--loinc <Loinc zip or Loinc.csv>]
 *
 * SOURCES AND LICENCES — download them yourself, the script never fetches or
 * accepts anything on your behalf:
 *
 *   ICD-10-CM  CMS "Code Descriptions in Tabular Order" (ZIP), e.g.
 *              https://www.cms.gov/files/zip/2027-code-descriptions-tabular-order.zip
 *              (page: https://www.cms.gov/medicare/coding-billing/icd-10-codes).
 *              US government work, public domain. Re-run each year (1 October)
 *              and for the April update.
 *
 *   LOINC      https://loinc.org/downloads/ — free account, you accept the LOINC
 *              licence, download the "LOINC Table File (CSV)". Free to use; the
 *              copyright notice below must be shown wherever LOINC content is
 *              shown (the service returns it and the screen displays it).
 *
 * Output (replaces the demo lists; the Lambda picks them up on next deploy):
 *   akwadona-cdk/lambda/akwadona-terminology/data/icd10cm.json.gz
 *   akwadona-cdk/lambda/akwadona-terminology/data/loinc.json.gz
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const OUT = path.resolve(__dirname, '..', '..', 'akwadona-cdk', 'lambda', 'akwadona-terminology', 'data');
const LOINC_NOTICE = 'This material contains content from LOINC® (http://loinc.org). LOINC is copyright © Regenstrief Institute, Inc. ' +
    'and the Logical Observation Identifiers Names and Codes (LOINC) Committee and is available at no cost under the license at ' +
    'http://loinc.org/license. LOINC® is a registered United States trademark of Regenstrief Institute, Inc.';

// ── Minimal ZIP reader (stored + deflate; what CMS and Regenstrief use) ───────
function readZipEntry(zipPath, matcher) {
    const buf = fs.readFileSync(zipPath);
    let eocd = -1;
    for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
        if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error(`${zipPath}: not a ZIP file`);
    const count = buf.readUInt16LE(eocd + 10);
    let p = buf.readUInt32LE(eocd + 16);
    const names = [];
    for (let n = 0; n < count; n++) {
        if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('ZIP central directory is damaged');
        const method = buf.readUInt16LE(p + 10);
        const csize = buf.readUInt32LE(p + 20);
        const nlen = buf.readUInt16LE(p + 28), elen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32);
        const local = buf.readUInt32LE(p + 42);
        const name = buf.toString('utf8', p + 46, p + 46 + nlen);
        names.push(name);
        if (matcher(name)) {
            const lnlen = buf.readUInt16LE(local + 26), lelen = buf.readUInt16LE(local + 28);
            const data = buf.subarray(local + 30 + lnlen + lelen, local + 30 + lnlen + lelen + csize);
            const raw = method === 0 ? data : method === 8 ? zlib.inflateRawSync(data) : null;
            if (!raw) throw new Error(`${name}: unsupported ZIP compression ${method}`);
            return { name, text: raw.toString('utf8') };
        }
        p += 46 + nlen + elen + clen;
    }
    throw new Error(`${zipPath}: expected file not found. It contains: ${names.slice(0, 15).join(', ')}`);
}

function readSource(file, matcher) {
    if (/\.zip$/i.test(file)) return readZipEntry(file, matcher);
    return { name: path.basename(file), text: fs.readFileSync(file, 'utf8') };
}

// ── ICD-10-CM order file (fixed width, per the CMS file layout) ──────────────
//   1-5 order no · 7-13 code · 15 "1" = valid for coding (billable), "0" = header
//   17-76 short description · 78- long description
function parseIcd(text) {
    const entries = [];
    for (const line of text.split(/\r?\n/)) {
        if (line.length < 17) continue;
        const raw = line.slice(6, 13).trim();
        const billable = line[14] === '1';
        if (!billable || !/^[A-Z][0-9A-Z]{2,6}$/.test(raw)) continue;
        const code = raw.length > 3 ? `${raw.slice(0, 3)}.${raw.slice(3)}` : raw;
        const short = line.slice(16, 76).trim();
        const long = line.slice(77).trim() || short;
        const e = { code, display: long };
        if (short && short.toLowerCase() !== long.toLowerCase()) e.synonyms = [short];
        entries.push(e);
    }
    return entries;
}

// ── LOINC table (CSV with quoted fields) ─────────────────────────────────────
function parseCsv(text) {
    const rows = []; let row = []; let f = ''; let q = false;
    for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (q) {
            if (ch === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; }
            else f += ch;
        } else if (ch === '"') q = true;
        else if (ch === ',') { row.push(f); f = ''; }
        else if (ch === '\n') { row.push(f.replace(/\r$/, '')); rows.push(row); row = []; f = ''; }
        else f += ch;
    }
    if (f || row.length) { row.push(f); rows.push(row); }
    return rows;
}

function parseLoinc(text) {
    const rows = parseCsv(text);
    const head = rows.shift().map((h) => h.trim().toUpperCase());
    const col = (n) => { const i = head.indexOf(n); if (i < 0) throw new Error(`Loinc.csv: column ${n} missing — is this the LOINC Table File?`); return i; };
    const opt = (n) => head.indexOf(n);
    const C = { num: col('LOINC_NUM'), long: col('LONG_COMMON_NAME'), status: col('STATUS'), classtype: col('CLASSTYPE'),
        short: opt('SHORTNAME'), consumer: opt('CONSUMER_NAME'), orderObs: opt('ORDER_OBS'), related: opt('RELATEDNAMES2'),
        units: opt('EXAMPLE_UCUM_UNITS'), orderRank: opt('COMMON_ORDER_RANK'), testRank: opt('COMMON_TEST_RANK') };
    const get = (r, i) => (i >= 0 ? (r[i] || '').trim() : '');
    const entries = [];
    for (const r of rows) {
        if (r.length < 3) continue;
        if (get(r, C.status) !== 'ACTIVE' || get(r, C.classtype) !== '1') continue;          // active laboratory terms
        const oo = get(r, C.orderObs);
        const orderRank = parseInt(get(r, C.orderRank), 10) || 0;
        if (C.orderObs >= 0 && !/^(Order|Both)$/i.test(oo) && !orderRank) continue;          // orderable tests and panels
        const syn = [get(r, C.short), get(r, C.consumer)]
            .concat(get(r, C.related).split(';').map((s) => s.trim()).slice(0, 15))
            .filter((s, i, a) => s && a.indexOf(s) === i);
        const e = { code: get(r, C.num), display: get(r, C.long) };
        if (syn.length) e.synonyms = syn;
        const unit = get(r, C.units); if (unit) e.unit = unit;
        const rank = orderRank || parseInt(get(r, C.testRank), 10) || 0; if (rank) e.rank = rank;
        entries.push(e);
    }
    return entries;
}

function write(file, meta, entries) {
    fs.mkdirSync(OUT, { recursive: true });
    const doc = { meta: Object.assign(meta, { demo: false, count: entries.length, builtAt: new Date().toISOString() }), entries };
    const gz = zlib.gzipSync(Buffer.from(JSON.stringify(doc)), { level: 9 });
    fs.writeFileSync(path.join(OUT, file), gz);
    console.log(`  ${file}: ${entries.length} codes, ${(gz.length / 1048576).toFixed(1)} MB`);
}

function arg(name) { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : null; }

function main() {
    const icd = arg('--icd'), loinc = arg('--loinc');
    if (!icd && !loinc) {
        console.log('Usage: node scripts/terminology/build-catalog.js --icd <icd10cm zip|order.txt> [--loinc <Loinc zip|Loinc.csv>]');
        process.exit(1);
    }
    if (icd) {
        // The full order file only (icd10cm_order_2027.txt), never the addenda file.
        const src = readSource(icd, (n) => /^icd10cm[-_]order[-_](april[-_])?20\d\d\.txt$/i.test(path.basename(n)));
        const year = (src.name.match(/(20\d\d)/) || [])[1] || (path.basename(icd).match(/(20\d\d)/) || [])[1] || '';
        const entries = parseIcd(src.text);
        if (entries.length < 1000) throw new Error(`${src.name}: only ${entries.length} codes parsed — is this the "Code Descriptions in Tabular Order" file?`);
        write('icd10cm.json.gz', {
            name: 'ICD-10-CM', version: arg('--icd-version') || (year ? `FY${year}` : 'unknown'),
            source: `CMS ${src.name}`, notice: 'ICD-10-CM (CDC/NCHS, CMS) — US public domain.'
        }, entries);
    }
    if (loinc) {
        // The full table (LoincTable/Loinc.csv), not the smaller PanelsAndForms copy.
        const src = readSource(loinc, (n) => /(^|\/)LoincTable\/Loinc\.csv$/i.test(n));
        const ver = arg('--loinc-version') || (path.basename(loinc).match(/(\d+\.\d+)/) || [])[1] || 'unknown';
        const entries = parseLoinc(src.text);
        if (entries.length < 500) throw new Error(`${src.name}: only ${entries.length} lab terms parsed — is this the LOINC Table File?`);
        write('loinc.json.gz', { name: 'LOINC', version: ver, source: `Regenstrief ${src.name}`, notice: LOINC_NOTICE }, entries);
    }
    console.log('Done. Deploy AkwadonaModulesStack to publish the catalogues.');
}

if (require.main === module) {
    try { main(); } catch (e) { console.error('ERROR: ' + e.message); process.exit(1); }
}
module.exports = { parseIcd, parseLoinc, parseCsv, readZipEntry, LOINC_NOTICE };
