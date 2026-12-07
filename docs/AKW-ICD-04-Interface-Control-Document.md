# Akwadona Hospital Platform — Interface Control Document (API Specification)

| Document control | |
|---|---|
| **Document ID** | AKW-ICD-04 |
| **Document type** | Interface Control Document (ICD) — REST API contract |
| **Version** | 1.7 |
| **Status** | Approved |
| **Classification** | Confidential — Internal; shareable with integration partners under NDA |
| **Owner** | Lead Engineer |
| **Approver** | Founder / CTO |
| **Effective date** | 2026-10-30 |
| **Review cycle** | On every route or payload change |
| **Supersedes** | `archive/20-api-reference.md` |
| **Related documents** | AKW-SAD-02 §7 (integration architecture), AKW-FS-03 (behaviour behind each route), AKW-SSP-05 (auth), scripts/security-tests/ (contract tests) |

| Revision history | | | |
|---|---|---|---|
| **Version** | **Date** | **Author** | **Change** |
| 1.0 | 2026-10-30 | Platform team | Consolidated into the enterprise document set; identifiers and control statements verified against the 2026-10-29 code |
| 1.1 | 2026-10-31 | Platform team | Added "This document answers" and "Abbreviations used in this document" blocks after document control |
| 1.2 | 2026-11-09 | Platform team | ADR-013 stack split (Core / API / Monitoring); new post-rebuild identifiers; DNS corrected to Route 53 |
| 1.3 | 2026-11-20 | Platform team | Batch 1 (ADR-017): §3.16 Outpatient, §3.17 Notifications, §4 module-kit payload conventions |
| 1.4 | 2026-11-20 | Platform team | Batch 2: §3.18 Inpatient, §3.19 Nursing, §3.20 Emergency, §3.21 Surgery |
| 1.5 | 2026-11-20 | Platform team | Batch 3: §3.22 Laboratory, §3.23 Radiology, §3.24 Billing, §3.25 Insurance, §3.26 Inventory; §4 concurrency and replay conventions |
| 1.6 | 2026-11-21 | Platform team | Batch 4: §3.27 Forms, §3.28 Staff (HR), §3.29 Reports, §3.30 Patient portal (patient authorizer) |
| 1.7 | 2026-12-07 | Platform team | §3.31 terminology API; §3.32 operator add-user contract (typed/generated password, permanent flag, 409/400 rules) |

## This document answers

1. What is the API base URL, and how do I authenticate a call?
2. Which routes exist, with which methods, and what does each expect and return?
3. What status codes can come back, and what does each mean?
4. How do pagination, idempotency, rate limiting, and CORS work at the API level?
5. Which front-end service calls which route?

## Abbreviations used in this document

> **Why this table exists.** Every short form that appears anywhere in this document is listed here with (1) what the letters stand for and (2) what it means in plain words. If a term is not here and is not obvious, that is a documentation bug — add it. The complete glossary with examples and console links is AKW-SO-01 Appendix A.

| Abbreviation | Stands for | What it means |
|---|---|---|
| **API** | Application Programming Interface | The set of URLs one program calls to use another program's features. Ours is a REST API. |
| **CDK** | Cloud Development Kit | AWS's tool for describing infrastructure in a programming language (we use TypeScript). It compiles to CloudFormation. |
| **CMK** | Customer Managed Key | A KMS encryption key that we create and control (as opposed to one AWS manages for us). |
| **CORS** | Cross-Origin Resource Sharing | The browser rule that decides which websites may call our API. We allow only our own domains. |
| **CRUD** | Create, Read, Update, Delete | The four basic data operations. |
| **CTO** | Chief Technology Officer | The head of technology. |
| **DR** | Disaster Recovery / Document Register | Disaster Recovery: how we restore the system after a major failure. Document Register (AKW-DR-00): the master index of this documentation set. |
| **FS** | Functional Specification | The document that describes what the system does — every feature, rule, and setting — without describing how it is built. |
| **GDPR** | General Data Protection Regulation | The European Union's privacy law (2018). It gives people rights over their data and sets duties on companies that process it. |
| **HIPAA** | Health Insurance Portability and Accountability Act | The US law that sets rules for protecting patients' health information. Its "Security Rule" lists the technical safeguards we must have. |
| **HTTP** | Hypertext Transfer Protocol | The protocol the web uses to move pages and data. |
| **ICD** | Interface Control Document / International Classification of Diseases | ICD the document: the exact contract for how one system talks to another (our API). ICD the medical code: a worldwide numbering of diagnoses, e.g. ICD-10. |
| **IP** | Internet Protocol address | The numeric address of a machine on the internet. |
| **ISO** | International Organization for Standardization | The body that publishes international standards; ISO 27001 is the information-security one. |
| **JSON** | JavaScript Object Notation | The text format our API uses for data. |
| **JWT** | JSON Web Token | A signed digital ID card the browser sends with every request. It names the user, their hospital, and their role. |
| **NDA** | Non-Disclosure Agreement | A contract where the receiving party promises to keep information confidential. |
| **PDPPL** | Personal Data Privacy Protection Law | Qatar's national privacy law (Law No. 13 of 2016). Qatar's equivalent of GDPR. |
| **PK** | Partition Key | The main lookup key of a DynamoDB row — the "drawer". |
| **REST** | Representational State Transfer | A style of API built on standard web verbs (GET, POST, PATCH, DELETE) and resource URLs. |
| **S3** | Simple Storage Service | AWS file storage — a bucket holds files of any size. |
| **SAD** | Solution Architecture Document | The master technical design document: how the whole system is built, from infrastructure to data to security. |
| **SSP** | System Security Plan | The document that lists every security control the system has, how it is implemented, and its status. A NIST-defined document type. |
| **TL;DR** | Too long; did not read | A short summary placed at the top of a section. |
| **TLS** | Transport Layer Security | The encryption that protects data travelling over the internet — the "S" in HTTPS. |
| **URL** | Uniform Resource Locator | A web address. |

