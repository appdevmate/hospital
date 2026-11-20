#!/usr/bin/env node
'use strict';
/**
 * Runs every *.test.js in this folder against in-memory AWS mocks.
 * No AWS account, no network, no cost:
 *
 *   node scripts/module-tests/run.js
 *
 * Exit code 0 = all passed, 1 = at least one failure.
 */
const fs = require('fs');
const path = require('path');

(async () => {
    let passed = 0, failed = 0;
    const t = {
        ok(name, cond) { if (cond) { passed++; } else { failed++; console.log(`[ FAIL ] ${name}`); } },
        eq(name, got, want) { if (got === want) { passed++; } else { failed++; console.log(`[ FAIL ] ${name}  — got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`); } }
    };
    const files = fs.readdirSync(__dirname).filter(f => f.endsWith('.test.js')).sort();
    for (const f of files) {
        const before = failed;
        try { await require(path.join(__dirname, f))(t); }
        catch (e) { failed++; console.log(`[ FAIL ] ${f} crashed — ${e && e.stack || e}`); }
        console.log(`${failed === before ? '  ok  ' : ' FAIL '} ${f}`);
    }
    console.log(`\n${passed} passed, ${failed} failed`);
    process.exit(failed ? 1 : 0);
})();
