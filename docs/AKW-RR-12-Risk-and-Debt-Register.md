# Akwadona Hospital Platform — Risk, Technical-Debt and Backlog Register

| Document control | |
|---|---|
| **Document ID** | AKW-RR-12 |
| **Document type** | Risk Register + Technical Debt Register + Product Backlog (single living register) |
| **Version** | 1.8 |
| **Status** | Approved |
| **Classification** | Internal |
| **Owner** | Founder (risk owner); Lead Engineer (debt owner) |
| **Approver** | Founder / CTO |
| **Effective date** | 2026-10-30 |
| **Review cycle** | Reviewed at every release; risk scores re-assessed quarterly |
| **Supersedes** | `archive/backlog.md`, the debts table formerly in `archive/45-system-design-for-developers.md` §9, the POA&M in AKW-SSP-05 §9, the pending-follow-ups notes |
| **Related documents** | AKW-SSP-05 §9 (security POA&M), AKW-ADR-11 (decisions that created each debt), AKW-OPS-08 (release process) |

| Revision history | | | |
|---|---|---|---|
| **Version** | **Date** | **Author** | **Change** |
| 1.0 | 2026-10-30 | Platform team | Consolidated into the enterprise document set |
| 1.1 | 2026-10-31 | Platform team | Added "This document answers" and "Abbreviations used in this document" blocks after document control |
| 1.2 | 2026-11-09 | Platform team | ADR-013 stack split (Core / API / Monitoring); new post-rebuild identifiers; DNS corrected to Route 53 |
| 1.3 | 2026-11-20 | Platform team | Batch 1: R-01 updated (four stacks), R-14 and D-01 partly repaid, R-21…R-26 and D-09…D-11 added |
| 1.4 | 2026-11-20 | Platform team | Batch 2: R-27, R-28, R-29; D-12, D-13, D-14; R-01 and R-14 counts refreshed |
| 1.5 | 2026-11-20 | Platform team | Batch 3: R-29 reduced (ADR-018, undo), R-30…R-32, D-15…D-18; counts refreshed |
| 1.6 | 2026-11-21 | Platform team | Batch 4: R-33…R-36; counts refreshed |
| 1.7 | 2026-11-21 | Platform team | R-30 closed (shared idempotency helper in the 22 older Lambdas); D-01 helper count |
| 1.8 | 2026-12-07 | Platform team | R-37 (drug-family allergies, founder note), R-38; D-19…D-22; D-17 confirmed; §2a fixes from the Tiryaq tour |

## This document answers

1. What are the known risks, how serious is each, who owns it, and by when will it be closed?
2. What technical debt exists, why it exists, and what it costs us today?
3. What is in the product backlog?

## Abbreviations used in this document

> **Why this table exists.** Every short form that appears anywhere in this document is listed here with (1) what the letters stand for and (2) what it means in plain words. If a term is not here and is not obvious, that is a documentation bug — add it. The complete glossary with examples and console links is AKW-SO-01 Appendix A.

