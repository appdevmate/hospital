'use strict';
/**
 * Region guard (2026-11-30). Four Lambdas still pointed DynamoDB at eu-north-1
 * (left from an old setup). Their IAM grant covers only the us-east-1 table,
 * so AWS answered "not authorized" and the specializations list was empty.
 * This test fails if any Lambda hard-codes a region other than us-east-1.
 */
const fs = require('fs');
const path = require('path');

const LAMBDA = path.resolve(__dirname, '..', '..', 'akwadona-cdk', 'lambda');

module.exports = async function (t) {
    const bad = [];
    for (const d of fs.readdirSync(LAMBDA)) {
        const p = path.join(LAMBDA, d, 'index.js');
        if (!fs.existsSync(p)) continue;
        const s = fs.readFileSync(p, 'utf8');
        const re = /region:\s*['"]([a-z]{2}-[a-z]+-\d)['"]/g;
        let m;
        while ((m = re.exec(s))) if (m[1] !== 'us-east-1') bad.push(`${d} (${m[1]})`);
    }
    t.eq('no Lambda hard-codes a region other than us-east-1', bad.join(', '), '');
};
