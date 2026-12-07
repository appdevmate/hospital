# Akwadona Hospital Platform — Functional Specification (System of Record)

| Document control | |
|---|---|
| **Document ID** | AKW-FS-03 |
| **Document type** | Functional Specification Document (FSD) — the system of record for what the platform does |
| **Version** | 1.8 |
| **Status** | Approved |
| **Classification** | Confidential — Internal |
| **Owner** | Product |
| **Approver** | Founder |
| **Effective date** | 2026-10-30 |
| **Review cycle** | **Every pull request that changes behaviour must update this document** (rule in `../skills/akwadona-code-standards/SKILL.md`). Full review quarterly. |
| **Supersedes** | `archive/07-operator-console.md`, `archive/15-tenant-onboarding-wizard.md`, `archive/32-blood-bank-module.md`, `archive/13-i18n.md`, `archive/user-roles.md`, `archive/SaaS-Calendar-Guide.md`, `archive/10-doctor-id-refactor.md` (behavioural parts); the five never-written module docs (pharmacy, ScribeFirst, documents, appointments, consultations) |
| **Related documents** | AKW-SAD-02 (how it is built), AKW-ICD-04 (exact API payloads), AKW-SSP-05 (security controls), AKW-EH-10 (how to change it) |

| Revision history | | | |
|---|---|---|---|
| **Version** | **Date** | **Author** | **Change** |
| 1.0 | 2026-10-30 | Platform team | First complete feature inventory, extracted from the Lambda handlers and Angular routes as of the 2026-10-29 change set |
| 1.1 | 2026-10-31 | Platform team | Added "This document answers" and "Abbreviations used in this document" blocks after document control |
| 1.2 | 2026-11-09 | Platform team | ADR-013 stack split (Core / API / Monitoring); new post-rebuild identifiers; DNS corrected to Route 53 |
| 1.3 | 2026-11-20 | Platform team | Module batch 1 (ADR-017): new §6a Outpatient, §14a Notifications and reminders, §17.7 Module kit; six new staff roles; patient emergency contact (PAT-10); doctor-leave check on appointments (APPT-9); languages row corrected to en, ar, fr, es, de, nl |
| 1.4 | 2026-11-20 | Platform team | Module batch 2: new §6b Inpatient, §6c Nursing, §6d Emergency, §6e Surgery; §17.7 gains three engine rules (delete is admin-only by default, a closed row refuses actions, a workflow button cannot be pressed twice); constants |
| 1.5 | 2026-11-20 | Platform team | Module batch 3: new §10a Laboratory, §10b Radiology, §10c Inventory, §13a Billing, §13b Insurance; role Stores; §17.7 gains "two people, one record", replay-safe buttons, per-role field hiding, read-only details view; constants |
| 1.6 | 2026-11-21 | Platform team | Module batch 4: new §12a Forms and consent, §14b Reports, §15a Staff (HR), §16a Patient portal (separate patient user pool, ADR-019); every module on the 20-module list now exists |
| 1.7 | 2026-11-21 | Platform team | §17.5 Idempotency: replay memory is per hospital and encrypted in every Lambda (R-30 closed) |
| 1.8 | 2026-12-07 | Platform team | Tiryaq tour fixes: §6.x appointments (doctorId, duty hours, launcher), §8.x consultations (vitals, catalogues, sign-off), §10.x pharmacy allergy safety, §16.x operator users, §17.8 encryption-on-update rule, §17.9 code catalogues |

## This document answers

1. What does the system do when a user does X — for every module, without reading the code?
2. Which roles exist, which screens can each role open, and what does the server check on top of that?
3. What are the exact business rules: required fields, uniqueness, vital-sign ranges, allergy override, blood compatibility, appointment conflicts, document folders and limits?
4. Which API route performs each operation, and who may call it?
5. What are all the tunable constants (token lifetimes, rate limits, expiry windows, file sizes, shelf lives) and where is each set?
6. What is not built yet (so nobody describes it as present)?
7. How is this document kept current when behaviour changes?

## Abbreviations used in this document

> **Why this table exists.** Every short form that appears anywhere in this document is listed here with (1) what the letters stand for and (2) what it means in plain words. If a term is not here and is not obvious, that is a documentation bug — add it. The complete glossary with examples and console links is AKW-SO-01 Appendix A.

| Abbreviation | Stands for | What it means |
|---|---|---|
| **ABO** | ABO blood group system | The A, B, AB, O blood types. |
| **ADR** | Architecture Decision Record | A short note that records one design decision and why it was made. They live in AKW-ADR-11. |
| **AES** | Advanced Encryption Standard | The standard symmetric encryption algorithm. "AES-256" uses a 256-bit key. |
| **AI** | Artificial Intelligence | Software that performs tasks that normally need human judgement — here, turning a transcript into a clinical note. |
| **API** | Application Programming Interface | The set of URLs one program calls to use another program's features. Ours is a REST API. |
| **ARN** | Amazon Resource Name | The unique ID string of any AWS resource. |
| **AWS** | Amazon Web Services | Amazon's cloud-computing platform. Everything Akwadona runs on it. |
| **BAA** | Business Associate Agreement | A contract required by the US health-privacy law HIPAA between a hospital and any company (like Akwadona) that handles patient data for it. It says how the data will be protected. |
| **CDK** | Cloud Development Kit | AWS's tool for describing infrastructure in a programming language (we use TypeScript). It compiles to CloudFormation. |
| **CMK** | Customer Managed Key | A KMS encryption key that we create and control (as opposed to one AWS manages for us). |
| **CNAME** | Canonical Name record | A DNS record that says "this name is an alias of that name". |
| **CORS** | Cross-Origin Resource Sharing | The browser rule that decides which websites may call our API. We allow only our own domains. |
| **CRUD** | Create, Read, Update, Delete | The four basic data operations. |
| **CSV** | Comma-Separated Values | A plain text table that any spreadsheet can open. |
| **CT** | Computed Tomography | A scanner that takes many X-ray slices and builds a 3-D picture. Uses radiation. |
| **EDI** | Electronic Data Interchange | Computers of two organisations exchanging business documents (orders, claims) in an agreed format, with no person typing. |
| **ER** | Emergency Room | The part of the hospital that takes patients who arrive without an appointment and may be seriously ill. |
| **FIFO** | First In, First Out | The first person to join a queue is the first to be served. The waiting list is ordered this way. |
| **ICD-10 / CPT** | International Classification of Diseases, 10th revision / Current Procedural Terminology | The standard code lists insurers expect: ICD-10 for the diagnosis, CPT for what was done. Not used yet (open item in §13b). |
| **ICU** | Intensive Care Unit | The ward for the sickest patients, with one nurse for one or two patients. |
| **IV / IM / SC** | Intravenous / Intramuscular / Subcutaneous | Three ways to inject a medicine: into a vein, into a muscle, under the skin. |
| **MAR** | Medication Administration Record | The list of every planned dose for a patient and what happened to it: given, held, refused, or missed. |
| **MRI** | Magnetic Resonance Imaging | A scanner that uses a strong magnet and radio waves. No radiation. |
| **PACS** | Picture Archiving and Communication System | The hospital's store for medical images (X-rays, scans) and the viewer to look at them. |
| **PCI** | Payment Card Industry (Data Security Standard) | The card companies' rules for anyone who stores card numbers. We avoid the rules by never storing them. |
| **PO** | Purchase Order | The written order sent to a supplier: what, how many, at what price. |
| **HR** | Human Resources | The department that looks after staff (hiring, leave, records). Also the name of a staff role. |
| **CSS** | Cascading Style Sheets | The language that styles web pages. |
| **DDB** | DynamoDB | Short form of DynamoDB, AWS's NoSQL database. |
| **DEK** | Data Encryption Key | The key that actually encrypts a row's fields. A fresh one per row. |
| **DICOM** | Digital Imaging and Communications in Medicine | The standard file format for medical images (X-ray, CT, MRI). |
| **DNS** | Domain Name System | The internet's phone book — turns akwadona.com into a server address. Ours is in Route 53; GoDaddy only holds the registration. |
| **DOB** | Date of Birth | The date a person was born. |
| **EH** | Engineering Handbook | The document-type code for the engineering handbook (AKW-EH-10). |
| **FS** | Functional Specification | The document that describes what the system does — every feature, rule, and setting — without describing how it is built. |
| **FSD** | Functional Specification Document | Same as FS. |
| **GIF** | Graphics Interchange Format | An older image format. |
| **HMAC** | Hash-based Message Authentication Code | A fingerprint of a value computed with a secret key. Same value + same key = same fingerprint; different keys give different fingerprints. We use it to search encrypted fields. |
| **HL7 / ASTM** | Health Level Seven / ASTM International | The two common message formats by which lab analysers and hospital systems exchange orders and results. |
| **HTTP** | Hypertext Transfer Protocol | The protocol the web uses to move pages and data. |
| **i18n** | internationalisation | Building software so it can show different languages (18 letters between i and n). |
| **IAM** | Identity and Access Management | AWS's permission system: which user or service may do which action on which resource. |
| **ICD** | Interface Control Document / International Classification of Diseases | ICD the document: the exact contract for how one system talks to another (our API). ICD the medical code: a worldwide numbering of diagnoses, e.g. ICD-10. |
| **ISO** | International Organization for Standardization | The body that publishes international standards; ISO 27001 is the information-security one. |
| **IT** | Information Technology | Computers, networks, and software — and the department that runs them. |
| **JPEG** | Joint Photographic Experts Group | A common photo image format. |
| **JSON** | JavaScript Object Notation | The text format our API uses for data. |
| **JWT** | JSON Web Token | A signed digital ID card the browser sends with every request. It names the user, their hospital, and their role. |
| **KMS** | Key Management Service | AWS's vault for encryption keys. Keys never leave it; it encrypts and decrypts on request. |
| **LOINC** | Logical Observation Identifiers Names and Codes | A worldwide code set for lab tests and clinical measurements. |
| **MFA** | Multi-Factor Authentication | Needing two proofs to sign in — a password plus a code from a phone app. |
| **PDF** | Portable Document Format | A fixed-layout document file. |
| **PDPPL** | Personal Data Privacy Protection Law | Qatar's national privacy law (Law No. 13 of 2016). Qatar's equivalent of GDPR. |
| **PHI** | Protected Health Information | Any information that identifies a patient and relates to their health: name, ID number, diagnosis, medication, phone, date of birth. |
| **PITR** | Point-In-Time Recovery | DynamoDB's continuous backup — restore the table to any second in the last 35 days. |
| **PK** | Partition Key | The main lookup key of a DynamoDB row — the "drawer". |
| **PNG** | Portable Network Graphics | A common lossless image format. |
| **PWA** | Progressive Web App | A web app that can be installed like a phone app and work offline. |
| **QA** | Quality Assurance | Testing. |
| **QID** | Qatari ID | The national identity number of a Qatar resident (11 digits). |
| **Rh** | Rhesus factor | The + or − part of a blood type. |
| **RPO** | Recovery Point Objective | How much recent data we may lose in a disaster. Ours: 15 minutes. |
| **RR** | Risk Register | A list of every known risk with a score, an owner, and a plan. |
| **RTL** | Right-to-Left | Text direction for Arabic, Hebrew, Urdu. Our layout flips for these languages. |
| **S3** | Simple Storage Service | AWS file storage — a bucket holds files of any size. |
| **SAD** | Solution Architecture Document | The master technical design document: how the whole system is built, from infrastructure to data to security. |
| **SAML** | Security Assertion Markup Language | An older standard for single sign-on between organisations. On the roadmap for hospitals with their own identity systems. |
| **SES** | Simple Email Service | AWS's service for sending e-mail. |
| **SHA-256** | Secure Hash Algorithm, 256-bit | A one-way fingerprint of some data. Change one letter and the fingerprint is completely different. Used to prove a signed form was not changed. |
| **SKU** | Stock Keeping Unit | The store room's own code for one kind of item. |
| **STAT** | from Latin *statim*, "immediately" | The highest priority for a test or a study: do it now. |
| **SHA** | Secure Hash Algorithm | A family of one-way hash functions. SHA-256 is the one we use. |
| **SK** | Sort Key | The second part of a DynamoDB key — the "folder inside the drawer". |
| **SMS** | Short Message Service | A text message to a phone. Cognito can send login codes by SMS; we use authenticator apps instead. Appointment reminders by SMS are a connector stub (§14a). |
| **SOAP** | Subjective, Objective, Assessment, Plan | The standard four-part structure of a clinical note: what the patient says, what the doctor observes, the diagnosis, and the treatment plan. |
| **SSP** | System Security Plan | The document that lists every security control the system has, how it is implemented, and its status. A NIST-defined document type. |
| **TLS** | Transport Layer Security | The encryption that protects data travelling over the internet — the "S" in HTTPS. |
| **TOTP** | Time-based One-Time Password | The six-digit code from an authenticator app that changes every 30 seconds. |
| **TTL** | Time To Live | A "delete me after this time" marker on a database row. DynamoDB removes expired rows for free. |
| **UI** | User Interface | The screens a person uses. |
| **URL** | Uniform Resource Locator | A web address. |
| **SpO₂** | Peripheral oxygen saturation | How much oxygen the blood carries, as a percentage, measured with a clip on the finger. |
| **UTC** | Coordinated Universal Time | The world's reference clock. Qatar is UTC + 3 hours. |
| **UUID** | Universally Unique Identifier | A random 36-character ID that will never collide. |
| **WHO** | World Health Organization | The United Nations health agency. Its Surgical Safety Checklist (sign in · time out · sign out) is the model for our theatre checks. |

**How to use this document.** Every module has the same shape: *Purpose · Who can use it · Screens · Operations · Business rules · Data · Open items.* The **Business rules** tables are the authoritative statement of behaviour — they were read from the code, with the source file named, so a question about "what does the system do when…" is answered here without opening the code. Section 18 is a register of every tunable constant. Section 19 is the maintenance rule.

---

## 1. Introduction

### 1.1 Purpose
To describe, completely and in one place, what the Akwadona platform does: every module, every role, every screen, every operation, every business rule, every setting. This is the document to consult before reading code.

### 1.2 Scope
The production platform as of the 2026-10-29 change set. Behaviour that exists only on the roadmap is listed under **Open items** per module and in AKW-RR-12, never described as present.

### 1.3 Conventions
- **Route** = HTTP method + path on the API (`AKW-ICD-04` has payloads). All routes require a valid JWT; "Roles" column is the additional gate inside the Lambda.
- **Role names** are the Cognito groups: `Admin`, `Developers`, `Doctors`, `Pharmacists`, `Operator`. The Angular app maps them to `admin`, `developer`, `doctor`, `pharmacist`, `operator`.
- **Tenant** = one hospital. Every operation below is implicitly scoped to the caller's tenant; cross-tenant access returns **404**.
- **PHI** (Protected Health Information) fields are encrypted at rest; they are named per module.

---

## 2. Roles and permissions

### 2.1 Role catalogue

| Role | Cognito group | JWT `role` claim | Tenant-scoped? | Typical user |
|---|---|---|---|---|
| Platform operator | `Operator` | `operator` | No — sees all tenants' metadata, **no PHI** | Akwadona staff |
| Hospital administrator | `Admin` | `tenant_user` | Yes | Hospital IT / practice manager |
| Developer | `Developers` | `tenant_user` | Yes | Hospital technical power user |
| Doctor | `Doctors` | `tenant_user` + `doctorId` | Yes — further scoped to own patients | Clinician |
| Pharmacist | `Pharmacists` | `tenant_user` | Yes | Pharmacy staff |
| Nurse | `Nurses` | `tenant_user` | Yes | Ward and clinic nurses |
| Receptionist | `Reception` | `tenant_user` | Yes | Front desk |
| Laboratory technician | `LabTechs` | `tenant_user` | Yes | Laboratory staff |
| Radiologist | `Radiologists` | `tenant_user` | Yes | Radiologists **and** imaging technologists |
| Billing officer | `Billing` | `tenant_user` | Yes | Billing clerk, insurance desk |
| HR officer | `HR` | `tenant_user` | Yes | Staff files, leave, roster, training |
| Storekeeper | `Stores` | `tenant_user` | Yes | Store room, purchasing |
| Patient | — (separate **patient** user pool) | — | Yes, to one patient | Uses only `/portal`; never a staff user (ADR-019) |
| (no group) | — | `tenant_user` | Yes | Lands on dashboard, no module access — guardrail |

### 2.2 Screen access matrix (from `src/app.routes.ts`)