| Abbreviation | Stands for | What it means |
|---|---|---|
| **ACM** | AWS Certificate Manager | Issues and renews the certificates that make a site show the HTTPS padlock. Free. |
| **ADR** | Architecture Decision Record | A short note that records one design decision: the situation, the choice made, and what it costs. Written once, never edited; a later record can replace it. |
| **API** | Application Programming Interface | The set of URLs one program calls to use another program's features. Ours is a REST API. |
| **AWS** | Amazon Web Services | Amazon's cloud-computing platform. Everything Akwadona runs on it. |
| **B2B** | Business-to-Business | Selling to companies (we sell to hospitals). |
| **CCM** | Compliance Controls Matrix | A table that maps each rule in a law or standard to the specific thing we do to satisfy it, and the evidence an auditor can check. |
| **CDK** | Cloud Development Kit | AWS's tool for describing infrastructure in a programming language (we use TypeScript). It compiles to CloudFormation. |
| **CI** | Continuous Integration | Automatically building and testing code on every change. |
| **CMK** | Customer Managed Key | A KMS encryption key that we create and control (as opposed to one AWS manages for us). |
| **CSS** | Cascading Style Sheets | The language that styles web pages. |
| **CSV** | Comma-Separated Values | A plain-text spreadsheet format. |
| **CTO** | Chief Technology Officer | The head of technology. |
| **DDB** | DynamoDB | Short form of DynamoDB, AWS's NoSQL database. |
| **DEK** | Data Encryption Key | The key that actually encrypts a row's fields. A fresh one per row. |
| **DKIM** | DomainKeys Identified Mail | A cryptographic signature on outgoing e-mail proving it really came from the domain. |
| **DPO** | Data Protection Officer | The named person responsible for privacy compliance; required by GDPR for organisations that process health data at scale. |
| **DR** | Disaster Recovery / Document Register | Disaster Recovery: how we restore the system after a major failure. Document Register (AKW-DR-00): the master index of this documentation set. |
| **EMR** | Electronic Medical Record | The digital version of a patient's chart. Akwadona is an EMR. |
| **FHIR** | Fast Healthcare Interoperability Resources | The modern standard for exchanging health data between systems. On our roadmap. |
| **FS** | Functional Specification | The document that describes what the system does — every feature, rule, and setting — without describing how it is built. |
| **GDPR** | General Data Protection Regulation | The European Union's privacy law (2018). It gives people rights over their data and sets duties on companies that process it. |
| **GSI** | Global Secondary Index | A second way to look up rows in a DynamoDB table, by a different attribute. We have nine. |
| **HIPAA** | Health Insurance Portability and Accountability Act | The US law that sets rules for protecting patients' health information. Its "Security Rule" lists the technical safeguards we must have. |
| **HMAC** | Hash-based Message Authentication Code | A fingerprint of a value computed with a secret key. Same value + same key = same fingerprint; different keys give different fingerprints. We use it to search encrypted fields. |
| **i18n** | internationalisation | Building software so it can show different languages (18 letters between i and n). |
| **IAM** | Identity and Access Management | AWS's permission system: which user or service may do which action on which resource. |
| **JSON** | JavaScript Object Notation | The text format our API uses for data. |
| **JWKS** | JSON Web Key Set | The public keys a server publishes so others can verify its JWT signatures. |
| **JWT** | JSON Web Token | A signed digital ID card the browser sends with every request. It names the user, their hospital, and their role. |
| **KMS** | Key Management Service | AWS's vault for encryption keys. Keys never leave it; it encrypts and decrypts on request. |
| **MFA** | Multi-Factor Authentication | Needing two proofs to sign in — a password plus a code from a phone app. |
| **OIDC** | OpenID Connect | A standard protocol for logging in via a central identity service. |
| **OPS** | Operations | Running the system day to day: deploying, monitoring, backing up, recovering. |
| **PDPPL** | Personal Data Privacy Protection Law | Qatar's national privacy law (Law No. 13 of 2016). Qatar's equivalent of GDPR. |
| **PHI** | Protected Health Information | Any information that identifies a patient and relates to their health: name, ID number, diagnosis, medication, phone, date of birth. |
| **PITR** | Point-In-Time Recovery | DynamoDB's continuous backup — restore the table to any second in the last 35 days. |
| **POA&M** | Plan of Action and Milestones | A NIST term for the list of known security gaps, each with an owner and a target date to close it. |
| **QID** | Qatari ID | The national identity number of a Qatar resident (11 digits). |
| **RR** | Risk Register | A list of every known risk with a score, an owner, and a plan. |
| **RTL** | Right-to-Left | Text direction for Arabic, Hebrew, Urdu. Our layout flips for these languages. |
| **RTO** | Recovery Time Objective | How long the system may be down after a disaster before it must be back. Ours: 4 hours. |
| **S3** | Simple Storage Service | AWS file storage — a bucket holds files of any size. |
| **SAD** | Solution Architecture Document | The master technical design document: how the whole system is built, from infrastructure to data to security. |
| **SES** | Simple Email Service | AWS's service for sending e-mail. |
| **SSP** | System Security Plan | The document that lists every security control the system has, how it is implemented, and its status. A NIST-defined document type. |
| **TTL** | Time To Live | A "delete me after this time" marker on a database row. DynamoDB removes expired rows for free. |
| **UI** | User Interface | The screens a person uses. |
| **URL** | Uniform Resource Locator | A web address. |
| **UUID** | Universally Unique Identifier | A random 36-character ID that will never collide. |
| **UX** | User Experience | How it feels to use the system. |
| **WAF** | Web Application Firewall | A filter in front of a website that blocks known-bad traffic. Ours is defined but currently switched off. |
| **XSS** | Cross-Site Scripting | An attack that injects a malicious script into a web page. |

**Scoring.** Likelihood (L) and Impact (I) 1–5; Score = L × I. ≥ 15 is Critical, 9–14 High, 4–8 Medium, ≤ 3 Low. "Owner" is accountable for closing, not necessarily for doing.

---

## 1. Risk register

