# Akwadona — start here (read the docs before the code)

Akwadona is a multi-tenant hospital SaaS on AWS (serverless): Angular 20 + PrimeNG front end,
API Gateway + ~60 Node.js Lambdas, one DynamoDB table `Hospital`, per-hospital KMS envelope
encryption, Cognito (staff pool + separate patient pool), four CDK stacks
(`AkwadonaCoreStack`, `AkwadonaApiStack` — near its 500-resource limit, add routes to
`AkwadonaModulesStack` — and `AkwadonaMonitoringStack`).

## Where the answer is (read these, not the code)

| Question | Document (`docs/`) |
|---|---|
| What does the system do when…? Every rule, role, screen | **AKW-FS-03** Functional Specification (system of record) |
| Route, request and answer shapes | AKW-ICD-04 Interface Control Document |
| Architecture, Lambda list, live IDs | AKW-SAD-02 (Appendix B Lambdas, Appendix D identifiers) |
| Why was it built this way? | AKW-ADR-11 Architecture Decision Log (ADR-001…021) |
| Engineering rules, checklists, tests | AKW-EH-10 (§5a rules learned on the Tiryaq tour) |
| Deploy, rebuild, passwords, code catalogues | AKW-OPS-08 Operations Runbook (§9, §10) |
| Open risks, debts, what to do next | AKW-RR-12 Risk and Debt Register |
| Security controls and gaps | AKW-SSP-05 System Security Plan |
| Which version of each document | AKW-DR-00 Document Register |

## Rules that bite (details in EH-10 §5a)

- Doctor = `doctorId`, never `doctorEmail`. Decrypt before any rule reads a field. A new data
  key re-encrypts every encrypted field. Safety checks fail closed. Caller mistakes are 4xx,
  never 5xx (a 5xx fires the alarm e-mail). No hard-coded AWS region. Never call
  `update-user-pool` with partial settings.
- Every fix: a regression test that fails on the old code, and the AKW docs updated in the
  same change.

## Commands

- Unit tests (no AWS): `node scripts/module-tests/run.js`
- Shared helpers: edit `akwadona-cdk/lambda/_shared/*`, then `node scripts/sync-shared-helpers.js`
- Angular template check: `npx ngc -p tsconfig.app.json --noEmit`
- Safe live security suite: `node scripts/security-tests/run-safe.js`
- Code catalogues: `node scripts/terminology/build-catalog.js --icd <zip> --loinc <zip>` (OPS-08 §9)

## Working with the founder (Sami)

- **Write in very simple English** (account skill `simple-english-answers`): everyday words, a short
  bold title, 2–4 short points, one idea per point. Say "closed" not "archived", "check" not "validate".
- Every job is company work: record it on `company\knowledge\projects\akwadona` (see the
  `company-orchestrator` skill).

- He deploys (`cdk deploy`, frontend build + S3 sync + CloudFront invalidation) from his PC;
  give him copy-paste PowerShell blocks. Never put passwords in files, chat or scripts.
- Short replies, easy English, abbreviations expanded on first use, a real-life analogy for
  each new concept.
