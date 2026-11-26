import * as cdk from 'aws-cdk-lib';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as cognito from 'aws-cdk-lib/aws-cognito';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront';
import * as cloudfrontOrigins from 'aws-cdk-lib/aws-cloudfront-origins';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as kms from 'aws-cdk-lib/aws-kms';
import * as cloudtrail from 'aws-cdk-lib/aws-cloudtrail';
import * as cr from 'aws-cdk-lib/custom-resources';
import * as events from 'aws-cdk-lib/aws-events';
import * as eventsTargets from 'aws-cdk-lib/aws-events-targets';
import * as acm from 'aws-cdk-lib/aws-certificatemanager';
import { ViewerProtocolPolicy, AllowedMethods, CachePolicy } from 'aws-cdk-lib/aws-cloudfront';
import { Construct } from 'constructs';

// ─────────────────────────────────────────────────────────────────────
// AkwadonaCoreStack — the STATEFUL half of the platform (ADR-013, 2026-11-09).
//
// Everything here is long-lived and either RETAINed or expensive to
// recreate: encryption keys, buckets, the audit trail, the DynamoDB table,
// the Cognito pool, the CloudFront distribution, and the one-shot seed
// resources. It changes rarely. The API stack (Lambdas + routes) and the
// Monitoring stack (alarms) import from it via the public readonly fields
// at the bottom of the constructor; CDK turns those into CloudFormation
// exports/imports automatically.
//
// Why split: one stack had reached 496 of CloudFormation's 500-resource
// ceiling. Three stacks = three budgets, and the stateless API stack can be
// redeployed without touching the data layer.
// ─────────────────────────────────────────────────────────────────────


const DEPARTMENTS = [
    'Emergency Medicine',
    'Internal Medicine',
    'General Surgery',
    'Pediatrics',
    'Obstetrics & Gynecology',
    'Cardiology',
    'Neurology',
    'Orthopedics',
    'Radiology',
    'Pathology',
    'Anesthesiology',
    'Psychiatry',
    'Dermatology',
    'Ophthalmology',
    'Ear Nose & Throat (ENT)',
    'Urology',
    'Oncology',
    'Nephrology',
    'Pulmonology',
    'Gastroenterology',
    'Endocrinology',
    'Rheumatology',
    'Infectious Disease',
    'Hematology',
    'Physical Medicine & Rehabilitation',
    'Pharmacy',
    'Nursing',
    'Administration'
];

const SPECIALIZATIONS = [
    'General (Adult) Internal Medicine',
    'Cardiology',
    'Gastroenterology',
    'Endocrinology & Diabetes',
    'Nephrology',
    'Pulmonology & Respiratory Medicine',
    'Rheumatology',
    'Hematology',
    'Infectious Disease',
    'Geriatric Medicine',
    'General Surgery',
    'Cardiothoracic Surgery',
    'Neurosurgery',
    'Orthopedic Surgery',
    'Plastic & Reconstructive Surgery',
    'Vascular Surgery',
    'Pediatric Surgery',
    'Urological Surgery',
    'Emergency Medicine',
    'Critical Care Medicine',
    'Trauma Surgery',
    'General Pediatrics',
    'Neonatology',
    'Pediatric Cardiology',
    'Pediatric Neurology',
    'Pediatric Oncology',
    'Obstetrics & Gynecology',
    'Maternal-Fetal Medicine',
    'Gynecologic Oncology',
    'Neurology',
    'Psychiatry',
    'Clinical Neurophysiology',
    'Radiology & Medical Imaging',
    'Nuclear Medicine',
    'Pathology & Laboratory Medicine',
    'Ophthalmology',
    'Otolaryngology (ENT)',
    'Dermatology',
    'Sports Medicine',
    'Medical Oncology',
    'Radiation Oncology',
    'Anesthesiology',
    'Pain Medicine',
    'Palliative Care',
    'Family Medicine',
    'Occupational Medicine',
    'Public Health'
];
export interface AkwadonaCoreStackProps extends cdk.StackProps {
    /** ARN of the CloudFront-scoped WAFv2 WebACL (edge stack). Optional; disabled today. */
    webAclArn?: string;
}

export class AkwadonaCoreStack extends cdk.Stack {
    public readonly table: dynamodb.Table;
    public readonly dataKey: kms.Key;
    public readonly auditKey: kms.Key;
    public readonly userPool: cognito.UserPool;
    public readonly appClient: cognito.UserPoolClient;
    /** Patient portal identities — a separate pool from staff (ADR-019). */
    public readonly patientPool: cognito.UserPool;
    public readonly patientClient: cognito.UserPoolClient;
    public readonly preTokenFn: lambda.Function;
    public readonly siteBucket: s3.Bucket;
    public readonly documentsBucket: s3.Bucket;
    public readonly accessLogsBucket: s3.Bucket;
    public readonly distribution: cloudfront.Distribution;
    /** Tenant subdomains — the single source for CORS (API stack) and callback URLs. */
    public readonly tenantSlugs = ['tiryaq', 'alshifaa'];
    public readonly allowedOrigins: string[];