| ID | Risk | L | I | Score | Mitigation in place | Action to close | Owner | Target |
|---|---|---|---|---|---|---|---|---|
| R-01 | ~~CloudFormation 500-resource ceiling~~ **CLOSED 2026-11-09**, re-checked 2026-11-20 — four stacks (ADR-013, ADR-017): Core 62, API 442, Modules 203, Monitoring 7 | 1 | 2 | 2 | Four budgets; `cdk synth` prints the count per stack | **Do not add to the API stack.** New modules go to `AkwadonaModulesStack` (13 resources each; room for ~22 more) | Lead Eng | Ongoing |
| R-02 | **Per-row DEK** makes sorted/searched lists O(tenant rows) and KMS-bound; a 10k-patient tenant will see multi-second first loads | 3 | 4 | **12** | DEK cache; 32-wide concurrency; 20k ceiling | Per-tenant DEK, `_kms_v: 2`, backfill | Lead Eng | Q1 2027 |
| R-03 | **MFA optional** for Operator/Admin — phishable admin credentials | 3 | 5 | **15** | Advanced Security; 12-char policy | Enrol all operators/admins; flip `Mfa.REQUIRED` | Founder | Q4 2026 |
| R-04 | **Undeployed 2026-10-29 change set** — known critical fixes (operator key deletion, reference-data auth) are not live | 5 | 5 | **25** | None until deployed | Run AKW-OPS-08 §3a | Founder | Immediate |
| R-05 | **WAF disabled** — no managed-rule filtering at the edge | 3 | 3 | 9 | API Gateway stage throttle; Cognito threat protection | Re-enable edge stack after ADR-013 | Founder | On 3rd tenant |
| R-06 | **Security suite and isolation probe run by hand** — regressions go unnoticed; sales claim "automated" was false until reworded | 4 | 3 | **12** | Suite exists; wording corrected | GitHub Actions nightly (`run-safe.js`); EventBridge after split | Lead Eng | This quarter |
| R-07 | **No Content-Security-Policy** header | 2 | 4 | 8 | No `innerHTML`/`eval`; strict interceptor host list | Custom ResponseHeadersPolicy after ADR-013 | Lead Eng | Q1 2027 |
| R-08 | **Tokens in `localStorage`** — XSS → token theft | 2 | 4 | 8 | R-07 controls; 1-h expiry | Evaluate httpOnly-cookie exchange after R-07 | Lead Eng | Q1 2027 |
| R-09 | **Application-level PHI read audit incomplete** — weaker "who viewed" evidence | 3 | 3 | 9 | CloudTrail logs every `kms:Decrypt` | Read-audit rows on single-item GETs | Lead Eng | Q1 2027 |
| R-10 | **No malware scanning on uploads** | 2 | 4 | 8 | Type/size allow-list; pre-signed scope | GuardDuty Malware Protection for S3 | Ops | Q1 2027 |
| R-11 | **DR runbook never drilled** — real RTO unknown | 3 | 4 | **12** | PITR; rebuild runbook documented | Quarterly drill, first Q1 2027 | Ops | Q1 2027 |
| R-12 | **No independent penetration test** | 3 | 4 | **12** | Internal suite | Engage tester | Founder | Q4 2026 |
| R-13 | **No AWS Config / GuardDuty / Security Hub** | 3 | 3 | 9 | CloudTrail; 2 alarms | Enable after ADR-013 | Ops | Q1 2027 |
| R-14 | **Unit tests cover only the module kit** — the 39 older Lambdas still have manual + security suites only | 4 | 3 | **12** | `scripts/module-tests/run.js` (654 checks on the kit, fifteen modules and the replay helper, no AWS needed); security suite; manual plan | Same harness for `_shared/crypto.js` and the two list Lambdas | Lead Eng | Q1 2027 |
| R-15 | **No data-retention policy** — soft-deleted rows and documents grow forever | 2 | 3 | 6 | Audit retention is correct | Retention schedule per folder/entity; TTL where legal | DPO | Q2 2027 |
| R-16 | **No dev/staging stack** — destructive tests have nowhere safe to run | 4 | 3 | **12** | Suite refuses prod by default | Second account + `cdk deploy` with `CDK_DEPLOY_ACCOUNT` | Ops | This quarter |
| R-17 | **Single-person dependency** — founder is Security Officer, DPO, on-call, and approver | 4 | 4 | **16** | Documentation set | Name a second on-call; external DPO service | Founder | Q1 2027 |
| R-18 | **Stale deploy scripts** (`deploy.ps1`, `deploy-push-commands.txt`) still point at dead Tiryaq resources | 3 | 2 | 6 | AKW-OPS-08 is authoritative | Delete or regenerate from live IDs | Ops | This quarter |
| R-19 | **Reference data is global** — one hospital's admin can change departments for all | 2 | 3 | 6 | Admin/operator gate (2026-10-29) | Per-tenant reference data | Product | Backlog |
| R-20 | **GSI2 unused, `email-index` legacy** — storage cost, confusion | 1 | 1 | 1 | Documented | Remove when a GSI slot is needed | Lead Eng | Backlog |
| R-21 | **Doctor id has two formats** — appointment and consultation rows store `DOCTOR#<uuid>`, the login token carries the bare `<uuid>`; the appointments Lambda still scopes doctors by `doctorEmail` in places | 3 | 3 | 9 | Module kit compares ids with and without the prefix (`sameId`); the doctor–patient link rows were corrected 2026-11-20 | Store the bare uuid everywhere; one backfill; scope by `doctorId` only | Lead Eng | Q1 2027 |
| R-22 | **`updatePatient` and `updateDoctor` accept any field name** (no whitelist) — a caller in the right role can add arbitrary attributes or overwrite `createdAt` / `dataClass` (not `tenantId` or keys — those are protected) | 2 | 3 | 6 | Protected-field list; role gate; audit row | Field whitelist as in the module kit | Lead Eng | Q1 2027 |
| R-23 | **Reminder e-mail needs SES production access** — until `akwadona.com` is verified and the account is out of the SES sandbox every reminder is logged `failed` | 4 | 2 | 8 | Failure is logged, job continues; in-app notes still work | AKW-OPS-08 §7 steps; request production access | Ops | Before first tenant go-live |
| R-24 | **One clock offset for all hospitals** (`TENANT_UTC_OFFSET_MINUTES = 180`) — a hospital outside UTC+3 gets reminders at the wrong time | 2 | 2 | 4 | All current prospects are in Qatar | `utcOffsetMinutes` on the TENANT row | Product | On first non-Qatar tenant |
| R-25 | **Role names in the API and Core stacks are generated** — CloudFormation may cut a long name before the word `ServiceRole`, and the tenant key policy matches on that word; an affected Lambda would fail to decrypt | 2 | 4 | 8 | Modules stack uses fixed names; no failure seen so far | After the next deploy list the roles (AKW-OPS-08 §5) and give any truncated one a fixed name | Lead Eng | Next deploy |
| R-26 | **Module-kit lists load up to 5,000 rows and filter in memory** | 2 | 3 | 6 | Ceiling; DEK cache | Date-keyed GSI query for the busiest entities when a tenant passes ~2,000 rows | Lead Eng | Backlog |
| R-27 | **Theatre and surgeon overlap is checked by read-then-write** — two schedule requests in the same split second could both pass (appointments have the same pattern). Beds do not have this problem (conditional write). | 1 | 4 | 4 | One theatre coordinator in practice; the list shows the clash at once | DynamoDB transaction with a per-theatre-day version row | Lead Eng | Before a hospital with >4 theatres |
| R-28 | **Vitals alert ranges are a simple adult screen** written by engineers (NUR-4), and the triage targets (ER-3) are generic — neither has been approved by a clinician | 3 | 4 | **12** | Shown as "look again at", not as a score; documented as not validated | Clinical lead of the first hospital reviews and signs NUR-3, NUR-4, ER-3; make ranges per-hospital settings | Founder | Before first clinical go-live |
| R-29 | **Bed, patient card and stay are separate writes, not one transaction** — if the Lambda dies between them a bed can show occupied with no patient | 1 | 3 | 3 | Bed is always taken first (never two patients); revision counter on every row (ADR-018); a failed save gives the reserved bed back; admin "Free a stuck bed" button | TransactWrite for admit / transfer / discharge | Lead Eng | Backlog |
| R-30 | ~~Older Lambdas remembered idempotent answers in clear text under a key with no hospital in it~~ **CLOSED 2026-11-21** — the 22 older Lambdas now use `_shared/idempotency.js`: key `IDEMP#<tenantId>#<id>`, hospital compared on read, answer encrypted with the hospital key (not stored at all if it cannot be encrypted). Proven by `scripts/module-tests/r30-idempotency.test.js` and the replay probe in `security-tests/destructive/10`. | 1 | 5 | 5 | Per-hospital key; tenant check; envelope encryption; 24 h expiry | Run the destructive suite on the dev stack after deploy | Lead Eng | Closed |
| R-31 | **Critical lab / imaging alerts are in-app only** — a doctor who is not looking at the application does not learn of a critical result | 3 | 4 | **12** | Red inbox message; "critical, not acknowledged" counters on both screens until a doctor acknowledges; lab still phones as today | E-mail / SMS / pager to the ordering doctor through the notifications connectors; escalation when not acknowledged in N minutes | Product | Before first clinical go-live |
| R-32 | **Catalogue values are clinical decisions** — normal and critical ranges in the lab catalogue, and which studies count as "uses contrast", are typed by hospital staff and drive alerts | 2 | 4 | 8 | Range sanity checks; values are copied to each order so history is stable | Lab director signs off the catalogue; export for review | Founder | Before first clinical go-live |
| R-33 | **The patient portal is the first part of the platform open to the public** — a patient account is a new way in, from any device | 3 | 5 | **15** | Separate pool and authorizer (ADR-019); identity attributes immutable; every answer filtered by them; issuer re-checked in the Lambda; accounts switched off take effect at once; 3 open requests per patient; audit of every read of results | Penetration test of `/portal` before the first patient is invited; MFA required for patient accounts after a pilot; WAF in front (R-05) | Founder | Before first patient invitation |
| R-34 | **Patient invitation e-mails go through Cognito's built-in sender** — about 50 messages a day, generic sender address, may land in spam | 4 | 2 | 8 | Invitations can be resent | Point the patient pool at SES `noreply@akwadona.com` (same as reminders, R-23) | Ops | Before first patient invitation |
| R-35 | **Legal standing of electronic consent not reviewed** — drawn and typed signatures, witness rules and form wording have not been checked against Qatar law and each hospital's policy | 3 | 4 | **12** | Fingerprint proves the form was not changed; paper scan option; witness recorded | Counsel review of FRM-4…FRM-6; hospital's consent policy signed off per template | Founder | Before first clinical go-live |
| R-36 | **Staff files hold personal data of employees** (address, phone, licence numbers) under the same encryption as patients, but outside the patient-data processes (DPIA, retention) | 2 | 3 | 6 | Encrypted; HR-only access; no salary or bank data | Add employee data to the DPIA (AKW-CCM-06) and a retention rule for terminated staff | DPO | Q1 2027 |
| R-37 | **Drug-allergy check knows names, not drug families** — it warns for "penicillin" in "Penicillin V" but not for amoxicillin (also a penicillin). Noted by the founder 2026-12-07 to fix later | 3 | 5 | **15** | Allergy is decrypted and checked against four names; fails closed; override needs a doctor-approved document; pharmacist judgement | Licensed drug-allergy / drug-class database in the dispense check (separate project) | Founder | Before first clinical go-live |
| R-38 | **Code catalogues go stale** — ICD-10-CM changes every 1 October (and 1 April); LOINC twice a year | 3 | 2 | 6 | Catalogue name and version shown under every picker | Yearly import (OPS-08 §9), add to the release calendar | Ops | Every 1 October |