| Screen (route) | Admin | Developers | Doctors | Pharmacists | Operator |
|---|---|---|---|---|---|
| Dashboard `/` | ✓ | ✓ | ✓ | ✓ | — |
| Patients `/patients-management`, `/patient-profile/:id` | ✓ | ✓ | ✓ (own patients) | — | — |
| Consultation `/consultation/:id`, `/view` | ✓ | ✓ | ✓ | — | — |
| Doctors `/doctors-management` | ✓ | ✓ | — | — | — |
| Appointments `/appointments` | ✓ | ✓ | ✓ | ✓ | — |
| Calendar `/calendar` | ✓ | ✓ | ✓ | ✓ | — |
| Invoices `/invoices` | ✓ | ✓ | ✓ | ✓ | — |
| Pharmacy `/pharmacy` | — | — | — | ✓ | — |
| Blood bank `/blood-bank` | ✓ | ✓ | ✓ | ✓ | — |
| ScribeFirst `/voice-scribe` | — | ✓ | ✓ | — | — |
| Documents `/documents` | ✓ | ✓ | ✓ | — (API: prescriptions + pharmacy-approvals folders) | — |
| Notifications `/notifications`, Profile `/user-profile` | ✓ | ✓ | ✓ | ✓ | — |
| Outpatient `/outpatient` (also Nurses, Reception) | ✓ | ✓ | ✓ (own rows) | — | — |
| Inpatient `/inpatient` (also Nurses, Reception) | ✓ | ✓ | ✓ | — | — |
| Nursing `/nursing` (also Nurses) | ✓ | ✓ | ✓ | — | — |
| Emergency `/emergency` (also Nurses, Reception) | ✓ | ✓ | ✓ | — | — |
| Surgery `/surgery` (also Nurses) | ✓ | ✓ | ✓ | — | — |
| Laboratory `/laboratory` (also Nurses, LabTechs) | ✓ | ✓ | ✓ | — | — |
| Radiology `/radiology` (also Nurses, Radiologists, Reception) | ✓ | ✓ | ✓ | — | — |
| Billing `/billing` (also Billing, Reception) | ✓ | ✓ | — | — | — |
| Insurance `/insurance` (also Billing, Reception) | ✓ | ✓ | ✓ (no claims tab) | — | — |
| Inventory `/inventory` (also Stores, Nurses, LabTechs, Radiologists, Reception) | ✓ | ✓ | ✓ | ✓ | — |
| Forms and consent `/forms` (also Nurses, Reception) | ✓ | ✓ | ✓ | — | — |
| Staff `/staff` (also HR; Doctors and Nurses see the roster tab only) | ✓ | ✓ | roster | — | — |
| Portal accounts `/portal-accounts` (also Reception) | ✓ | ✓ | — | — | — |
| Reports `/reports` (Doctors, Nurses: activity and beds; Billing: money; HR: staff) | ✓ | ✓ | ✓ | — | — |
| Patient portal `/portal` | patients only, with a patient-pool sign-in | | | | |
| Admin panel `/admin-panel` | ✓ | ✓ | — | — | — |
| Operator console `/operator`, `/operator/onboard` | — | — | — | — | ✓ |

Guard order: `authGuard` (token present, not expired) → `roleGuard(set)` → `operatorGuard`. The back end re-checks every gate; the front end is convenience, not security.

### 2.3 Server-side gates (what the Lambda checks beyond "valid JWT")

| Gate | Where | Passes when |
|---|---|---|
| Tenant assigned | every Lambda `getTenant()` | `tenantId` claim present and ≠ `UNASSIGNED` → else 403 |
| Plan throttle | every Lambda `throttle.precheck()` | under per-minute and daily quota → else 429 |
| Admin | admin-panel, examinations (create), appointments (create) | group ∈ {`Admin`, `Developers`} |
| Admin or operator | 6 reference-data mutations | group ∈ {`Admin`, `Developers`} or `role === 'operator'` |
| Operator | all `/operator/*` | `role === 'operator'` → else 403 |
| Doctor-or-admin | examinations | group ∈ {`Doctors`, `Admin`, `Developers`} |
| Folder access | documents | group ∈ `FOLDER_ACCESS[folder]` (§12) |
| Own-patient scope | patients list for doctors | rows linked via `DOCTOR#<doctorId>` / `PATIENT#…` only |
| Module-kit role gate | every module-kit Lambda (§17.7) | caller's group ∈ the entity's `read` / `write` / `remove` list; Admin and Developers always pass unless the rule is marked strict; the operator token is always refused (403) |
| Module-kit row scope | outpatient | a doctor sees and changes only rows that name them (`doctorId`, `fromDoctorId`, `toDoctorId`); anything else answers 404 |

---

## 3. Authentication and session

**Purpose.** Sign users in against the hospital's own branded screen; carry hospital, role, and doctor identity in a signed token.

**Screens.** `/login`, `/forgot-password` (public). Six languages; RTL for Arabic.

**Operations.**

| Step | Mechanism | Rule |
|---|---|---|
| Sign in | Cognito `InitiateAuth` `USER_PASSWORD_AUTH` from the browser | Username or e-mail; password policy 12+ chars, upper/lower/digit/symbol |
| First login | `NEW_PASSWORD_REQUIRED` challenge | Temporary passwords expire after 3 days |
| MFA | `SOFTWARE_TOKEN_MFA` challenge if the user enrolled an authenticator app | Pool is `OPTIONAL` — nobody is forced (AKW-RR-12 R-03) |
| Forgot password | Cognito `ForgotPassword` → e-mail code via SES from `noreply@akwadona.com` | Only for users who have signed in at least once (`CONFIRMED`); never reveals whether a username exists |
| Token claims | Pre-token Lambda adds `email`, `name`, `tenantId`, `role`, `tenantSlug`, `doctorId` (doctors only) to access **and** ID tokens | Access/ID valid 1 h; refresh 30 d |
| Storage | `accessToken` in `sessionStorage` (tab) and `localStorage` (survive close) | Sent only to the API host and Cognito hosts (`auth.interceptor.ts`) |
| Wrong hospital URL | `tenant.service.ts` compares subdomain to `tenantSlug` claim | User is redirected to their own subdomain |
| Sign out | Tokens cleared client-side | Cognito sessions are not globally revoked on sign-out (operator can `admin-user-global-sign-out`) |

**Business rules (source: `cognito-pre-token-generation/index.js`, `cognito-auth.service.ts`).**

| # | Rule |
|---|---|
| AUTH-1 | A user with no `custom:tenantId` gets `tenantId = UNASSIGNED` and is rejected by every Lambda with 403 — login succeeds, nothing works. Operators have `tenantId = OPERATOR`. |
| AUTH-2 | `doctorId` is resolved by HMAC-hashing the user's e-mail with the tenant key and querying `emailHash-EntityType-index`; falls back to the legacy plaintext `email-index` for doctors created before encryption. If neither matches, no `doctorId` claim → the doctor sees an empty patient list. |
| AUTH-3 | Raw Cognito exception names are never shown; the UI maps a fixed set to translation keys and everything else to "unknown". |
| AUTH-4 | The pre-token Lambda is warmed every 5 minutes; Cognito aborts the trigger at 5 s, which would surface as a 504 on login. |

**Open items.** MFA REQUIRED for Operator/Admin (R-03); SAML federation with hospital identity providers (roadmap).

---

## 4. Patients

**Purpose.** Register and manage patients; the anchor entity for consultations, appointments, prescriptions, documents, payments, and blood requests.

**Who.** Admin, Developers (all patients in the tenant); Doctors (only patients linked to them).

**Screens.** Patients Management (list with search, filters, sort, pagination, soft-deleted view, restore); Patient Profile (demographics, history, allergies, medications, consultations, documents, payments, surgeries).

**Operations.**

| Route | Roles | Behaviour |
|---|---|---|
| `GET /patients` | Admin/Dev: all; Doctor: own | Paginated list. Fast path (no sort, no name/DOB/search filter): DynamoDB cursor. Full path (sort or encrypted-field filter): loads the tenant's patients, decrypts, filters, sorts, offset-slices; `totalCount` exact. |
| `GET /patients/search` | same | Filter-driven search (`getPatientsDataByFilters`) |
| `POST /patients` | Admin/Dev (Doctors on some stacks) | Create with uniqueness locks |
| `GET /patients/{id}` | same | Single profile, decrypted; 404 if another tenant's |
| `PATCH /patients/{id}` | same | Update; re-encrypts with the row's existing DEK |
| `DELETE /patients/{id}` | Admin/Dev | **Soft delete** — sets `deletedAt`; row stays |
| `PATCH /patients/{id}/restore` | Admin/Dev | Clears `deletedAt` |

**Business rules (source: `createPatient/index.js`, `getAllPatients/index.js`, `updatePatient/index.js`).**

| # | Rule |
|---|---|
| PAT-1 | Required on create: `name` (≥ 3 chars), `dob`, `gender`, `phone`, `qid` (exactly 11 digits). |
| PAT-2 | **Uniqueness:** Qatari ID and phone are unique **within the tenant**. Enforced by `QID_LOCK#<HMAC>` and `PHONE_LOCK#<HMAC>` rows written in the same transaction as the profile; a second registration fails with 409. Locks use the HMAC so the plaintext ID never appears in a key and two hospitals can register the same person. |
| PAT-3 | Encrypted fields: `name, dob, qid, phone, email, medicalHistory, notes, allergies, medications, bloodGroup, emergencyContactName, emergencyContactPhone, emergencyContactRelation`. Hashed for lookup: `qidHash, emailHash, phoneHash`. |
| PAT-4 | Name search, name filter, DOB range, and free-text search run **after decryption** (these fields are ciphertext in the table). Gender, insurance, status, and deleted-state filters run in DynamoDB. |
| PAT-5 | Allowed sort fields: `name, gender, insurance, status, dob, timestamp`. Unknown sort field is ignored. `pageSize` clamps to 1–100, default 25. |
| PAT-6 | A doctor's list is the set of `DOCTOR#<doctorId>` → `PATIENT#…` link rows, batch-fetched, filtered to the caller's tenant, soft-deleted rows removed, sorted by name. |
| PAT-7 | Soft-deleted patients are hidden by default; `showDeleted=true` lists only deleted ones. Hard delete is operator-assisted (audit retention). |
| PAT-8 | Per-tenant counter `COUNTER#PATIENTS#<tenantId>` gives `totalCount` in O(1) when no filters are set. |
| PAT-9 | Every create/update/delete writes an `AUDIT#` row (actor e-mail, action, timestamp, encrypted before/after). |
| PAT-10 | **Emergency contact** (optional): name, phone, relation. All three are encrypted. The phone keeps only digits and a leading `+`. Shown on the New / Edit Patient forms and on the Patient Profile. |

**Data.** `PATIENT#<uuid>` / `PROFILE`; lock rows; `DOCTOR#…`/`PATIENT#…` links; `COUNTER#PATIENTS#<tenant>`.

**Open items.** Patient merge; family / guardian links; insurance verification integration.

---

## 5. Doctors and reference data

**Purpose.** Maintain clinician profiles, their departments and specialisations, duty schedule, and the doctor-to-patient assignment used for scoping.

**Who.** Admin, Developers.

**Screens.** Doctors Management (list, filters, sort, create with inline new department/specialisation, edit, delete).

**Operations.**

| Route | Roles | Behaviour |
|---|---|---|
| `GET /doctors`, `GET /doctors/{id}` | tenant | List (same fast/full split as patients) and single |
| `POST /doctors` | Admin/Dev | Create with three uniqueness locks (e-mail, QID, phone) |
| `PATCH /doctors/{id}`, `DELETE /doctors/{id}` | Admin/Dev | Update; soft delete |
| `GET /doctors/email/{email}` | tenant | Lookup via HMAC on `emailHash-EntityType-index` |
| `GET /departments`, `GET /specializations` | tenant | Global reference lists (seeded: 28 departments, 47 specialisations) |
| `POST /departments`, `POST /departments/bulk`, `DELETE /departments` (all) | **Admin / Developers / operator only** (gate added 2026-10-29) | Mutate the **global** list shared by every tenant |
| `POST /specializations`, `POST /specializations/bulk`, `DELETE /specializations` | same | same |

**Business rules (source: `createDoctor/index.js`, `getAllDoctors/index.js`, reference-data Lambdas).**

| # | Rule |
|---|---|
| DOC-1 | Required: name, e-mail, QID (11 digits), phone, department, specialisation. E-mail, QID, phone unique within the tenant (`EMAIL_LOCK`, `QID_LOCK`, `PHONE_LOCK` HMAC rows in one transaction). |
| DOC-2 | Encrypted: `name, dob, qid, phone, email, licenseNumber, education, notes`. Plaintext (filterable in DynamoDB): `gender, insurance, status, department, specialization, experienceYears, experienceMonths, dutyDays, dutyStart, dutyEnd, bloodGroup, hiringDate`. |
| DOC-3 | `dutyDays` (array of weekday names) + `dutyStart`/`dutyEnd` drive appointment validation (APPT-3). |
| DOC-4 | Departments and specialisations are **global** (not per tenant). Deleting all removes them for every hospital — hence the Admin/operator gate. |
| DOC-5 | Creating a doctor also creates the Cognito user in the `Doctors` group (admin-panel path) so the e-mail → `doctorId` link resolves at login. |
| DOC-6 | Sort fields allowed: `name, gender, insurance, department, specialization, status, dob, hiringDate, timestamp, experienceYears, experienceMonths, education, dutyDays, dutyStart, dutyEnd, notes, bloodGroup`. |

**Open items.** Per-tenant departments; doctor leave calendar; licence expiry reminders.

---

## 6. Appointments

**Purpose.** Book and track patient visits against a doctor's duty schedule.

**Who.** Create: Admin/Developers. View/update: all tenant roles. Doctors see their own.

**Screens.** Appointments (list by date/doctor/status, create, status transitions, cancel with reason).

**Operations.** `GET/POST /appointments`, `GET/PATCH/DELETE /appointments/{apptId}`.

**Business rules (source: `akwadona-appointments/index.js`).**

| # | Rule |
|---|---|
| APPT-1 | Statuses: `scheduled → checked-in → in-progress → completed`, or `cancelled`, or `no-show`. `cancelReason` is required when cancelling. |
| APPT-2 | Only administrators (Admin/Developers) can create appointments (403 otherwise). |
| APPT-3 | The doctor must be on duty on that weekday (`dutyDays`), else 400 naming the duty days. |
| APPT-4 | The slot end must be in the future (400 "already passed"). |
| APPT-5 | A doctor may have many appointments per day but **no overlapping intervals**; an overlap returns 409 naming the clashing slot. |
| APPT-6 | `duration` defaults to `endTime − startTime` in minutes, or 30 if not derivable. |
| APPT-7 | Encrypted: `chiefComplaint, notes, cancelReason`. |
| APPT-9 | **Doctor leave.** An appointment cannot be created on, or moved to, a date inside an **approved** leave of that doctor (§6a) — 409 "Doctor is on leave from … to …". Cancelling is always allowed. |
| APPT-10 | A reminder is sent before the appointment (§14a). The appointment row gets `reminderSentAt` so it is sent once only. |
| APPT-8 | Idempotent create: `X-Client-Request-Id` is remembered 24 h (`IDEMP#` row) so an offline-queue replay never double-books. |

**Open items.** Direct self-booking (the portal sends a request to the waiting list, §16a); SMS reminders (connector stub, §14a); recurring appointments.

---

### 6.x Rules added 2026-11-30 (Tiryaq tour)

| Rule | What happens |
|---|---|
| APPT-20 Doctor key | An appointment stores the doctor's **ID** (`doctorId`), never the e-mail. Booking does not need the doctor's e-mail. |
| APPT-21 Duty days **and** hours | The slot must fall on a duty day **and** fit fully inside the doctor's duty hours (`dutyStart`–`dutyEnd`). 11:30–12:00 fits a 08:00–12:00 doctor; 11:45–12:15 does not. A shift whose end is before its start (22:00–06:00) runs past midnight. No hours set = no limit. Checked on the screen and again on the server (`dutyError()`), on create and on every move. |
| APPT-22 Doctor's own list | A doctor login sees only appointments whose `doctorId` matches the `doctorId` in their token. A doctor token without `doctorId` sees nothing (never everything). |
| APPT-23 Doctor edits | A doctor may edit or cancel only their own appointments and cannot move one to another doctor. |
| APPT-24 Start / open consultation | ▶ on a checked-in or in-progress appointment creates the consultation **for the appointment's doctor** (or reopens the linked one — never a duplicate) and opens it. Same code on the Appointments page and the Patient profile (`ConsultationLauncherService`). |
| APPT-25 Edits keep encrypted text | Cancelling or editing re-encrypts **every** encrypted field (chief complaint, notes, cancel reason) with the row's new key, so nothing becomes unreadable. An explicit empty value still clears a field. See §17.8. |

## 6a. Outpatient (waiting list, referrals, follow-ups, doctor leave)

**Purpose.** Everything around a clinic visit that is not the appointment itself: who is waiting for a slot, who was sent to another doctor, who must come back, and when a doctor is away.

**Who.** Admin, Developers, Nurses, Reception: all rows. Doctors: only rows that name them. Pharmacists and the operator: no access.

**Screens.** Outpatient (`/outpatient`) — five counters on top, then four tabs: Waiting list, Referrals, Follow-ups, Doctor leave. Drawn by the generic module page (§17.7).

**Operations.** All under `/outpatient/…` (Lambda `akwadona-outpatient`, stack `AkwadonaModulesStack`).

