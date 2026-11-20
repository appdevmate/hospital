/* eslint-disable no-console */
/**
 * Sync the master copies in akwadona-cdk/lambda/_shared/ into each Lambda folder.
 *
 * Why we copy instead of `require('../_shared/crypto')`:
 *   CDK packages each Lambda from its own folder with `Code.fromAsset`.
 *   `../_shared/` is NOT inside that package, so a require across folders
 *   fails at run time. A copy gives every Lambda its own sibling file.
 *
 * How targets are found (no hand-kept lists):
 *   A helper is copied into every Lambda folder that ALREADY has a file of
 *   the same name. To give a Lambda a helper for the first time, copy the
 *   file in once by hand (or create an empty file with that name) and this
 *   script keeps it up to date from then on.
 *
 * Run BEFORE every `cdk deploy`:
 *   node scripts/sync-shared-helpers.js            copy
 *   node scripts/sync-shared-helpers.js --check    report drift, change nothing (exit 1 if any)
 */
'use strict';

const fs = require('fs');
const path = require('path');

const LAMBDA_ROOT = path.resolve(__dirname, '..', 'akwadona-cdk', 'lambda');
const SHARED_DIR = path.join(LAMBDA_ROOT, '_shared');
const SKIP_FOLDERS = new Set(['_shared', 'lib', 'node_modules']);
const CHECK_ONLY = process.argv.includes('--check');

const helpers = fs.readdirSync(SHARED_DIR).filter(f => f.endsWith('.js'));
const folders = fs.readdirSync(LAMBDA_ROOT, { withFileTypes: true })
    .filter(d => d.isDirectory() && !SKIP_FOLDERS.has(d.name))
    .map(d => d.name);

let copied = 0, same = 0, drift = 0;
for (const helper of helpers) {
    const master = fs.readFileSync(path.join(SHARED_DIR, helper));
    let targets = 0;
    for (const folder of folders) {
        const dest = path.join(LAMBDA_ROOT, folder, helper);
        if (!fs.existsSync(dest)) continue;
        targets++;
        if (fs.readFileSync(dest).equals(master)) { same++; continue; }
        if (CHECK_ONLY) { drift++; console.log(`  DRIFT  ${folder}/${helper}`); continue; }
        fs.writeFileSync(dest, master);
        copied++;
        console.log(`  synced ${folder}/${helper}`);
    }
    console.log(`${helper.padEnd(18)} ${targets} target folder(s)`);
}

if (CHECK_ONLY) {
    console.log(`\n${same} up to date, ${drift} drifted`);
    process.exit(drift ? 1 : 0);
}
console.log(`\n${copied} file(s) updated, ${same} already up to date`);