## 2. Technical debt register

| ID | Debt | Created by | Interest paid today | Repayment |
|---|---|---|---|---|
| D-01 | Copied shared helpers (38 × `crypto.js`, 56 × `throttle.js`, 15 × `module-kit.js`, 22 × `idempotency.js`) | ADR-006 | One command before each deploy | `scripts/sync-shared-helpers.js` now auto-discovers targets and has `--check`; still to do: run it in a pre-commit hook |
| D-02 | 4 reference-data Lambdas still `Scan` (tiny global set) | Inception | Negligible now | Convert to `EntityType-index` Query when touched |
| D-03 | `GSI2` and `email-index` are legacy | ADR-002/003 | GSI write/storage cost | R-20 |
| D-04 | Hard-coded `tenantSlugs[]` and `PROTECTED_TENANT_IDS` in CDK | ADR-016 | Redeploy per tenant | Read from a parameter / the TENANT rows at synth |
| D-05 | No Lambda warmers except pre-token (removed for resource budget) | ADR-005 | Cold starts on quiet mornings | Budget now exists (ADR-013 done) — add an EventBridge warmer in Monitoring for the 3 hottest Lambdas, or provisioned concurrency |
| D-06 | `deploy.ps1` stale | Rename rebuild | Confusion | R-18 |
| D-07 | Angular bundle not audited for size since Tailwind v4 | — | Unknown | `ng build --stats-json` + budget in `angular.json` |
| D-08 | Operator console lacks per-tenant branding/billing | Scope | Manual work | Backlog |
| D-09 | SMS reminders are a connector stub (`sendSms`) | ADR-017 batch 1 | Patients without e-mail get no reminder | Contract a provider (SNS or a regional gateway); implement the one function |
| D-10 | Waiting-list *book* and follow-up *schedule* ask the user to type the appointment number | Batch 1 scope | Two-step work at the front desk | Create the appointment from the dialog |
| D-11 | Older module pages (blood bank, pharmacy, appointments) are hand-written, not on the generic module page | History | Two UI patterns to maintain | Migrate when each is next changed |
| D-12 | Legacy `/patients/{id}/surgeries` and `/surgeries/{id}` Lambdas (`listAllSurgeriesForPatientByID`, `getSurgeryByID`) and their routes read a placeholder row shape no screen uses | Inception | Stack budget; confusion with `/surgery` | Delete the two Lambdas and their routes after confirming no data exists |
| D-13 | Emergency → ward is two steps (admit on Inpatient, then link on the board); medication doses are typed, not generated from pharmacy prescriptions | Batch 2 scope | Double entry | "Admit" button on the board; dose schedule from `PRESCRIPTION` rows |
| D-14 | Ward `genderPolicy` is stored but not enforced at admission (patient gender is not read) | Batch 2 scope | Rule exists only on paper | Read `gender` from the patient row in `beforeCreate` |
| D-15 | A payer payment is recorded on the claim (Insurance) and again on the invoice (Billing, method "insurance") | Batch 3 scope | Double entry; the two can disagree | `record-payment` posts the payment line to the invoice |
| D-16 | Two billing areas: the older per-patient payments / invoices pages (§13) and the new Billing module (§13a) | History | Users must know which one to use | Migrate old payment rows into invoices; retire the old pages and five Lambdas |
| D-17 | Lab and imaging orders typed inside a consultation (§8) do not create orders in Laboratory / Radiology (confirmed on the Tiryaq tour 2026-12-07 — recommended next) | Batch 3 scope | Double entry for doctors | On consultation sign-off, create `LAB_ORDER` / `RAD_ORDER` rows |
| D-18 | Prices in the lab and radiology catalogues are not linked to the Billing price list; nothing is charged automatically | Batch 3 scope | Manual invoicing | Charge capture: a verified result / performed study / bed day adds an invoice line |
| D-19 | The onboarding wizard gives the new hospital admin a **permanent** password (no change forced at first sign-in) | History | Weak first-login hygiene | Wizard: `Permanent: false` — the sign-in page already supports "set a new password" (agreed: after the tour) |
| D-20 | Cognito custom domain `auth.akwadona.com` not created after the 2026-11-26 rebuild | Deploy-script bug (fixed) | None today (sign-in does not use it) | Re-run recover Step 5 when wanted; it now prints Cognito's real error |
| D-21 | Common-diagnosis ranking is a fixed list of 70 codes | First version | Ranking not tuned per hospital | Rank by each hospital's real usage counts |
| D-22 | Browser tab icon is still the template's "V" | Template | Branding | Replace `favicon.ico` with an Akwadona icon |