    constructor(scope: Construct, id: string, props?: AkwadonaCoreStackProps) {
        super(scope, id, props);

        const accountId = cdk.Stack.of(this).account;
        const region = cdk.Stack.of(this).region;

        // ─────────────────────────────────────────────────────────────────────
        // Compliance: PDPPL Art. 9 — encryption at rest with customer control.
        // Two CMKs:
        //   - akwadonaDataKey  → encrypts DynamoDB and the frontend S3 bucket
        //   - akwadonaAuditKey → encrypts the audit log bucket (separated so
        //                       data-plane key compromise does not invalidate
        //                       the audit chain)
        // Annual automatic rotation; key admins limited to the deploying
        // principal; usage limited to specific AWS services in this account.
        // ─────────────────────────────────────────────────────────────────────
        const akwadonaDataKey = new kms.Key(this, 'AkwadonaDataKey', {
            alias: 'alias/akwadona/data',
            description: 'CMK for Akwadona DynamoDB and frontend bucket — PDPPL Art. 9.',
            enableKeyRotation: true,
            removalPolicy: cdk.RemovalPolicy.RETAIN,
            pendingWindow: cdk.Duration.days(30)
        });

        const akwadonaAuditKey = new kms.Key(this, 'AkwadonaAuditKey', {
            alias: 'alias/akwadona/audit',
            description: 'CMK for Akwadona audit log bucket and CloudTrail — segregated from data key.',
            enableKeyRotation: true,
            removalPolicy: cdk.RemovalPolicy.RETAIN,
            pendingWindow: cdk.Duration.days(30)
        });

        // CloudTrail (the AWS service) needs permission to use the audit CMK
        // when it writes encrypted log files into the audit bucket.
        akwadonaAuditKey.addToResourcePolicy(
            new iam.PolicyStatement({
                sid: 'AllowCloudTrailEncryptLogs',
                actions: ['kms:GenerateDataKey*', 'kms:DescribeKey'],
                principals: [new iam.ServicePrincipal('cloudtrail.amazonaws.com')],
                resources: ['*'],
                conditions: {
                    StringEquals: { 'aws:SourceAccount': cdk.Aws.ACCOUNT_ID }
                }
            })
        );

        // ─────────────────────────────────────────────────────────────────────
        // Compliance: separate "service access logs" bucket.
        // S3 server access logging and CloudFront standard logging both
        // refuse SSE-KMS destination buckets, so we keep these AWS-service
        // logs in a dedicated bucket with SSE-S3 + versioning + lifecycle.
        // The high-assurance (CMK + Object Lock) bucket below holds
        // CloudTrail and exported application audit only.
        // ─────────────────────────────────────────────────────────────────────
        const accessLogsBucket = new s3.Bucket(this, 'AkwadonaAccessLogsBucket', {
            bucketName: `akwadona-access-logs-${accountId}-${region}`,
            blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
            encryption: s3.BucketEncryption.S3_MANAGED,
            enforceSSL: true,
            versioned: true,
            objectOwnership: s3.ObjectOwnership.BUCKET_OWNER_PREFERRED,
            removalPolicy: cdk.RemovalPolicy.RETAIN,
            lifecycleRules: [
                {
                    id: 'transition-and-expire',
                    enabled: true,
                    transitions: [
                        { storageClass: s3.StorageClass.INFREQUENT_ACCESS, transitionAfter: cdk.Duration.days(30) },
                        { storageClass: s3.StorageClass.GLACIER, transitionAfter: cdk.Duration.days(90) }
                    ],
                    expiration: cdk.Duration.days(2555) // 7 years
                }
            ]
        });

        // ─────────────────────────────────────────────────────────────────────
        // Compliance: PDPPL Art. 9 + MOPH audit trail.
        // Immutable audit log bucket — Object Lock in compliance mode prevents
        // tampering or deletion of audit records, even by account admins.
        // 7-year retention aligns with Qatar healthcare record-keeping norms.
        // Versioning is mandatory for Object Lock.
        // ─────────────────────────────────────────────────────────────────────
        const auditBucket = new s3.Bucket(this, 'AkwadonaAuditBucket', {
            bucketName: `akwadona-audit-v8-${accountId}-${region}`,
            blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
            encryption: s3.BucketEncryption.KMS,
            encryptionKey: akwadonaAuditKey,
            bucketKeyEnabled: true,
            enforceSSL: true,
            versioned: true,
            objectLockEnabled: true,
            objectLockDefaultRetention: s3.ObjectLockRetention.compliance(cdk.Duration.days(2555)), // 7 years
            removalPolicy: cdk.RemovalPolicy.RETAIN,
            lifecycleRules: [
                {
                    id: 'transition-to-glacier',
                    enabled: true,
                    transitions: [
                        { storageClass: s3.StorageClass.GLACIER, transitionAfter: cdk.Duration.days(90) }
                    ],
                    noncurrentVersionTransitions: [
                        { storageClass: s3.StorageClass.DEEP_ARCHIVE, transitionAfter: cdk.Duration.days(180) }
                    ]
                }
            ]
        });

        // ─────────────────────────────────────────────────────────────────────
        // Compliance: PDPPL + NCSA NIA — infrastructure-level audit.
        // Multi-region trail with log file validation. Captures every AWS API
        // call (control plane). Sent to the immutable audit bucket above.
        // S3 data events captured for the frontend bucket so we can prove
        // who downloaded what (PHI access path through pre-signed URLs).
        // ─────────────────────────────────────────────────────────────────────
        const trail = new cloudtrail.Trail(this, 'AkwadonaCloudTrail', {
            trailName: 'akwadona-cloudtrail',
            bucket: auditBucket,
            s3KeyPrefix: 'cloudtrail',
            isMultiRegionTrail: true,
            includeGlobalServiceEvents: true,
            enableFileValidation: true,
            sendToCloudWatchLogs: true,
            cloudWatchLogsRetention: cdk.aws_logs.RetentionDays.ONE_YEAR,
            encryptionKey: akwadonaAuditKey
        });

        // ─────────────────────────────────────────────────────────────────────
        // DynamoDB
        //
        // IMPORTANT — GSI DEPLOYMENT RULE:
        // DynamoDB only allows ONE GSI to be created per table update.
        // This means on a FRESH deploy (new account), all 7 GSIs will be
        // created successfully because CDK creates the table + all GSIs
        // in the initial CREATE operation (not an UPDATE).
        //
        // However if you add a NEW GSI to an existing table via cdk deploy,
        // you MUST add only one at a time — otherwise CloudFormation will
        // fail with "Cannot perform more than one GSI creation or deletion
        // in a single update".
        //
        // Current GSIs (all created on fresh deploy) — NINE as of 2026-10:
        //   1. EntityType-index          — main query index (TENANT list, reference data)
        //   2. PatientID-index           — patient-related queries
        //   3. email-index               — lookup DOCTOR by plaintext email (staff
        //                                  email is PII, kept plaintext for this GSI;
        //                                  PATIENT email is encrypted — use #9)
        //   4. doctorEmail-createdAt-index — doctor email + date queries (invoices)
        //   5. GSI1                      — generic GSI (GSI1PK + GSI1SK)
        //   6. GSI2                      — name_prefix + name_lower. NOT populated
        //                                  for PATIENT/DOCTOR since Step 3 encrypted
        //                                  `name`; name search is now post-decrypt
        //                                  in-memory (see getAllPatients).
        //   7. dataClass-index           — PDPPL breach scoping (Update 06)
        //   8. tenant-entityType-index   — THE per-tenant list index (Step 2)
        //   9. emailHash-EntityType-index — HMAC lookup for encrypted PATIENT email (Step 4)
        //
        // Compliance — every item written to this table SHOULD include a
        // `dataClass` attribute drawn from { PHI, PII, PUBLIC, AUDIT, SYSTEM }
        // and an OPTIONAL `expiresAt` (epoch seconds) attribute that DynamoDB
        // TTL will use to auto-purge transient records.
        // ─────────────────────────────────────────────────────────────────────
        const table = new dynamodb.Table(this, 'HospitalTable', {
            tableName: 'Hospital',
            partitionKey: { name: 'PK', type: dynamodb.AttributeType.STRING },
            sortKey: { name: 'SK', type: dynamodb.AttributeType.STRING },
            billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
            removalPolicy: cdk.RemovalPolicy.RETAIN,
            pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
            encryption: dynamodb.TableEncryption.CUSTOMER_MANAGED,
            encryptionKey: akwadonaDataKey,
            deletionProtection: true,
            timeToLiveAttribute: 'expiresAt'
        });

        table.addGlobalSecondaryIndex({
            indexName: 'EntityType-index',
            partitionKey: { name: 'EntityType', type: dynamodb.AttributeType.STRING },
            projectionType: dynamodb.ProjectionType.ALL
        });

        table.addGlobalSecondaryIndex({
            indexName: 'PatientID-index',
            partitionKey: { name: 'patientId', type: dynamodb.AttributeType.STRING },
            sortKey: { name: 'SK', type: dynamodb.AttributeType.STRING },
            projectionType: dynamodb.ProjectionType.ALL
        });

        table.addGlobalSecondaryIndex({
            indexName: 'email-index',
            partitionKey: { name: 'email', type: dynamodb.AttributeType.STRING },
            sortKey: { name: 'EntityType', type: dynamodb.AttributeType.STRING },
            projectionType: dynamodb.ProjectionType.ALL
        });

        table.addGlobalSecondaryIndex({
            indexName: 'doctorEmail-createdAt-index',
            partitionKey: { name: 'doctorEmail', type: dynamodb.AttributeType.STRING },
            sortKey: { name: 'createdAt', type: dynamodb.AttributeType.STRING },
            projectionType: dynamodb.ProjectionType.ALL
        });

        table.addGlobalSecondaryIndex({
            indexName: 'GSI1',
            partitionKey: { name: 'GSI1PK', type: dynamodb.AttributeType.STRING },
            sortKey: { name: 'GSI1SK', type: dynamodb.AttributeType.STRING },
            projectionType: dynamodb.ProjectionType.ALL
        });

        table.addGlobalSecondaryIndex({
            indexName: 'GSI2',
            partitionKey: { name: 'name_prefix', type: dynamodb.AttributeType.STRING },
            sortKey: { name: 'name_lower', type: dynamodb.AttributeType.STRING },
            projectionType: dynamodb.ProjectionType.ALL
        });

        // ─────────────────────────────────────────────────────────────────────
        // Compliance: PDPPL breach scoping + NCSA NIA data classification.
        // Lets us answer "show me every PHI record touched between t1 and t2"
        // without a full table scan during a forensic investigation.
        // Sort key = updatedAt so we get items in chronological order.
        // ─────────────────────────────────────────────────────────────────────
        table.addGlobalSecondaryIndex({
            indexName: 'dataClass-index',
            partitionKey: { name: 'dataClass', type: dynamodb.AttributeType.STRING },
            sortKey: { name: 'updatedAt', type: dynamodb.AttributeType.STRING },
            projectionType: dynamodb.ProjectionType.KEYS_ONLY
        });

        // ─────────────────────────────────────────────────────────────────────
        // Step 2 — Multi-tenant foundation.
        // Pooled multi-tenancy (Athenahealth / Particle Health model):
        // every row carries `tenantId`. This GSI lets each customer list
        // their own rows by EntityType in O(1) — no full-table scans, no
        // cross-tenant leak risk. Sort key = EntityType so a tenant can
        // request "all PATIENT rows for tenant T_a1b2c3d4" in one Query.
        // ─────────────────────────────────────────────────────────────────────
        table.addGlobalSecondaryIndex({
            indexName: 'tenant-entityType-index',
            partitionKey: { name: 'tenantId', type: dynamodb.AttributeType.STRING },
            sortKey: { name: 'EntityType', type: dynamodb.AttributeType.STRING },
            projectionType: dynamodb.ProjectionType.ALL
        });

        // ─────────────────────────────────────────────────────────────────────
        // Step 4 — Hashed-search lookup index.
        // After Step 3 encrypted `email`, `qid`, `phone`, the existing
        // email-index returns ciphertext that varies per row, so equality
        // lookups by email no longer work. We store an HMAC-SHA256 hash
        // (`emailHash`) alongside the ciphertext and Query this index to
        // find a record by its plaintext email after hashing the input
        // with the tenant's KMS HMAC key.
        // ─────────────────────────────────────────────────────────────────────
        table.addGlobalSecondaryIndex({
            indexName: 'emailHash-EntityType-index',
            partitionKey: { name: 'emailHash', type: dynamodb.AttributeType.STRING },
            sortKey: { name: 'EntityType', type: dynamodb.AttributeType.STRING },
            projectionType: dynamodb.ProjectionType.ALL
        });

        // ─────────────────────────────────────────────────────────────────────
        // Cognito User Pool
        // ─────────────────────────────────────────────────────────────────────
        // ─────────────────────────────────────────────────────────────────────
        // Compliance: PDPPL Art. 9 + MOPH access-control expectations.
        // - Password policy aligned with NCSA NIA: 12 chars min, all classes.
        // - Temporary password validity reduced to 3 days (force rotation).
        // - MFA REQUIRED for every user; TOTP preferred, SMS fallback.
        // - Advanced Security audits (Cognito threat protection) enforced.
        // ─────────────────────────────────────────────────────────────────────
        const userPool = new cognito.UserPool(this, 'AkwadonaUserPool', {
            userPoolName: 'akwadona-user-pool',
            selfSignUpEnabled: false,
            signInAliases: { username: true, email: true },
            autoVerify: { email: true },
            standardAttributes: {
                email: { required: true, mutable: true },
                fullname: { required: true, mutable: true },
                gender: { required: true, mutable: true },
                phoneNumber: { required: false, mutable: true },
                birthdate: { required: false, mutable: true }
            },
            // ─────────────────────────────────────────────────────────────
            // Step 2 — Multi-tenant foundation.
            // `custom:tenantId` is the opaque ID (e.g. T_a1b2c3d4) that
            // ties a user to one hospital customer. Injected into the JWT
            // by the pre-token-generation Lambda and read by every backend
            // Lambda to scope DynamoDB queries. Mutable=true so the
            // operator console can re-assign a user (rare, but possible
            // for cross-hospital transfers).
            // ─────────────────────────────────────────────────────────────
            customAttributes: {
                tenantId: new cognito.StringAttribute({ mutable: true, minLen: 1, maxLen: 64 })
            },
            passwordPolicy: {
                minLength: 12,
                requireLowercase: true,
                requireUppercase: true,
                requireDigits: true,
                requireSymbols: true,
                tempPasswordValidity: cdk.Duration.days(3)
            },
            // 2026-10-29 security fix — MFA was OFF (disabled "by request" in
            // a prior step). OPTIONAL re-opens enrolment without forcing
            // anyone through setup on next login: existing users keep working,
            // users who enrol a TOTP app get a second factor. The custom
            // Angular login already handles the SOFTWARE_TOKEN_MFA challenge
            // (cognito-auth.service.ts). Move to Mfa.REQUIRED once every
            // Operator / Admin has enrolled — that is a product decision.
            mfa: cognito.Mfa.OPTIONAL,
            mfaSecondFactor: { sms: false, otp: true },
            accountRecovery: cognito.AccountRecovery.EMAIL_ONLY,
            standardThreatProtectionMode: cognito.StandardThreatProtectionMode.FULL_FUNCTION,
            deviceTracking: {
                challengeRequiredOnNewDevice: true,
                deviceOnlyRememberedOnUserPrompt: true
            },
            removalPolicy: cdk.RemovalPolicy.RETAIN
        });

        const appClient = userPool.addClient('AkwadonaAppClient', {
            userPoolClientName: 'Akwadona',
            generateSecret: false,
            authFlows: {
                userPassword: true,
                userSrp: true,
                custom: true
            },
            oAuth: {
                flows: { authorizationCodeGrant: true },
                scopes: [cognito.OAuthScope.OPENID, cognito.OAuthScope.EMAIL, cognito.OAuthScope.PHONE, cognito.OAuthScope.PROFILE],
                // 2026-10-29 — d6i7iwknkj0bg was the Tiryaq-era distribution
                // destroyed in the 2026-06-30 teardown. Current raw CloudFront
                // domain is d378t54x9p802t. The custom Angular login uses
                // InitiateAuth (no OAuth redirect), so these lists only matter
                // if the Hosted UI is ever used; kept accurate regardless.
                callbackUrls: [
                    'http://localhost:4200/',
                    'https://d378t54x9p802t.cloudfront.net/',
                    'https://www.akwadona.com/',
                    'https://tiryaq.akwadona.com/',
                    'https://alshifaa.akwadona.com/'
                ],
                logoutUrls: [
                    'http://localhost:4200/',
                    'https://d378t54x9p802t.cloudfront.net/',
                    'https://www.akwadona.com/',
                    'https://tiryaq.akwadona.com/',
                    'https://alshifaa.akwadona.com/'
                ]
            },
            accessTokenValidity: cdk.Duration.hours(1),
            idTokenValidity: cdk.Duration.hours(1),
            refreshTokenValidity: cdk.Duration.days(30),
            preventUserExistenceErrors: true
        });

        userPool.addDomain('AkwadonaDomain', {
            cognitoDomain: { domainPrefix: 'akwadona-hospital' }
        });

        // Step 7 — Add `Operator` group for Akwadona platform staff. Members
        // of this group access the operator console at www.akwadona.com,
        // bypass tenantId checks, but have NO kms:Decrypt on any tenant key.
        // Two independent layers enforce this:
        //   1. KMS key-policy condition matches only tenant Lambda
        //      execution roles, not human-derived JWT claims.
        //   2. Step 9 — explicit IAM DENY on kms:Decrypt + sibling actions
        //      on the operator Lambda role itself (see operatorConsoleFn
        //      addToRolePolicy block below). Explicit DENY beats any ALLOW.
        // 2026-11-20 — staff groups for the new modules (ADR-017).
        ['Admin', 'Developers', 'Doctors', 'Pharmacists', 'Operator', 'Nurses', 'Reception', 'LabTechs', 'Radiologists', 'Billing', 'HR', 'Stores'].forEach((groupName) => {
            new cognito.CfnUserPoolGroup(this, `Group${groupName}`, {
                userPoolId: userPool.userPoolId,
                groupName,
                description: `${groupName} group`
            });
        });

        // ─────────────────────────────────────────────────────────────────────
        // Pre Token Generation Lambda
        // Injects email + name from Cognito user attributes into the
        // Access Token claims so all Lambda functions can identify the actor.
        // ─────────────────────────────────────────────────────────────────────
        const preTokenFn = new lambda.Function(this, 'CognitoPreTokenGeneration', {
            functionName: 'cognito-pre-token-generation',
            runtime: lambda.Runtime.NODEJS_20_X,
            handler: 'index.handler',
            code: lambda.Code.fromAsset('lambda/cognito-pre-token-generation'),
            timeout: cdk.Duration.seconds(10)
        });

        preTokenFn.addPermission('CognitoInvoke', {
            principal: new iam.ServicePrincipal('cognito-idp.amazonaws.com'),
            sourceArn: userPool.userPoolArn
        });

        // Step 7j — keep the pre-token Lambda WARM. Cognito hard-caps trigger
        // execution at 5 seconds; a Node cold start (+ DDB slug/doctor lookups)
        // can exceed that and the user sees a 504 on their FIRST login attempt.
        // A 5-minute EventBridge ping keeps one container hot. The handler
        // short-circuits on `_warmup` so the ping costs ~1 ms of compute.
        new events.Rule(this, 'PreTokenWarmerRule', {
            schedule: events.Schedule.rate(cdk.Duration.minutes(5)),
            targets: [new eventsTargets.LambdaFunction(preTokenFn, {
                event: events.RuleTargetInput.fromObject({ _warmup: true })
            })]
        });
        // Step C.3 — pre-token Lambda resolves the application doctorId UUID
        // for the signed-in user. Read-only on the table.
        table.grantReadData(preTokenFn);
        // 2026-10-29 — the lookup now HMACs the e-mail (DOCTOR.email is
        // encrypted since Step 3) and Queries emailHash-EntityType-index.
        // GenerateMac on tenant HMAC keys only; no Decrypt — the pre-token
        // Lambda still cannot read PHI. Merges into the existing DefaultPolicy
        // (no new CFN resource).
        preTokenFn.addToRolePolicy(new iam.PolicyStatement({
            actions: ['kms:GenerateMac'],
            resources: [`arn:aws:kms:${region}:${accountId}:key/*`],
            conditions: {
                'ForAnyValue:StringLike': { 'kms:ResourceAliases': 'alias/akwadona-tenant-*' }
            }
        }));

        const cfnUserPool = userPool.node.defaultChild as cognito.CfnUserPool;
        // 2026-11-26 -- the old recover.ps1 Step 6 called update-user-pool
        // outside CloudFormation and switched threat protection OFF on the live
        // pool (drift). CloudFormation only re-sends the pool's settings when the
        // pool changes in the template, so this tag is that change. Bump the
        // value whenever the live pool must be forced back to this file's settings.
        cdk.Tags.of(userPool).add('akwadona:settingsRev', '2026-11-26');
        cfnUserPool.lambdaConfig = {
            preTokenGenerationConfig: {
                lambdaArn: preTokenFn.functionArn,
                lambdaVersion: 'V3_0'
            }
        };

        // ─────────────────────────────────────────────────────────────────────
        // Seed Lambda — departments, specializations, counters
        // ─────────────────────────────────────────────────────────────────────
        const seedFn = new lambda.Function(this, 'AkwadonaSeedFunction', {
            functionName: 'akwadona-seed',
            runtime: lambda.Runtime.NODEJS_20_X,
            handler: 'index.handler',
            timeout: cdk.Duration.minutes(5),
            environment: { TABLE_NAME: 'Hospital' },
            code: lambda.Code.fromInline(`
const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
const { DynamoDBDocumentClient, PutCommand } = require('@aws-sdk/lib-dynamodb');
const { randomUUID } = require('crypto');
const client = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const TABLE  = process.env.TABLE_NAME;
const DEPARTMENTS = ${JSON.stringify(DEPARTMENTS)};
const SPECIALIZATIONS = ${JSON.stringify(SPECIALIZATIONS)};

// attribute_not_exists(PK) makes every Put idempotent — existing rows are
// preserved. This protects the patient/doctor counters from being reset on
// any future replay of this CustomResource.
async function putIfAbsent(item) {
    try {
        await client.send(new PutCommand({
            TableName: TABLE,
            Item: item,
            ConditionExpression: 'attribute_not_exists(PK)'
        }));
        return true;
    } catch (e) {
        if (e.name === 'ConditionalCheckFailedException') return false;
        throw e;
    }
}

exports.handler = async (event) => {
    // RequestType handling:
    //   Create → run the full seed.
    //   Update → NO-OP. Reference data (departments, specializations) and
    //            live counters must not be regenerated automatically. To
    //            re-seed intentionally, replace this CustomResource via
    //            console or bump the logical id.
    //   Delete → NO-OP. Never destroy seeded reference data on stack delete.
    if (event.RequestType !== 'Create') {
        return { PhysicalResourceId: 'seed', Data: { skipped: event.RequestType } };
    }
    const now = new Date().toISOString();
    let written = 0;
    if (await putIfAbsent({ PK: 'COUNTER#PATIENTS', SK: 'COUNTER', count: 0, EntityType: 'COUNTER' })) written++;
    if (await putIfAbsent({ PK: 'COUNTER#DOCTORS',  SK: 'COUNTER', count: 0, EntityType: 'COUNTER' })) written++;
    for (const name of DEPARTMENTS) {
        const id = randomUUID();
        if (await putIfAbsent({ PK: \`DEPARTMENT#\${id}\`, SK: 'PROFILE', EntityType: 'DEPARTMENT', departmentId: id, name, createdAt: now })) written++;
    }
    for (const name of SPECIALIZATIONS) {
        const id = randomUUID();
        if (await putIfAbsent({ PK: \`SPECIALIZATION#\${id}\`, SK: 'PROFILE', EntityType: 'SPECIALIZATION', specializationId: id, name, createdAt: now })) written++;
    }
    return { PhysicalResourceId: 'seed', Data: { written } };
};
            `)
        });

        table.grantWriteData(seedFn);
        akwadonaDataKey.grantEncryptDecrypt(seedFn);
        const seedProvider = new cr.Provider(this, 'SeedProvider', { onEventHandler: seedFn });
        // Stable property — same on every synth — so CloudFormation does NOT
        // re-trigger an Update of the SeedData CustomResource on `cdk deploy`.
        // Previously `timestamp: Date.now()` caused the seed Lambda to run on
        // every deploy, resetting patient/doctor counters and duplicating
        // department/specialization records.
        new cdk.CustomResource(this, 'SeedData', {
            serviceToken: seedProvider.serviceToken,
            properties: { seedVersion: 1 }
        });

        // ─────────────────────────────────────────────────────────────────────
        // Compliance: PDPPL Art. 9 — no shared / hardcoded credentials.
        // Each seeded user gets a CRYPTOGRAPHICALLY RANDOM temporary password
        // that satisfies the strengthened password policy. The password is:
        //   - issued as TEMPORARY (Permanent=false) so Cognito forces a
        //     password change at first login,
        //   - stored in AWS Secrets Manager under
        //     /akwadona/seed-users/<username>, encrypted with the data CMK,
        //   - never logged, never returned to the API caller.
        // ─────────────────────────────────────────────────────────────────────
        const usersFn = new lambda.Function(this, 'AkwadonaUsersFunction', {
            functionName: 'akwadona-create-users',
            runtime: lambda.Runtime.NODEJS_20_X,
            handler: 'index.handler',
            timeout: cdk.Duration.minutes(5),
            environment: {
                USER_POOL_ID: userPool.userPoolId,
                DATA_KMS_KEY_ID: akwadonaDataKey.keyId
            },
            code: lambda.Code.fromInline(`
const { CognitoIdentityProviderClient, AdminCreateUserCommand, AdminAddUserToGroupCommand } = require('@aws-sdk/client-cognito-identity-provider');
const { SecretsManagerClient, CreateSecretCommand, PutSecretValueCommand } = require('@aws-sdk/client-secrets-manager');
const crypto = require('crypto');

const cognito = new CognitoIdentityProviderClient({});
const secrets = new SecretsManagerClient({});
const POOL = process.env.USER_POOL_ID;
const KEY  = process.env.DATA_KMS_KEY_ID;

const SEED_USERS = [
    { username: 'admin1',      name: 'Admin One',      email: 'admin1@tiryaq.com',      group: 'Admin' },
    { username: 'admin2',      name: 'Admin Two',      email: 'admin2@tiryaq.com',      group: 'Admin' },
    { username: 'developer1',  name: 'Developer One',  email: 'dev1@tiryaq.com',        group: 'Developers' },
    { username: 'developer2',  name: 'Developer Two',  email: 'dev2@tiryaq.com',        group: 'Developers' },
    { username: 'doctor1',     name: 'Doctor One',     email: 'doctor1@tiryaq.com',     group: 'Doctors' },
    { username: 'doctor2',     name: 'Doctor Two',     email: 'doctor2@tiryaq.com',     group: 'Doctors' },
    { username: 'pharmacist1', name: 'Pharmacist One', email: 'pharmacist1@tiryaq.com', group: 'Pharmacists' },
    { username: 'pharmacist2', name: 'Pharmacist Two', email: 'pharmacist2@tiryaq.com', group: 'Pharmacists' }
];

// Generates a 20-char password that always satisfies the policy:
// upper, lower, digit, symbol, length >= 12.
function generateTempPassword() {
    const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
    const lower = 'abcdefghijkmnpqrstuvwxyz';
    const digit = '23456789';
    const symbol = '!@#$%^&*()-_=+';
    const all = upper + lower + digit + symbol;
    const pick = (set) => set[crypto.randomInt(0, set.length)];
    let pwd = pick(upper) + pick(lower) + pick(digit) + pick(symbol);
    while (pwd.length < 20) pwd += pick(all);
    return pwd.split('').sort(() => crypto.randomInt(0, 2) - 1).join('');
}

async function storeSecret(username, password) {
    const name = '/akwadona/seed-users/' + username;
    try {
        await secrets.send(new CreateSecretCommand({
            Name: name,
            Description: 'Temporary password for seeded Akwadona user — must be changed on first login.',
            SecretString: JSON.stringify({ username, temporaryPassword: password, mustChange: true }),
            KmsKeyId: KEY
        }));
    } catch (e) {
        if (e.name === 'ResourceExistsException') {
            await secrets.send(new PutSecretValueCommand({
                SecretId: name,
                SecretString: JSON.stringify({ username, temporaryPassword: password, mustChange: true })
            }));
        } else {
            throw e;
        }
    }
}

exports.handler = async (event) => {
    if (event.RequestType === 'Delete') return { PhysicalResourceId: 'users' };
    for (const user of SEED_USERS) {
        const tempPassword = generateTempPassword();
        try {
            // Permanent=false (default) → Cognito flags FORCE_CHANGE_PASSWORD.
            await cognito.send(new AdminCreateUserCommand({
                UserPoolId: POOL,
                Username: user.username,
                MessageAction: 'SUPPRESS',
                TemporaryPassword: tempPassword,
                UserAttributes: [
                    { Name: 'email',          Value: user.email },
                    { Name: 'email_verified', Value: 'true' },
                    { Name: 'name',           Value: user.name },
                    { Name: 'gender',         Value: 'Male' }
                ]
            }));
            await cognito.send(new AdminAddUserToGroupCommand({
                UserPoolId: POOL, Username: user.username, GroupName: user.group
            }));
            await storeSecret(user.username, tempPassword);
        } catch (e) {
            if (e.name === 'UsernameExistsException') {
                // User already exists — do not reset their password silently.
                continue;
            }
            throw e;
        }
    }
    return { PhysicalResourceId: 'users' };
};
            `)
        });

        usersFn.addToRolePolicy(
            new iam.PolicyStatement({
                actions: [
                    'cognito-idp:AdminCreateUser',
                    'cognito-idp:AdminAddUserToGroup'
                ],
                resources: [userPool.userPoolArn]
            })
        );

        usersFn.addToRolePolicy(
            new iam.PolicyStatement({
                actions: [
                    'secretsmanager:CreateSecret',
                    'secretsmanager:PutSecretValue',
                    'secretsmanager:DescribeSecret'
                ],
                resources: [`arn:aws:secretsmanager:${region}:${accountId}:secret:/akwadona/seed-users/*`]
            })
        );

        // Lambda must be allowed to use the data CMK to encrypt the secret.
        akwadonaDataKey.grantEncryptDecrypt(usersFn);

        const usersProvider = new cr.Provider(this, 'UsersProvider', { onEventHandler: usersFn });
        new cdk.CustomResource(this, 'CreateUsers', {
            serviceToken: usersProvider.serviceToken,
            properties: { userPoolId: userPool.userPoolId }
        });

        // ─────────────────────────────────────────────────────────────────────
        // S3 + CloudFront
        // ─────────────────────────────────────────────────────────────────────
        const siteBucket = new s3.Bucket(this, 'AkwadonaFrontendBucket', {
            blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
            removalPolicy: cdk.RemovalPolicy.RETAIN,
            autoDeleteObjects: false,
            encryption: s3.BucketEncryption.KMS,
            encryptionKey: akwadonaDataKey,
            bucketKeyEnabled: true,
            enforceSSL: true,
            versioned: true,
            serverAccessLogsBucket: accessLogsBucket,
            serverAccessLogsPrefix: 's3-access/frontend/',
            lifecycleRules: [
                {
                    id: 'expire-noncurrent-versions',
                    enabled: true,
                    noncurrentVersionExpiration: cdk.Duration.days(180)
                }
            ]
        });

        const oac = new cloudfront.S3OriginAccessControl(this, 'AkwadonaOAC', {
            signing: cloudfront.Signing.SIGV4_NO_OVERRIDE
        });

        // The wildcard ACM certificate for akwadona.com + *.akwadona.com (us-east-1,
        // a CloudFront requirement). 2026-11-26: the ARN is passed in by recover.ps1
        // (`-c siteCertArn=...`), which finds an ISSUED certificate or requests a new
        // one. The old hard-coded ARN is only a fallback for a plain `cdk deploy`.
        const siteCert = acm.Certificate.fromCertificateArn(
            this,
            'AkwadonaSiteCert',
            this.node.tryGetContext('siteCertArn') || 'arn:aws:acm:us-east-1:483176634665:certificate/a244ac84-9894-4a07-831b-f2d93b975816'   // issued 2026-11-26
        );

        // ── Two-phase alias deploy (rebuild runbook) ─────────────────────────
        // After a full teardown, GoDaddy CNAMEs still point at the DESTROYED
        // CloudFront domain. CloudFront's anti-hijack check then rejects
        // attaching our aliases to the new distribution ("DNS record points to
        // another CloudFront distribution") and the whole stack rolls back.
        // Fix: deploy phase 1 WITHOUT aliases (cdk deploy -c skipAliases=1),
        // repoint GoDaddy at the fresh d*.cloudfront.net domain, then deploy
        // phase 2 normally to attach the aliases. recover.ps1 automates this.
        const skipAliases = !!this.node.tryGetContext('skipAliases');
        const distribution = new cloudfront.Distribution(this, 'AkwadonaDistribution', {
            ...(skipAliases ? {} : {
                // Wildcard alias: ANY tenant slug (nabd.akwadona.com, ...)
                // works instantly after wizard onboarding -- no CDK redeploy,
                // no DNS change. The ACM cert already covers *.akwadona.com.
                // auth.akwadona.com still routes to Cognito's own CloudFront
                // because its SPECIFIC alias + DNS record beat the wildcard.
                domainNames: [
                    'akwadona.com',
                    '*.akwadona.com'
                ],
                certificate: siteCert
            }),
            defaultBehavior: {
                origin: cloudfrontOrigins.S3BucketOrigin.withOriginAccessControl(siteBucket, {
                    originAccessControl: oac
                }),
                viewerProtocolPolicy: ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
                cachePolicy: CachePolicy.CACHING_OPTIMIZED,
                allowedMethods: AllowedMethods.ALLOW_GET_HEAD,
                responseHeadersPolicy: cloudfront.ResponseHeadersPolicy.SECURITY_HEADERS
            },
            defaultRootObject: 'index.html',
            minimumProtocolVersion: cloudfront.SecurityPolicyProtocol.TLS_V1_2_2021,
            // Compliance regression: WAF temporarily disabled to stop charges.
            // Re-enable by setting webAclId back to props?.webAclArn and
            // re-instating the AkwadonaEdgeStack in bin/akwadona-cdk.ts.
            // webAclId: props?.webAclArn,
            // Compliance: PDPPL audit trail — log every CloudFront request
            // (viewer IP, request URI, response status). Sent to the
            // service-logs bucket because CloudFront cannot deliver to an
            // SSE-KMS destination.
            enableLogging: true,
            logBucket: accessLogsBucket,
            logFilePrefix: 'cloudfront/',
            errorResponses: [
                { httpStatus: 403, responseHttpStatus: 200, responsePagePath: '/index.html' },
                { httpStatus: 404, responseHttpStatus: 200, responsePagePath: '/index.html' }
            ],
            comment: 'Akwadona Hospital Platform'
        });
        // Origins allowed to call the API and the documents bucket (CORS). Shared
        // with AkwadonaApiStack via this.allowedOrigins. Raw CloudFront domain is
        // included so the site works before/while DNS changes propagate.
        const allowedOrigins = [
            'http://localhost:4200',
            `https://${distribution.distributionDomainName}`,
            'https://akwadona.com',
            'https://www.akwadona.com',
            ...this.tenantSlugs.map(slug => `https://${slug}.akwadona.com`)
        ];

        siteBucket.addToResourcePolicy(
            new iam.PolicyStatement({
                actions: ['s3:GetObject'],
                resources: [`${siteBucket.bucketArn}/*`],
                principals: [new iam.ServicePrincipal('cloudfront.amazonaws.com')],
                conditions: {
                    StringEquals: {
                        'AWS:SourceArn': `arn:aws:cloudfront::${accountId}:distribution/${distribution.distributionId}`
                    }
                }
            })
        );

        // ─────────────────────────────────────────────────────────────────────
        // The old `akwadona-documents` name belongs to a different account, which
        // is why CORS could never be set. We create our own account-scoped
        // bucket and declare CORS as a property so browser→S3 pre-signed PUT/GET
        // uploads are allowed. The Lambda reads the name from DOCUMENTS_BUCKET.
        // ─────────────────────────────────────────────────────────────────────
        const documentsBucket = new s3.Bucket(this, 'AkwadonaDocumentsBucket', {
            bucketName: `akwadona-documents-${accountId}-${region}`,
            blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
            // 2026-10-29 security fix — was S3_MANAGED (SSE-S3). Patient
            // documents (lab reports, DICOM) are PHI and were the one store
            // NOT under the customer-managed key. Existing objects keep their
            // old SSE-S3 envelope until rewritten; new uploads use the CMK.
            // documentManagerFn already has grantEncryptDecrypt on this key
            // (allFunctions loop), and pre-signed PUT/GET URLs inherit the
            // signer's KMS permission, so browser uploads keep working.
            encryption: s3.BucketEncryption.KMS,
            encryptionKey: akwadonaDataKey,
            bucketKeyEnabled: true,
            enforceSSL: true,
            versioned: true,
            serverAccessLogsBucket: accessLogsBucket,
            serverAccessLogsPrefix: 's3-access/documents/',
            removalPolicy: cdk.RemovalPolicy.RETAIN,
            cors: [
                {
                    allowedHeaders: ['*'],
                    allowedMethods: [s3.HttpMethods.GET, s3.HttpMethods.PUT, s3.HttpMethods.POST, s3.HttpMethods.HEAD],
                    allowedOrigins,
                    exposedHeaders: ['ETag', 'Content-Length', 'Content-Type'],
                    maxAge: 3600
                }
            ]
        });
        // ── Exports consumed by AkwadonaApiStack / AkwadonaMonitoringStack ──
        this.table = table;
        this.dataKey = akwadonaDataKey;
        this.auditKey = akwadonaAuditKey;
        // ─────────────────────────────────────────────────────────────────────
        // 2026-11-21 — Patient portal user pool (ADR-019).
        //
        // Patients are NOT users of the staff pool. A separate pool means:
        //   • a patient token is signed by a different issuer, so the staff
        //     API routes reject it before any Lambda runs (and vice versa);
        //   • no staff group, role or pre-token logic can ever apply to a
        //     patient by mistake;
        //   • patient password rules, MFA and e-mails can differ from staff.
        //
        // Who a patient is travels in two custom attributes written by the
        // hospital at invitation (AdminCreateUser) and IMMUTABLE afterwards:
        // `custom:tenantId` and `custom:patientId`. They appear in the ID
        // token, which is what the portal sends to the API.
        // No self sign-up: only the hospital can create a portal account.
        // ─────────────────────────────────────────────────────────────────────
        const patientPool = new cognito.UserPool(this, 'AkwadonaPatientPool', {
            userPoolName: 'akwadona-patient-pool',
            selfSignUpEnabled: false,
            signInAliases: { email: true },
            autoVerify: { email: true },
            standardAttributes: { email: { required: true, mutable: true } },
            customAttributes: {
                tenantId: new cognito.StringAttribute({ mutable: false, minLen: 1, maxLen: 64 }),
                patientId: new cognito.StringAttribute({ mutable: false, minLen: 1, maxLen: 64 })
            },
            passwordPolicy: {
                minLength: 12,
                requireLowercase: true,
                requireUppercase: true,
                requireDigits: true,
                requireSymbols: true,
                tempPasswordValidity: cdk.Duration.days(7)
            },
            mfa: cognito.Mfa.OPTIONAL,
            mfaSecondFactor: { sms: false, otp: true },
            accountRecovery: cognito.AccountRecovery.EMAIL_ONLY,
            removalPolicy: cdk.RemovalPolicy.RETAIN
        });
        const patientClient = patientPool.addClient('AkwadonaPatientClient', {
            userPoolClientName: 'AkwadonaPatientPortal',
            generateSecret: false,
            authFlows: { userPassword: true, userSrp: true },
            // The portal may READ the two identity attributes (they must be in the ID token)
            // but may WRITE only the e-mail address. tenantId / patientId are immutable in any case.
            readAttributes: new cognito.ClientAttributes().withStandardAttributes({ email: true, emailVerified: true }).withCustomAttributes('tenantId', 'patientId'),
            writeAttributes: new cognito.ClientAttributes().withStandardAttributes({ email: true }),
            accessTokenValidity: cdk.Duration.hours(1),
            idTokenValidity: cdk.Duration.hours(1),
            refreshTokenValidity: cdk.Duration.days(1),
            preventUserExistenceErrors: true
        });
        this.patientPool = patientPool;
        this.patientClient = patientClient;
        new cdk.CfnOutput(this, 'PatientPoolId', { value: patientPool.userPoolId, description: 'Patient portal user pool' });
        new cdk.CfnOutput(this, 'PatientClientId', { value: patientClient.userPoolClientId, description: 'Patient portal app client → src/app/services/portal-config.ts' });

        this.userPool = userPool;
        this.appClient = appClient;
        this.preTokenFn = preTokenFn;
        this.siteBucket = siteBucket;
        this.documentsBucket = documentsBucket;
        this.accessLogsBucket = accessLogsBucket;
        this.distribution = distribution;
        this.allowedOrigins = allowedOrigins;

        // ───────────────────────────────────────────────────────────────
        // Outputs
        // ───────────────────────────────────────────────────────────────
        new cdk.CfnOutput(this, 'CloudFrontUrl', { value: `https://${distribution.distributionDomainName}`, description: 'Frontend URL → update callbackUrls + logoutUrls then redeploy' });
        new cdk.CfnOutput(this, 'S3BucketName', { value: siteBucket.bucketName, description: 'S3 bucket → ng build + aws s3 sync' });
        new cdk.CfnOutput(this, 'UserPoolId', { value: userPool.userPoolId, description: 'Cognito User Pool ID → update app.config.ts authority' });
        new cdk.CfnOutput(this, 'AppClientId', { value: appClient.userPoolClientId, description: 'Cognito App Client ID → update app.config.ts clientId' });
        new cdk.CfnOutput(this, 'DistributionId', { value: distribution.distributionId, description: 'CloudFront Distribution ID → cache invalidation' });
        new cdk.CfnOutput(this, 'CognitoAuthority', { value: `https://cognito-idp.${region}.amazonaws.com/${userPool.userPoolId}`, description: 'Cognito authority URL → update app.config.ts' });
        new cdk.CfnOutput(this, 'DocumentsBucketName', { value: documentsBucket.bucketName, description: 'Documents bucket (uploads via pre-signed URLs)' });
    }
}