| Route | Roles | Behaviour |
|---|---|---|
| `GET /outpatient/summary` | clinical staff | Counters: waiting, offered, open referrals, follow-ups due, follow-ups upcoming (a doctor's counters cover own rows only) |
| `GET·POST /outpatient/waiting-list`, `GET·PATCH·DELETE /outpatient/waiting-list/{id}` | read: clinical staff · write: Doctors, Nurses, Reception · delete: Admin/Dev | Queue of patients who want a slot |
| `POST /outpatient/waiting-list/{id}/offer` · `/book` · `/cancel` | write roles | Workflow steps |
| `GET·POST /outpatient/referrals`, `…/{id}` | read: clinical staff · write: Doctors | Send a patient to another doctor, a department, or an outside facility |
| `POST /outpatient/referrals/{id}/send` · `/accept` · `/decline` · `/complete` · `/cancel` | Doctors | Workflow steps |
| `GET·POST /outpatient/follow-ups`, `…/{id}` | read: clinical staff · write: Doctors, Nurses, Reception | "Come back on this date" list |
| `POST /outpatient/follow-ups/{id}/schedule` · `/complete` · `/missed` · `/cancel` | write roles | Workflow steps |
| `GET·POST /outpatient/doctor-leave`, `…/{id}` | read: clinical staff · write: Doctors | Leave requests |
| `POST /outpatient/doctor-leave/{id}/approve` · `/reject` | **Admin/Dev only** | Decide a request |
| `POST /outpatient/doctor-leave/{id}/cancel` | Doctors (own), Admin/Dev | Withdraw |

"Clinical staff" = Doctors, Nurses, Reception, plus Admin and Developers.

**Business rules (source: `akwadona-outpatient/index.js`, engine `_shared/module-kit.js`).**

| # | Rule |
|---|---|
| OPD-1 | **Waiting list.** Needs a patient and a doctor *or* a department. Priority `routine` (default) or `urgent`. Listed first come, first served (FIFO, oldest first). |
| OPD-2 | Waiting-list states: `waiting → offered → booked`; `waiting`/`offered → cancelled` or `expired`; `expired → waiting`. `booked` and `cancelled` are final. |
| OPD-3 | *Offer* needs a date and start time, and the date cannot be in the past. *Book* needs the appointment number — the appointment itself is created on the Appointments page, so all appointment rules (APPT-1…10) still apply. |
| OPD-4 | **Referral.** Needs patient and reason. Internal: needs a target doctor or department. External: needs the facility name. A doctor cannot refer to themselves. Urgency `routine` (default), `urgent`, `emergency`. |
| OPD-5 | Referral states: `draft → sent → accepted → completed`; `sent → declined`; `draft`/`sent`/`accepted → cancelled`. A referral may be created directly as `sent`. Declining needs a reason. `completed`, `declined`, `cancelled` are final and the row is locked (409 on edit). |
| OPD-6 | A doctor always refers in their own name: for a doctor, `fromDoctorId` is taken from the login token, whatever the request says. |
| OPD-7 | **Follow-up.** Needs patient, due date, reason. States: `pending → scheduled → completed`; `pending`/`scheduled → missed` or `cancelled`; `missed → pending`/`scheduled`. `completed`, `cancelled` are final and locked. For a doctor, `doctorId` is taken from the login token. |
| OPD-8 | **Doctor leave.** Needs doctor, first day, last day (last ≥ first). Types: annual, sick, conference, emergency, other. A doctor can request leave only for themselves and it always starts as `pending`. An administrator may record leave that is already `approved`. |
| OPD-9 | Only Admin / Developers approve or reject leave — through the action route or by editing the status (403 for anyone else). States: `pending → approved`/`rejected`/`cancelled`; `approved → cancelled`. |
| OPD-10 | Approved leave blocks new appointments for that doctor on those dates (APPT-9). Existing appointments are **not** cancelled automatically — the front desk moves them. |
| OPD-11 | A status that drives a workflow cannot be set on create to skip the workflow: anything other than the allowed first states is replaced by the default. |
| OPD-12 | Encrypted: patient name, reason, notes, clinical summary, reply notes, instructions, outcome, contact phone, leave notes. Ids, dates, statuses and department stay readable so lists can be filtered. |
| OPD-13 | Create is idempotent (`X-Client-Request-Id`, 24 h). Delete is a soft delete. Every write leaves an `AUDIT#` row with encrypted before/after. Another hospital's id answers 404. |

**Data.** `WAITLIST#<uuid>`, `REFERRAL#<uuid>`, `FOLLOWUP#<uuid>`, `DOCLEAVE#<uuid>` — all `SK = PROFILE`, found through `tenant-entityType-index`.

**Open items.** Book an appointment straight from a waiting-list offer (today: two steps); message to the receiving doctor when a referral is sent; automatic follow-up when a consultation is signed off.

---

## 6b. Inpatient (wards, beds, admissions, transfers, discharge)

**Purpose.** Know which patient is in which bed, from admission to discharge, and never give one bed to two patients.

**Who.** Admin, Developers, Doctors, Nurses, Reception read everything. Admin / Developers set up wards and beds. Reception, Nurses, Doctors admit. Nurses and Doctors transfer. Only Doctors discharge.

**Screens.** Inpatient (`/inpatient`) — bed counters, then tabs: Admissions (opens on current patients), Beds, Wards, Transfer log.

**Operations.** All under `/inpatient/…` (Lambda `akwadona-inpatient`).

| Route | Roles | Behaviour |
|---|---|---|
| `GET /inpatient/summary` | clinical staff | Beds, occupied, available, being cleaned, in maintenance, occupancy %, and one line per ward |
| `GET·POST /inpatient/wards`, `…/{id}` | read: clinical staff · write, delete: Admin/Dev | Ward set-up |
| `GET·POST /inpatient/beds`, `…/{id}` | read: clinical staff · write, delete: Admin/Dev | Bed set-up. The list shows the patient in each occupied bed. |
| `POST /inpatient/beds/{id}/mark-clean` · `/maintenance` · `/back-in-service` | Doctors, Nurses | Housekeeping steps |
| `POST /inpatient/beds/{id}/release` | Admin/Dev | Free a bed that shows occupied with nobody in it |
| `GET·POST /inpatient/admissions`, `GET·PATCH /inpatient/admissions/{id}` | clinical staff | Admit; edit the open stay |
| `POST /inpatient/admissions/{id}/transfer` | Doctors, Nurses | Move to another bed |
| `POST /inpatient/admissions/{id}/discharge` | **Doctors** (and Admin/Dev) | End the stay |
| `POST /inpatient/admissions/{id}/cancel` | Doctors, Nurses | The admission was entered by mistake |
| `GET /inpatient/transfers` | clinical staff | Read-only log of bed moves |

**Business rules (source: `akwadona-inpatient/index.js`).**

| # | Rule |
|---|---|
| IPD-1 | A ward name is unique in the hospital (letter case ignored). A ward that still has beds cannot be deleted. A closed ward takes no new beds and no new patients. |
| IPD-2 | A bed number is unique inside its ward. An occupied bed cannot be deleted. A bed never changes ward. |
| IPD-3 | **Bed status** is `available`, `occupied`, `cleaning` or `maintenance`. Nobody can type a status: it changes only through admit, transfer, discharge, cancel and the housekeeping buttons. |
| IPD-4 | **One bed, one patient.** Taking a bed is a conditional write: it succeeds only if the bed is `available` at that instant. If two desks try the same bed in the same second, one gets it and the other gets 409 "Bed … is not available". |
| IPD-5 | **One open stay per patient.** Admitting a patient who is already admitted answers 409 and names the ward and bed. |
| IPD-6 | Admission needs patient, bed and reason. The patient must exist in this hospital (another hospital's id reads as "Patient not found"). Ward, bed number and status are filled in by the server. `admittedAt` defaults to now and cannot be in the future. Types: elective (default), emergency, transfer-in, day-case. |
| IPD-7 | **Transfer** takes the new bed first (same rule as IPD-4), then sends the old bed to `cleaning` and writes one line in the transfer log (from, to, reason, who, when). |
| IPD-8 | **Discharge** needs a type (routine, against-medical-advice, transfer-out, deceased, absconded) and a summary. The bed goes to `cleaning`, never straight to `available`. A follow-up date, if given, cannot be in the past and puts the patient on the Outpatient follow-up list (§6a). |
| IPD-9 | **Cancel** needs a reason. The bed is `available` again at once (nobody lay in it) and the patient card gets its earlier status back. |
| IPD-10 | A stay that is discharged or cancelled is closed: no edit, no transfer, no second discharge (409). |
| IPD-11 | `cleaning → available` (cleaning finished); `available`/`cleaning → maintenance`; `maintenance → available`. |
| IPD-12 | The patient card (§4) follows the stay: on admission `status = admitted`, ward and bed number are set; on transfer they change; on discharge `status = discharged` (or `dead` for a death) and ward and bed are cleared. |
| IPD-13 | Occupancy % = occupied ÷ (all beds − beds in maintenance). |
| IPD-14 | Encrypted: patient name, diagnosis, reason, notes, discharge summary, discharge instructions, cancel reason, transfer reason. |

**Data.** `WARD#`, `BED#`, `ADMISSION#`, `BEDTRANSFER#` (all `SK = PROFILE`). Wards and beds hold no patient data.

**Open items.** Gender rule of the ward is stored but not enforced at admission; bed reservation for a planned admission; visual bed map; estimated-discharge board.

---

## 6c. Nursing (vital signs, medication round, notes, care plans, handover)

**Purpose.** The bedside record: what was measured, what was given, what the nurse saw, the plan of care, and the report to the next shift.

**Who.** Doctors and Nurses read everything. Nurses write notes and handovers. Doctors and Nurses record vitals, order and sign doses, and keep care plans. Reception and Pharmacists have no access.

**Screens.** Nursing (`/nursing`) — five counters, then tabs: Vital signs, Medication round (opens on doses still to give), Nursing notes, Care plans (opens on active), Shift handover.

**Operations.** All under `/nursing/…` (Lambda `akwadona-nursing`).

| Route | Roles | Behaviour |
|---|---|---|
| `GET /nursing/summary` | Doctors, Nurses | Vitals alerts in 24 h, doses due now (±60 min), doses overdue, active care plans, handovers waiting to be read |
| `GET·POST /nursing/vitals` | Doctors, Nurses | One set of measurements. `?alert=true` lists only flagged sets. |
| `GET·POST /nursing/notes` | read: Doctors, Nurses · write: Nurses | Free-text nursing note |
| `GET·POST /nursing/mar`, `PATCH /nursing/mar/{id}` | Doctors, Nurses | A planned dose |
| `POST /nursing/mar/{id}/give` · `/hold` · `/refuse` · `/missed` | Doctors, Nurses | What happened to the dose |
| `GET·POST /nursing/care-plans`, `PATCH …/{id}`, `POST …/{id}/resolve` · `/discontinue` | Doctors, Nurses | Problem → goal → what we do |
| `GET·POST /nursing/handovers`, `PATCH …/{id}` | read: Doctors, Nurses · write: Nurses | End-of-shift report for a ward |
| `POST /nursing/handovers/{id}/submit` | the author | Hand the report over |
| `POST /nursing/handovers/{id}/acknowledge` | **a nurse other than the author** | "I have read it" |

**Business rules (source: `akwadona-nursing/index.js`).**

| # | Rule |
|---|---|
| NUR-1 | Every record names a patient in one of two ways: an **open admission** (the server then fills patient, ward and bed from the stay, ignoring anything else in the request) or a patient picked by name for someone who is not admitted. A closed admission is refused (409). |
| NUR-2 | **Vitals and nursing notes are append-only.** They cannot be edited (409); a wrong entry is corrected by a new one. Only Admin / Developers can delete, and that is a soft delete with an audit row. |
| NUR-3 | Vitals limits (outside = 400, to catch typing mistakes): temperature 30–45 °C · pulse 20–250 · breathing 4–80 · upper pressure 40–300 · lower pressure 20–200 and below the upper · SpO₂ 50–100 % · pain 0–10 · glucose 1–50 mmol/L · weight 0.3–400 kg. At least one measurement is required. The time cannot be in the future. |
| NUR-4 | **Alert flag.** A set is flagged when any value is outside a simple adult range: temperature < 35 or ≥ 38.5 · pulse < 50 or > 120 · breathing < 10 or > 24 · upper pressure < 90 or > 180 · SpO₂ < 92 · glucose < 3.9 or > 13.9 · pain ≥ 7 · not fully alert. The record lists which ones. **This is a prompt to look again, not a validated early-warning score and not a diagnosis** (R-28). |
| NUR-5 | The author (who and when) is taken from the login token on every record. |
| NUR-6 | **Dose** needs medicine, dose, route (oral, IV, IM, SC, topical, inhaled, rectal, sublingual, other) and due time. It starts as `scheduled`. |
| NUR-7 | `scheduled → given` / `held` / `refused` / `missed`; each is final and locks the row. *Give* records who and when, and is refused if the dose is due more than 60 minutes from now. *Hold* and *refuse* need a reason. A dose cannot be given twice (409). |
| NUR-8 | **Care plan** needs problem and goal. `active → resolved` or `discontinued` (discontinue needs a reason); then locked. |
| NUR-9 | **Handover** needs ward, date, outgoing shift, incoming shift (different), summary. `draft → submitted → acknowledged`. Only the author submits. The text is fixed once submitted. The author cannot acknowledge their own report, and an administrator who is not a nurse cannot acknowledge at all. |
| NUR-10 | Encrypted: patient name, every measurement, the alert reasons, note text, medicine, dose, frequency, reasons, care-plan text, handover text. The true/false alert flag, ids, ward, bed, times and statuses stay readable so lists can be filtered. |

**Data.** `NVITALS#`, `NNOTE#`, `MEDADMIN#`, `CAREPLAN#`, `HANDOVER#`.

**Open items.** Doses are typed in by hand — not yet generated from pharmacy prescriptions (§10); no barcode check; no validated early-warning score (NEWS2); paediatric ranges; fluid balance chart.

---

## 6d. Emergency (registration, triage, treatment, outcome)

**Purpose.** Run the emergency room: register whoever arrives, sort by urgency, track who is being treated, record how the visit ended.

**Who.** Reception, Nurses, Doctors register and read. Nurses and Doctors triage and assign. Only Doctors close a visit with an outcome.

**Screens.** Emergency (`/emergency`) — six counters, then the Emergency board: open visits first, sickest first.

**Operations.** All under `/emergency/…` (Lambda `akwadona-emergency`).

| Route | Roles | Behaviour |
|---|---|---|
| `GET /emergency/summary` | clinical staff | Waiting for triage, waiting for a doctor, in treatment, in observation, level 1–2 now, longest wait in minutes |
| `GET·POST /emergency/visits`, `GET·PATCH …/{id}` | clinical staff | Register; edit an open visit |
| `POST /emergency/visits/{id}/triage` | Doctors, Nurses | Set urgency level 1–5, notes, vitals. Can be repeated. |
| `POST /emergency/visits/{id}/assign` | Doctors, Nurses | A doctor takes the patient (and a bay) |
| `POST /emergency/visits/{id}/observe` · `/resume` | Doctors, Nurses | To observation and back |
| `POST /emergency/visits/{id}/dispose` | **Doctors** (and Admin/Dev) | Close with an outcome |
| `POST /emergency/visits/{id}/left` | clinical staff | Patient left before being seen |

**Business rules (source: `akwadona-emergency/index.js`).**

| # | Rule |
|---|---|
| ER-1 | Registration needs a name **or a description** and the main complaint. A registered patient is optional — an unknown or unconscious person can be registered as "unknown man, about 40". Arrival time defaults to now and cannot be in the future. |
| ER-2 | Triage level, doctor, bay and outcome cannot be typed at registration; they come only from the buttons. |
| ER-3 | **Five triage levels:** 1 resuscitation · 2 emergent · 3 urgent · 4 less urgent · 5 non-urgent. Target time to be seen by a doctor: 0 · 10 · 30 · 60 · 120 minutes. A patient not yet triaged is flagged after 15 minutes. |
| ER-4 | **Board order:** open visits first; among them level 1 first; inside one level the longest wait first; not-yet-triaged after level 5 (but flagged, ER-3). Closed visits follow, newest first. Waiting minutes and "over target" are worked out when the list is read, never stored. |
| ER-5 | Status path: `waiting → triaged → in-treatment ⇄ observation → discharged / admitted / transferred / deceased`. A level-1 patient may go straight from `waiting` to `in-treatment`. `waiting`/`triaged → left-without-being-seen`. |
| ER-6 | *Assign:* a doctor who presses the button without choosing a name takes the patient themselves; a nurse must name the doctor. The first assign stamps "seen at". |
| ER-7 | *Outcome* is allowed only after the patient was seen, needs a summary, and is one of: sent home, admitted, transferred, died. "Admitted" may carry the admission number; it must be a real stay of this hospital and of the same patient. |
| ER-8 | A closed visit is locked: no edit and no button works on it (409). |
| ER-9 | Encrypted: name or description, complaint, phone, notes, triage notes and vitals, outcome summary. |

**Data.** `ERVISIT#<uuid>`.

**Open items.** Admit from the board in one step (today: admit on the Inpatient page, then link); link an unknown patient to a registered one later; ambulance pre-arrival notice; mass-casualty mode.

---

## 6e. Surgery (theatres, operation list, safety checklist, operation note)

**Purpose.** Plan operations without double-booking a theatre or a surgeon, make the safety checks impossible to skip, and keep the operation note.

**Who.** Doctors and Nurses read the whole list (the theatre team must see every case). Doctors request, edit, complete and cancel. Doctors and Nurses schedule, record consent, start and postpone. Admin / Developers set up theatres.

**Screens.** Surgery (`/surgery`) — five counters, then tabs: Operation list (by date and time), Theatres.

**Operations.** All under `/surgery/…` (Lambda `akwadona-surgery`).

| Route | Roles | Behaviour |
|---|---|---|
| `GET /surgery/summary` | Doctors, Nurses | Operations today, in progress, upcoming, waiting for a slot, scheduled without consent |
| `GET·POST /surgery/theatres`, `…/{id}` | read: Doctors, Nurses · write, delete: Admin/Dev | Theatre set-up |
| `GET·POST /surgery/cases`, `GET·PATCH …/{id}` | read: Doctors, Nurses · write: Doctors | Request an operation; edit before it starts |
| `POST /surgery/cases/{id}/schedule` | Doctors, Nurses | Give a theatre, date and time; also moves a scheduled case |
| `POST /surgery/cases/{id}/consent` | Doctors, Nurses | Consent form is signed |
| `POST /surgery/cases/{id}/start` | Doctors, Nurses | Safety check, then start |
| `POST /surgery/cases/{id}/complete` | **Doctors** (and Admin/Dev) | Final check and operation note |
| `POST /surgery/cases/{id}/postpone` | Doctors, Nurses | Give the slot back |
| `POST /surgery/cases/{id}/cancel` | Doctors | Operation will not happen |

**Business rules (source: `akwadona-surgery/index.js`).**

| # | Rule |
|---|---|
| SUR-1 | A request needs patient (of this hospital), operation name and surgeon. It starts as `requested` with consent "no". Status, slot, consent and the operation note cannot be typed; they come only from the buttons. |
| SUR-2 | Status path: `requested → scheduled → in-progress → completed`; `scheduled → postponed → scheduled`; `requested`/`scheduled`/`postponed → cancelled`. |
| SUR-3 | **No double booking.** A slot is refused (409, naming the clash) when the theatre already has a scheduled or running operation that overlaps, or the surgeon does. Back-to-back is allowed (one ends 11:00, the next starts 11:00). |
| SUR-4 | The surgeon cannot be scheduled on a day of **approved leave** (§6a) — 409 with the leave dates. |
| SUR-5 | A slot needs theatre (open), date (not in the past), start and end (end after start). Changing the surgeon of a scheduled case re-runs the double-booking check. |
| SUR-6 | **Start** is refused unless consent is recorded, the case is scheduled for today, and three boxes are ticked: patient identity confirmed, operation site marked, allergies checked (the "sign in" of the WHO Surgical Safety Checklist). Who and when are stored. |
| SUR-7 | **Complete** needs the operation note and the tick "instrument, sponge and needle counts are correct" (the "sign out"). Optional: diagnosis after, complications, blood loss (0–20,000 ml), instructions for the ward. |
| SUR-8 | **Postpone** needs a reason and clears theatre, date and time, so the slot can be booked by another case. **Cancel** needs a reason. |
| SUR-9 | Once started, a case cannot be edited, cancelled or postponed; once completed, nothing changes it and the note cannot be rewritten (409). |
| SUR-10 | A theatre name is unique. A theatre with scheduled or running operations cannot be deleted. |
| SUR-11 | Encrypted: patient name, operation name, diagnoses, notes before, operation note, complications, instructions, cancel reason. |

**Data.** `THEATRE#`, `SURGCASE#`. The older `/patients/{id}/surgeries` and `/surgeries/{id}` routes read a placeholder shape that no screen uses (D-12).

**Open items.** The "time out" step of the checklist (the pause just before the cut) is not a separate button; anaesthesia record; implant and instrument tracking; two requests in the same split second could both pass the overlap check (R-27).

---

## 7. Hospital calendar

**Purpose.** Named calendars (ward, theatre, department) with events, replacing an earlier external calendar SaaS so data stays in-tenant.

**Who.** All tenant roles.

**Operations.** `GET/POST /calendars`, `DELETE /calendars/{id}`, `GET/POST /calendars/{id}/events`, `PATCH/DELETE /calendars/{id}/events/{eventId}`.

**Business rules (source: `akwadona-calendar/index.js`).**

| # | Rule |
|---|---|
| CAL-1 | A calendar needs a `name`. Deleting a calendar is conditional on it existing in the caller's tenant (404 otherwise). |
| CAL-2 | An event needs `name`, `startDate`, `endDate`; optional `recurrence` (stored as given; expansion is client-side). |
| CAL-3 | Events are children of the calendar row (`CALENDAR#<id>` / `EVENT#<id>`), so deleting a calendar orphans none — the Lambda deletes events first. |

---

## 8. Consultations (examinations, SOAP)

**Purpose.** The clinical record of a visit, built section by section and locked on sign-off.

**Who.** Doctors, Admin, Developers (403 for others).

**Screens.** Consultation form (`/consultation/:id`) with tabs: chief complaint, vital signs, diagnosis (ICD lookup), prescriptions, lab tests, radiology, treatment plan, sign-off; read-only view (`/view`).

**Operations.** `GET/POST /examinations`, `GET/PATCH/DELETE /examinations/{examId}`, `POST /examinations/{examId}/signoff`. PATCH carries a `section` name and that section's payload.

**Business rules (source: `akwadona-examinations/index.js` `validateSection`).**

| # | Rule |
|---|---|
| EXAM-1 | Create requires `patientId`, `patientName`, `doctorEmail`. |
| EXAM-2 | A signed-off (`status = completed`) examination is **read-only**; any PATCH returns the error "signed off and is read-only". |
| EXAM-3 | Chief complaint text ≥ 3 characters. |
| EXAM-4 | Vital-sign ranges (reject outside): systolic 50–300 mmHg; diastolic 30–200; heart rate 20–300 bpm; temperature 30–45 °C; weight 0.5–500 kg; height 30–250 cm; SpO₂ 50–100 %; respiratory rate 4–60; pain 0–10. |
| EXAM-5 | Diagnosis requires a chief complaint first; at least one entry; at least one `type = primary`; each needs `icdCode` and `icdDescription`; type ∈ {primary, secondary, differential}. |
| EXAM-6 | Prescriptions, lab tests, radiology, and treatment plan each require at least one diagnosis first. Each prescription needs `medication` and `dose`. |
| EXAM-7 | Sign-off requires at least one diagnosis and one primary diagnosis; sets `status = completed`. |
| EXAM-8 | Prescriptions written here are what the pharmacy dispenses (§10); dispensing sets that prescription's status to `dispensed` on the examination row. |

**Open items.** LOINC-coded lab orders with result ingestion; structured allergy coding; templates per specialty.

---

## 9. ScribeFirst (AI clinical documentation)

**Purpose.** The doctor dictates; the transcript becomes a draft SOAP note (Subjective, Objective, Assessment, Plan) that the doctor reviews and approves.

**Who.** Doctors, Developers.

**Screens.** Voice Scribe (`/voice-scribe`): record → transcript → generate SOAP → edit → approve.

**Operations.** `POST /scribe/sessions`, `GET /scribe/sessions/{id}`, `POST /scribe/sessions/{id}/soap`, `POST /scribe/sessions/{id}/approve`.

**Business rules (source: `akwadona-scribe/index.js`).**

| # | Rule |
|---|---|
| SCR-1 | Speech-to-text happens in the browser; only text reaches the back end. |
| SCR-2 | Transcript must be ≥ 20 characters (400 otherwise). |
| SCR-3 | The model is Claude Haiku 4.5 on Bedrock via the `us.` inference profile, `max_tokens` 2000, with a system prompt that forbids inventing facts and returns empty strings for absent sections. Non-JSON output is an error, never shown as a note. |
| SCR-4 | Session statuses: `CREATED → SOAP_GENERATED → APPROVED`. Approval writes an audit row; nothing is auto-filed into the examination without the doctor's approval. |
| SCR-5 | Patient data sent to Bedrock stays inside AWS; the BAA no-training clause applies. |

**Open items.** Phases 2–4 (ICD suggestions, draft prescriptions wired to pharmacy, patient instructions / referral letters) — designed, not built.

---

### 8.x Rules added 2026-11-30 (Tiryaq tour)

| Rule | What happens |
|---|---|
| CON-20 Who can create | `doctorId` is required, `doctorEmail` is not. An admin creates it for the appointment's doctor. A doctor may create only their own (compared by `doctorId`). |
| CON-21 "My consultations" | A doctor's list is matched by the `doctorId` in their token (the old `?doctorEmail=` filter matched nothing). |
| CON-22 Vital signs | Numbers only, one box per vital, in clinical units. Blood pressure 120/80 = systolic 120 + diastolic 80. Hard limits (refused): systolic 50–300, diastolic 30–200, heart rate 20–300, temperature 30–45 °C, SpO₂ (oxygen saturation) 50–100 %, respiratory rate 4–60, weight 0.5–500 kg, height 30–250 cm, pain 0–10. Also refused: diastolic ≥ systolic; only one of the two pressures; nothing entered; a non-number. Adult reference ranges only **flag** a value (red High / blue Low), never block. Source of truth: `consultation-form/vital-signs.config.ts` (screen) = `validateSection('vitalSigns')` (server). |
| CON-23 Diagnosis and lab pickers | Search the official catalogues on the server: **ICD-10-CM** (International Classification of Diseases, 10th revision, Clinical Modification) FY2027 and **LOINC** (Logical Observation Identifiers Names and Codes) 2.83. The box shows which catalogue and version answered, or "Demo list — not for clinical use". See §17.9. |
| CON-24 Sign-off | Needs a chief complaint and at least one **primary** diagnosis. Missing items return 422 with the reasons. The record is decrypted before these checks (it used to crash with 500). After sign-off the consultation is read-only (edits → 422) and its appointment becomes "completed". |
| CON-25 Orders not yet sent on | Lab and radiology orders typed in a consultation are **not** sent to Laboratory / Radiology yet (RR-12 D-17). Prescriptions **do** reach Pharmacy. |

## 10. Pharmacy

**Purpose.** Medication catalogue, stock, dispensing against prescriptions with clinical-safety checks, purchase orders, alerts.

**Who.** Pharmacists (screen); API also admits Admin/Developers.

**Screens.** Pharmacy (`/pharmacy`) tabs: Medications, Inventory, Prescriptions, Dispense, Purchase Orders, Alerts.

**Operations.**

| Route | Behaviour |
|---|---|
| `GET/POST /pharmacy/medications`, `PATCH/DELETE /pharmacy/medications/{medId}` | Catalogue CRUD |
| `GET /pharmacy/inventory`, `PATCH /pharmacy/inventory/{medId}` | Stock view with low-stock and expiry flags; stock adjustments |
| `GET/POST /pharmacy/prescriptions`, `GET/PATCH /pharmacy/prescriptions/{rxId}` | Prescriptions awaiting dispense (with allergy warnings pre-computed) |
| `GET/POST /pharmacy/dispense` | Dispense a prescription |
| `GET/POST /pharmacy/purchase-orders`, `GET/PATCH /pharmacy/purchase-orders/{poId}` | Purchase order lifecycle |
| `GET /pharmacy/alerts` | Low stock + expiring |

**Business rules (source: `akwadona-pharmacy/index.js`).**

| # | Rule |
|---|---|
| PH-1 | Medication editable fields: `name, genericName, category, form, strength, unit, packUnit, manufacturer, description, requiresPrescription, reorderPoint` (default reorder point 10). |
| PH-2 | A medication **cannot be deleted while stock > 0** (409 "adjust stock to 0 first"). |
| PH-3 | Stock adjustment types: `received`, `returned` (add); `expired`, `damaged` (subtract); `correction` (signed delta). Stock never goes below 0. Every adjustment is appended to an `adjustments` history on the inventory row; optional `expiryDate` and batch. |
| PH-4 | `isLowStock` = stock ≤ reorder point. Expiry flags computed from `expiryDate` (days until). |
| PH-5 | **Allergy guardrail:** at dispense, the medication name and generic name are matched (case-insensitive substring) against the patient's `allergies`. If any match: (a) first call returns `requiresAllergyConfirmation: true` with the warnings and dispenses nothing; (b) a second call with `allergyOverrideConfirmed: true` **must** include `approvalDocumentKey` — a doctor-approved document uploaded to the `pharmacy-approvals` folder — or it is rejected with 400. The dispense record stores `allergyOverridden: true` and the warnings. |
| PH-6 | Dispense rejects: prescription already `dispensed` (409), `cancelled` (409), insufficient stock (409 naming available vs requested). |
| PH-7 | Successful dispense: decrements stock, writes a `DISPENSE#` row, marks the prescription `dispensed` with `dispensedAt` and `dispenseId` on the examination, and returns `newStock`. |
| PH-8 | Purchase order: `items[]` each with `medId, medName, quantity, unitCost`; status lifecycle `draft → submitted → ordered → partially_received → received`, or `cancelled`. |
| PH-9 | Prescription list pre-computes `allergyWarnings` / `hasAllergyAlert` per row so the UI can flag before the pharmacist clicks dispense. |

**Open items.** Controlled-substance register; barcode scanning; supplier catalogue; automatic reorder.

---

### 10.x Rules added 2026-11-30 (patient-safety fix)

| Rule | What happens |
|---|---|
| PHA-20 Who | Pharmacy is for the **Pharmacists** role only (menu and server). Hospital admins cannot dispense — separation of duties. |
| PHA-21 Allergy check reads real allergies | The patient's allergies are decrypted (only that field, only for the patient's own hospital) before the check. Before 2026-11-30 the check compared the medicine with ciphertext and **never warned**. |
| PHA-22 What is compared | The catalogue name, generic name, stock name **and** the prescribed medication text, against each allergy (case-insensitive name match). "None", "NKDA" (no known drug allergies), "N/A" are not allergies. Allergies saved as a list or as older JSON text both work. |
| PHA-23 Fails closed | If the allergy check cannot run, nothing is dispensed (503 "try again"). It used to skip silently. |
| PHA-24 Override | A warning needs explicit confirmation **and** a doctor-approved document; otherwise 400. |
| PHA-25 Limitation | Name match only — no drug families (penicillin → amoxicillin). Needs a drug-allergy database (RR-12 R-37). |
| PHA-26 Queue | A prescription without a date no longer breaks the whole queue. |
| PHA-27 Dispensing order | Catalog (medicine) → Inventory (receive stock: batch, expiry) → Prescriptions → Dispense from a stock line. Stock must cover the quantity. |

## 10a. Laboratory (catalogue, orders, samples, results, verification)

**Purpose.** Take a test from the doctor's order to a checked result, know where every sample is, and make sure a dangerous result reaches the doctor.

**Who.** Doctors order and read. Nurses (and doctors, lab staff) take samples. Lab staff (`LabTechs`) keep the catalogue, receive, reject, result and verify. Reception and Pharmacists have no access.

**Screens.** Laboratory (`/laboratory`) — five counters; tabs: Orders and results (STAT first), Test catalogue. The eye button shows the full record, including the result.

**Operations.** All under `/laboratory/…` (Lambda `akwadona-laboratory`).

| Route | Roles | Behaviour |
|---|---|---|
| `GET /laboratory/summary` | Doctors, Nurses, LabTechs | Samples to take, in the lab, waiting for verification, STAT not finished, critical not acknowledged |
| `GET·POST /laboratory/tests`, `…/{id}` | read: clinical staff, Billing · write: LabTechs | Test catalogue |
| `GET·POST /laboratory/orders`, `GET·PATCH …/{id}` | read: Doctors, Nurses, LabTechs · write: Doctors | Order a test; edit until the sample is taken |
| `POST …/{id}/collect` | Nurses, LabTechs, Doctors | Sample taken (optional tube label) |
| `POST …/{id}/receive` · `/reject` · `/result` | LabTechs | In the lab · sample unusable · enter or correct the result |
| `POST …/{id}/verify` · `/send-back` | **LabTechs only** (verify: not the person who typed the result) | Release the result · return it to the bench |
| `POST …/{id}/acknowledge` | Doctors | "I have seen this critical result" |
| `POST …/{id}/cancel` | Doctors | Before the sample is in the lab |

**Business rules (source: `akwadona-laboratory/index.js`).**

| # | Rule |
|---|---|
| LAB-1 | A catalogue test has a unique code, a result type (number or text) and, for numbers, a normal range and optional critical limits. Normal-from must be below normal-to; a critical limit cannot lie inside the normal range. |
| LAB-2 | An order needs patient (of this hospital) and an active test. The server **copies** name, unit, normal range, critical limits and price from the catalogue onto the order. A later change to the catalogue never re-judges an old result. |
| LAB-3 | Status path: `ordered → collected → in-progress → resulted → verified`. A rejected sample goes `→ recollect → collected`. `ordered`/`recollect → cancelled`. |
| LAB-4 | Status and result cannot be typed; only the buttons set them. The order text is fixed once the sample is taken (409). |
| LAB-5 | **Result.** Number tests need a number; text tests need text (and may be ticked "abnormal"). The flag is worked out: `critical-low` (≤ critical low), `critical-high` (≥ critical high), `low`, `high`, `normal`. The result may be corrected until it is verified. |
| LAB-6 | **Four-eyes rule.** The person who typed the result cannot verify it, and an administrator who is not lab staff cannot verify at all. After verification the result is locked. |
| LAB-7 | **Critical result.** When a critical result is verified, the ordering doctor gets a red message "Critical lab result" in the inbox (§14a). The order stays on the "critical, not acknowledged" counter until a doctor presses acknowledge. |
| LAB-8 | Rejecting a sample and cancelling an order each need a reason. |
| LAB-9 | Work-list order: STAT, then urgent, then routine; oldest first inside each; finished orders last. |
| LAB-10 | Tube label: letters, digits, dot, dash, underscore; at most 60 characters. |
| LAB-11 | Encrypted: patient name, test name, clinical notes, result value and text, flag, comments, reasons. The plain true/false `critical`, status, priority and times stay readable for filtering. |
| LAB-12 | **Analyser link is a connector stub** (`labConnector`). Each order records `interfaceStatus: skipped`; results are typed by lab staff. |

**Data.** `LABTEST#`, `LABORDER#`.

**Open items.** Analyser / reference-lab interface (HL7, ASTM); panels (several tests on one order); lab orders written inside a consultation (§8) are not yet turned into orders here (D-17); printed labels; age- and sex-specific normal ranges; delta checks.

---

## 10b. Radiology (catalogue, orders, booking, safety checks, report, sign-off)

**Purpose.** Take an imaging request from order to a signed report, with the radiation and contrast questions asked before the patient is on the table.

**Who.** Doctors order and read. Reception and Radiology book slots. Radiology staff (`Radiologists` — radiologists and technologists) perform, report and sign. Nurses read. Reception sees the booking list **without** the clinical reason or the report.

**Screens.** Radiology (`/radiology`) — five counters; tabs: Orders and reports, Study catalogue.

**Operations.** All under `/radiology/…` (Lambda `akwadona-radiology`).

| Route | Roles | Behaviour |
|---|---|---|
| `GET /radiology/summary` | clinical staff, Reception | To book, booked today, waiting for a report, waiting for signature, critical not acknowledged |
| `GET·POST /radiology/procedures`, `…/{id}` | read: clinical staff, Reception, Billing · write: Radiologists | Study catalogue |
| `GET·POST /radiology/orders`, `GET·PATCH …/{id}` | read: Doctors, Nurses, Radiologists, Reception (redacted) · write: Doctors | Order a study; edit until it starts |
| `POST …/{id}/schedule` | Radiologists, Reception | Book or move the slot |
| `POST …/{id}/start` · `/perform` · `/report` | Radiologists | Safety check and start · pictures taken · write or edit the report |
| `POST …/{id}/sign` · `/addendum` | **Radiologists only** | Sign (final) · add a correction underneath |
| `POST …/{id}/acknowledge` | Doctors | "I have read this critical report" |
| `POST …/{id}/cancel` | Doctors, Radiologists | Before the study starts |

**Business rules (source: `akwadona-radiology/index.js`).**

| # | Rule |
|---|---|
| RAD-1 | A catalogue study has a unique code, a machine type (X-ray, CT, MRI, ultrasound, mammography, fluoroscopy, nuclear, other) and a "uses contrast" tick. |
| RAD-2 | An order needs patient, an active study and the clinical reason. Every order gets an **accession number** `RAD-YYYYMMDD-nnnnn` (never re-used) — the label that ties order, pictures and report together. |
| RAD-3 | **Radiation.** For X-ray, CT, mammography, fluoroscopy and nuclear medicine the pregnancy question must be answered on the order. "Pregnant" or "not known" needs a written reason to go ahead. |
| RAD-4 | **Contrast.** A study that uses contrast needs the tick "contrast allergy has been checked" on the order. |
| RAD-5 | Status path: `ordered → scheduled → in-progress → performed → reported → final`. A STAT study may start straight from `ordered`. `ordered`/`scheduled → cancelled` (reason needed). |
| RAD-6 | **Start** needs "patient identity confirmed"; for radiation studies also "pregnancy asked again at the machine"; for contrast studies also "contrast allergy and kidney function checked". |
| RAD-7 | **Report** needs findings and an impression, and may be saved again until it is signed. It may be marked critical. |
| RAD-8 | **Sign** makes the report final. Only radiology staff can sign — not an administrator. A final report is never rewritten (409). |
| RAD-9 | **Addendum.** A correction to a final report is added underneath with who and when (at most 20). The signed text stays as it was. |
| RAD-10 | **Critical finding.** When a critical report is signed, the ordering doctor gets a red message "Critical imaging finding" (§14a) and it stays on the counter until acknowledged. |
| RAD-11 | **What the front desk sees.** A user who is only Reception gets the list without clinical reason, pregnancy answer, findings, impression, addenda and technologist notes — the server removes them. |
| RAD-12 | Encrypted: patient name, study name, clinical reason, pregnancy answer and reason, findings, impression, addenda, notes, cancel reason. |
| RAD-13 | **Picture archive (PACS) link is a connector stub** (`pacsConnector`). Each order records `pacsStatus: skipped` and has no viewer link. Images stay on the machine or the hospital's own archive. |

**Data.** `RADPROC#`, `RADORDER#`, counter `COUNTER#RADACC#<tenant>`.

**Open items.** PACS / viewer link; room and machine double-booking check; radiation dose record; imaging orders written inside a consultation are not yet turned into orders here (D-17); structured report templates.

---

## 10c. Inventory and procurement (general stock)

**Purpose.** Know what is on the store-room shelves, hand it out against requests, re-order it with a second person approving the spending, and keep a ledger that cannot be edited. **Medicines are not here** — they stay in Pharmacy (§10).

**Who.** Storekeepers (`Stores`) run the store. Any clinical or front-desk role can see stock and hand in a request, and sees only its own requests. Only Admin / Developers approve purchase orders and correct stock after a count.

**Screens.** Inventory (`/inventory`) — five counters; tabs: Stock, Department requests, and for the store: Purchase orders, Suppliers, Stock ledger.

**Operations.** All under `/inventory/…` (Lambda `akwadona-inventory`).

| Route | Roles | Behaviour |
|---|---|---|
| `GET /inventory/summary` | requesters | Items, running low, out of stock, open requests, open purchase orders |
| `GET·POST /inventory/items`, `…/{id}` (`?low=true`) | read: requesters · write: Stores | Stock items |
| `POST /inventory/items/{id}/issue` · `/receive` · `/write-off` | Stores | Stock out · in (no order) · written off |
| `POST /inventory/items/{id}/adjust` | **Admin/Dev** | Set the shelf to the counted quantity |
| `GET·POST /inventory/requisitions`, `…/{id}` | requesters (own only); Stores see all | Department request |
| `POST …/{id}/approve` · `/reject` · `/fulfil` | Stores | Decide · hand over |
| `POST …/{id}/cancel` | requester, Stores | Withdraw |
| `GET·POST /inventory/suppliers`, `…/{id}` | Stores | Suppliers |
| `GET·POST /inventory/purchase-orders`, `…/{id}` | Stores | Purchase order |
| `POST …/{id}/approve` | **Admin/Dev, not the preparer** | Approve the spending |
| `POST …/{id}/order` · `/receive` · `/cancel` | Stores | Sent to supplier · count a delivery in · cancel |
| `GET /inventory/movements` | Stores | Read-only ledger |

**Business rules (source: `akwadona-inventory/index.js`).**

| # | Rule |
|---|---|
| INV-1 | An item has a unique stock code (SKU; letters, digits, dot, dash, underscore; never changes). **Nobody can type a stock level** — the shelf quantity changes only through issue, receive, write-off, adjust, a fulfilled request, or a delivery. |
| INV-2 | **The shelf never goes below zero, and two people cannot take the last box.** Every change is a conditional write on the quantity that was just read; if someone else was faster the change is retried on the new quantity. |
| INV-3 | Quantities are whole numbers above zero. Issue needs a department; receive-without-order, write-off and adjust need a reason. |
| INV-4 | **Adjust** (after a stock count) is for Admin / Developers only. It sets the shelf to the counted quantity and writes the difference in the ledger. |
| INV-5 | **Ledger.** Every change writes one line: item, kind (receipt, issue, adjustment, write-off, return), change, shelf-after, department, reference, reason, who, when. The ledger cannot be written to or edited through the API (405). |
| INV-6 | "Running low" = active item with shelf ≤ re-order level (worked out when the list is read). An item with stock cannot be deleted. |
| INV-7 | **Request (requisition).** Needs a department and at least one line; each item once; at most 100 lines. `submitted → approved → fulfilled`, or `rejected` (reason) / `cancelled`. A person sees only their own requests; the store sees all. |
| INV-8 | **Fulfil is all or nothing.** If one shelf is short, the request is refused and anything already taken for it is put back (shown in the ledger as a return). |
| INV-9 | **Purchase order.** Needs an active supplier and lines. Gets a number `PO-YYYY-nnnnn`. Cost per line defaults to the item's cost; the total is worked out. Editable only while `draft`. |
| INV-10 | **Two people for spending.** A purchase order is approved by an Admin / Developer who is **not** the person who prepared it. |
| INV-11 | `draft → approved → ordered → partially-received → received`; `draft`/`approved`/`ordered → cancelled` (reason). An order with deliveries cannot be cancelled. |
| INV-12 | **Receiving** names the items and quantities that arrived; never more than is still outstanding, and only items on the order. Stock goes up and the ledger carries the order number. |
| INV-13 | Supplier contact name, e-mail, phone and address are encrypted. Stock items, requests and orders hold no patient data. |
| INV-14 | **Supplier link is a connector stub** (`supplierConnector`): "ordered" means a person sent the order. |

**Data.** `INVITEM#`, `INVSUPPLIER#`, `INVREQ#`, `INVPO#`, `INVMOVE#`, counter `COUNTER#PO#<tenant>`.

**Open items.** Batch numbers and expiry dates; automatic draft order when an item runs low; several store rooms; barcode scanning; supplier price lists; link from a purchase order to the supplier's invoice.

---

## 11. Blood bank

**Purpose.** Chain of custody from donor to patient: donors, donations with screening, unit inventory, transfusion requests, crossmatch, issue.

**Who.** Admin, Developers, Doctors, Pharmacists.

**Screens.** Blood Bank (`/blood-bank`) tabs: Dashboard (stock by group × product), Donors, Donations, Inventory, Requests, Alerts.

**Operations.**

| Route | Behaviour |
|---|---|
| `GET/POST /bloodbank/donors`, `GET/PATCH/DELETE /bloodbank/donors/{donorId}` | Donor CRUD (consent recorded) |
| `GET/POST /bloodbank/donors/{donorId}/donations`, `GET /bloodbank/donations` | Record a donation; list |
| `GET /bloodbank/units`, `PATCH/DELETE /bloodbank/units/{unitId}`, `GET /bloodbank/stock` | Inventory; status changes; aggregated stock |
| `GET/POST /bloodbank/requests`, `GET/PATCH/DELETE /bloodbank/requests/{requestId}` | Transfusion requests |
| `POST /bloodbank/requests/{requestId}/crossmatch` | Test one unit against the request |
| `POST /bloodbank/requests/{requestId}/issue` | Issue compatible unit(s) |

**Business rules (source: `akwadona-bloodbank/index.js`).**

| # | Rule |
|---|---|
| BB-1 | Product types: `whole, packed-rbc, plasma, platelets, cryo`. |
| BB-2 | Shelf life (days) from collection date: whole 35, packed-rbc 42, plasma 365, platelets 5, cryo 365. `expiryDate = collectionDate + shelf`. |
| BB-3 | A donation that fails screening does not produce an available unit. |
| BB-4 | **ABO/Rh compatibility for red cells** (recipient → acceptable donors): O− ← O−; O+ ← O−,O+; A− ← O−,A−; A+ ← O−,O+,A−,A+; B− ← O−,B−; B+ ← O−,O+,B−,B+; AB− ← O−,A−,B−,AB−; AB+ ← any. Plasma/platelets use the inverse rule in code. |
| BB-5 | Crossmatch records the computed compatibility; the technician may declare the lab result (`compatible: true/false`) which overrides the computed value, and the record keeps both. |
| BB-6 | A compatible crossmatch **reserves** the unit for ~2 hours and moves the request to `crossmatched`; an expired reservation returns the unit to `available`. |
| BB-7 | Issue rejects units that are expired, not `available`/`reserved` for this request, or from a donation that failed screening. Issue sets the unit `issued`, the request `fulfilled` (or `partially_fulfilled`), and writes the custody chain to the audit log. |
| BB-8 | Donor PHI (`name, qid, phone`) is encrypted; `qidHash`/`phoneHash` support lookup. |

**Open items.** Barcode/RFID; donor eligibility interval; scheduled expiry sweep; cross-tenant unit transfer for hospital groups.

---

## 12. Documents

**Purpose.** Secure upload/download of clinical files to the hospital's own area of the documents bucket.

**Who.** Per-folder (table below).

**Screens.** Documents (`/documents`): folder picker, upload, list, download, delete. Also embedded in Patient Profile and Pharmacy (approval upload).

**Operations.** `POST /documents/upload-url`, `POST /documents/download-url`, `GET /documents/list`, `GET /documents/folders`, `DELETE /documents/delete`. Actual bytes go browser ↔ S3 via pre-signed URLs.

**Business rules (source: `akwadona-document-manager/index.js`).**

| # | Rule |
|---|---|
| DOCS-1 | Folders and who may use them: `doctors-documents`, `patients-documents`, `lab-results`, `radiology-images` → Admin, Developers, Doctors; `prescriptions`, `pharmacy-approvals` → those plus Pharmacists. Anything else → 400. |
| DOCS-2 | Allowed types: PDF; JPEG, PNG, GIF, WebP; DICOM (`image/dicom`, `application/dicom`); Word (.doc/.docx); Excel (.xls/.xlsx); plain text. Others → 400. |
| DOCS-3 | Maximum size 50 MB (checked on the declared `fileSize`; S3 enforces on PUT). |
| DOCS-4 | Pre-signed URLs expire in **5 minutes** and are bound to one key; changing the key invalidates the signature. |
| DOCS-5 | Key layout `folder/<tenantId>/<userId>/<timestamp>_<fileName>`. List, download, and delete verify the tenant segment equals the caller's tenant; legacy keys without a tenant segment are admin-only. |
| DOCS-6 | Objects are encrypted with the platform KMS data key (bucket default, since 2026-10-29). |

**Open items.** Virus scanning on upload; document tagging to patient/encounter; retention policies per folder.

---

## 12a. Forms and consent (templates, signing, withdrawal, tamper check)

**Purpose.** Use approved wording for consent and other patient forms, record who signed what and when, and be able to prove later that a signed form was not changed. Scanned paper documents stay in Documents (§12).

**Who.** Admin / Developers write and publish templates. Doctors, Nurses and Reception prepare a form for a patient, record the signature (as witness), a refusal or a withdrawal. Patients can also sign their own forms in the portal (§16a).

**Screens.** Forms and consent (`/forms`) — five counters; tabs: Forms for patients, Templates. Signing uses a box to draw the signature with a finger, pen or mouse.

**Operations.** All under `/forms/…` (Lambda `akwadona-forms`).

| Route | Roles | Behaviour |
|---|---|---|
| `GET /forms/summary` | Doctors, Nurses, Reception | Templates in use, drafts, waiting for signature, signed today, withdrawn |
| `GET·POST /forms/templates`, `GET·PATCH·DELETE …/{id}` | read: clinical staff · write: **Admin/Dev** | Wording; editable and deletable only as a draft |
| `POST …/templates/{id}/publish` · `/retire` · `/new-version` | Admin/Dev | Put in use · take out of use · start the next version |
| `GET·POST /forms/signed`, `GET·PATCH …/{id}` | Doctors, Nurses, Reception | Prepare a form for a patient |
| `POST …/signed/{id}/sign` · `/decline` · `/revoke` | Doctors, Nurses, Reception | Signed (staff witness) · refused · consent withdrawn |
| `GET /forms/check/{id}` | Doctors, Nurses, Reception | Recompute the fingerprint and say whether the form is unchanged |

**Business rules (source: `akwadona-forms/index.js`).**

| # | Rule |
|---|---|
| FRM-1 | A template has name, kind, language and wording. Status `draft → published → retired`. Published wording is never edited; changing it means **a new version** (copy → draft with version + 1). Publishing a version retires the one in use before it. |
| FRM-2 | A form for a patient can be made only from a **published** template, for a patient of this hospital. The form keeps its **own copy** of the wording and version, so a later version never changes what this patient was shown. |
| FRM-3 | Status `pending → signed` or `declined`; `signed → revoked`. Wording, signature and status cannot be typed; only the buttons set them. A signed, refused or withdrawn form is never edited. |
| FRM-4 | **Signing** needs "read and understood" ticked and the signer's full name (≥ 3 characters), and who signed: self, guardian, next of kin, legal representative. Method: drawn (a PNG picture, at most ~110 kB), typed name, or paper (the reference of the scan is then required). |
| FRM-5 | A staff member pressing *sign* is recorded as the **witness** (e-mail, name, network address). A form signed in the portal records `signedVia: portal` and no witness. |
| FRM-6 | **Fingerprint.** At signing the server computes a SHA-256 fingerprint of template key, version, wording, patient, signer, relation, method, time and signature. `check` recomputes it: `valid: false` means something was changed after signing. The portal and this module use the same calculation. |
| FRM-7 | Refusing and withdrawing need a reason. A withdrawn form stays on file, marked revoked. |
| FRM-8 | Lists leave the signature picture out (it is shown on the single form). |
| FRM-9 | Encrypted: patient name, signer name, signature picture, notes, reasons. The wording is not patient data and is stored as written. |

**Data.** `FORMTPL#`, `SIGNEDFORM#`.

**Open items.** PDF of the signed form; the legal standing of a drawn or typed signature has not been reviewed by counsel (R-35); interpreter / witness for a patient who cannot read; link a form to a specific operation automatically.

---

## 13. Payments and invoices

**Purpose.** Record patient payments and surface invoices.

**Who.** All tenant roles (screens); writes by Admin/Developers.

**Operations.** `GET/POST /patients/{id}/payments`, `GET/PATCH/DELETE /patients/{id}/payments/{paymentId}`, `GET /payments`, `GET /invoices` (per doctor via `doctorEmail-createdAt-index`, or per tenant), `GET /patients/{id}/surgeries`, `GET /surgeries/{id}` (read-only; surgery creation route removed).

**Business rules.** Payments hang off the patient (`PatientID-index`); invoices are derived from payments; all tenant-filtered. No tax, no multi-currency, no gateway integration.

**Open items.** Card/online payment gateway; insurance claims; receipts e-mail.

---

## 13a. Billing (price list, invoices, payments, refunds, balances)

**Purpose.** Charge for services from one price list, take payments, give refunds under control, and always know what each patient owes. This module is the full billing system; the older "payments" pages (§13) remain for records made before it.

**Who.** Billing clerks (`Billing`) do everything except large refunds. Reception can read invoices and take payments. Admin / Developers can do everything.

**Screens.** Billing (`/billing`) — six counters; tabs: Invoices, Patient balances, Payments, Refunds (billing only), Price list.

**Operations.** All under `/billing/…` (Lambda `akwadona-billing`).

| Route | Roles | Behaviour |
|---|---|---|
| `GET /billing/summary` | Billing, Reception | Drafts, unpaid invoices, owed, overdue, received today, refunded today |
| `GET·POST /billing/price-list`, `…/{id}` | read: Billing, Reception · write: Billing | Price list |
| `GET·POST /billing/invoices`, `GET·PATCH …/{id}` | read: Billing, Reception · write: Billing | Draft an invoice; edit while draft |
| `POST …/{id}/issue` | Billing | Number it and hand it over |
| `POST …/{id}/pay` | Billing, Reception | Take a payment |
| `POST …/{id}/refund` | Billing (Admin/Dev above the limit) | Give money back |
| `POST …/{id}/void` | Billing | Cancel the invoice |
| `GET /billing/payments` (`?from=&to=&method=&patientId=`) | Billing, Reception | Every payment, newest first |
| `GET /billing/refunds` | Billing | Every refund |
| `GET /billing/balances` | Billing, Reception | What each patient owes, largest first |

**Business rules (source: `akwadona-billing/index.js`).**

| # | Rule |
|---|---|
| BIL-1 | A price has a unique code, a price ≥ 0 and an optional tax %. Currency is one per platform setting (QAR). |
| BIL-2 | An invoice needs a patient (of this hospital) and 1–100 lines. A line is either a **price-list item** — then the price comes from the list and a price sent in the request is ignored — or a **free-text line** with its own description and price. Quantity must be above zero. |
| BIL-3 | Totals are worked out by the server: line total = quantity × price; subtotal; discount (amount, not above the subtotal, needs a reason); tax on what is left after the discount; total. Nobody can type a total, a paid amount, a status or an invoice number. |
| BIL-4 | `draft → issued → partially-paid → paid`; a refund moves it back; `draft`/`issued → void`. Only a draft can be edited. An issued invoice is corrected by void + new invoice. |
| BIL-5 | **Issue** gives the number `INV-YYYY-nnnnnn` (in order, never re-used; a gap is possible and normal) and a due date (the one given, else 30 days). An invoice of zero cannot be issued. |
| BIL-6 | **Payment.** Amount above zero and not above the balance. Method: cash, card, bank transfer, cheque, insurance, other. Each payment gets a receipt number `RCT-YYYY-nnnnnn`. |
| BIL-7 | **No card numbers.** A reference that contains 13–19 digits in a row is refused. Only the slip or authorisation number is stored. Card terminals and online payment are not connected (`paymentGateway` stub). |
| BIL-8 | **Refund.** Needs a reason; cannot be more than was paid and not yet refunded. A refund above the limit (1,000) needs Admin / Developers. Reception cannot refund. |
| BIL-9 | **Void** needs a reason and is refused while the invoice holds money — refund first. A void invoice accepts nothing more. |
| BIL-10 | **Payments and refunds are lines inside the invoice row.** One invoice = one database row = one write, so an invoice can never show "paid" while its payment line is missing. The Payments, Refunds and Balances tabs are worked out from the invoices. |
| BIL-11 | **Two tills, one invoice.** If two people take a payment on the same invoice at the same moment, one is accepted and the other is told to reload (§17.7) — the invoice is never over-paid. A payment request sent twice (double click, offline replay) is taken once. |
| BIL-12 | Balance = total − (paid − refunded). "Overdue" = balance on an invoice past its due date. |
| BIL-13 | Encrypted: patient name, invoice lines, notes, discount reason, void reason, payment and refund lines. Totals, status, number and dates stay readable. |

**Data.** `PRICE#`, `BILL#`, counters `COUNTER#INVOICE#<tenant>`, `COUNTER#RECEIPT#<tenant>`.

**Open items.** Card terminal / online gateway; printed or e-mailed invoice and receipt; automatic charges from lab, radiology, bed days and pharmacy (prices in those catalogues are not yet linked to this price list — D-18); credit notes; several currencies; deposits.

---

## 13b. Insurance (payers, policies, eligibility, pre-authorisation, claims)

**Purpose.** Record who insures a patient, check cover before the visit, ask permission for expensive care, and claim the insurer's share of an invoice.

**Who.** Billing does everything. Reception records policies and runs eligibility checks. Doctors read policies and write pre-authorisation requests; they do not see claims.

**Screens.** Insurance (`/insurance`) — six counters; tabs: Claims, Pre-authorisations, Eligibility checks, Patient policies, Payers.

**Operations.** All under `/insurance/…` (Lambda `akwadona-insurance`).

| Route | Roles | Behaviour |
|---|---|---|
| `GET /insurance/summary` | Billing, Reception | Policies in force, pre-auths waiting, claims to send, claims waiting, claims denied, amount waiting |
| `GET·POST /insurance/payers`, `…/{id}` | read: Billing, Reception, Doctors · write: Billing | Insurance companies |
| `GET·POST /insurance/policies`, `…/{id}` | read: same · write: Billing, Reception | A patient's cover |
| `GET·POST /insurance/eligibility` | read: same · write: Billing, Reception | One cover check (cannot be edited) |
| `GET·POST /insurance/preauths`, `GET·PATCH …/{id}` | read: same · write: Billing, Doctors | Request permission |
| `POST …/preauths/{id}/submit` · `/approve` · `/deny` | Billing | Sent to payer · payer's answer |
| `POST …/preauths/{id}/cancel` | Billing, Doctors | Withdraw |
| `GET·POST /insurance/claims`, `GET·PATCH …/{id}` | read: Billing, Reception · write: Billing | Claim against an invoice |
| `POST …/claims/{id}/submit` · `/record-payment` · `/deny` · `/cancel` | Billing | Sent · payer paid · payer denied · withdraw |

**Business rules (source: `akwadona-insurance/index.js`).**

| # | Rule |
|---|---|
| INS-1 | A payer name is unique. A payer with policies cannot be deleted. |
| INS-2 | A policy needs patient (of this hospital), an active payer, member number and start date. Cover 0–100 % (default 100), co-payment ≥ 0, end date not before start date. |
| INS-3 | **Eligibility.** Answer `eligible` when the policy is active and the visit date is inside its dates; otherwise `not-eligible` with the reason. The record states that the answer comes from the policy dates and that the payer link is not connected. A check is a record of that moment and cannot be edited. |
| INS-4 | **Pre-authorisation.** Needs policy, what is planned and the estimated cost; the policy must cover the planned date. `draft → submitted → approved` / `partially-approved` / `denied`; `draft`/`submitted → cancelled`. |
| INS-5 | Recording an approval needs the authorisation number and an amount above zero and not above what was asked; less than asked = partially approved. A denial needs the reason. An answered request cannot be answered again. |
| INS-6 | **Claim.** Needs a policy and an **issued** invoice of the **same patient**. One open claim per invoice and policy. Default amount = (invoice total − co-payment) × cover %; it can be lowered or raised but never above the invoice total. The patient share is the rest. |
| INS-7 | A claim may carry an approved pre-authorisation of the same policy; its authorisation number is copied onto the claim. |
| INS-8 | `draft → submitted → paid` / `partially-paid` / `denied`; a denied claim can be sent again (the number of submissions is counted); a paid claim cannot be cancelled. |
| INS-9 | Payer payment: above zero, not above the claimed amount; less = partially paid, with the shortfall shown. **The money itself is taken on the invoice in Billing** with method "insurance" (two steps today — D-15). |
| INS-10 | Encrypted: patient name, member number, planned service, diagnosis, notes, denial reasons. |
| INS-11 | **Payer link is a connector stub** (`payerConnector`): eligibility is answered from the policy dates; pre-authorisations and claims are sent by staff on the payer's portal and the reference is typed in (`submissionChannel: manual`). |

**Data.** `INSPAYER#`, `INSPOLICY#`, `INSELIG#`, `INSPREAUTH#`, `INSCLAIM#`.

**Open items.** Electronic link to payers (eligibility, pre-authorisation, claims); diagnosis and procedure coding (ICD-10, CPT); yearly-limit tracking; secondary-policy coordination; posting the payer payment to the invoice automatically.

---

## 14. Dashboard, notifications, user profile

- **Dashboard** — counters (patients, doctors, today's appointments), recent activity. Signals-based, OnPush.
- **Notifications** — two parts on one page: *Messages* (server inbox, §14a) and the live work lists the page computes from other modules (today's and tomorrow's appointments, critical patients, pharmacy alerts, pending sign-offs, pending invoices).
- **User profile** — view own claims, change language, change password (Cognito).

---

## 14a. Notifications and reminders

**Purpose.** Tell staff things (announcements, system notes) and remind patients of appointments.

**Who.** Every tenant user has an inbox. Admin / Developers send announcements, change reminder settings, and read the reminder log. The operator has no inbox.

**Screens.** Notifications (`/notifications`) → *Messages* block on top: unread counter, mark one / mark all as read; for administrators also *Send announcement* and *Reminder settings*.

**Operations.** All under `/notifications/…` (Lambda `akwadona-notifications`, stack `AkwadonaModulesStack`).

| Route | Roles | Behaviour |
|---|---|---|
| `GET /notifications/inbox` (`?unread=true`) | any tenant user | Newest first, at most 200. Only messages addressed to the caller. |
| `GET /notifications/unread-count` | any tenant user | `{ unread: n }` |
| `POST /notifications/inbox/{id}/read` | any tenant user | Marks one message read **for the caller only** |
| `POST /notifications/read-all` | any tenant user | Marks up to 100 unread messages read |
| `POST /notifications/send` | Admin/Dev | Announcement to everyone, one role, or one staff e-mail |
| `GET·PATCH /notifications/settings` | Admin/Dev | Reminder settings for this hospital |
| `GET /notifications/reminders` | Admin/Dev | Log of reminders: sent / failed / skipped. Read-only (405 on write). |
| *(no route)* scheduled job | EventBridge, every 15 min | Sends due reminders |

**Business rules (source: `akwadona-notifications/index.js`).**

| # | Rule |
|---|---|
| NOT-1 | A message is addressed to `all` (whole hospital), `role` (one Cognito group), `user` (one e-mail) or `doctor` (one doctor id; written by the system). |
| NOT-2 | For `user`, the e-mail is **not stored** — only its HMAC. The inbox matches the caller's own e-mail HMAC. |
| NOT-3 | Read state is per person: a list of reader HMACs on the row (at most 500). One person reading a hospital-wide message does not mark it read for anyone else. Marking a message that is not addressed to you changes nothing. |
| NOT-4 | Title ≤ 200 characters, message ≤ 2,000. Severity `info`, `warn`, `danger`. A link, if given, must be an in-app path (`/appointments`) — outside addresses and scripts are refused (400). |
| NOT-5 | Title and message are encrypted. Messages delete themselves after 90 days (TTL). |
| NOT-6 | **Reminder settings** (per hospital): on/off, hours before (1–168, default 24), e-mail on/off (default on), SMS on/off (default off). |
| NOT-7 | **Reminder job.** Every 15 minutes, for each active hospital: find `scheduled` appointments that start within the next *hours before* and have no `reminderSentAt`; claim each one with a conditional write (so two runs can never send twice); send. |
| NOT-8 | The reminder e-mail contains the hospital name, the date and the time — **nothing clinical** (no doctor specialty, no complaint), because an e-mail inbox is outside our control. Sender: `noreply@akwadona.com` through Amazon SES. |
| NOT-9 | No e-mail on file → logged `skipped`. SES refuses → logged `failed`; the job carries on with the next appointment. A failed reminder is not retried. |
| NOT-10 | **SMS is a connector stub.** With SMS switched on, each reminder is logged `skipped — no SMS connector configured` until a provider is contracted; no other code changes when it is. Reminder-log rows delete themselves after 365 days. |
| NOT-11 | For every claimed appointment the doctor also gets an in-app note "Upcoming appointment" with the patient name, date and time (encrypted like every message). |
| NOT-12 | Appointment times are hospital-local. The job converts with `TENANT_UTC_OFFSET_MINUTES` (180 = Qatar). One value for the whole platform today (R-register). |

**Data.** `NOTIF#<uuid>`, `REMINDER#<uuid>`, `NOTIFSETTINGS#<tenantId>` (all `SK = PROFILE`); `reminderSentAt` on `APPOINTMENT#` rows.

**Before the first real e-mail.** The domain `akwadona.com` must be verified in SES and the account moved out of the SES sandbox (AKW-OPS-08). Until then SES refuses and the log shows `failed`.

**Open items.** SMS provider; per-hospital time zone; reminder to the doctor's e-mail; push notifications; patient-chosen language for the e-mail text.

---

## 14b. Reports (management figures)

**Purpose.** The numbers a director asks for — how busy, how full, how long people waited, how much money came in, how many staff — without exposing any patient.

**Who.** Doctors and Nurses: activity and beds. Billing: money. HR: staff. Admin / Developers: all four.

**Screens.** Reports (`/reports`) — date range (from, to), four tabs, tiles and bar lists, **Save as CSV**.

**Operations.** All `GET` under `/reports/…` (Lambda `akwadona-reports`). `?from=YYYY-MM-DD&to=YYYY-MM-DD`, default the last 30 days.

| Route | Roles | Content |
|---|---|---|
| `/reports/activity` | Doctors, Nurses | New patients; appointments by status and per day; admissions, discharges, average stay; emergency visits by triage level and outcome, median minutes to a doctor, left without being seen; operations; lab and imaging orders, turnaround, critical results |
| `/reports/occupancy` | Doctors, Nurses | Beds now: occupied, free, cleaning, maintenance, occupancy %, per ward, longest current stay (the dates do not apply) |
| `/reports/financial` | Billing | Invoiced, discounts, received by method, refunded, net, owed and overdue now, voided, insurance claims claimed / paid / waiting |
| `/reports/workforce` | HR | Staff now by kind, contract and department; on leave today; leave to decide; licences expired or ending in 60 days; contracts ending in 60 days |

**Business rules (source: `akwadona-reports/index.js`).**

| # | Rule |
|---|---|
| REP-1 | **Counts and sums only.** No answer contains a patient name or any other patient field. The Lambda does not even decrypt patient fields: it reads statuses, dates and totals, plus the amount lines inside invoices. |
| REP-2 | A range is at most 366 days; `to` may not be before `from`; dates are calendar days in UTC. |
| REP-3 | Days with nothing show 0 in the per-day lists, so a chart has no gaps. |
| REP-4 | The CSV file is made in the browser from what is on the screen. A cell that starts with `=`, `+`, `-` or `@` gets an apostrophe in front so a spreadsheet does not run it as a formula. |
| REP-5 | Each report reads up to 5,000 rows per kind of record (the module-kit ceiling, R-26). |

**Open items.** Scheduled e-mail of a report; per-doctor and per-department breakdowns; comparisons with the previous period; reports for the older modules (pharmacy, blood bank).

---

## 15. Administration panel (tenant admin)

**Purpose.** Hospital-level user and audit management.

**Who.** Admin, Developers (`isAdmin()` in the Lambda).

**Operations (all under `/admin/{proxy+}`).**

| Route | Behaviour |
|---|---|
| `GET /admin/stats` | Tenant counters and activity |
| `GET /admin/users` | Cognito users in this tenant (ListUsers filtered by `custom:tenantId`) |
| `POST /admin/users` | Create a user in a group (also creates the DOCTOR profile when group = Doctors) |
| `POST /admin/users/{username}/disable` · `/enable` | AdminDisableUser / AdminEnableUser |
| `POST /admin/users/{username}/set-password` | AdminSetUserPassword (temporary or permanent) |
| `PATCH /admin/users/{username}/email` | AdminUpdateUserAttributes + refresh of the doctor's `emailHash` (needs `kms:GenerateMac`) |
| `GET /admin/audit` | Tenant audit rows |

**Business rules.** Admins only see and act on users whose `custom:tenantId` equals their own; cross-tenant usernames return 404. Password resets issue a temporary password (3-day validity).

---

## 15a. Staff (HR: files, leave, roster, training, licences)

**Purpose.** One file per employee, a leave book, the duty roster, and warnings before a licence or a certificate runs out — a nurse with an expired licence must not be put on a shift. **No salary or bank details** are kept (payroll is a separate system).

**Who.** HR officers (`HR`) and Admin / Developers do everything. Doctors and Nurses can read the roster only.

**Screens.** Staff (`/staff`) — six counters; tabs: Staff files, Leave, Roster, Training. Doctors and nurses see only the Roster tab.

**Operations.** All under `/hr/…` (Lambda `akwadona-hr`).

| Route | Roles | Behaviour |
|---|---|---|
| `GET /hr/summary` | HR | Active staff, on leave today, leave to decide, licences expiring / expired, training to renew |
| `GET·POST /hr/staff`, `GET·PATCH …/{id}` | HR | Staff file |
| `POST …/staff/{id}/suspend` · `/terminate` · `/reinstate` | HR | Change of status |
| `GET·POST /hr/leave`, `GET·PATCH …/{id}` · `POST …/approve` · `/reject` · `/cancel` | HR | Leave book |
| `GET·POST /hr/shifts`, `…/{id}` | read: HR, Doctors, Nurses · write, delete: HR | Roster |
| `GET·POST /hr/training`, `…/{id}` | HR | Courses and certificates |

**Business rules (source: `akwadona-hr/index.js`).**

| # | Rule |
|---|---|
| HR-1 | A staff file needs full name, employee number (unique, letters/digits/`.`/`_`/`-`, never changes) and kind (doctor, nurse, technician, pharmacist, administrative, support, other). Contract end cannot be before the hire date. |
| HR-2 | Status `active → suspended / terminated`, `suspended → active / terminated`, `terminated → active` — only through the buttons; suspend needs a reason, terminate a reason and the last working day. |
| HR-3 | Licence and training dates show as valid, **expiring** (within 60 days) or **expired**, worked out when the list is read. |
| HR-4 | **Leave** needs staff member, first and last day (last ≥ first) and type. Two requests of one person cannot overlap (pending or approved). `pending → approved / rejected / cancelled`; reject needs a reason. |
| HR-5 | Leave **cannot be approved while shifts are planned** in those days — move the shifts first. |
| HR-6 | When the staff file is linked to a doctor (`doctorId`), approved leave is also written to the doctor-leave list (§6a), so appointments (APPT-9) and operations (SUR-4) are refused on those days. Cancelling the leave cancels that entry too. |
| HR-7 | **Roster.** A shift (day, evening, night) needs an active staff member whose licence has **not expired** and who is not on approved leave that day; at most two shifts per person per day and not the same shift twice. |
| HR-8 | Training: completion date not in the future; expiry not before completion. |
| HR-9 | Encrypted: full name, e-mail, phone, licence number, emergency contact, address, notes, status reason. |

**Data.** `STAFF#`, `STAFFLEAVE#`, `STAFFSHIFT#`, `STAFFTRAIN#`.

**Open items.** Link a staff file to the person's sign-in account automatically; leave balances (days allowed per year); shift swap requests; payroll export.

---

## 16. Operator console and tenant onboarding

**Purpose.** Akwadona's own back-office: tenants, plans, usage, users — with no access to clinical data by construction.

**Who.** `Operator` group (`role === 'operator'`). Lives at `www.akwadona.com/operator`.

**Design promise.** PHI-blind and business-data-blind: the Lambda never imports `crypto.js`, has an IAM DENY on every tenant key, and strips PHI-adjacent counters from responses.

### API endpoints (all require `role: operator`)

| Method | Path | Returns |
|--------|------|---------|
| GET | `/operator/tenants` | List of tenants (metadata only). |
| GET | `/operator/tenants/{slug}` | Single tenant profile. |
| GET | `/operator/tenants/{slug}/stats` | Counts: patients, doctors, appointments. |
| GET | `/operator/tenants/{slug}/audit` | Last N audit events (metadata only — PHI snapshots stripped). |
| PATCH | `/operator/tenants/{slug}` | Update name, status, plan, limits, notes. |

Allowed PATCH fields:
- `status` — `active` / `trial` / `suspended`.
- `plan` — `free` / `standard` / `enterprise`.
- `name` — display name.
- `contractStart` — contract start date.
- `notes` — internal operator-only notes.
- `limits.rps` — request rate cap.
- `limits.dailyQuota` — daily request budget.
- `limits.storageGB` — storage cap.
- `limits.maxUploadMB` — single-upload size cap.

Anything else in the request body is silently ignored (allow-list).

### Subdomain routing rules

| User type | Subdomain | Result |
|-----------|-----------|--------|
| Operator | `www.akwadona.com` | Sees Operator Console. |
| Operator | `tiryaq.akwadona.com` | Auto-redirected to `www.akwadona.com/operator`. |
| Tenant user (Tiryaq) | `tiryaq.akwadona.com` | Sees Tiryaq app. |
| Tenant user (Tiryaq) | `alshifaa.akwadona.com` | Signed out + redirected to `tiryaq.akwadona.com`. |
| Tenant user | `www.akwadona.com` | Auto-redirected to their tenant subdomain. |


### 16.1 Tenant onboarding wizard (`/operator/onboard`)

### What gets provisioned per tenant

In one round-trip the backend creates:

1. **KMS data CMK** (`alias/akwadona-tenant-<slug>-data`) — symmetric AES-256, used for PHI envelope encryption.
2. **KMS HMAC CMK** (`alias/akwadona-tenant-<slug>-hmac`) — HMAC_256, used for searchable hashed fields.
3. **TENANT profile row** in DynamoDB (`PK = TENANT#<slug>, SK = PROFILE`) — carries plan, status, contact info, **and the two KMS key ARNs**.
4. **Initial Cognito admin user** with `custom:tenantId = T_<id>`, added to the `Admin` group, permanent temp password.
5. **Audit log entry** (`OPERATOR_CREATE_TENANT`) so the action is forensically traceable.

If any step fails, the partial state is rolled back automatically:

- Cognito user → deleted
- DDB row → marked `status = rolledback` (slug stays reserved until KMS keys finish their 7-day deletion window)
- Both KMS keys → scheduled for deletion (7-day pending window)

### How the operator uses it — step by step

1. Open the operator console at https://www.akwadona.com/operator.
2. Sign in with an account in the `Operator` Cognito group (role claim `operator`).
3. In the **Tenants** panel, click the **+ Onboard** button.
4. The wizard opens at `/operator/onboard`.
5. **Step 1 — Hospital**. Enter:
   - Display name (e.g. "Nabd Hospital")
   - URL slug (auto-formats lowercase, e.g. `nabd`)
   - Country ISO-2 (optional, e.g. `QA`)
   - Contact email (optional, billing/ops contact)
6. **Step 2 — Plan**. Click one of the three plan cards:
   - **Free** — 10 req/s, 100k req/day
   - **Standard** — 100 req/s, 1M req/day
   - **Enterprise** — 500 req/s, 10M req/day
7. **Step 3 — Admin**. The first admin user the customer will sign in as:
   - Full name
   - Email address (becomes the Cognito email alias)
8. **Step 4 — Review**. Confirm the summary and click **Create tenant**.
9. After ~5 seconds you see the green **Tenant created** card showing:
   - Slug and tenantId
   - Both KMS key IDs
   - Admin username (`admin-<slug>`)
   - Admin email
   - **Temporary password** (16 chars)
   - Sign-in URL
10. Click the copy icon next to the temp password.
11. Forward the credentials to the customer **over a trusted channel** — encrypted email, password manager share, or in-person. Not plain chat or SMS.

### How rollback works on partial failure

The wizard provisions in a strict order so the rollback path is deterministic:

```
1. Create data CMK   ──→ fail? nothing to clean
2. Create alias       ──→ fail? schedule data key for deletion
3. Create HMAC CMK    ──→ fail? schedule data key
4. Create alias       ──→ fail? schedule both keys
5. Write TENANT row   ──→ fail? schedule both keys
6. Create Cognito     ──→ fail? mark row rolledback + schedule both keys
7. Set password       ──→ fail? delete Cognito user + mark row rolledback + schedule both keys
8. Add to group       ──→ fail? same as above
9. Audit log          ──→ fail? warn only, do not roll back
```

After rollback, the slug remains "reserved" in DDB with `status = rolledback`. This prevents an instant retry from creating a duplicate key under the same alias while the previous one is in its 7-day pending window. Operator just picks a different slug for the retry.


**Business rules (source: `akwadona-operator-console/index.js`).**

| # | Rule |
|---|---|
| OP-1 | Tenant slug → `tenantId` is deterministic (`T_` + SHA-256 prefix); the wizard refuses a slug that already exists. |
| OP-2 | The wizard creates two KMS keys per tenant tagged `akwadona:tenantId` and `akwadona:purpose` (`data` / `hmac`), with a key policy that admits `AkwadonaApiStack-*ServiceRole*` and `AkwadonaCoreStack-*ServiceRole*` and excludes `*Operator*`. ARNs are written to the `TENANT#<slug>` row; Lambdas resolve them at runtime (no redeploy). |
| OP-3 | Rollback on partial failure deletes only what this run created; `ScheduleKeyDeletion` is allowed only on keys carrying the `akwadona:tenantId` tag and is explicitly denied for the live tenants (`T_2572fc71`, `T_a4b8aef9`). |
| OP-4 | Plan (`free` / `standard` / `enterprise` / `enterprise-isolated`) and per-tenant `limits` overrides are set on the TENANT row and take effect within 60 s (throttle profile cache). |
| OP-5 | After onboarding, one manual step remains (DNS is a Route 53 wildcard, no change needed): adding the slug to `tenantSlugs` in `lib/akwadona-core-stack.ts` (drives CORS + Cognito callback URLs) and redeploying. |
| OP-6 | Operator user management (list / create / update group / reset password / disable / enable / delete) acts on the shared pool; every action writes an operator audit row. |

**Open items.** Automated DNS (Route 53); per-tenant branding (logo/colours); billing integration; status page.

---

### 16.x Rules added 2026-11-26 → 2026-11-30

| Rule | What happens |
|---|---|
| OPS-20 Staff roles | Operator "Add user" offers all 11 hospital roles: Admin, Doctors, Pharmacists, Developers, Nurses, Reception, LabTechs, Radiologists, Billing, HR, Stores. Never Operator. |
| OPS-21 Password | The operator either **types** a password (show/hide, confirm box, live checklist: 12+ characters, upper case, lower case, digit, symbol, no leading/trailing space) or lets the server **generate** one. A typed password is never sent back; a generated one is shown once. Same rules on the server (`passwordProblems()`). |
| OPS-22 First sign-in | "User must change the password at first sign-in" is ticked by default (`permanent: false`). Untick for test accounts. |
| OPS-23 Clashes | Username and e-mail must be unique in the whole user pool (e-mail is a sign-in alias). Both are checked **before** anything is created → 409 with a clear message, never 500. Weak password → 400. |
| OPS-24 Onboarding wizard | The admin e-mail and username (`admin-<slug>`) are checked before keys or rows are created, so a clash leaves nothing behind. Tip: use plus-addresses (`name+tiryaq@gmail.com`). Still open: the wizard's admin gets a permanent password (RR-12 D-19). |

## 16a. Patient portal

**Purpose.** Let a patient see their own appointments, checked results, bills and forms, ask for an appointment, and sign a form — from home, with no access to anything else.

**Who.** Patients, signing in to a **separate patient user pool** (ADR-019) at `/portal`. Reception and Admin / Developers invite patients and switch accounts off and on at `/portal-accounts`.

**Screens.** `/portal` (outside the staff layout): sign-in, first-time password, forgotten password; then tabs Appointments (with "ask for an appointment"), Results, Bills, Forms, My details. `/portal-accounts` (staff): the list of accounts with Invite, Send the invitation again, Switch off, Switch on.

**Operations.** One Lambda (`akwadona-portal`) behind two routes with two different authorizers.

| Route | Who | Behaviour |
|---|---|---|
| `GET·POST /portal-admin/accounts`, `GET …/{id}` | Reception, Admin/Dev (**staff** token) | List; invite a patient |
| `POST /portal-admin/accounts/{id}/disable` · `/enable` · `/resend` | same | Switch off · on · resend the invitation |
| `GET /portal/me` | the patient (**patient** token) | Own details and the hospital name |
| `GET /portal/appointments` | the patient | Own appointments (date, time, doctor, department, status) |
| `GET·POST /portal/appointment-requests` | the patient | Own requests; ask for an appointment |
| `GET /portal/lab-results` · `/imaging-reports` | the patient | Own released results |
| `GET /portal/invoices` | the patient | Own issued invoices |
| `GET /portal/forms` · `POST /portal/forms/{id}/sign` | the patient | Own forms; sign one |

**Business rules (source: `akwadona-portal/index.js`, `akwadona-core-stack.ts`).**

| # | Rule |
|---|---|
| POR-1 | **Two doors, two keys.** Patients are users of a separate pool, never of the staff pool. `/portal/*` accepts only patient-pool ID tokens; `/portal-admin/*` and every other route accept only staff tokens. The Lambda checks the token issuer again itself. |
| POR-2 | **No self sign-up.** Only the hospital creates a portal account, for a patient of this hospital who has an e-mail address on file. One account per patient (the account id is the patient id). Cognito e-mails the temporary password; the patient chooses their own password at first sign-in (≥ 12 characters, mixed case, digit, symbol). |
| POR-3 | **Who the patient is** travels in two attributes written by the hospital at invitation and unchangeable afterwards: `custom:tenantId`, `custom:patientId`. The portal app client cannot write them. No URL carries a patient id, so there is nothing to change to reach someone else. |
| POR-4 | Every answer is filtered to that one patient. A form id of another patient answers 404, exactly like a form that does not exist. |
| POR-5 | A switched-off account is refused on the next call even if its token has not expired. An account is never deleted — it is switched off. The first successful call marks an invited account `active`. |
| POR-6 | **What a patient sees.** Appointments: date, time, doctor, department, type, status — not the complaint or the doctor's notes. Lab results: only **verified** ones; a **critical** result only after a doctor has acknowledged it, so the doctor speaks to the patient first. Imaging: only **signed** reports, same rule for critical ones, with addenda. Bills: issued, partly paid or paid invoices with line descriptions — not drafts or voided ones. Forms: everything except refused ones. |
| POR-7 | **Ask for an appointment** puts a row on the outpatient waiting list (§6a) marked `source: portal`, with department, reason and preferred dates (not in the past). At most 3 open requests per patient. Staff then offer a slot as usual. |
| POR-8 | **Sign a form** needs "read and understood", the patient's typed full name, and optionally a drawn signature (PNG, at most ~110 kB). The fingerprint (FRM-6) is computed the same way; two taps sign once. |
| POR-9 | Reading results and signing are written to the audit trail with the actor `patient:<id>`. |
| POR-10 | The portal keeps only the patient's ID token (1 hour) — no refresh token — so a patient signs in again after an hour. It is kept in the browser tab (sessionStorage) under keys separate from the staff sign-in, and is sent only to `/portal/*`. Error messages never say whether an e-mail address has an account. |
| POR-11 | The portal is read-mostly: a patient cannot change their own details (they ask reception) and cannot pay online yet. |

**Data.** `PORTALACC#<patientId>`; the patient user pool `akwadona-patient-pool` (Cognito, retained when the stack is deleted).

**Before the first real patient.** The patient pool sends invitations from Cognito's own e-mail, which is limited to about 50 messages a day; switch it to SES (`noreply@akwadona.com`) first (R-34). Fill in `src/app/services/portal-config.ts` after deploy (`recover.ps1` does it).

**Open items.** Online payment; changing own contact details; choosing a slot directly; downloading results as PDF; messages to the care team; Arabic wording of the portal screens (they are English only today).

---

## 17. Cross-cutting behaviour

### 17.1 Internationalisation

### Languages supported today

| Code | Language   | RTL? |
|------|------------|------|
| en   | English    | no  |
| ar   | Arabic     | YES |
| fr   | French     | no  |
| es   | Spanish    | no  |
| de   | German     | no  |
| nl   | Dutch      | no  |

### How a user switches language

Top bar dropdown next to the offline pill. Flag + 2-letter code shown when collapsed. Dropdown reveals all 6 with flag + native name.

Choice persists in `localStorage` (`akw:lang`). Browser reload keeps the same language. RTL toggle (`<html dir="rtl">`) fires automatically for Arabic.

### How the code works

- **`src/assets/i18n/{lang}.json`** — translation files. Hot-loaded by ngx-translate the first time the language is selected.
- **`src/app/services/i18n.service.ts`** — owns the active language. Reactive signal `current()` so components can subscribe.
- **`@ngx-translate/core`** — provides the `| translate` pipe + `TranslateService.instant()` for non-template contexts (menus, toasts).
- **`<html dir="rtl">`** — set by `I18nService` when the active language has `rtl: true`. PrimeNG respects this natively (icons, calendars, table direction).

### How to add a new translation key

1. Open ALL 6 files in `src/assets/i18n/` — `en.json`, `ar.json`, `fr.json`, `es.json`, `de.json`, `nl.json`.
2. Add the same key in each, with the translated value.
3. In the template: `{{ 'your.key.path' | translate }}`.
4. In TypeScript: `this.t.instant('your.key.path')` where `t = inject(TranslateService)`.
5. If a translation is missing in any file, ngx-translate falls back to English silently.

### How to add a new language

1. Pick the ISO 639-1 code (e.g. `pt` for Portuguese, `tr` for Turkish).
2. Copy `src/assets/i18n/en.json` to `src/assets/i18n/<code>.json` and translate.
3. Add the entry to `SUPPORTED_LANGS` in `src/app/services/i18n.service.ts`:
   ```ts
   { code: 'pt', label: 'Português', rtl: false, flag: '🇵🇹' }
   ```
4. Rebuild the frontend and ship.

That's it — the dropdown picks it up automatically, the loader fetches the JSON on demand.

### What's NOT translated today (deliberate)

- Backend error messages — translated client-side via the message key, when we add that pattern.
- Audit log entries — kept in English for regulator readability.

(The login page IS translated — it's a custom Angular component, not the Cognito Hosted UI. The language picker is visible on the login screen itself.)

### RTL specifics for Arabic

- PrimeNG components handle RTL natively via `<html dir="rtl">`.
- Custom CSS uses `:host-context([dir="rtl"])` to flip margins / icons where needed (see topbar `lang-select`).
- Dates / numbers stay in Western digits (1234), not Eastern Arabic digits (١٢٣٤), to match Qatar government standards (PDPPL). Override via `LOCALE_ID` when needed.


### 17.2 Offline and PWA
- The app shell is cached by the Angular service worker; second visits load instantly.
- While offline, mutating requests are queued in IndexedDB (`offline-queue.interceptor.ts`) and replayed on reconnect with the original `X-Client-Request-Id`, so the server's 24-hour idempotency memory prevents duplicates.
- Reads while offline return the last cached response where one exists.

### 17.3 Rate limiting
Two layers: API Gateway stage throttle (200 r/s sustained, 500 burst, all tenants) and the per-tenant plan throttle (§8.2 of AKW-SAD-02). A breach returns 429 with `Retry-After`; the UI shows a translated "slow down" message.

### 17.4 Audit
Every create/update/delete in every module writes an `AUDIT#` row (actor, action, entity, timestamp, encrypted before/after). The admin panel shows the tenant's rows; the operator console shows metadata only. CloudTrail records every AWS-level call independently.

### 17.5 Idempotency
Mutating calls carry `X-Client-Request-Id` (UUID). The Lambda stores the response for 24 h and returns the stored result on a repeat — so a retry, a double-click, or an offline replay never creates twice.

| Rule (all Lambdas since 2026-11-21) | |
|---|---|
| Key | `IDEMP#<tenantId>#<request-id>` — the hospital comes from the login token, never from the request. The platform operator has its own space (`OPERATOR`). |
| Read | the stored hospital must equal the caller's hospital; an answer older than 24 h is ignored even if DynamoDB has not removed it yet |
| Stored answer | encrypted with the hospital's key (it can contain patient data). If it cannot be encrypted, it is **not stored** — the request still succeeds, without replay protection that one time. Reference data (departments, specialisations) has no patient data and is stored as is. |
| Request id | letters, digits, `.` `_` `:` `-`, 8–128 characters; anything else is ignored |
| Where | module kit (`_shared/module-kit.js`) and, for the 22 older Lambdas, `_shared/idempotency.js` |

### 17.6 Soft delete
Patients, doctors, units, and most module rows carry `deletedAt`. Lists hide deleted rows by default; restore is a PATCH. Hard deletion is operator-assisted to respect audit retention.

---

### 17.7 Module kit (how modules added after November 2026 are built)

All modules from batch 1 onward share one engine, `akwadona-cdk/lambda/_shared/module-kit.js` (ADR-017). A module is a short definition file: for each record type it lists the fields, which are encrypted, which are required, the allowed values, the status workflow, and who may read, write and delete. The engine supplies the rest, the same way for every module:

| The engine always does this | Rule |
|---|---|
| Hospital from the login token | `tenantId` comes from the JWT only; `UNASSIGNED` and the operator are refused (403) |
| Rate limit | `throttle.precheck` before any work |
| Routes | `GET·POST /<module>/<entity>`, `GET·PATCH·DELETE /<module>/<entity>/{id}`, `POST /<module>/<entity>/{id}/<action>` |
| Field whitelist | fields not in the definition are dropped — a caller cannot set `tenantId`, keys or audit fields |
| Validation | required, allowed values, number / date / time format, maximum length → 400 with every problem listed |
| Workflow | a status may move only along the defined arrows → 409 otherwise; closed rows are locked |
| Encryption | listed fields are encrypted with the hospital's key; an update re-uses the row's data key |
| Isolation | reading or changing another hospital's row answers 404; writes carry a tenant condition |
| No scans | lists use `tenant-entityType-index` (ceiling 5,000 rows per list); filters on encrypted fields run after decryption |
| Soft delete, audit, idempotency | as §17.4–17.6 |
| Delete | administrators only, unless the module names other roles |
| Closed rows | a row the module calls closed (discharged, completed, cancelled…) refuses edits **and** workflow buttons → 409 |
| Same button twice | pressing a workflow button on a row already in that state answers 409, so "who did it and when" is never overwritten (re-triage and re-schedule are the two declared exceptions) |
| Server-only fields | status, ward, bed, slot and similar are not in the field list, so a request cannot set them; only the workflow buttons do |
| Numbers | a number that arrives as text ("37.5") is stored as a number |
| Two people, one record | every row carries a revision counter. A save succeeds only if the row is still as it was read; otherwise the second person gets 409 "changed by someone else — reload". Nothing is silently overwritten. |
| Replay-safe buttons | a create or a workflow button sent twice with the same `X-Client-Request-Id` (double click, offline replay) acts once; the remembered answer is stored encrypted for 24 h |
| Field hiding by role | a module can remove fields from what a role receives (radiology hides the clinical text from the front desk) — done on the server, not on the screen |
| Side effects are undone | when a button first reserves something (a bed, stock) and the record itself then cannot be saved, the reservation is taken back |

On the screen side, one generic page (`src/app/components/module-page/`) draws tabs, table, form (including line items), action buttons and a read-only **details view** (the eye button — the way to read a closed record such as an operation note or a lab result) from a config object in `src/app/modules/`. The list of module pages, with the roles that see each one, is `src/app/modules/module-registry.ts`; the router and the side menu both read it. Buttons are hidden by role for convenience only; the server decides.

Tests for the engine and each module run without AWS: `node scripts/module-tests/run.js`.

---

### 17.8 Encrypted fields on update (rule since 2026-11-30)

- An update that writes a **new data key** must re-encrypt **every** encrypted field of the row with that key, not only the changed ones. Otherwise the untouched fields stay locked with a key that is thrown away. Real-life picture: changing a lock means re-keying every drawer, not only the one you opened.
- Objects and lists inside encrypted fields (chief complaint `{cc,…}`, diagnosis `[…]`) are stored with a marker and come back as objects and lists. Rows saved before the fix that hold JSON text are turned back into objects on read (examinations).
- Any business rule that reads an encrypted field must decrypt first (sign-off, allergy check).

### 17.9 Clinical code catalogues (since 2026-12-07)

- Service: `GET /terminology/{icd10|loinc}?q=&limit=` and `GET /terminology/{catalog}/{code}` (Lambda `akwadona-terminology`, ICD-04 §3.31).
- Search: words match at the start of a word, in any order; codes with or without the dot or dash (R509 → R50.9); LOINC synonyms (CBC); a local synonym table for regional terms (FBC, LFT, U&E, HTN, UTI…, `local.js`); common diagnoses first (`icd-common.js`, 70 codes checked against FY2027); most-ordered lab tests first (LOINC common-order rank).
- Data: ICD-10-CM FY2027 (74,879 codes, US public domain); LOINC 2.83 (43,465 active orderable lab terms, free licence — the LOINC notice is returned and shown). Built by `scripts/terminology/build-catalog.js`; yearly update in OPS-08 §9. Without an import the service answers from small demo lists marked `demo: true`.

## 18. Configuration and constants register

| Setting | Value | Where | Change impact |
|---|---|---|---|
| Access / ID token validity | 1 h | CDK `appClient` | Re-login frequency |
| Refresh token validity | 30 d | CDK `appClient` | "Stay signed in" window |
| Temporary password validity | 3 d | CDK `userPool.passwordPolicy` | Onboarding e-mails |
| Password policy | ≥ 12 chars, upper, lower, digit, symbol | CDK | — |
| MFA | OPTIONAL (TOTP) | CDK `mfa` | R-03 |
| Pre-token warm interval | 5 min | CDK `PreTokenWarmerRule` | Login 504 risk |
| API stage throttle | 200 r/s, 500 burst | CDK `defaultRouteSettings` | Platform-wide ceiling |
| Plan limits | free 10 r/s · standard 100 · enterprise 500; daily 100k · 1M · 10M | `_shared/plan-defaults.js` | Per-tenant 429s |
| Throttle profile cache | 60 s | `_shared/throttle.js` | Plan-change latency |
| Idempotency memory | 24 h | module Lambdas (`IDEMP#`, `expiresAt`) | Replay safety |
| DEK cache | 5 min, 2,000 entries, 32 parallel decrypts | `_shared/crypto.js` | KMS cost vs memory |
| HMAC cache | in-memory, bounded | `_shared/crypto.js` | — |
| Page size | default 25, max 100 | list Lambdas | — |
| Full-load ceiling (sorted/searched lists) | 20,000 rows | `getAllPatients`, `getAllDoctors` | Large-tenant safety valve |
| Document URL expiry | 5 min | `akwadona-document-manager` | — |
| Document max size | 50 MB | same | — |
| Allowed document folders / types | §12 | same | — |
| Medication default reorder point | 10 | `akwadona-pharmacy` | Low-stock alerts |
| Blood shelf life | whole 35 d · packed-rbc 42 · plasma 365 · platelets 5 · cryo 365 | `akwadona-bloodbank` | Expiry flags |
| Crossmatch reservation | ~2 h | `akwadona-bloodbank` | Unit availability |
| Appointment default duration | 30 min | `akwadona-appointments` | — |
| Reminder job interval | every 15 min | CDK `AkwadonaReminderSchedule` (Modules stack) | How late a reminder can be |
| Reminder lead time | default 24 h, range 1–168 | per hospital, `NOTIFSETTINGS#` row | — |
| Reminder sender | `noreply@akwadona.com` | CDK env `REMINDER_FROM` + IAM `ses:FromAddress` condition | Must be an SES-verified identity |
| Hospital clock offset | 180 min (UTC+3) | CDK env `TENANT_UTC_OFFSET_MINUTES` | Reminder timing; one value for all hospitals |
| Notification lifetime | 90 d (TTL) | `akwadona-notifications` | — |
| Inbox page | 200 newest | same | — |
| Readers tracked per notification | 500 | same | Very large hospitals |
| Module-kit list ceiling | 5,000 rows per entity per hospital | `_shared/module-kit.js` | Large-tenant safety valve |
| Emergency triage targets | level 1–5: 0 · 10 · 30 · 60 · 120 min; not triaged: 15 min | `akwadona-emergency` `TARGET_MINUTES` | "Over target" flag on the board |
| Vitals plausibility limits and adult alert ranges | NUR-3, NUR-4 | `akwadona-nursing` `rules`, `ADULT_ALERTS` | What is refused; what is flagged |
| Dose sign-off window | not earlier than 60 min before due; "due now" = ±60 min | `akwadona-nursing` | Medication round counters |
| Future-time tolerance | 5 min | inpatient, nursing, emergency | Clock drift between browser and server |
| Billing currency | QAR | CDK env `BILLING_CURRENCY` | One currency for the platform |
| Invoice due date | 30 days after issue | CDK env `BILLING_DUE_DAYS` | "Overdue" figures |
| Refund limit without an administrator | 1,000 | CDK env `BILLING_REFUND_ADMIN_LIMIT` | Who can refund what |
| Invoice lines / payment lines | 100 / 200 per invoice | `akwadona-billing` | — |
| Number series | `INV-YYYY-nnnnnn`, `RCT-YYYY-nnnnnn`, `PO-YYYY-nnnnn`, `RAD-YYYYMMDD-nnnnn` | `module-kit.js` `nextNumber` | Never re-used; the counter does not restart each year |
| Radiology addenda | 20 per report | `akwadona-radiology` | — |
| Stock-change retries | 5 | `akwadona-inventory` `moveStock` | Busy shelves |
| Licence / training warning | 60 days before expiry | `akwadona-hr` `EXPIRY_WARNING_DAYS` | "Expiring" flags and counters |
| Shifts per person per day | at most 2 | `akwadona-hr` | Roster |
| Report range | at most 366 days; default 30 | `akwadona-reports` | — |
| Drawn signature size | about 110 kB (150,000 characters) | forms, portal | — |
| Portal open requests per patient | 3 | `akwadona-portal` | Request flooding |
| Patient password | ≥ 12 characters, upper, lower, digit, symbol; temporary password 7 days | CDK patient pool | — |
| Patient tokens | ID / access 1 h (the portal keeps no refresh token) | CDK patient app client | How often a patient signs in |
| Reports Lambda | 1,024 MB, 60 s | CDK `kitModule()` | Large hospitals |
| Notifications Lambda timeout | 120 s | CDK `kitModule()` | Reminder job length |
| Bedrock model / max tokens | `us.anthropic.claude-haiku-4-5-20251001-v1:0` / 2000 | CDK env `BEDROCK_MODEL_ID`, scribe Lambda | SOAP length |
| Scribe minimum transcript | 20 chars | scribe Lambda | — |
| Lambda memory / timeout | 512 MB / 30 s (seed & users: 5 min; pre-token: 10 s) | CDK `fn()` | Cold start vs cost |
| DynamoDB TTL attribute | `expiresAt` (epoch s) | CDK | Counters, idempotency |
| PITR | 35 d | CDK | RPO |
| Audit retention | 7 y Object Lock | CDK | Compliance |
| Frontend non-current versions | 180 d | CDK | Rollback window |
| CloudFront TLS floor | TLS 1.2 (2021) | CDK | Old clients |
| Languages | en, ar, fr, es, de, nl | `public/i18n/` | — |
| Seed reference data | 28 departments, 47 specialisations, 8 users | CDK `DEPARTMENTS`, `SPECIALIZATIONS`, `SEED_USERS` | — |

---

## 19. Maintenance rule

This document is the system of record. **A pull request that changes any behaviour listed here is not complete until the matching row is updated**, including the "source" file name if it moved. Reviewers check this before approval (`../skills/akwadona-code-standards/SKILL.md`). When a module is added, copy the section template (Purpose · Who · Screens · Operations · Business rules · Data · Open items) and register its constants in §18.

Last full verification against code: **2026-10-30** (sections 6a–6e, 10a–10c, 13a, 13b, 14a, 17.7 and rules PAT-10, APPT-9, APPT-10: **2026-11-20**; 12a, 14b, 15a, 16a: **2026-11-21**).