### 2a. Fixed during the Tiryaq go-live tour (2026-11-26 → 2026-12-07)

Each fix has a regression test that fails on the old code (`scripts/module-tests`, 755 tests on 2026-12-07).

| Area | Problem found | Fix |
|---|---|---|
| Deploy | recover.ps1 Step 6 called `update-user-pool` with one setting; AWS reset the others → threat protection OFF | Step 6 is read-only; pool re-applied via a `akwadona:settingsRev` tag (OPS-08 §10) |
| Deploy | Operator password written in recover.ps1 and printed | `$env:AKW_OPERATOR_PASS` or a hidden prompt; never printed |
| Deploy | Stale certificate ARN; DKIM records deleted by the CNAME clean-up | Certificate found or requested at run time; `_`-labels never deleted; `restore-dkim.ps1` |
| Operator | Only 4 of 11 roles could be given; admin e-mail clash → 500 + alarm, slug left blocked | All roles; e-mail / username checked before anything is created (409) |
| Backend | 4 Lambdas pointed at region `eu-north-1` → specialisations failed | Region from the runtime; test blocks hard-coded regions |
| Appointments | Booking demanded `doctorEmail`; doctors saw / could edit nothing; duty hours not checked | `doctorId` everywhere; duty days **and** hours |
| Encryption | Edits locked untouched fields with a discarded key (scrambled notes after cancel); objects came back as text | Re-encrypt all fields on a new key; object marker (FS-03 §17.8) |
| Consultation | ▶ opened nothing; creation demanded `doctorEmail`; sign-off read ciphertext (500) | Shared launcher; `doctorId`; decrypt before sign-off checks |
| Clinical codes | 140-code demo ICD list, 50-test lab list, wrong CRP code (10334-1 is CA-125) | Official ICD-10-CM FY2027 + LOINC 2.83 via the terminology service |
| Pharmacy | **Allergy check compared with ciphertext — never warned** (penicillin dispensed to a penicillin-allergic test patient); skipped silently on errors | Decrypt allergies; check four names; fail closed (R-37 remains) |
| Staff users | Password always generated | Typed or generated; force-change option; clear 409 / 400 errors |

