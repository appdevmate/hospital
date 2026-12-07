import * as cdk from 'aws-cdk-lib';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as cognito from 'aws-cdk-lib/aws-cognito';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as apigwv2 from 'aws-cdk-lib/aws-apigatewayv2';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as kms from 'aws-cdk-lib/aws-kms';
import * as events from 'aws-cdk-lib/aws-events';
import * as targets from 'aws-cdk-lib/aws-events-targets';
import { HttpLambdaIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import { HttpJwtAuthorizer } from 'aws-cdk-lib/aws-apigatewayv2-authorizers';
import { Construct } from 'constructs';

// ─────────────────────────────────────────────────────────────────────
// AkwadonaModulesStack — the module-kit Lambdas (ADR-017, 2026-11-20).
//
// Every hospital module added after November 2026 (outpatient,
// notifications, inpatient, nursing, laboratory, …) is a small definition
// file on top of lambda/_shared/module-kit.js. Each module is ONE Lambda
// behind ONE proxy path on the existing HTTP API:
//
//     /<module>/{proxy+}   GET | POST | PATCH | DELETE
//
// Why a fourth stack: AkwadonaApiStack already holds ~445 of the 500
// resources CloudFormation allows per stack. One module costs 13 resources
// (function, role, policy, log group, integration, 4 routes, 4 permissions),
// so the 15 planned modules need their own stack.
//
// This stack owns no data. It attaches routes to the API that
// AkwadonaApiStack created and re-uses its JWT authorizer, so every rule
// that protects the old routes (JWT required, CORS allow-list, stage
// throttle) protects these too.
//
// IAM role names are fixed: `AkwadonaModulesStack-<module>-ServiceRole`.
// The operator wizard's per-tenant KMS key-policy template whitelists
// `AkwadonaModulesStack-*ServiceRole*` (akwadona-operator-console/index.js).
//
// Explicit methods, NOT ANY: an ANY route would send the browser's OPTIONS
// preflight through the JWT authorizer, which answers 401.
// ─────────────────────────────────────────────────────────────────────

export interface AkwadonaModulesStackProps extends cdk.StackProps {
    table: dynamodb.Table;
    dataKey: kms.Key;
    userPool: cognito.UserPool;
    api: apigwv2.HttpApi;
    authorizer: HttpJwtAuthorizer;
    /** Patient portal identities (separate pool, ADR-019). */
    patientPool: cognito.UserPool;
    patientClient: cognito.UserPoolClient;
}

export class AkwadonaModulesStack extends cdk.Stack {
    constructor(scope: Construct, id: string, props: AkwadonaModulesStackProps) {
        super(scope, id, props);
        const { table, dataKey, userPool, api, authorizer, patientPool, patientClient } = props;

        const sharedEnv = {
            TABLE_NAME: 'Hospital',
            USER_POOL_ID: userPool.userPoolId,
            // Tenant key ARNs are read from the TENANT#<slug> row at run time.
            TENANT_KEYS: '{}',
            TENANT_HMAC_KEYS: '{}'
        };
        const METHODS = [apigwv2.HttpMethod.GET, apigwv2.HttpMethod.POST, apigwv2.HttpMethod.PATCH, apigwv2.HttpMethod.DELETE];

        /**
         * One module = one Lambda + one proxy path.
         * @param id      CloudFormation logical id, e.g. 'AkwadonaOutpatient'
         * @param folder  folder under lambda/, also the deployed function name
         * @param prefix  first path segment, e.g. 'outpatient' → /outpatient/{proxy+}
         */
        const kitModule = (id: string, folder: string, prefix: string, extraEnv: Record<string, string> = {}, opts: { timeoutSeconds?: number; memorySize?: number } = {}) => {
            // Explicit role name. Tenant KMS key policies allow any role named
            // `AkwadonaModulesStack-*ServiceRole*`; a generated name can be cut
            // short by CloudFormation (64-character limit) and lose the word
            // "ServiceRole", which would silently block decryption.
            const role = new iam.Role(this, `${id}ServiceRole`, {
                roleName: `AkwadonaModulesStack-${prefix}-ServiceRole`,
                assumedBy: new iam.ServicePrincipal('lambda.amazonaws.com'),
                managedPolicies: [iam.ManagedPolicy.fromAwsManagedPolicyName('service-role/AWSLambdaBasicExecutionRole')]
            });
            const f = new lambda.Function(this, id, {
                role,
                functionName: folder,
                runtime: lambda.Runtime.NODEJS_20_X,
                handler: 'index.handler',
                code: lambda.Code.fromAsset(`lambda/${folder}`),
                environment: { ...sharedEnv, ...extraEnv },
                timeout: cdk.Duration.seconds(opts.timeoutSeconds ?? 30),
                memorySize: opts.memorySize ?? 512
            });
            table.grantReadWriteData(f);
            dataKey.grantEncryptDecrypt(f);
            // throttle.js publishes the 429 metric. Added to the role's own
            // inline policy, so it costs no extra CloudFormation resource.
            f.addToRolePolicy(new iam.PolicyStatement({
                actions: ['cloudwatch:PutMetricData'],
                resources: ['*'],
                conditions: { StringEquals: { 'cloudwatch:namespace': 'Akwadona/Throttle' } }
            }));
            const integration = new HttpLambdaIntegration(`${id}Proxy`, f);
            METHODS.forEach((method) => {
                new apigwv2.HttpRoute(this, `${id}Route${method}`, {
                    httpApi: api,
                    routeKey: apigwv2.HttpRouteKey.with(`/${prefix}/{proxy+}`, method),
                    integration,
                    authorizer
                });
            });
            return f;
        };

        // ── Batch 1 ──────────────────────────────────────────────────────────
        // Outpatient: waiting list, referrals, follow-ups, doctor leave.
        kitModule('AkwadonaOutpatient', 'akwadona-outpatient', 'outpatient');

        // Notifications: in-app inbox + appointment reminders (e-mail through
        // SES; SMS is a connector stub until a provider is contracted).
        const notificationsFn = kitModule('AkwadonaNotifications', 'akwadona-notifications', 'notifications', {
            REMINDER_FROM: 'Akwadona <noreply@akwadona.com>',
            // Hospital-local time = UTC + this many minutes (Qatar = +180).
            TENANT_UTC_OFFSET_MINUTES: '180'
        }, { timeoutSeconds: 120 });
        // SES: this Lambda may only send FROM the platform no-reply address.
        notificationsFn.addToRolePolicy(new iam.PolicyStatement({
            actions: ['ses:SendEmail'],
            resources: ['*'],
            conditions: { StringEquals: { 'ses:FromAddress': 'noreply@akwadona.com' } }
        }));
        // Reminder job — every 15 minutes (about 2,900 runs a month, inside
        // the Lambda and EventBridge free tier).
        new events.Rule(this, 'AkwadonaReminderSchedule', {
            ruleName: 'akwadona-appointment-reminders',
            description: 'Sends appointment reminders (akwadona-notifications scheduled job)',
            schedule: events.Schedule.rate(cdk.Duration.minutes(15)),
            targets: [new targets.LambdaFunction(notificationsFn, { retryAttempts: 0 })]
        });

        // ── Batch 2 ──────────────────────────────────────────────────────────
        // Inpatient: wards, beds, admissions, transfers, discharge.
        kitModule('AkwadonaInpatient', 'akwadona-inpatient', 'inpatient');
        // Nursing: vital signs, notes, medication administration, care plans, handovers.
        kitModule('AkwadonaNursing', 'akwadona-nursing', 'nursing');
        // Emergency room: registration, triage, treatment, outcome.
        kitModule('AkwadonaEmergency', 'akwadona-emergency', 'emergency');
        // Surgery: theatres, case scheduling, safety checklist, operation note.
        kitModule('AkwadonaSurgery', 'akwadona-surgery', 'surgery');

        // ── Batch 3 ──────────────────────────────────────────────────────────
        // Laboratory: test catalogue, orders, specimen tracking, results, verification.
        kitModule('AkwadonaLaboratory', 'akwadona-laboratory', 'laboratory');
        // Radiology: imaging catalogue, orders, scheduling, report, sign-off (PACS link is a stub).
        kitModule('AkwadonaRadiology', 'akwadona-radiology', 'radiology');
        // Billing: price list, invoices, payments, refunds, balances.
        kitModule('AkwadonaBilling', 'akwadona-billing', 'billing', {
            BILLING_CURRENCY: 'QAR',
            BILLING_DUE_DAYS: '30',
            // A refund above this amount needs an administrator.
            BILLING_REFUND_ADMIN_LIMIT: '1000'
        });
        // Insurance: payers, policies, eligibility, pre-authorisations, claims (payer link is a stub).
        kitModule('AkwadonaInsurance', 'akwadona-insurance', 'insurance');
        // Inventory: general stock, suppliers, requisitions, purchase orders, ledger.
        kitModule('AkwadonaInventory', 'akwadona-inventory', 'inventory');

        // ── Batch 4 ──────────────────────────────────────────────────────────
        // Staff / HR: staff files, leave, roster, training and licence dates.
        kitModule('AkwadonaHr', 'akwadona-hr', 'hr');
        // Forms: versioned consent templates, signing, withdrawal, tamper check.
        kitModule('AkwadonaForms', 'akwadona-forms', 'forms');
        // Reports: management figures (counts and sums only).
        kitModule('AkwadonaReports', 'akwadona-reports', 'reports', {}, { timeoutSeconds: 60, memorySize: 1024 });

        // ── Clinical terminology (2026-11-30) ─────────────────────────────────
        // GET /terminology/{icd10|loinc}?q=  and  /terminology/{catalog}/{code}.
        // Read-only code catalogues packaged with the function (built from the
        // official ICD-10-CM / LOINC files by scripts/terminology/build-catalog.js).
        // No table, no keys, no patient data: logs-only role. 1 GB so the
        // catalogue loads fast at cold start.
        const terminologyFn = new lambda.Function(this, 'AkwadonaTerminology', {
            functionName: 'akwadona-terminology',
            runtime: lambda.Runtime.NODEJS_20_X,
            handler: 'index.handler',
            code: lambda.Code.fromAsset('lambda/akwadona-terminology'),
            timeout: cdk.Duration.seconds(15),
            memorySize: 1024,
            description: 'ICD-10-CM / LOINC code search for clinical screens (read-only)'
        });
        new apigwv2.HttpRoute(this, 'AkwadonaTerminologyRouteGET', {
            httpApi: api,
            routeKey: apigwv2.HttpRouteKey.with('/terminology/{proxy+}', apigwv2.HttpMethod.GET),
            integration: new HttpLambdaIntegration('AkwadonaTerminologyProxy', terminologyFn),
            authorizer
        });

        // Patient portal — one Lambda behind two doors (ADR-019):
        //   /portal-admin/{proxy+}  staff authorizer   (invite, switch off / on)
        //   /portal/{proxy+}        PATIENT authorizer (a patient's own data)
        const portalFn = kitModule('AkwadonaPortal', 'akwadona-portal', 'portal-admin', { PATIENT_POOL_ID: patientPool.userPoolId });
        portalFn.addToRolePolicy(new iam.PolicyStatement({
            actions: ['cognito-idp:AdminCreateUser', 'cognito-idp:AdminDisableUser', 'cognito-idp:AdminEnableUser', 'cognito-idp:AdminDeleteUser'],
            resources: [patientPool.userPoolArn]
        }));
        // Tokens of the patient pool only. The audience is the portal app client, so the ID token is what passes.
        const patientAuthorizer = new HttpJwtAuthorizer('AkwadonaPatientAuthorizer', `https://cognito-idp.${this.region}.amazonaws.com/${patientPool.userPoolId}`, {
            jwtAudience: [patientClient.userPoolClientId],
            identitySource: ['$request.header.Authorization']
        });
        const portalIntegration = new HttpLambdaIntegration('AkwadonaPortalPatientProxy', portalFn);
        [apigwv2.HttpMethod.GET, apigwv2.HttpMethod.POST].forEach((method) => {
            new apigwv2.HttpRoute(this, `AkwadonaPortalPatientRoute${method}`, {
                httpApi: api,
                routeKey: apigwv2.HttpRouteKey.with('/portal/{proxy+}', method),
                integration: portalIntegration,
                authorizer: patientAuthorizer
            });
        });
    }
}