**Contract summary.** Base URL `https://x8i8y1qv1k.execute-api.us-east-1.amazonaws.com`. Every route requires `Authorization: Bearer <Cognito access token>`; API Gateway rejects anything else with 401 before any code runs. JSON in, JSON out. Tenant scope is implicit from the token; a resource belonging to another tenant is **404**. Mutating calls should carry `X-Client-Request-Id` (UUID) for 24-hour idempotency. Rate limits: stage 200 r/s / 500 burst; per-tenant plan (AKW-SAD-02 §8.2) → 429 with `Retry-After`. CORS: allow-listed origins only (`localhost:4200`, the raw CloudFront domain, `akwadona.com`, `www`, each tenant subdomain); Lambdas never emit CORS headers.

---

## 1. TL;DR
- 70+ routes across 10 aggregate Lambdas + 29 per-entity CRUD Lambdas.
- Admin + Operator use catch-all `/admin/{proxy+}` and `/operator/{proxy+}`.
- All responses are JSON. Errors use `{ error, message }`.

## 2. Conventions

### Headers
- `Authorization: Bearer <jwt>` — required on every call.
- `Content-Type: application/json` — required on POST/PATCH.
- `X-Client-Request-Id` — optional, echoed in CloudWatch logs for debugging.

### Status codes
| Code | Meaning |
|---|---|
| 200 | Success (GET, PATCH) |
| 201 | Created (POST) |
| 204 | No content (DELETE) |
| 400 | Validation error (`{ error, message }`) |
| 401 | Missing/invalid JWT |
| 403 | JWT valid but role / tenant forbids this operation |
| 404 | Not found OR other-tenant resource (don't leak existence) |
| 429 | Throttle hit (per-tenant limit — see [`AKW-SAD-02-Solution-Architecture-Document.md`](AKW-SAD-02-Solution-Architecture-Document.md)) |
| 500 | Internal — check CloudWatch logs for the specific Lambda |

### Pagination
Routes that return lists accept `?pageSize=<N>&lastKey=<base64>` and return `{ data, count, lastKey, hasMore }`.

### Soft vs hard delete
`DELETE` is **soft** — sets `deletedAt` ISO timestamp. Hard delete is only possible via operator wizard rollback.

## 3. Routes by module

### 3.1 Patients
| Method | Path | Lambda | Role |
|---|---|---|---|
| GET | `/patients` | `akwadona-get-all-patients` | PATIENTS |
| POST | `/patients` | `akwadona-create-patient` | PATIENTS |
| GET | `/patients/{patientID}` | `akwadona-get-patient-by-id` | PATIENTS |
| PATCH | `/patients/{patientID}` | `akwadona-update-patient` | PATIENTS |
| DELETE | `/patients/{patientID}` | `akwadona-delete-patient` | admin / developer |
| PATCH | `/patients/{patientID}/restore` | `akwadona-update-patient` | admin / developer |
| GET | `/patients/search` | `akwadona-get-patients-by-filters` | PATIENTS |

### 3.2 Doctors
| Method | Path | Lambda | Role |
|---|---|---|---|
| GET | `/doctors` | `akwadona-get-all-doctors` | authenticated |
| POST | `/doctors` | `akwadona-create-doctor` | admin / developer |
| GET | `/doctors/{doctorID}` | `akwadona-get-doctor-by-id` | authenticated |
| PATCH | `/doctors/{doctorID}` | `akwadona-update-doctor` | admin / developer |
| DELETE | `/doctors/{doctorID}` | `akwadona-delete-doctor` | admin / developer |
| GET | `/doctors/email/{email}` | `akwadona-get-doctor-by-email` | authenticated |

### 3.3 Payments / invoices
| Method | Path | Lambda | Role |
|---|---|---|---|
| GET | `/patients/{patientID}/payments` | `akwadona-get-payments-for-patient` | PATIENTS |
| POST | `/patients/{patientID}/payments` | `akwadona-create-payment` | admin / developer |
| GET | `/patients/{patientID}/payments/{paymentID}` | `akwadona-get-payment-by-id` | PATIENTS |
| PATCH | `/patients/{patientID}/payments/{paymentID}` | `akwadona-update-payment` | admin / developer |
| DELETE | `/patients/{patientID}/payments/{paymentID}` | `akwadona-delete-payment` | admin / developer |
| GET | `/payments` | `akwadona-list-payments-by-patient` | PATIENTS |
| GET | `/invoices` | `akwadona-get-all-invoices` | authenticated (doctor sees own only) |

### 3.4 Surgeries
| Method | Path | Lambda | Role |
|---|---|---|---|
| GET | `/patients/{patientID}/surgeries` | `akwadona-list-surgeries-by-patient` | PATIENTS |
| GET | `/surgeries/{surgeryID}` | `akwadona-get-surgery-by-id` | PATIENTS |

### 3.5 Reference data (departments + specializations)
| Method | Path | Lambda | Role |
|---|---|---|---|
| GET | `/departments` | `akwadona-get-all-departments` | authenticated |
| POST | `/departments` | `akwadona-create-department` | admin |
| POST | `/departments/bulk` | `akwadona-bulk-create-departments` | admin |
| DELETE | `/departments` | `akwadona-delete-all-departments` | admin |
| GET | `/specializations` | `akwadona-get-all-specializations` | authenticated |
| POST | `/specializations` | `akwadona-create-specialization` | admin |
| POST | `/specializations/bulk` | `akwadona-bulk-create-specializations` | admin |
| DELETE | `/specializations` | `akwadona-delete-all-specializations` | admin |

### 3.6 Admin panel (catch-all → `akwadona-admin-panel`)
| Method | Path (examples) | Role |
|---|---|---|
| ANY | `/admin/stats` | admin |
| ANY | `/admin/users` | admin |
| ANY | `/admin/users/{username}/disable` | admin |
| ANY | `/admin/users/{username}/enable` | admin |
| ANY | `/admin/users/{username}/set-password` | admin |
| ANY | `/admin/users/{username}/update-email` | admin |
| ANY | `/admin/audit` | admin |

Routed internally by the Lambda via `event.rawPath`.

### 3.7 Operator console (catch-all → `akwadona-operator-console`)
| Method | Path (examples) | Role |
|---|---|---|
| GET | `/operator/tenants` | operator |
| POST | `/operator/tenants` | operator (onboarding wizard) |
| GET | `/operator/tenants/{slug}` | operator |
| PATCH | `/operator/tenants/{slug}` | operator |
| DELETE | `/operator/tenants/{slug}` | operator (rollback) |
| GET | `/operator/metrics/api` | operator |
| GET | `/operator/metrics/users` | operator |
| GET | `/operator/audit/sanitized` | operator |

Operator Lambda has explicit DENY on tenant CMK operations — see [`AKW-FS-03-Functional-Specification.md`](AKW-FS-03-Functional-Specification.md) + [`AKW-SSP-05-System-Security-Plan.md`](AKW-SSP-05-System-Security-Plan.md).

### 3.8 Examinations / consultations (→ `akwadona-examinations`)
| Method | Path | Role |
|---|---|---|
| GET | `/examinations` | PATIENTS |
| POST | `/examinations` | PATIENTS |
| GET | `/examinations/{examId}` | PATIENTS |
| PATCH | `/examinations/{examId}` | PATIENTS |
| DELETE | `/examinations/{examId}` | admin |
| POST | `/examinations/{examId}/signoff` | doctor |

### 3.9 Pharmacy (→ `akwadona-pharmacy`)
| Method | Path | Role |
|---|---|---|
| GET / POST | `/pharmacy/medications` | PHARMACY |
| PATCH / DELETE | `/pharmacy/medications/{medId}` | PHARMACY |
| GET / POST | `/pharmacy/inventory` | PHARMACY |
| PATCH | `/pharmacy/inventory/{medId}` | PHARMACY |
| GET / POST | `/pharmacy/prescriptions` | PHARMACY |
| GET / PATCH | `/pharmacy/prescriptions/{rxId}` | PHARMACY |
| GET / POST | `/pharmacy/dispense` | PHARMACY |
| GET / POST | `/pharmacy/purchase-orders` | PHARMACY |
| GET / PATCH | `/pharmacy/purchase-orders/{poId}` | PHARMACY |
| GET | `/pharmacy/alerts` | PHARMACY |

Details in [`AKW-FS-03-Functional-Specification.md`](AKW-FS-03-Functional-Specification.md).

### 3.10 Documents (→ `akwadona-document-manager`)
| Method | Path | Role |
|---|---|---|
| POST | `/documents/upload-url` | DOCS |
| POST | `/documents/download-url` | DOCS |
| GET | `/documents/list` | DOCS |
| GET | `/documents/folders` | DOCS |
| DELETE | `/documents/delete` | admin |

Flow: client requests a pre-signed URL, uploads directly to S3 (`akwadona-documents-483176634665-us-east-1`). Lambda never proxies bytes.

### 3.11 Audit (→ `akwadona-audit`)
| Method | Path | Role |
|---|---|---|
| GET | `/audit` | admin |
| POST | `/audit` | admin (manual audit entry) |

### 3.12 Appointments (→ `akwadona-appointments`)
| Method | Path | Role |
|---|---|---|
| GET / POST | `/appointments` | authenticated |
| GET / PATCH / DELETE | `/appointments/{apptId}` | authenticated |

### 3.13 Calendar (→ `akwadona-calendar`)
| Method | Path | Role |
|---|---|---|
| GET / POST | `/calendars` | authenticated |
| DELETE | `/calendars/{calendarId}` | admin |
| GET / POST | `/calendars/{calendarId}/events` | authenticated |
| PATCH / DELETE | `/calendars/{calendarId}/events/{eventId}` | authenticated |

### 3.14 Blood Bank (→ `akwadona-bloodbank`)
| Method | Path | Role |
|---|---|---|
| GET / POST | `/bloodbank/donors` | BLOODBANK |
| GET / PATCH / DELETE | `/bloodbank/donors/{donorId}` | BLOODBANK |
| GET / POST | `/bloodbank/donors/{donorId}/donations` | BLOODBANK |
| GET | `/bloodbank/donations` | BLOODBANK |
| GET | `/bloodbank/units` | BLOODBANK |
| PATCH / DELETE | `/bloodbank/units/{unitId}` | BLOODBANK |
| GET | `/bloodbank/stock` | BLOODBANK |
| GET / POST | `/bloodbank/requests` | BLOODBANK |
| GET / PATCH / DELETE | `/bloodbank/requests/{requestId}` | BLOODBANK |
| POST | `/bloodbank/requests/{requestId}/crossmatch` | BLOODBANK |
| POST | `/bloodbank/requests/{requestId}/issue` | BLOODBANK |

Details in [`AKW-FS-03-Functional-Specification.md`](AKW-FS-03-Functional-Specification.md).

### 3.15 ScribeFirst (→ `akwadona-scribe`)
| Method | Path | Role |
|---|---|---|
| POST | `/scribe/sessions` | doctor |
| GET | `/scribe/sessions/{id}` | doctor (owner) |
| POST | `/scribe/sessions/{id}/soap` | doctor (owner) |
| POST | `/scribe/sessions/{id}/approve` | doctor (owner) |

Details in [`AKW-FS-03-Functional-Specification.md`](AKW-FS-03-Functional-Specification.md).

### 3.16 Outpatient (→ `akwadona-outpatient`, stack `AkwadonaModulesStack`)
One API Gateway route, `/outpatient/{proxy+}` (GET, POST, PATCH, DELETE); the module kit routes inside the Lambda. `CLINICAL` = Doctors, Nurses, Reception (+ Admin, Developers). Doctors see only rows that name them.

| Method | Path | Role |
|---|---|---|
| GET | `/outpatient/summary` | CLINICAL |
| GET / POST | `/outpatient/waiting-list` | CLINICAL / Doctors, Nurses, Reception |
| GET / PATCH / DELETE | `/outpatient/waiting-list/{id}` | CLINICAL / write roles / admin, developer |
| POST | `/outpatient/waiting-list/{id}/offer` · `/book` · `/cancel` | Doctors, Nurses, Reception |
| GET / POST | `/outpatient/referrals` | CLINICAL / Doctors |
| GET / PATCH / DELETE | `/outpatient/referrals/{id}` | CLINICAL / Doctors / admin, developer |
| POST | `/outpatient/referrals/{id}/send` · `/accept` · `/decline` · `/complete` · `/cancel` | Doctors |
| GET / POST | `/outpatient/follow-ups` | CLINICAL / Doctors, Nurses, Reception |
| GET / PATCH / DELETE | `/outpatient/follow-ups/{id}` | CLINICAL / write roles / admin, developer |
| POST | `/outpatient/follow-ups/{id}/schedule` · `/complete` · `/missed` · `/cancel` | Doctors, Nurses, Reception |
| GET / POST | `/outpatient/doctor-leave` | CLINICAL / Doctors (own) |
| GET / PATCH / DELETE | `/outpatient/doctor-leave/{id}` | CLINICAL / Doctors (own) / admin, developer |
| POST | `/outpatient/doctor-leave/{id}/approve` · `/reject` | admin, developer only |
| POST | `/outpatient/doctor-leave/{id}/cancel` | Doctors (own), admin, developer |

List filters (query string): waiting-list `status, priority, doctorId, patientId, department`; referrals `status, urgency, referralType, patientId, fromDoctorId, toDoctorId, toDepartment`; follow-ups `status, patientId, doctorId`; doctor-leave `status, doctorId, leaveType`.

Details in [`AKW-FS-03-Functional-Specification.md`](AKW-FS-03-Functional-Specification.md) §6a.

### 3.17 Notifications (→ `akwadona-notifications`, stack `AkwadonaModulesStack`)
One route, `/notifications/{proxy+}`.

| Method | Path | Role |
|---|---|---|
| GET | `/notifications/inbox` (`?unread=true`) | any tenant user |
| GET | `/notifications/unread-count` | any tenant user |
| POST | `/notifications/inbox/{id}/read` | any tenant user (own read state) |
| POST | `/notifications/read-all` | any tenant user |
| POST | `/notifications/send` | admin, developer |
| GET / PATCH | `/notifications/settings` | admin, developer |
| GET | `/notifications/reminders` (`?status=&channel=&appointmentId=&patientId=`) | admin, developer |

Details in [`AKW-FS-03-Functional-Specification.md`](AKW-FS-03-Functional-Specification.md) §14a.

### 3.18 Inpatient (→ `akwadona-inpatient`)
One route, `/inpatient/{proxy+}`. `CLINICAL` = Doctors, Nurses, Reception (+ Admin, Developers); `WARD` = Doctors, Nurses.

| Method | Path | Role |
|---|---|---|
| GET | `/inpatient/summary` | CLINICAL |
| GET / POST | `/inpatient/wards` | CLINICAL / admin, developer |
| GET / PATCH / DELETE | `/inpatient/wards/{id}` | CLINICAL / admin, developer |
| GET / POST | `/inpatient/beds` (`?status=&wardId=&bedType=`) | CLINICAL / admin, developer |
| GET / PATCH / DELETE | `/inpatient/beds/{id}` | CLINICAL / admin, developer |
| POST | `/inpatient/beds/{id}/mark-clean` · `/maintenance` · `/back-in-service` | WARD |
| POST | `/inpatient/beds/{id}/release` | admin, developer |
| GET / POST | `/inpatient/admissions` (`?status=&wardId=&bedId=&patientId=&admittingDoctorId=&admissionType=&from=&to=`) | CLINICAL |
| GET / PATCH | `/inpatient/admissions/{id}` | CLINICAL |
| POST | `/inpatient/admissions/{id}/transfer` `{ toBedId, reason? }` | WARD |
| POST | `/inpatient/admissions/{id}/discharge` `{ dischargeType, dischargeSummary, dischargeInstructions?, followUpDate? }` | Doctors |
| POST | `/inpatient/admissions/{id}/cancel` `{ reason }` | WARD |
| GET | `/inpatient/transfers` (`?admissionId=&patientId=`) | CLINICAL |

Details in AKW-FS-03 §6b.

### 3.19 Nursing (→ `akwadona-nursing`)
One route, `/nursing/{proxy+}`. All entities accept `?patientId=&admissionId=&wardId=`.

| Method | Path | Role |
|---|---|---|
| GET | `/nursing/summary` | WARD |
| GET / POST | `/nursing/vitals` (`?alert=true`) | WARD |
| GET / POST | `/nursing/notes` (`?noteType=&shift=`) | WARD / Nurses |
| GET / POST | `/nursing/mar` (`?status=`) | WARD |
| PATCH | `/nursing/mar/{id}` | WARD (only while `scheduled`) |
| POST | `/nursing/mar/{id}/give` · `/hold` `{ reason }` · `/refuse` `{ reason }` · `/missed` | WARD |
| GET / POST | `/nursing/care-plans` (`?status=`) | WARD |
| PATCH | `/nursing/care-plans/{id}` | WARD (only while `active`) |
| POST | `/nursing/care-plans/{id}/resolve` `{ outcome? }` · `/discontinue` `{ reason }` | WARD |
| GET / POST | `/nursing/handovers` (`?status=&wardId=`) | WARD / Nurses |
| PATCH | `/nursing/handovers/{id}` | Nurses (only while `draft`) |
| POST | `/nursing/handovers/{id}/submit` | the author |
| POST | `/nursing/handovers/{id}/acknowledge` | a nurse who is not the author |

`PATCH` on `/nursing/vitals/{id}` and `/nursing/notes/{id}` always answers 409 (append-only). Details in AKW-FS-03 §6c.

### 3.20 Emergency (→ `akwadona-emergency`)
One route, `/emergency/{proxy+}`.

| Method | Path | Role |
|---|---|---|
| GET | `/emergency/summary` | CLINICAL |
| GET / POST | `/emergency/visits` (`?status=&triageLevel=&patientId=&doctorId=&arrivalMode=&from=&to=`) | CLINICAL |
| GET / PATCH | `/emergency/visits/{id}` | CLINICAL |
| POST | `/emergency/visits/{id}/triage` `{ triageLevel 1–5, triageNotes?, temperatureC?, pulse?, respiratoryRate?, systolic?, diastolic?, spo2?, painScore? }` | WARD |
| POST | `/emergency/visits/{id}/assign` `{ doctorId?, doctorName?, bay? }` | WARD |
| POST | `/emergency/visits/{id}/observe` · `/resume` | WARD |
| POST | `/emergency/visits/{id}/dispose` `{ disposition, dispositionNotes, admissionId? }` | Doctors |
| POST | `/emergency/visits/{id}/left` `{ dispositionNotes? }` | CLINICAL |

Open visits in a list answer carry three computed attributes: `waitingMinutes`, `triageName`, `overTarget`. Details in AKW-FS-03 §6d.

### 3.21 Surgery (→ `akwadona-surgery`)
One route, `/surgery/{proxy+}`.

| Method | Path | Role |
|---|---|---|
| GET | `/surgery/summary` | WARD |
| GET / POST | `/surgery/theatres` | WARD / admin, developer |
| GET / PATCH / DELETE | `/surgery/theatres/{id}` | WARD / admin, developer |
| GET / POST | `/surgery/cases` (`?status=&priority=&patientId=&surgeonId=&theatreId=&scheduledDate=&from=&to=`) | WARD / Doctors |
| GET / PATCH | `/surgery/cases/{id}` | WARD / Doctors |
| POST | `/surgery/cases/{id}/schedule` `{ theatreId, scheduledDate, startTime, endTime }` | WARD |
| POST | `/surgery/cases/{id}/consent` `{ consentDocumentId? }` | WARD |
| POST | `/surgery/cases/{id}/start` `{ identityConfirmed: true, siteMarked: true, allergiesChecked: true }` | WARD |
| POST | `/surgery/cases/{id}/complete` `{ operativeNotes, countsCorrect: true, postOpDiagnosis?, complications?, bloodLossMl?, postOpInstructions? }` | Doctors |
| POST | `/surgery/cases/{id}/postpone` `{ reason }` | WARD |
| POST | `/surgery/cases/{id}/cancel` `{ reason }` | Doctors |

Details in AKW-FS-03 §6e. Date-times in all four modules are ISO 8601 in UTC (`2026-11-20T08:00:00.000Z`); plain dates are `YYYY-MM-DD` and times `HH:MM` in hospital-local time.

### 3.22 Laboratory (→ `akwadona-laboratory`)
One route, `/laboratory/{proxy+}`. `LAB` = LabTechs.

| Method | Path | Role |
|---|---|---|
| GET | `/laboratory/summary` | Doctors, Nurses, LAB |
| GET / POST | `/laboratory/tests` (`?status=&category=&specimenType=`) | Doctors, Nurses, LAB, Billing / LAB |
| GET / PATCH / DELETE | `/laboratory/tests/{id}` | same / LAB / admin, developer |
| GET / POST | `/laboratory/orders` (`?status=&priority=&patientId=&orderingDoctorId=&testId=&admissionId=&critical=true`) | Doctors, Nurses, LAB / Doctors |
| GET / PATCH | `/laboratory/orders/{id}` | same / Doctors (while `ordered`) |
| POST | `/laboratory/orders/{id}/collect` `{ specimenBarcode? }` | Nurses, LAB, Doctors |
| POST | `/laboratory/orders/{id}/receive` · `/reject` `{ reason }` | LAB |
| POST | `/laboratory/orders/{id}/result` `{ resultValue | resultText, abnormal?, resultComment? }` | LAB |
| POST | `/laboratory/orders/{id}/verify` · `/send-back` `{ reason }` | LAB only, not the person who entered the result (verify) |
| POST | `/laboratory/orders/{id}/acknowledge` | Doctors |
| POST | `/laboratory/orders/{id}/cancel` `{ reason }` | Doctors |

Details in AKW-FS-03 §10a.

### 3.23 Radiology (→ `akwadona-radiology`)
One route, `/radiology/{proxy+}`. `RAD` = Radiologists.

| Method | Path | Role |
|---|---|---|
| GET | `/radiology/summary` | Doctors, Nurses, RAD, Reception |
| GET / POST | `/radiology/procedures` (`?status=&modality=`) | Doctors, Nurses, RAD, Reception, Billing / RAD |
| GET / PATCH / DELETE | `/radiology/procedures/{id}` | same / RAD / admin, developer |
| GET / POST | `/radiology/orders` (`?status=&priority=&modality=&patientId=&orderingDoctorId=&scheduledDate=&critical=true`) | Doctors, Nurses, RAD, Reception (redacted) / Doctors |
| GET / PATCH | `/radiology/orders/{id}` | same / Doctors (while `ordered` or `scheduled`) |
| POST | `/radiology/orders/{id}/schedule` `{ scheduledDate, startTime, room? }` | RAD, Reception |
| POST | `/radiology/orders/{id}/start` `{ identityConfirmed: true, pregnancyConfirmed?: true, contrastChecked?: true }` | RAD |
| POST | `/radiology/orders/{id}/perform` `{ technicianNotes? }` | RAD |
| POST | `/radiology/orders/{id}/report` `{ findings, impression, critical? }` | RAD |
| POST | `/radiology/orders/{id}/sign` | RAD only |
| POST | `/radiology/orders/{id}/addendum` `{ text, critical? }` | RAD only |
| POST | `/radiology/orders/{id}/acknowledge` | Doctors |
| POST | `/radiology/orders/{id}/cancel` `{ reason }` | Doctors, RAD |

Order rows carry `accessionNumber`, `pacsStatus` and `viewerUrl` (null until a PACS is connected). Details in AKW-FS-03 §10b.

### 3.24 Billing (→ `akwadona-billing`)
One route, `/billing/{proxy+}`. `CASH` = Billing, Reception.

| Method | Path | Role |
|---|---|---|
| GET | `/billing/summary` | CASH |
| GET / POST | `/billing/price-list` (`?status=&category=`) | CASH / Billing |
| GET / PATCH / DELETE | `/billing/price-list/{id}` | CASH / Billing / admin, developer |
| GET / POST | `/billing/invoices` (`?status=&patientId=&admissionId=&from=&to=`) | CASH / Billing |
| GET / PATCH | `/billing/invoices/{id}` | CASH / Billing (while `draft`) |
| POST | `/billing/invoices/{id}/issue` | Billing |
| POST | `/billing/invoices/{id}/pay` `{ amount, method?, reference? }` | CASH |
| POST | `/billing/invoices/{id}/refund` `{ amount, reason, method?, reference? }` | Billing; admin, developer above the limit |
| POST | `/billing/invoices/{id}/void` `{ reason }` | Billing |
| GET | `/billing/payments` (`?from=&to=&method=&patientId=`) | CASH |
| GET | `/billing/refunds` (`?from=&to=&patientId=`) | Billing |
| GET | `/billing/balances` | CASH |

Details in AKW-FS-03 §13a.

### 3.25 Insurance (→ `akwadona-insurance`)
One route, `/insurance/{proxy+}`. `DESK` = Billing, Reception.

| Method | Path | Role |
|---|---|---|
| GET | `/insurance/summary` | DESK |
| GET / POST | `/insurance/payers` | DESK, Doctors / Billing |
| GET / PATCH / DELETE | `/insurance/payers/{id}` | same / Billing / admin, developer |
| GET / POST | `/insurance/policies` (`?status=&patientId=&payerId=&priority=`) | DESK, Doctors / DESK |
| GET / PATCH | `/insurance/policies/{id}` | same / DESK |
| GET / POST | `/insurance/eligibility` (`?patientId=&payerId=&policyId=&result=`) `{ policyId, serviceDate? }` | DESK, Doctors / DESK |
| GET / POST | `/insurance/preauths` (`?status=&patientId=&payerId=&policyId=`) | DESK, Doctors / Billing, Doctors |
| GET / PATCH | `/insurance/preauths/{id}` | same / Billing, Doctors (while `draft`) |
| POST | `/insurance/preauths/{id}/submit` `{ payerReference? }` · `/approve` `{ approvedAmount?, authorizationNumber, validUntil? }` · `/deny` `{ reason }` | Billing |
| POST | `/insurance/preauths/{id}/cancel` | Billing, Doctors |
| GET / POST | `/insurance/claims` (`?status=&patientId=&payerId=&policyId=&invoiceId=`) `{ policyId, invoiceId, preauthId?, claimedAmount? }` | DESK / Billing |
| GET / PATCH | `/insurance/claims/{id}` | DESK / Billing (while `draft`) |
| POST | `/insurance/claims/{id}/submit` `{ payerReference? }` · `/record-payment` `{ paidAmount, remittanceReference? }` · `/deny` `{ reason, denialCode? }` · `/cancel` | Billing |

Details in AKW-FS-03 §13b.

### 3.26 Inventory (→ `akwadona-inventory`)
One route, `/inventory/{proxy+}`. `REQ` = Stores, Nurses, Doctors, LabTechs, Radiologists, Pharmacists, Reception.

| Method | Path | Role |
|---|---|---|
| GET | `/inventory/summary` | REQ |
| GET / POST | `/inventory/items` (`?status=&category=&low=true`) | REQ / Stores |
| GET / PATCH / DELETE | `/inventory/items/{id}` | REQ / Stores / admin, developer |
| POST | `/inventory/items/{id}/issue` `{ quantity, department, reason? }` · `/receive` `{ quantity, reason, reference? }` · `/write-off` `{ quantity, reason }` | Stores |
| POST | `/inventory/items/{id}/adjust` `{ countedQuantity, reason }` | admin, developer |
| GET / POST | `/inventory/requisitions` (`?status=&department=`) `{ department, lines: [{ itemId, quantity }], neededBy?, notes? }` | REQ (own rows; Stores all) |
| GET / PATCH | `/inventory/requisitions/{id}` | same (while `submitted`) |
| POST | `/inventory/requisitions/{id}/approve` · `/reject` `{ reason }` · `/fulfil` | Stores |
| POST | `/inventory/requisitions/{id}/cancel` | REQ |
| GET / POST | `/inventory/suppliers` | Stores |
| GET / PATCH / DELETE | `/inventory/suppliers/{id}` | Stores / Stores / admin, developer |
| GET / POST | `/inventory/purchase-orders` (`?status=&supplierId=`) `{ supplierId, lines: [{ itemId, quantity, unitCost? }], expectedDate?, notes? }` | Stores |
| GET / PATCH | `/inventory/purchase-orders/{id}` | Stores (while `draft`) |
| POST | `/inventory/purchase-orders/{id}/approve` | admin, developer — not the preparer |
| POST | `/inventory/purchase-orders/{id}/order` · `/receive` `{ lines: [{ itemId, quantity }], deliveryNote? }` · `/cancel` `{ reason }` | Stores |
| GET | `/inventory/movements` (`?itemId=&movementType=&department=&reference=&from=&to=`) | Stores |

Details in AKW-FS-03 §10c.

### 3.27 Forms and consent (→ `akwadona-forms`)
One route, `/forms/{proxy+}`. `CLIN` = Doctors, Nurses, Reception.

| Method | Path | Role |
|---|---|---|
| GET | `/forms/summary` | CLIN |
| GET / POST | `/forms/templates` (`?status=&category=&language=`) | CLIN / admin, developer |
| GET / PATCH / DELETE | `/forms/templates/{id}` | CLIN / admin, developer (draft only) |
| POST | `/forms/templates/{id}/publish` · `/retire` · `/new-version` | admin, developer |
| GET / POST | `/forms/signed` (`?status=&patientId=&category=&relatedType=&relatedId=&templateKey=`) `{ templateId, patientId, patientName, relatedType?, relatedId?, notes? }` | CLIN |
| GET / PATCH | `/forms/signed/{id}` | CLIN (while `pending`) |
| POST | `/forms/signed/{id}/sign` `{ readConfirmed: true, signerName, signerRelation?, signatureMethod: drawn|typed|paper, signatureData?, paperReference? }` | CLIN |
| POST | `/forms/signed/{id}/decline` `{ reason }` · `/revoke` `{ reason }` | CLIN |
| GET | `/forms/check/{id}` → `{ formId, valid, documentHash, signedAt }` | CLIN |

Details in AKW-FS-03 §12a.

### 3.28 Staff / HR (→ `akwadona-hr`)
One route, `/hr/{proxy+}`.

| Method | Path | Role |
|---|---|---|
| GET | `/hr/summary` | HR |
| GET / POST | `/hr/staff` (`?status=&staffType=&department=&contractType=&licenceState=`) | HR |
| GET / PATCH | `/hr/staff/{id}` | HR |
| POST | `/hr/staff/{id}/suspend` `{ reason }` · `/terminate` `{ reason, lastWorkingDay }` · `/reinstate` | HR |
| GET / POST / PATCH | `/hr/leave`, `/hr/leave/{id}` | HR |
| POST | `/hr/leave/{id}/approve` · `/reject` `{ reason }` · `/cancel` | HR |
| GET / POST / PATCH / DELETE | `/hr/shifts`, `/hr/shifts/{id}` | read: HR, Doctors, Nurses · write: HR |
| GET / POST / PATCH | `/hr/training`, `/hr/training/{id}` | HR |

Details in AKW-FS-03 §15a.

### 3.29 Reports (→ `akwadona-reports`)
One route, `/reports/{proxy+}`; all `GET`, query `?from=YYYY-MM-DD&to=YYYY-MM-DD`.

| Path | Role |
|---|---|
| `/reports/activity` | Doctors, Nurses |
| `/reports/occupancy` | Doctors, Nurses |
| `/reports/financial` | Billing |
| `/reports/workforce` | HR |

Answers contain counts and sums only. Details in AKW-FS-03 §14b.

### 3.30 Patient portal (→ `akwadona-portal`)
Two routes on the same API, with **different authorizers** (ADR-019).

| Method | Path | Authorizer | Role |
|---|---|---|---|
| GET / POST | `/portal-admin/accounts` `{ patientId }` | staff pool | Reception, admin, developer |
| GET | `/portal-admin/accounts/{patientId}` | staff pool | same |
| POST | `/portal-admin/accounts/{patientId}/disable` `{ reason? }` · `/enable` · `/resend` | staff pool | same |
| GET | `/portal/me` · `/portal/appointments` · `/portal/appointment-requests` · `/portal/lab-results` · `/portal/imaging-reports` · `/portal/invoices` · `/portal/forms` | **patient pool** (ID token) | the patient |
| POST | `/portal/appointment-requests` `{ department, reason, preferredFrom?, preferredTo? }` | patient pool | the patient |
| POST | `/portal/forms/{formId}/sign` `{ readConfirmed: true, signerName, signatureData? }` | patient pool | the patient |

A staff token on `/portal/*` and a patient token on any other route are refused by API Gateway (401). Details in AKW-FS-03 §16a.

### 3.31 Clinical terminology (→ `akwadona-terminology`, Modules stack) — 2026-12-07

Read-only code search for the diagnosis and lab-test pickers. Staff JWT (any hospital role or the operator). No patient data.

| Method | Path | Answer |
|---|---|---|
| GET | `/terminology/icd10?q=fever&limit=20` | `{ catalog: { catalog, name, version, demo, count, notice }, items: [{ code, display, synonyms?, rank? }] }` |
| GET | `/terminology/loinc?q=cbc&limit=20` | same; LOINC items may carry `unit`; `catalog.notice` = the LOINC licence notice (must be shown) |
| GET | `/terminology/{icd10\|loinc}/{code}` | `{ catalog, item }` or 404 |

Rules: `q` ≤ 100 characters (400 if longer); `limit` 1–50 (default 20); unknown catalogue → 404; token without a hospital → 403; only GET (405). Answers carry `Cache-Control: private, max-age=3600`. Search rules: FS-03 §17.9.

### 3.32 Operator — add a hospital user (changed 2026-11-30)

`POST /operator/tenants/{slug}/users` `{ username, email, name, group, gender?, tempPassword?, permanent? }`

- `group`: one of the 11 hospital roles (FS-03 OPS-20); `Operator` is refused (400).
- `tempPassword` optional. If given it must meet the pool policy (12+, upper, lower, digit, symbol) → else 400 "Password needs …". If omitted the server generates one.
- `permanent: false` = the user must set a new password at first sign-in.
- Answer 201 `{ username, email, name, tenantId, group, permanent, passwordSource: 'typed'|'generated', tempPassword? }` — `tempPassword` **only** when generated.
- 409 when the username or e-mail is already in the pool (checked before creating anything).

`POST /operator/tenants` (onboarding wizard) also answers 409 — not 500 — for a taken admin e-mail or username, before any key or row is created.

## 4. Payload shapes (representative)

### 4.1 Create patient
```http
POST /patients
Authorization: Bearer <jwt>
Content-Type: application/json

{
  "name":       "Khalid Ibrahim",
  "dob":        "1990-01-01",
  "gender":     "male",
  "phone":      "+97455123456",
  "qid":        "12345678901",
  "insurance":  "Daman",
  "bloodGroup": "O+"
}
```
Response: `201 Created` with the created item (with PK = `PATIENT#<uuid>`), decrypted for the caller.

### 4.2 Create appointment
```http
POST /appointments

{
  "patientId":   "PATIENT#<uuid>",
  "patientName": "khalid ibrahim",
  "doctorId":    "DOCTOR#<uuid>",
  "doctorName":  "dr. omar rashidi",
  "doctorEmail": "doctor1@tiryaq.com",
  "department":  "general medicine",
  "date":        "2026-10-02",
  "startTime":   "10:00",
  "endTime":     "10:30",
  "visitType":   "scheduled",
  "priority":    "routine",
  "status":      "scheduled"
}
```

### 4.3 ScribeFirst approve
```http
POST /scribe/sessions/{id}/approve

{
  "soap": {
    "subjective": "...",
    "objective":  "...",
    "assessment": "...",
    "plan":       "..."
  }
}
```

### 4.4 Pharmacy dispense (with allergy override)
```http
POST /pharmacy/dispense

{
  "examId":                   "EXAM#<uuid>",
  "prescriptionId":           "RX#<uuid>",
  "medId":                    "MED#<uuid>",
  "quantityDispensed":        30,
  "allergyOverrideConfirmed": true,
  "notes":                    "Patient counselled on side effects"
}
```

### 4.x Module-kit conventions (outpatient, notifications, and every later module)

- **List** returns a bare JSON array (no `data` wrapper), newest or oldest first as the module defines. **Create** returns 201 and the new row; **update / action** return 200 and the row; **delete** returns 200.
- Rows never contain `PK`, `SK`, `tenantId`, `dataClass`, `expiresAt` or any `_kms_*` attribute.
- Errors are `{ "message": "…" }`: 400 validation (all problems joined with ` | `), 403 role, 404 unknown or another hospital's id, 405 write on a read-only entity, 409 workflow step not allowed or row closed, 429 rate limit.
- `X-Client-Request-Id` on POST create makes it idempotent for 24 h.
- Patient and doctor ids are accepted with or without the `PATIENT#` / `DOCTOR#` prefix.
- **409 "changed by someone else"**: every update and workflow button is checked against the revision of the row that was read. A client that gets this answer re-reads the row and lets the user decide again; it must not retry blindly.
- `X-Client-Request-Id` is honoured on workflow buttons too (`POST …/{id}/<action>`): the same id within 24 h returns the first answer and acts once.
- A workflow button whose handler makes its own atomic change (inventory `issue`, `receive`, `write-off`, `adjust`) answers 200 with the row as it is after the change.

```jsonc
// POST /billing/invoices
{ "patientId": "PATIENT#6f1c…", "patientName": "Sara Ali",
  "lines": [ { "priceItemId": "9a2e…", "quantity": 1 }, { "description": "Dressing", "unitPrice": 25, "quantity": 2 } ],
  "discountAmount": 10, "discountReason": "Staff family" }
// 201 (shortened)
{ "invoiceId": "c41d…", "status": "draft", "currency": "QAR", "subtotal": 250, "discountAmount": 10, "taxAmount": 0, "total": 240,
  "paidAmount": 0, "refundedAmount": 0, "balance": 240, "payments": [], "refunds": [],
  "lines": [ { "priceItemId": "9a2e…", "code": "CONS", "description": "Consultation", "unitPrice": 200, "quantity": 1, "lineTotal": 200, "taxPercent": 0 }, … ] }

// POST /billing/invoices/c41d…/pay      (header X-Client-Request-Id: 7f3a…)
{ "amount": 100, "method": "card", "reference": "AUTH-778899" }
```

```jsonc
// POST /outpatient/referrals
{ "patientId": "PATIENT#6f1c…", "patientName": "Sara Ali", "toDoctorId": "DOCTOR#a31b…", "toDoctorName": "Dr Omar",
  "urgency": "urgent", "reason": "Dermatology opinion", "clinicalSummary": "…" }
// 201
{ "referralId": "0b7e…", "status": "draft", "referralType": "internal", "urgency": "urgent", "fromDoctorId": "d-111",
  "patientId": "PATIENT#6f1c…", "patientName": "Sara Ali", "reason": "Dermatology opinion", "createdAt": "2026-11-20T08:00:00.000Z", "updatedAt": "…" }

// POST /outpatient/referrals/0b7e…/decline
{ "responseNotes": "Please send to plastic surgery instead" }

// POST /notifications/send
{ "audience": "role", "roleGroup": "Nurses", "severity": "warn", "title": "Fire drill", "message": "Tuesday 10:00, ward B" }

// PATCH /notifications/settings
{ "remindersEnabled": true, "hoursBefore": 48, "emailEnabled": true, "smsEnabled": false }
```

## 5. Frontend → backend route mapping

Mapping from Angular route to the backend endpoints the component fetches:

| Angular route | Fetches |
|---|---|
| `/` (Dashboard) | `/appointments?date=today`, `/invoices?status=pending`, `/patients?pageSize=200` |
| `/patients-management` | `/patients`, `/departments`, `/specializations` |
| `/patient-profile/:id` | `/patients/{id}`, `/patients/{id}/payments`, `/patients/{id}/surgeries`, `/examinations?patientId={id}` |
| `/consultation/:consultationId` | GET/PATCH `/examinations/{examId}`, POST `/examinations/{examId}/signoff` |
| `/pharmacy` | `/pharmacy/medications`, `/pharmacy/inventory`, `/pharmacy/prescriptions`, `/pharmacy/dispense`, `/pharmacy/alerts`, `/pharmacy/purchase-orders` |
| `/blood-bank` | `/bloodbank/*` |
| `/voice-scribe` | `/scribe/sessions*` |
| `/documents` | `/documents/folders`, `/documents/list`, `/documents/upload-url`, `/documents/download-url` |
| `/calendar` | `/calendars*` |
| `/appointments` | `/appointments` |
| `/invoices` | `/invoices` |
| `/notifications` | aggregates: `/appointments`, `/patients?status=critical`, `/pharmacy/alerts`, `/pharmacy/prescriptions?status=ordered` |
| `/admin-panel` | `/admin/*` |
| `/operator` | `/operator/*` |

## 6. Common pitfalls

- **401 unexpectedly** — JWT expired (default 1 h). The frontend `authInterceptor` auto-redirects to sign-in; if testing with curl, refresh the token.
- **404 on a resource the user "knows exists"** — likely cross-tenant; the user is signed into tenant A but requesting B's resource. Confirm `tenantId` claim.
- **500 on CREATE** — most common cause historically is `updatedAt: null` on new items. See `../skills/akwadona-security-review/SKILL.md` §8.
- **429** — per-tenant throttle hit. See [`AKW-SAD-02-Solution-Architecture-Document.md`](AKW-SAD-02-Solution-Architecture-Document.md).
- **CORS error** — new subdomain not in `tenantSlugs[]`. Add to CDK + `tenant.service.ts`.

## 7. Compliance surface
- HIPAA §164.312(a)(1): JWT authorizer enforces access control on every route.
- HIPAA §164.312(b): every mutation writes an audit row.
- PDPPL Art. 9: TLS 1.2+ enforced, encryption at rest, access controls, audit trail.
- GDPR Art. 32: see audit log retention + security of processing.

## 8. Open questions / future work
- API versioning (currently unversioned). Add `/v1/*` prefix before the first breaking change.
- OpenAPI / Swagger generation. The HTTP API has structured routes; CDK can emit OpenAPI via `addRoutes` metadata.
- GraphQL layer for the frontend dashboard aggregation calls (currently 4 fetches on load).
- Rate limiting beyond the per-tenant throttle — IP-level + user-level.

## 9. References
- `lib/akwadona-api-stack.ts` — route table source
- `lib/akwadona-api-stack.ts` — admin + operator catch-alls
- [`AKW-SAD-02-Solution-Architecture-Document.md`](AKW-SAD-02-Solution-Architecture-Document.md)
- [`AKW-SAD-02-Solution-Architecture-Document.md`](AKW-SAD-02-Solution-Architecture-Document.md)
- `../skills/akwadona-code-standards/SKILL.md`