## 3. Product backlog (from the former `AKW-RR-12-Risk-and-Debt-Register.md`)

Tracks pending work after Step 7 (Operator Console) shipped.

### Decision principle (always)

**Every solution must match the bar set by huge professional SaaS systems.**

When the user asks "which approach", the answer is the one that:
- Matches what Athenahealth / Epic / Cerner do for healthcare SaaS.
- Matches what Stripe / Vercel / Linear / Notion do for B2B SaaS UX.
- Matches what AWS / Auth0 / Okta do for identity at scale.

Anything below that bar is wrong by default. The conversation rule "act as a senior AWS architect experienced in government-verified hospital systems" stays in force. Always state in the answer "this is what huge SaaS does because …" so the reasoning is visible.

### Pending tasks

#### Step 2g — Per-tenant API throttling (DONE)
- ✅ 2g.1 — Plan defaults + DynamoDB counter schema (see `akwadona-cdk/lambda/lib/plan-defaults.js`, `AKW-SAD-02-Solution-Architecture-Document.md`).
- ✅ 2g.2 — Shared throttle module `akwadona-cdk/lambda/lib/throttle.js`.
- ✅ 2g.3 — Wired into 7 high-traffic Lambdas: getAllPatients, akwadona-pharmacy, akwadona-appointments, akwadona-bloodbank, akwadona-document-manager, akwadona-calendar, akwadona-examinations.
- ✅ 2g.4 — Wired into all 23 remaining tenant Lambdas via batch script (createPatientSurgery removed earlier — not applicable).
- ✅ 2g.5 — Per-tenant 429 count published as CloudWatch metric `Akwadona/Throttle/Hits` and surfaced on the operator Usage card with amber highlight when > 0.
- 🔲 2g.6 — Load test verifying the limits clamp at the configured numbers. Optional verification.

##### Throttle test snippet (run AFTER a fresh tenant-user login)

Cognito tokens expire after 1 hour. Sign in fresh, copy a NEW token from `sessionStorage.getItem('accessToken')` in the browser DevTools console, then run:

```powershell
$token = "PASTE_FRESH_TOKEN_HERE"   # must NOT be the operator's token — throttle skips operators

## Confirm it's a tenant_user before testing
$payload = $token.Split('.')[1]
$pad = $payload + ('=' * ((4 - ($payload.Length % 4)) % 4))
[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($pad.Replace('-','+').Replace('_','/')))

## Fire 700 requests (Free plan = 600/min cap → first 600 = 200, rest = 429)
$results = @{}
$i = 0
1..700 | ForEach-Object {
    $code = curl.exe -s -o NUL -w "%{http_code}" -H "Authorization: Bearer $token" "https://x8i8y1qv1k.execute-api.us-east-1.amazonaws.com/patients?pageSize=1"
    if (-not $results.ContainsKey($code)) { $results[$code] = 0 }
    $results[$code]++
    $i++
    if ($i % 100 -eq 0) { Write-Host "Done $i / 700"; $results }
}
$results
```

Expected output for Free-plan tenant: ~600 × `200` + ~100 × `429`.
If you see `401` instead → token expired, log in again.

#### Step 2d-4 — Per-row tenant enforcement (big domain Lambdas) — DONE
- ✅ 2d-4.1 — Shared `_shared/tenant-guard.js` helper + `sync-shared-helpers.js` rewrite (per-helper target lists).
- ✅ 2d-4.2 — `akwadona-bloodbank` — every read guarded, every write conditioned, every Put stamped.
- ✅ 2d-4.3 — `akwadona-pharmacy` — including cross-domain reads (PATIENT / EXAM / MED).
- ✅ 2d-4.4 — `akwadona-examinations` — fixed latent `tenantId` undefined bug while wiring.
- ✅ 2d-4.5 — `akwadona-calendar` — calendar + events + cascade delete.
- ✅ 2d-4.6 — `akwadona-scribe` — fixed latent `getTenant` discarded return value.
- ✅ 2d-4.7 — `akwadona-document-manager` — closed S3 cross-tenant listing leak by adding `tenantId` segment to every S3 key (legacy keys still admin-readable until migration).
- ✅ 2d-4.8 — Runbook + test plan at `AKW-SSP-05-System-Security-Plan.md`.
- 🔲 2d-4.9 — Migration script to rewrite legacy S3 keys (`folder/<userId>/...` → `folder/<tenantId>/<userId>/...`) so the legacy admin-only branch can be removed.
- 🔲 2d-4.10 — Cross-tenant probe automated test (CI). Seed 2 tenants, try every guessed-id read, expect 404 every time.

#### Step 8 — AWS resource rename `tiryaq-*` → `akwadona-*` (COMPLETE)
- ✅ Phase A — All 39 CDK-managed Lambdas renamed.
- ✅ Phase B — Full rename via teardown + rebuild on 2026-06-30. New `AkwadonaCdkStack` deployed fresh. Old `TiryaqCdkStack` destroyed; one `tiryaq-audit-*` bucket survives under COMPLIANCE Object Lock until ~2033. New audit bucket uses suffix `akwadona-audit-v2-*` to avoid the v1 name conflict.
- ✅ Stack name, S3 buckets, KMS aliases, API Gateway, Cognito user pool, CloudFront aliases — all renamed to `akwadona-*` / `AkwadonaCdkStack`.
- ✅ Custom Cognito domain `auth.akwadona.com` re-attached to new pool.
- ✅ Frontend redeployed with new pool/client/API IDs.

