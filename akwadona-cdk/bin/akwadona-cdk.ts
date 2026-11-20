#!/usr/bin/env node
import * as cdk from 'aws-cdk-lib/core';
import { AkwadonaCoreStack } from '../lib/akwadona-core-stack';
import { AkwadonaApiStack } from '../lib/akwadona-api-stack';
import { AkwadonaModulesStack } from '../lib/akwadona-modules-stack';
import { AkwadonaMonitoringStack } from '../lib/akwadona-monitoring-stack';
// import { AkwadonaEdgeStack } from '../lib/akwadona-edge-stack';

// ─────────────────────────────────────────────────────────────────────
// Four stacks (ADR-013 2026-11-09, ADR-017 2026-11-20) — deploy with `cdk deploy --all`.
//   AkwadonaCoreStack        stateful: keys, buckets, trail, table, Cognito, CloudFront
//   AkwadonaApiStack         stateless: Lambdas, IAM, HTTP API, routes
//   AkwadonaModulesStack     stateless: module-kit Lambdas (outpatient, notifications, …) + their routes
//   AkwadonaMonitoringStack  alarms + SNS (+ future probe schedule, WAF association)
// Dependencies are inferred from the props passed below; CDK emits
// CloudFormation exports/imports and orders the deploys.
//
// Compliance: PDPPL / MOPH data residency. Production target is me-south-1
// (Bahrain). Currently us-east-1 because Bedrock is not available in Bahrain.
// ─────────────────────────────────────────────────────────────────────
const app = new cdk.App();

const account = process.env.CDK_DEPLOY_ACCOUNT ?? process.env.CDK_DEFAULT_ACCOUNT;
const region = process.env.CDK_DEPLOY_REGION ?? 'us-east-1';
if (!account) {
    throw new Error('CDK_DEPLOY_ACCOUNT or CDK_DEFAULT_ACCOUNT must be set before synth/deploy.');
}
const env = { account, region };

// Edge stack (WAF) is disabled to stop charges. To re-enable: uncomment the
// import + the block below, pass `webAclArn: edgeStack.webAclArn` to Core, and
// set `webAclId` on the distribution in akwadona-core-stack.ts.
// const edgeStack = new AkwadonaEdgeStack(app, 'AkwadonaEdgeStack', { env: { account, region: 'us-east-1' }, crossRegionReferences: true });

const core = new AkwadonaCoreStack(app, 'AkwadonaCoreStack', {
    env, description: 'Akwadona Hospital Platform — core (keys, data, identity, edge).'
});

const api = new AkwadonaApiStack(app, 'AkwadonaApiStack', {
    env, description: 'Akwadona Hospital Platform — API (Lambdas, routes).',
    table: core.table, dataKey: core.dataKey, userPool: core.userPool, appClient: core.appClient,
    documentsBucket: core.documentsBucket, distribution: core.distribution, allowedOrigins: core.allowedOrigins
});

new AkwadonaModulesStack(app, 'AkwadonaModulesStack', {
    env, description: 'Akwadona Hospital Platform — modules (module-kit Lambdas and routes).',
    table: core.table, dataKey: core.dataKey, userPool: core.userPool, api: api.api, authorizer: api.authorizer,
    patientPool: core.patientPool, patientClient: core.patientClient
});

new AkwadonaMonitoringStack(app, 'AkwadonaMonitoringStack', {
    env, description: 'Akwadona Hospital Platform — monitoring (alarms, SNS).',
    api: api.api
});
