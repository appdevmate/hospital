import * as cdk from 'aws-cdk-lib';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as cognito from 'aws-cdk-lib/aws-cognito';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as apigwv2 from 'aws-cdk-lib/aws-apigatewayv2';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as kms from 'aws-cdk-lib/aws-kms';
import { HttpLambdaIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import { HttpJwtAuthorizer } from 'aws-cdk-lib/aws-apigatewayv2-authorizers';
import { Construct } from 'constructs';

// ─────────────────────────────────────────────────────────────────────
// AkwadonaApiStack — the STATELESS half (ADR-013, 2026-11-09).
//
// 39 Lambda functions, their IAM roles, the HTTP API, the JWT authorizer,
// every route, and the per-tenant throttle policy. Redeploy this stack as
// often as you like; it never touches the table, the keys, or Cognito —
// it only receives references to them from AkwadonaCoreStack.
//
// IAM role names now start with `AkwadonaApiStack-…`. The operator wizard's
// per-tenant KMS key-policy template must whitelist that prefix (it does —
// see akwadona-operator-console/index.js, search ROLE_PREFIX).
// ─────────────────────────────────────────────────────────────────────

export interface AkwadonaApiStackProps extends cdk.StackProps {
    table: dynamodb.Table;
    dataKey: kms.Key;
    userPool: cognito.UserPool;
    appClient: cognito.UserPoolClient;
    documentsBucket: s3.Bucket;
    distribution: cloudfront.Distribution;
    allowedOrigins: string[];
}

export class AkwadonaApiStack extends cdk.Stack {
    public readonly api: apigwv2.HttpApi;
    /** Shared with AkwadonaModulesStack so its routes use the same JWT check. */
    public readonly authorizer: HttpJwtAuthorizer;

    constructor(scope: Construct, id: string, props: AkwadonaApiStackProps) {
        super(scope, id, props);

        const accountId = cdk.Stack.of(this).account;
        const region = cdk.Stack.of(this).region;
        const { table, userPool, appClient, documentsBucket, distribution, allowedOrigins } = props;
        const akwadonaDataKey = props.dataKey;
        // ─────────────────────────────────────────────────────────────────────
        // Step 3 — Per-tenant KMS keys for PHI envelope encryption.
        //
        // Keys are created OUTSIDE CDK (via AWS Console / CLI) so they survive
        // stack rebuilds and don't count against the 500-resource ceiling.
        // The key policies whitelist any role matching
        // `AkwadonaApiStack-*ServiceRole*` (+ `AkwadonaCoreStack-*` for pre-token) — every Lambda execution role
        // in this stack, automatically. No IAM grant from CDK is needed.
        //
        // To onboard a new tenant: create a CMK in us-east-1 with alias
        // `akwadona-tenant-<slug>`, apply the standard key policy template,
        // then add its tenantId → ARN entry below and redeploy.
        // ─────────────────────────────────────────────────────────────────────
        // Empty — every tenant is now onboarded via the operator wizard, which
        // writes its data + HMAC key ARNs into the TENANT#<slug>/PROFILE row.
        // The crypto helper reads those from DDB at runtime.
        const tenantKeys: Record<string, string> = {};

        // ─────────────────────────────────────────────────────────────────────
        // Step 4 — Per-tenant KMS HMAC keys for searchable hashed fields.
        //
        // PHI fields like `qid`, `email`, `phone` are now encrypted (Step 3),
        // so equality lookups (find patient by QID) no longer work — every
        // encryption uses a fresh IV, so the same plaintext produces different
        // ciphertext each time. To restore search we store an HMAC-SHA256
        // hash alongside the ciphertext: deterministic per (tenant, plaintext),
        // one-way (can't reverse), tenant-scoped (different tenants produce
        // different hashes for the same input).
        //
        // KMS HMAC keys keep the secret inside the FIPS 140-2 HSM — the
        // hashing call goes to KMS, the Lambda never sees the secret.
        // ─────────────────────────────────────────────────────────────────────
        // Empty for the same reason as tenantKeys — wizard writes HMAC ARN
        // to the TENANT row; crypto helper resolves it at runtime.
        const tenantHmacKeys: Record<string, string> = {};

        // ─────────────────────────────────────────────────────────────────────
        // Shared Lambda environment + helper
        // ─────────────────────────────────────────────────────────────────────
        const sharedEnv = {
            TABLE_NAME: 'Hospital',
            USER_POOL_ID: userPool.userPoolId,
            // JSON map: tenantId → KMS key ARN. The crypto helper in each
            // Lambda parses this once and uses it to encrypt/decrypt PHI.
            TENANT_KEYS: JSON.stringify(tenantKeys),
            // Step 4 — JSON map: tenantId → KMS HMAC key ARN. Used by the
            // crypto helper's computeHmac() to produce searchable hashes of
            // PHI fields. Never sees the key material — KMS runs the MAC.
            TENANT_HMAC_KEYS: JSON.stringify(tenantHmacKeys)
        };

        // Lambda factory.
        // Memory bumped to 512 MB by default — Node.js cold-start scales with
        // CPU which is allocated proportionally to memory; 512 MB roughly
        // halves cold-start time vs the default 128 MB and is still pennies/month.
        // Step 8 — Lambda factory now accepts an optional `functionName` override
        // so we can rename a deployed Lambda (akwadona-* → akwadona-*) while
        // keeping the source folder untouched. Folder structure changes are
        // cosmetic; the deployed name is what shows up in AWS Console,
        // CloudWatch logs, and customer-facing artifacts.
        // 2026-10-29 — default runtime raised from NODEJS_18_X (AWS stopped
        // security patches for Node 18 on Lambda in Sept 2025) to NODEJS_20_X.
        // 27 CRUD Lambdas pick this up; the handlers use plain CommonJS +
        // @aws-sdk v3 and have no Node-18-specific code. Runtime is an
        // in-place CFN update (no function replacement).
        const fn = (id: string, folder: string, handler: string, runtime: lambda.Runtime = lambda.Runtime.NODEJS_20_X, extraEnv: Record<string, string> = {}, opts: { memorySize?: number; functionName?: string; timeoutSeconds?: number } = {}) =>
            new lambda.Function(this, id, {
                functionName: opts.functionName ?? folder,
                runtime,
                handler,
                code: lambda.Code.fromAsset(`lambda/${folder}`),
                environment: { ...sharedEnv, ...extraEnv },
                timeout: cdk.Duration.seconds(opts.timeoutSeconds ?? 30),
                memorySize: opts.memorySize ?? 512
            });

        // ─────────────────────────────────────────────────────────────────────
        // Lambda functions
        // ─────────────────────────────────────────────────────────────────────
        const getAllPatientsFn = fn('GetAllPatients', 'getAllPatients', 'index.handler', undefined, {}, { functionName: 'akwadona-get-all-patients' });
        const getPatientByIDFn = fn('GetPatientByID', 'getPatientByID', 'index.handler', undefined, {}, { functionName: 'akwadona-get-patient-by-id' });
        const createPatientFn = fn('CreatePatient', 'createPatient', 'index.handler', undefined, {}, { functionName: 'akwadona-create-patient' });
        const updatePatientFn = fn('UpdatePatient', 'updatePatient', 'index.handler', undefined, {}, { functionName: 'akwadona-update-patient' });
        const deletePatientFn = fn('DeletePatient', 'deletePatient', 'index.handler', undefined, {}, { functionName: 'akwadona-delete-patient' });
        const getPatientsDataByFiltersFn = fn('GetPatientsDataByFilters', 'getPatientsDataByFilters', 'index.handler', undefined, {}, { functionName: 'akwadona-get-patients-by-filters' });
        const getAllDoctorsFn = fn('GetAllDoctors', 'getAllDoctors', 'index.handler', undefined, {}, { functionName: 'akwadona-get-all-doctors' });
        const getDoctorByIDFn = fn('GetDoctorByID', 'getDoctorByID', 'index.handler', undefined, {}, { functionName: 'akwadona-get-doctor-by-id' });
        const getDoctorByEmailFn = fn('GetDoctorByEmail', 'getDoctorByEmail', 'index.handler', lambda.Runtime.NODEJS_24_X, {}, { functionName: 'akwadona-get-doctor-by-email' });
        const createDoctorFn = fn('CreateDoctor', 'createDoctor', 'index.handler', undefined, {}, { functionName: 'akwadona-create-doctor' });
        const updateDoctorFn = fn('UpdateDoctor', 'updateDoctor', 'index.handler', undefined, {}, { functionName: 'akwadona-update-doctor' });
        const deleteDoctorFn = fn('DeleteDoctor', 'deleteDoctor', 'index.handler', undefined, {}, { functionName: 'akwadona-delete-doctor' });
        const createPatientPaymentFn = fn('CreatePatientPayment', 'createPatientPayment', 'index.handler', undefined, {}, { functionName: 'akwadona-create-payment' });
        const getAllPaymentsForPatientFn = fn('GetAllPaymentsForPatient', 'getAllPaymentsForPatient', 'index.handler', undefined, {}, { functionName: 'akwadona-get-payments-for-patient' });
        const listAllPaymentsForPatientByIDFn = fn('ListAllPaymentsForPatientByID', 'listAllPaymentsForPatientByID', 'index.handler', undefined, {}, { functionName: 'akwadona-list-payments-by-patient' });
        const updatePatientPaymentFn = fn('UpdatePatientPayment', 'updatePatientPayment', 'index.handler', undefined, {}, { functionName: 'akwadona-update-payment' });
        const getPaymentByIDFn = fn('GetPaymentByID', 'getPaymentByID', 'index.handler', undefined, {}, { functionName: 'akwadona-get-payment-by-id' });
        const deletePaymentFn = fn('DeletePayment', 'deletePayment', 'index.handler', undefined, {}, { functionName: 'akwadona-delete-payment' });
        const getAllInvoicesFn = fn('GetAllInvoices', 'getAllInvoices', 'index.handler', lambda.Runtime.NODEJS_24_X, {}, { functionName: 'akwadona-get-all-invoices' });
        // createPatientSurgeryFn removed (was an unimplemented stub) to free
        // CFN resources for the operator console. Re-add when the surgery
        // module is built out.
        const listAllSurgeriesForPatientByIDFn = fn('ListAllSurgeriesForPatientByID', 'listAllSurgeriesForPatientByID', 'index.handler', undefined, {}, { functionName: 'akwadona-list-surgeries-by-patient' });
        const getSurgeryByIDFn = fn('GetSurgeryByID', 'getSurgeryByID', 'index.handler', undefined, {}, { functionName: 'akwadona-get-surgery-by-id' });
        const getAllDepartmentsFn = fn('GetAllDepartments', 'getAllDepartments', 'index.handler', undefined, {}, { functionName: 'akwadona-get-all-departments' });
        const createNewDepartmentFn = fn('CreateNewDepartment', 'createNewDepartment', 'index.handler', undefined, {}, { functionName: 'akwadona-create-department' });
        const bulkCreateDepartmentsFn = fn('BulkCreateDepartments', 'bulkCreateDepartments', 'index.handler', undefined, {}, { functionName: 'akwadona-bulk-create-departments' });
        const deleteAllDepartmentsFn = fn('DeleteAllDepartments', 'deleteAllDepartments', 'index.handler', undefined, {}, { functionName: 'akwadona-delete-all-departments' });
        const getAllSpecializationsFn = fn('GetAllSpecializations', 'getAllSpecializations', 'index.handler', undefined, {}, { functionName: 'akwadona-get-all-specializations' });
        const createNewSpecializationFn = fn('CreateNewSpecialization', 'createNewSpecialization', 'index.handler', undefined, {}, { functionName: 'akwadona-create-specialization' });
        const bulkCreateSpecializationsFn = fn('BulkCreateSpecializations', 'bulkCreateSpecializations', 'index.handler', undefined, {}, { functionName: 'akwadona-bulk-create-specializations' });
        const deleteAllSpecializationsFn = fn('DeleteAllSpecializations', 'deleteAllSpecializations', 'index.handler', undefined, {}, { functionName: 'akwadona-delete-all-specializations' });
        // Step 8 — deployed as `akwadona-admin-panel`.
        const adminPanelFn = fn('AkwadonaAdminPanel', 'akwadona-admin-panel', 'index.handler', lambda.Runtime.NODEJS_20_X, {}, { functionName: 'akwadona-admin-panel' });
        // Step 7 — Operator console backend.
        // Read-mostly Lambda that surfaces tenant metadata, counts, and
        // audit metadata to the operator UI at www.akwadona.com. By
        // convention it never calls KMS Decrypt on tenant data — see the
        // top-of-file comment in akwadona-operator-console/index.js.
        // Step 8 — deployed as `akwadona-operator-console`.
        // API_ID + CLOUDFRONT_DISTRIBUTION_ID are wired via addEnvironment
        // further down (once `api` and `distribution` are constructed).
        const operatorConsoleFn = fn('AkwadonaOperatorConsole', 'akwadona-operator-console', 'index.handler', lambda.Runtime.NODEJS_20_X, {
            USER_POOL_ID: userPool.userPoolId
        }, { functionName: 'akwadona-operator-console' });
        // Step 7g — platform-admin metrics need CloudWatch + Cognito list access.
        // Read-only — no business data.
        operatorConsoleFn.addToRolePolicy(new iam.PolicyStatement({
            actions: ['cloudwatch:GetMetricData', 'cloudwatch:GetMetricStatistics'],
            resources: ['*']
        }));
        operatorConsoleFn.addToRolePolicy(new iam.PolicyStatement({
            actions: ['cognito-idp:ListUsersInGroup'],
            resources: [userPool.userPoolArn]
        }));
        // ─────────────────────────────────────────────────────────────────────
        // Step 9 — Hardened operator IAM (zero-knowledge defense-in-depth).
        //
        // An explicit DENY on every tenant CMK guarantees the operator
        // Lambda can NEVER decrypt, encrypt, derive a data key, or compute
        // HMACs against patient data — even if a future code change
        // accidentally grants kms:* on '*', or a key-policy update opens
        // the door. In IAM evaluation, an explicit DENY always overrides
        // any ALLOW (whether identity-based, resource-based, or session-
        // policy-based). This is the technical proof of our public claim:
        //   "Akwadona platform staff cannot read patient data."
        //
        // Onboarding: each new tenant entry in `tenantKeys` / `tenantHmacKeys`
        // is automatically picked up by Object.values() below — no manual
        // sync required.
        // ─────────────────────────────────────────────────────────────────────
        const allTenantCmkArns = [
            ...Object.values(tenantKeys),
            ...Object.values(tenantHmacKeys)
        ];
        // Only add the DENY when there are hardcoded tenant CMKs. Wizard-
        // onboarded tenants get their DENY the same way — via a wildcard on
        // `alias/akwadona-tenant-*` in a second statement below.
        if (allTenantCmkArns.length > 0) {
            operatorConsoleFn.addToRolePolicy(new iam.PolicyStatement({
                effect: iam.Effect.DENY,
                actions: [
                    'kms:Decrypt',
                    'kms:Encrypt',
                    'kms:GenerateDataKey',
                    'kms:GenerateDataKey*',
                    'kms:GenerateDataKeyWithoutPlaintext',
                    'kms:GenerateMac',
                    'kms:VerifyMac',
                    'kms:ReEncrypt*'
                ],
                resources: allTenantCmkArns
            }));
        }
        // Wildcard DENY for any current + future wizard-created tenant CMKs.
        // The resource-based key policy on each CMK already excludes the operator
        // role via StringNotLike; this identity-side DENY is defense in depth.
        operatorConsoleFn.addToRolePolicy(new iam.PolicyStatement({
            effect: iam.Effect.DENY,
            actions: [
                'kms:Decrypt',
                'kms:Encrypt',
                'kms:GenerateDataKey',
                'kms:GenerateDataKey*',
                'kms:GenerateDataKeyWithoutPlaintext',
                'kms:GenerateMac',
                'kms:VerifyMac',
                'kms:ReEncrypt*'
            ],
            resources: [`arn:aws:kms:${region}:${accountId}:key/*`],
            conditions: {
                'ForAnyValue:StringLike': {
                    'kms:ResourceAliases': 'alias/akwadona-tenant-*'
                }
            }
        }));
        // ─────────────────────────────────────────────────────────────────────
        // Step 96 — Tenant onboarding wizard IAM grants.
        //
        // Operator can:
        //   - Create new KMS CMKs and aliases for new tenants. Cannot scope
        //     CreateKey/CreateAlias to specific resources because at creation
        //     time the resource doesn't exist yet — restrictions go on tags
        //     and aliases below.
        //   - Schedule deletion ONLY for keys that carry the akwadona:tenantId
        //     tag (the wizard tags every key it creates). Protects pre-existing
        //     Akwadona / Alshifaa CMKs from accidental deletion.
        //   - Tag resources whose alias matches alias/akwadona-tenant-*.
        //   - Create / set-password / group-add / delete Cognito users in this
        //     pool. AdminDeleteUser is needed for rollback when onboarding
        //     fails mid-flight.
        //
        // The new tenant CMK key-policy template (built inline in the wizard
        // Lambda) excludes operator-* roles, so the operator still cannot
        // decrypt the new tenant's data once provisioned — same zero-knowledge
        // guarantee as Akwadona and Alshifaa.
        // ─────────────────────────────────────────────────────────────────────
        operatorConsoleFn.addToRolePolicy(new iam.PolicyStatement({
            actions: [
                'kms:CreateKey',
                'kms:CreateAlias'
            ],
            resources: ['*']
        }));
        // DescribeKey + TagResource stay broad: the wizard needs them on keys
        // whose ARN it only learns after CreateKey returns.
        operatorConsoleFn.addToRolePolicy(new iam.PolicyStatement({
            actions: ['kms:TagResource', 'kms:DescribeKey'],
            resources: ['*']
        }));
        // ── 2026-10-29 security fix ─────────────────────────────────────────
        // ScheduleKeyDeletion was previously allowed on '*' with NO condition,
        // and the protective DENY below was gated on `allTenantCmkArns.length
        // > 0` — which is always 0 now that the wizard onboards tenants. Net
        // effect: the operator role could schedule deletion of ANY key in the
        // account, including alias/akwadona/data (the table key) and every
        // live tenant CMK. Two layers now:
        //   1. ALLOW only on keys that carry the `akwadona:tenantId` tag the
        //      wizard stamps at CreateKey time. Platform keys and anything
        //      not created by the wizard are structurally out of reach.
        //   2. Explicit DENY on the live tenants by tag value. Add a new
        //      tenantId here once its onboarding is confirmed healthy; until
        //      then the wizard's rollback path can still clean up a failed
        //      onboarding for that tenant.
        // ───────────────────────────────────────────────────────────────────
        operatorConsoleFn.addToRolePolicy(new iam.PolicyStatement({
            actions: ['kms:ScheduleKeyDeletion'],
            resources: ['*'],
            conditions: {
                Null: { 'aws:ResourceTag/akwadona:tenantId': 'false' }
            }
        }));
        const PROTECTED_TENANT_IDS = [
            'T_2572fc71', // tiryaq
            'T_a4b8aef9'  // alshifaa
        ];
        operatorConsoleFn.addToRolePolicy(new iam.PolicyStatement({
            effect: iam.Effect.DENY,
            actions: ['kms:ScheduleKeyDeletion', 'kms:DeleteAlias', 'kms:DisableKey'],
            resources: ['*'],
            conditions: {
                StringEquals: { 'aws:ResourceTag/akwadona:tenantId': PROTECTED_TENANT_IDS }
            }
        }));
        // Legacy path — kept for any future hard-coded entries.
        if (allTenantCmkArns.length > 0) {
            operatorConsoleFn.addToRolePolicy(new iam.PolicyStatement({
                effect: iam.Effect.DENY,
                actions: ['kms:ScheduleKeyDeletion', 'kms:DeleteAlias'],
                resources: allTenantCmkArns
            }));
        }
        operatorConsoleFn.addToRolePolicy(new iam.PolicyStatement({
            actions: [
                'cognito-idp:AdminCreateUser',
                'cognito-idp:AdminSetUserPassword',
                'cognito-idp:AdminAddUserToGroup',
                'cognito-idp:AdminRemoveUserFromGroup',
                'cognito-idp:AdminDeleteUser',
                // Step 106 - user management UI.
                'cognito-idp:ListUsers',
                'cognito-idp:AdminUpdateUserAttributes',
                'cognito-idp:AdminDisableUser',
                'cognito-idp:AdminEnableUser',
                'cognito-idp:AdminListGroupsForUser'
            ],
            resources: [userPool.userPoolArn]
        }));
        // Step 8 — deployed as `akwadona-examinations`.
        const examinationsFn = fn('AkwadonaExaminations', 'akwadona-examinations', 'index.handler', lambda.Runtime.NODEJS_24_X, {}, { functionName: 'akwadona-examinations' });
        // Step 8 — deployed as `akwadona-pharmacy`; source folder kept for diff minimality.
        const pharmacyFn = fn('AkwadonaPharmacy', 'akwadona-pharmacy', 'index.handler', lambda.Runtime.NODEJS_24_X, {}, { functionName: 'akwadona-pharmacy' });
        // Step 8 — deployed as `akwadona-document-manager`.
        const documentManagerFn = fn('AkwadonaDocumentManager', 'akwadona-document-manager', 'index.handler', lambda.Runtime.NODEJS_24_X, {}, { functionName: 'akwadona-document-manager' });
        // Step 8 — deployed as `akwadona-audit`.
        const auditFn = fn('AkwadonaAudit', 'akwadona-audit', 'index.handler', lambda.Runtime.NODEJS_24_X, {}, { functionName: 'akwadona-audit' });
        // Step 8 — deployed as `akwadona-appointments`.
        const appointmentsFn = fn('AkwadonaAppointments', 'akwadona-appointments', 'index.handler', lambda.Runtime.NODEJS_24_X, {}, { functionName: 'akwadona-appointments' });
        // Hospital calendar — replaces the previous external CalendarPlatform SaaS.
        // All calendar data now persists in the Hospital DynamoDB table for
        // PDPPL data-residency + clinical-privacy compliance.
        // Step 8 — deployed as `akwadona-calendar`.
        const calendarFn = fn('AkwadonaCalendar', 'akwadona-calendar', 'index.handler', lambda.Runtime.NODEJS_20_X, {}, { functionName: 'akwadona-calendar' });
        // Blood Bank module — donors / donations / inventory / requests / crossmatch / issue.
        // Step 8 — deployed as `akwadona-bloodbank`.
        const bloodbankFn = fn('AkwadonaBloodbank', 'akwadona-bloodbank', 'index.handler', lambda.Runtime.NODEJS_20_X, {}, { functionName: 'akwadona-bloodbank' });

        // Module-kit Lambdas (outpatient, notifications, …) live in
        // AkwadonaModulesStack — see lib/akwadona-modules-stack.ts (ADR-017).

        // ─────────────────────────────────────────────────────────────────────
        // ScribeFirst Phase 1 — SOAP generation Lambda.
        // Calls Bedrock for transcript → SOAP split; writes session + audit
        // rows to the existing single-table.
        // BEDROCK_REGION can differ from AWS_REGION when Bedrock isn't yet
        // available in the data-plane region (e.g. me-south-1 production).
        // ─────────────────────────────────────────────────────────────────────
        // Step 8 — deployed as `akwadona-scribe`.
        const scribeFn = fn(
            'AkwadonaScribe',
            'akwadona-scribe',
            'index.handler',
            lambda.Runtime.NODEJS_20_X,
            {
                BEDROCK_REGION: 'us-east-1',
                // Claude Haiku 4.5 via the US cross-region inference profile.
                // The original claude-3-haiku-20240307 model was retired/marked
                // legacy by the provider, which caused InvokeModel AccessDenied.
                // Newer Anthropic models on Bedrock are only invokable through an
                // inference profile (the "us." prefix), not the bare model ID.
                BEDROCK_MODEL_ID: 'us.anthropic.claude-haiku-4-5-20251001-v1:0'
            },
            { functionName: 'akwadona-scribe' }
        );
        // Allow Bedrock InvokeModel on the Claude Haiku 4.5 US inference profile.
        // A cross-region inference profile requires permission on BOTH the
        // profile ARN and the underlying foundation-model ARNs in every region
        // the profile can route to (us-east-1 / us-east-2 / us-west-2).
        scribeFn.addToRolePolicy(
            new iam.PolicyStatement({
                actions: ['bedrock:InvokeModel'],
                resources: [
                    `arn:aws:bedrock:us-east-1:${this.account}:inference-profile/us.anthropic.claude-haiku-4-5-20251001-v1:0`,
                    'arn:aws:bedrock:us-east-1::foundation-model/anthropic.claude-haiku-4-5-20251001-v1:0',
                    'arn:aws:bedrock:us-east-2::foundation-model/anthropic.claude-haiku-4-5-20251001-v1:0',
                    'arn:aws:bedrock:us-west-2::foundation-model/anthropic.claude-haiku-4-5-20251001-v1:0'
                ]
            })
        );

        // ─────────────────────────────────────────────────────────────────────
        // DynamoDB permissions — least privilege (2026-10-29 security fix).
        //
        // Previously every Lambda got grantReadWriteData on the whole table,
        // so a bug or injection in GET /patients could delete rows. Now:
        //   readOnlyFunctions  → GetItem/Query/Scan/BatchGet
        //                       + UpdateItem ONLY on THROTTLE#* rows (the
        //                         shared throttle.js counter increments)
        //   readWriteFunctions → full read/write (they genuinely mutate)
        // Same number of CFN resources as before (one inline policy per
        // role) so this does not touch the 500-resource budget.
        // ─────────────────────────────────────────────────────────────────────
        const readOnlyFunctions = [
            getAllPatientsFn,
            getPatientByIDFn,
            getPatientsDataByFiltersFn,
            getAllDoctorsFn,
            getDoctorByIDFn,
            getDoctorByEmailFn,
            getAllPaymentsForPatientFn,
            listAllPaymentsForPatientByIDFn,
            getPaymentByIDFn,
            getAllInvoicesFn,
            listAllSurgeriesForPatientByIDFn,
            getSurgeryByIDFn,
            getAllDepartmentsFn,
            getAllSpecializationsFn
        ];
        const readWriteFunctions = [
            createPatientFn,
            updatePatientFn,
            deletePatientFn,
            createDoctorFn,
            updateDoctorFn,
            deleteDoctorFn,
            createPatientPaymentFn,
            updatePatientPaymentFn,
            deletePaymentFn,
            createNewDepartmentFn,
            bulkCreateDepartmentsFn,
            deleteAllDepartmentsFn,
            createNewSpecializationFn,
            bulkCreateSpecializationsFn,
            deleteAllSpecializationsFn,
            adminPanelFn,
            operatorConsoleFn,
            examinationsFn,
            pharmacyFn,
            documentManagerFn,
            auditFn,
            appointmentsFn,
            calendarFn,
            bloodbankFn,
            scribeFn
        ];
        const allFunctions = [...readOnlyFunctions, ...readWriteFunctions];

        // Step 2g.5 — single managed policy shared across every tenant Lambda
        // for publishing the throttle 429 metric. Using a ManagedPolicy here
        // (1 CFN resource) instead of one inline statement per Lambda (would
        // be 40 resources) — keeps us under the 500-resource ceiling.
        const throttleMetricsPolicy = new iam.ManagedPolicy(this, 'AkwadonaThrottleMetricsPolicy', {
            managedPolicyName: 'akwadona-throttle-metrics',
            statements: [new iam.PolicyStatement({
                actions: ['cloudwatch:PutMetricData'],
                resources: ['*'],
                conditions: { StringEquals: { 'cloudwatch:namespace': 'Akwadona/Throttle' } }
            })]
        });

        readOnlyFunctions.forEach((f) => {
            table.grantReadData(f);
            // throttle.js (inlined in every Lambda) increments a per-tenant
            // counter row on every request. Scope that single write to the
            // THROTTLE# partition so a read Lambda can never touch PHI rows.
            f.addToRolePolicy(new iam.PolicyStatement({
                actions: ['dynamodb:UpdateItem'],
                resources: [table.tableArn],
                conditions: {
                    'ForAllValues:StringLike': { 'dynamodb:LeadingKeys': ['THROTTLE#*'] }
                }
            }));
        });
        readWriteFunctions.forEach((f) => {
            table.grantReadWriteData(f);
        });
        allFunctions.forEach((f) => {
            // Compliance: Lambda execution roles must be explicitly granted
            // KMS Encrypt/Decrypt on the data CMK because DynamoDB CUSTOMER_MANAGED
            // encryption requires the caller principal to have key access.
            akwadonaDataKey.grantEncryptDecrypt(f);
            // Step 2g.5 — attach the shared managed policy (no per-Lambda
            // policy resource gets created).
            f.role?.addManagedPolicy(throttleMetricsPolicy);
        });

        // Step 7 cleanup — EventBridge warmer removed to free CFN resources
        // for the operator console. At our traffic levels Lambda containers
        // stay warm naturally, and the warmer's 6 resources (1 rule + 5
        // Lambda permissions) were eating into our 500-resource budget.
        // The Lambdas still short-circuit on `_warmup` events so any future
        // re-introduction (or external pinger) works without code change.

        // Seed Lambda also writes to the encrypted table.
        // (granted further down where seedFn is defined.)

        adminPanelFn.addToRolePolicy(
            new iam.PolicyStatement({
                actions: [
                    'cognito-idp:ListUsers',
                    'cognito-idp:ListUsersInGroup',
                    'cognito-idp:AdminDisableUser',
                    'cognito-idp:AdminEnableUser',
                    'cognito-idp:AdminSetUserPassword',
                    // Step C.5 — admin can change a user's email attribute.
                    'cognito-idp:AdminUpdateUserAttributes'
                ],
                resources: [userPool.userPoolArn]
            })
        );
        // Step C.5 — admin-panel needs KMS:GenerateMac on every tenant's HMAC
        // key so it can refresh the emailHash search index after an email change.
        Object.values(tenantHmacKeys).forEach(arn => {
            adminPanelFn.addToRolePolicy(new iam.PolicyStatement({
                actions: ['kms:GenerateMac'],
                resources: [arn]
            }));
        });

        // Documents bucket access is granted on the bucket construct below
        // API Gateway + JWT Authorizer
        // ─────────────────────────────────────────────────────────────────────
        const authorizer = new HttpJwtAuthorizer('AkwadonaAuthorizer', `https://cognito-idp.${region}.amazonaws.com/${userPool.userPoolId}`, {
            jwtAudience: [appClient.userPoolClientId],
            identitySource: ['$request.header.Authorization']
        });

        // ─────────────────────────────────────────────────────────────────────
        // Compliance: PDPPL Art. 9 (integrity & confidentiality).
        // CORS is restricted to the production CloudFront domain plus localhost
        // for dev. Wildcard origins are forbidden — they enable cross-site data
        // exfiltration from the patient's browser.
        // ─────────────────────────────────────────────────────────────────────
        // Step 2 / Step 3 fix — every tenant subdomain must be on this list,
        // otherwise the browser rejects API calls from tiryaq.akwadona.com,
        // alshifaa.akwadona.com, etc. Add the new slug here whenever a
        const api = new apigwv2.HttpApi(this, 'AkwadonaHttpApi', {
            apiName: 'akwadona-api',
            corsPreflight: {
                allowOrigins: allowedOrigins,
                allowMethods: [
                    apigwv2.CorsHttpMethod.GET,
                    apigwv2.CorsHttpMethod.POST,
                    apigwv2.CorsHttpMethod.PATCH,
                    apigwv2.CorsHttpMethod.DELETE,
                    apigwv2.CorsHttpMethod.OPTIONS
                ],
                allowHeaders: ['Content-Type', 'Authorization', 'X-Client-Request-Id'],
                allowCredentials: false,
                maxAge: cdk.Duration.minutes(10)
            }
        });

        // ─────────────────────────────────────────────────────────────────────
        // 2026-10-29 security fix — stage-level throttling.
        // The per-tenant throttle in throttle.js runs INSIDE the Lambda, so a
        // flood still pays for every invocation and can exhaust the account's
        // Lambda concurrency before the app-level limiter says no. This
        // first-line limit is enforced by API Gateway before any Lambda runs.
        // Numbers: 2 tenants × Enterprise plan (500 r/s) would be 1,000 r/s;
        // 200 r/s sustained + 500 burst is >10× current peak and leaves room
        // to raise when a third tenant signs. Zero new CFN resources (it is
        // a property on the existing $default stage).
        // ─────────────────────────────────────────────────────────────────────
        const defaultStage = api.defaultStage?.node.defaultChild as apigwv2.CfnStage | undefined;
        if (defaultStage) {
            defaultStage.defaultRouteSettings = {
                throttlingBurstLimit: 500,
                throttlingRateLimit: 200
            };
        }

        const route = (path: string, methods: apigwv2.HttpMethod[], handler: lambda.Function) =>
            api.addRoutes({
                path,
                methods,
                integration: new HttpLambdaIntegration(path.replace(/[^a-zA-Z0-9]/g, '') + methods.join(''), handler),
                authorizer
            });

        route('/patients', [apigwv2.HttpMethod.GET], getAllPatientsFn);
        route('/patients', [apigwv2.HttpMethod.POST], createPatientFn);
        route('/patients/{patientID}', [apigwv2.HttpMethod.GET], getPatientByIDFn);
        route('/patients/{patientID}', [apigwv2.HttpMethod.PATCH], updatePatientFn);
        route('/patients/{patientID}', [apigwv2.HttpMethod.DELETE], deletePatientFn);
        route('/patients/{patientID}/restore', [apigwv2.HttpMethod.PATCH], updatePatientFn);
        route('/patients/search', [apigwv2.HttpMethod.GET], getPatientsDataByFiltersFn);
        route('/doctors', [apigwv2.HttpMethod.GET], getAllDoctorsFn);
        route('/doctors', [apigwv2.HttpMethod.POST], createDoctorFn);
        route('/doctors/{doctorID}', [apigwv2.HttpMethod.GET], getDoctorByIDFn);
        route('/doctors/{doctorID}', [apigwv2.HttpMethod.PATCH], updateDoctorFn);
        route('/doctors/{doctorID}', [apigwv2.HttpMethod.DELETE], deleteDoctorFn);
        route('/doctors/email/{email}', [apigwv2.HttpMethod.GET], getDoctorByEmailFn);
        route('/patients/{patientID}/payments', [apigwv2.HttpMethod.GET], getAllPaymentsForPatientFn);
        route('/patients/{patientID}/payments', [apigwv2.HttpMethod.POST], createPatientPaymentFn);
        route('/patients/{patientID}/payments/{paymentID}', [apigwv2.HttpMethod.GET], getPaymentByIDFn);
        route('/patients/{patientID}/payments/{paymentID}', [apigwv2.HttpMethod.PATCH], updatePatientPaymentFn);
        route('/patients/{patientID}/payments/{paymentID}', [apigwv2.HttpMethod.DELETE], deletePaymentFn);
        route('/payments', [apigwv2.HttpMethod.GET], listAllPaymentsForPatientByIDFn);
        route('/invoices', [apigwv2.HttpMethod.GET], getAllInvoicesFn);
        route('/patients/{patientID}/surgeries', [apigwv2.HttpMethod.GET], listAllSurgeriesForPatientByIDFn);
        // /patients/{patientID}/surgeries POST removed with createPatientSurgeryFn stub.
        route('/surgeries/{surgeryID}', [apigwv2.HttpMethod.GET], getSurgeryByIDFn);
        route('/departments', [apigwv2.HttpMethod.GET], getAllDepartmentsFn);
        route('/departments', [apigwv2.HttpMethod.POST], createNewDepartmentFn);
        route('/departments/bulk', [apigwv2.HttpMethod.POST], bulkCreateDepartmentsFn);
        route('/departments', [apigwv2.HttpMethod.DELETE], deleteAllDepartmentsFn);
        route('/specializations', [apigwv2.HttpMethod.GET], getAllSpecializationsFn);
        route('/specializations', [apigwv2.HttpMethod.POST], createNewSpecializationFn);
        route('/specializations/bulk', [apigwv2.HttpMethod.POST], bulkCreateSpecializationsFn);
        route('/specializations', [apigwv2.HttpMethod.DELETE], deleteAllSpecializationsFn);
        // Step 2g.5 cleanup — admin-panel routes consolidated into a single
        // catch-all proxy to free CFN resources (was 7 routes + 1 integration =
        // 8 resources, now 4 routes + 1 integration = 5 resources, freeing 3).
        // The Lambda already dispatches via path.includes() / regex tests so
        // no code change is needed.
        api.addRoutes({
            path: '/admin/{proxy+}',
            methods: [
                apigwv2.HttpMethod.GET,
                apigwv2.HttpMethod.POST,
                apigwv2.HttpMethod.PATCH,
                apigwv2.HttpMethod.DELETE
            ],
            integration: new HttpLambdaIntegration('AdminPanelProxy', adminPanelFn),
            authorizer
        });

        // Step 7 — Operator console: single catch-all route. We deliberately
        // use {proxy+} + ANY method to keep the resource count low (each
        // path × method = a CFN route resource; we were near the 500
        // ceiling). The Lambda parses the path itself. All requests still
        // pass through the JWT authorizer; the Lambda then checks
        // claims.role === 'operator'.
        api.addRoutes({
            path: '/operator/{proxy+}',
            // NOT ANY — including OPTIONS routes preflight through the JWT
            // authorizer, which 401s (browsers don't send Authorization on
            // preflight). With explicit methods, API Gateway HTTP API handles
            // OPTIONS itself using the corsPreflight config.
            methods: [
                apigwv2.HttpMethod.GET,
                apigwv2.HttpMethod.POST,
                apigwv2.HttpMethod.PATCH,
                apigwv2.HttpMethod.DELETE
            ],
            integration: new HttpLambdaIntegration('OperatorConsoleProxy', operatorConsoleFn),
            authorizer
        });
        route('/examinations', [apigwv2.HttpMethod.GET, apigwv2.HttpMethod.POST], examinationsFn);
        route('/examinations/{examId}', [apigwv2.HttpMethod.GET, apigwv2.HttpMethod.PATCH, apigwv2.HttpMethod.DELETE], examinationsFn);
        route('/examinations/{examId}/signoff', [apigwv2.HttpMethod.POST], examinationsFn);
        // Pharmacy routes — paths match the akwadona-pharmacy Lambda's internal router.
        // (Lambda dispatches on event.rawPath; CDK must register identical paths.)
        route('/pharmacy/medications', [apigwv2.HttpMethod.GET, apigwv2.HttpMethod.POST], pharmacyFn);
        route('/pharmacy/medications/{medId}', [apigwv2.HttpMethod.PATCH, apigwv2.HttpMethod.DELETE], pharmacyFn);
        route('/pharmacy/inventory', [apigwv2.HttpMethod.GET, apigwv2.HttpMethod.POST], pharmacyFn);
        route('/pharmacy/inventory/{medId}', [apigwv2.HttpMethod.PATCH], pharmacyFn);
        route('/pharmacy/prescriptions', [apigwv2.HttpMethod.GET, apigwv2.HttpMethod.POST], pharmacyFn);
        route('/pharmacy/prescriptions/{rxId}', [apigwv2.HttpMethod.GET, apigwv2.HttpMethod.PATCH], pharmacyFn);
        route('/pharmacy/dispense', [apigwv2.HttpMethod.GET, apigwv2.HttpMethod.POST], pharmacyFn);
        route('/pharmacy/purchase-orders', [apigwv2.HttpMethod.GET, apigwv2.HttpMethod.POST], pharmacyFn);
        route('/pharmacy/purchase-orders/{poId}', [apigwv2.HttpMethod.GET, apigwv2.HttpMethod.PATCH], pharmacyFn);
        route('/pharmacy/alerts', [apigwv2.HttpMethod.GET], pharmacyFn);
        // Document manager — paths match the akwadona-document-manager Lambda's
        // internal router and the Angular DocumentService calls.
        route('/documents/upload-url', [apigwv2.HttpMethod.POST], documentManagerFn);
        route('/documents/download-url', [apigwv2.HttpMethod.POST], documentManagerFn);
        route('/documents/list', [apigwv2.HttpMethod.GET], documentManagerFn);
        route('/documents/folders', [apigwv2.HttpMethod.GET], documentManagerFn);
        route('/documents/delete', [apigwv2.HttpMethod.DELETE], documentManagerFn);
        route('/audit', [apigwv2.HttpMethod.GET, apigwv2.HttpMethod.POST], auditFn);
        route('/appointments', [apigwv2.HttpMethod.GET, apigwv2.HttpMethod.POST], appointmentsFn);
        route('/appointments/{apptId}', [apigwv2.HttpMethod.GET, apigwv2.HttpMethod.PATCH, apigwv2.HttpMethod.DELETE], appointmentsFn);

        // Hospital calendar routes — Akwadona-local, JWT-authenticated.
        route('/calendars', [apigwv2.HttpMethod.GET, apigwv2.HttpMethod.POST], calendarFn);
        route('/calendars/{calendarId}', [apigwv2.HttpMethod.DELETE], calendarFn);
        route('/calendars/{calendarId}/events', [apigwv2.HttpMethod.GET, apigwv2.HttpMethod.POST], calendarFn);
        route('/calendars/{calendarId}/events/{eventId}', [apigwv2.HttpMethod.PATCH, apigwv2.HttpMethod.DELETE], calendarFn);

        // Blood Bank module
        route('/bloodbank/donors',                                  [apigwv2.HttpMethod.GET, apigwv2.HttpMethod.POST],   bloodbankFn);
        route('/bloodbank/donors/{donorId}',                        [apigwv2.HttpMethod.GET, apigwv2.HttpMethod.PATCH, apigwv2.HttpMethod.DELETE], bloodbankFn);
        route('/bloodbank/donors/{donorId}/donations',              [apigwv2.HttpMethod.GET, apigwv2.HttpMethod.POST],   bloodbankFn);
        route('/bloodbank/donations',                               [apigwv2.HttpMethod.GET],                            bloodbankFn);
        route('/bloodbank/units',                                   [apigwv2.HttpMethod.GET],                            bloodbankFn);
        route('/bloodbank/units/{unitId}',                          [apigwv2.HttpMethod.PATCH, apigwv2.HttpMethod.DELETE], bloodbankFn);
        route('/bloodbank/stock',                                   [apigwv2.HttpMethod.GET],                            bloodbankFn);
        route('/bloodbank/requests',                                [apigwv2.HttpMethod.GET, apigwv2.HttpMethod.POST],   bloodbankFn);
        route('/bloodbank/requests/{requestId}',                    [apigwv2.HttpMethod.GET, apigwv2.HttpMethod.PATCH, apigwv2.HttpMethod.DELETE], bloodbankFn);
        route('/bloodbank/requests/{requestId}/crossmatch',         [apigwv2.HttpMethod.POST],                           bloodbankFn);
        route('/bloodbank/requests/{requestId}/issue',              [apigwv2.HttpMethod.POST],                           bloodbankFn);

        // ScribeFirst Phase 1 — SOAP scribe routes
        route('/scribe/sessions', [apigwv2.HttpMethod.POST], scribeFn);
        route('/scribe/sessions/{id}', [apigwv2.HttpMethod.GET], scribeFn);
        route('/scribe/sessions/{id}/soap', [apigwv2.HttpMethod.POST], scribeFn);
        route('/scribe/sessions/{id}/approve', [apigwv2.HttpMethod.POST], scribeFn);

        // Wire Core-owned IDs into the operator Lambda's env — used by the
        // operator console for API + CloudFront management calls.
        operatorConsoleFn.addEnvironment('API_ID', api.apiId);
        operatorConsoleFn.addEnvironment('CLOUDFRONT_DISTRIBUTION_ID', distribution.distributionId);

        documentsBucket.grantReadWrite(documentManagerFn);
        documentManagerFn.addEnvironment('DOCUMENTS_BUCKET', documentsBucket.bucketName);

        this.api = api;
        this.authorizer = authorizer;
        new cdk.CfnOutput(this, 'ApiUrl', { value: api.apiEndpoint, description: 'HTTP API URL → update src/app/services/config.ts apiBaseUrl' });
    }
}