#### (Old Step 8 plan — kept for reference)
- Rename: Lambda functions, S3 buckets, CloudFront distribution alias, CDK stack name, log groups, IAM roles.
- DynamoDB table `Hospital` stays (no rename needed).
- KMS keys keep their UUIDs; only aliases rename.
- Migration order: blue-green (new names provisioned alongside, traffic cut over, old names destroyed).
- Update Angular `Config` + OIDC + docs to the new names.

#### Admin — Change User Email endpoint
- New `PATCH /admin/users/{userId}/email` for hospital admins.
- Updates Cognito attribute + the `emailHash` (HMAC) row in DynamoDB.
- Sends verification email to the new address before flipping.
- Audit row written with `before`/`after` (encrypted).
- UI in Admin Panel for the existing Users tab.

#### Multi-language support (i18n) — Phase 1 DONE
- ✅ `@ngx-translate/core` + http-loader installed.
- ✅ `I18nService` owns active language; persists in localStorage; auto-toggles `<html dir="rtl">` for Arabic.
- ✅ 6 translation JSON files in `src/assets/i18n/` (en, ar, fr, es, de, nl).
- ✅ Top-bar language switcher (flag + code, dropdown with native names).
- ✅ Operator console + sidebar menu translated.
- ✅ Runbook: `AKW-FS-03-Functional-Specification.md`.
- 🔲 Phase 2 — translate dashboard, patient management, appointments, blood bank, pharmacy (incremental — each component imports TranslatePipe + keys added to JSONs).
- ✅ Phase 3 — login / forgot-password / first-login-challenge pages are translated. They are custom Angular components (Hosted UI was replaced), so they use the same `ngx-translate` pipeline as the rest of the app.

#### SES production-access approval (PENDING)
- ✅ SES domain identity verified, DKIM signed, MAIL-FROM subdomain configured, Cognito wired to send via `noreply@akwadona.com`.
- 🔲 Submit / chase the `put-account-details --production-access-enabled` request — currently sandboxed (200 emails / 24h cap, recipients must be verified). Required before non-verified recipients can receive password-reset codes.

#### (Old i18n plan — kept for reference)
- Languages: **Arabic, English, French, Spanish, German, Dutch**.
- Stack: Angular `@angular/localize` + `ngx-translate` (runtime switch without rebuild).
- User picks language from a topbar dropdown; persisted in localStorage + Cognito `custom:locale` attribute (so the choice follows the user across devices).
- RTL support for Arabic — `dir="rtl"` toggled on `<html>` + PrimeNG RTL theme classes.
- Translation files: `src/assets/i18n/{ar,en,fr,es,de,nl}.json` — one JSON per language.
- Initial coverage: all visible UI strings (menus, headers, forms, error toasts, dialogs).
- Date / number / currency formatting via Angular `LOCALE_ID` and `registerLocaleData()`.
- Cognito Hosted UI language: Cognito doesn't auto-translate. Two options:
  - A — Use AWS-Managed Login (Cognito 2024 update) with custom CSS per language.
  - B — Keep Hosted UI in English-only (most B2B SaaS do this).

#### Perf — sign-in → painted dashboard in < 1 s (SaaS-grade)
- **Target:** < 1 s perceived from "sign in" click to fully rendered first view.
- **Reference systems:** Stripe Dashboard, Vercel, Linear, Notion, Athenahealth portal — all hit this bar.
- **Implementation:**
  - Skeleton screens render in < 200 ms before data arrives (PrimeNG Skeleton already imported — adopt for operator console + dashboard).
  - localStorage cache of the last-known tenant list / dashboard counts → instant first paint, then refresh from network in the background.
  - JWKS cached in IndexedDB for 24 h (Cognito rotates rarely).
  - `checkAuth()` short-circuits when sessionStorage has a valid non-expired token (parse `exp` claim).
  - Single combined endpoint `GET /operator/tenants?expand=stats,audit` so one round-trip fills the whole detail panel.
  - Prefetch the next likely action (when user clicks a tenant, prefetch its stats before they navigate).
- **Plumbing changes:** Lambda extension, OperatorService cache, new `cache.service.ts` for localStorage TTL-keyed reads.

#### NEW — "Premium Isolation" tier (opt-in Silo for enterprise customers)
- **What it is:** dedicated DynamoDB table + dedicated Lambda execution role per tenant who pays for it.
- **What huge SaaS does:** Athenahealth, Epic and Cerner all offer this as a paid upgrade on top of their standard Bridge model. Typical premium: 5–10× the standard subscription.
- **When to offer:** when a hospital's compliance team (e.g. PDPPL audit, FedRAMP-equivalent) demands hard physical isolation, OR an enterprise contract requires it.
- **Implementation sketch:**
  - New tenant plan: `enterprise-isolated`.
  - Per-tenant DynamoDB table named `Hospital-<slug>`; per-tenant Lambda alias with a dedicated execution role.
  - Routing layer (pre-token Lambda or a tiny dispatcher Lambda) reads `plan` from the tenant profile and routes to either the shared or dedicated stack.
  - Per-tenant KMS keys (already done) cover the encryption side — no change.
  - Operator console shows an "Isolation: dedicated" badge on the tenant detail page.
- **Not built now.** Stay on Bridge as the default. This sits in the backlog for the day a customer asks.

#### Full IaC kill-switch (`teardown.ps1` + `recover.ps1`) — DONE
- ✅ `scripts/teardown.ps1` — empties S3 buckets, runs `cdk destroy`, schedules KMS key deletion (7-day pending window), deletes DynamoDB table. Safety-gated with `-ConfirmDestroyData`. Cost after: ~$0.
- ✅ `scripts/recover.ps1` — cancels pending KMS key deletions, runs `cdk deploy`, re-seeds tenant profile rows, prints frontend deploy + operator-group-restore steps.
- ✅ Runbook: `AKW-OPS-08-Operations-Runbook.md`.

#### (Original plan — kept for reference)
- **Goal:** one command that destroys EVERY AWS resource Akwadona uses → bill goes to $0.
- **Why:** today `npx cdk destroy` leaves KMS keys, DynamoDB table, and non-empty S3 buckets behind (retention defaults). That keeps the bill small but non-zero. For dev / pause-and-resume scenarios we want a real "off button".
- **Plan:**
  - `scripts/teardown.ps1` — runs in order:
    1. Empty the documents S3 bucket (`aws s3 rm s3://… --recursive`).
    2. Empty the frontend S3 bucket.
    3. `npx cdk destroy --force` — removes API Gateway, Lambdas, CloudFront, Cognito, IAM roles.
    4. Schedule KMS key deletion (7-day waiting period — AWS minimum) on each per-tenant key.
    5. Delete the DynamoDB table (`aws dynamodb delete-table`).
    6. Optionally cancel the ACM cert + Route 53 records (if we want truly zero footprint).
  - `scripts/recover.ps1` — opposite direction:
    1. `npx cdk deploy --require-approval never` — provisions everything fresh.
    2. Cancel any pending KMS key deletions (only works in the 7-day window).
    3. Run the seed scripts to repopulate tenant profile rows.
  - **Caveat:** if data exists in DynamoDB / S3 when teardown runs, it's gone forever. Add a `--confirm-destroy-data` flag to require explicit confirmation.
- **What huge SaaS does:** they don't need this for production, but every serious infra team has a "dev environment teardown" script. Stripe, Vercel, AWS itself all ship one.
- **Cost when down:** $0 (except a few cents for Route 53 hosted zone + ACM cert if kept). Bill resumes when `recover.ps1` runs.

#### Customer data migration — DONE
- ✅ `AKW-ADR-11-Architecture-Decision-Log.md` — operator + customer runbook.
- ✅ `scripts/import-tenant-data.js` — CSV → validate → encrypt PHI → HMAC search fields → DynamoDB → JSON report. Dry-run by default; `--apply` to commit.
- ✅ `scripts/migration-templates/{patients,doctors,appointments}.csv` + README.

#### (Original plan — kept for reference)
- **Goal:** when a new hospital wants to onboard with their existing patient + doctor records (probably exported from another EMR), we have a documented import path.
- **Why:** today, the only way to add data is manual UI clicks. A 50,000-patient hospital can't do that.
- **What huge SaaS does:**
  - **Athenahealth / Epic on AWS:** offer a "migration kit" — a CSV / FHIR template the source EMR fills, plus a one-time bulk-import Lambda.
  - **Stripe Connect:** customers upload CSV → import Lambda creates accounts + records.
  - **Box / Dropbox:** dedicated migration tool (rclone-like) for bulk uploads.
- **Plan — `AKW-ADR-11-Architecture-Decision-Log.md`:**
  - Step 1 — operator creates the tenant (slug + KMS keys + Cognito users).
  - Step 2 — customer downloads CSV / FHIR templates from a public docs page.
  - Step 3 — customer fills the templates (patients.csv, doctors.csv, appointments.csv, …).
  - Step 4 — customer uploads via a secure transfer (signed S3 URL).
  - Step 5 — we run `scripts/import-tenant-data.js <slug> <s3-key>` — encrypts PHI with the tenant's KMS key, HMACs the search fields, writes to DynamoDB.
  - Step 6 — verification report: counts of imported rows + any rows that failed validation.
  - Step 7 — customer signs off → migration complete.
- **Encryption guarantees during migration:**
  - Source CSV stays in S3 only as long as the import takes; deleted after.
  - PHI is encrypted with the tenant's KMS key BEFORE first DynamoDB write.
  - HMACs for searchable fields (email, phone, QID) generated under the tenant's HMAC key.
  - Migration audit row written for every imported entity (HIPAA).

#### Step 7 follow-ups (optional polish)
- Hardened operator Lambda role with explicit DENY on `kms:Decrypt` for all `T_*` tenant keys (defense-in-depth).
- Tenant onboarding wizard inside the operator console (today: manual via DDB seed script + KMS console).
- CloudFront BytesDownloaded per-tenant (requires field-level CloudFront real-time logs piped to per-tenant metric publisher).
- Cost Explorer per-tenant tagging + display in the Usage card.

### Reference SaaS patterns we're following

- **Athenahealth** — single auth domain, generic role groups, tenant in JWT claim.
- **Stripe Connect** — `auth.stripe.com` single login URL, organization-id in JWT, no tenant in URL.
- **Vercel Teams** — one auth surface, team-id claim, generic permissions.
- **Auth0 Organizations** — same model formalized as a product feature.
- **Particle Health / Redox** — interop platforms; vendor sees query counts, never patient payloads.

### Constraints (do not violate)

- Operator console **never** shows patient / doctor / appointment data — only platform admin metrics.
- All PHI is envelope-encrypted with per-tenant KMS CMKs (Step 3).
- HMAC search fields use per-tenant KMS HMAC keys (Step 4).
- Compliance: HIPAA, PDPPL (Qatar), GDPR — see `AKW-CCM-06.md`.
- Conversation rule: step-by-step, brief, easy English, points list.
