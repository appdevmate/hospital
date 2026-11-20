import * as cdk from 'aws-cdk-lib';
import * as apigwv2 from 'aws-cdk-lib/aws-apigatewayv2';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import * as cwActions from 'aws-cdk-lib/aws-cloudwatch-actions';
import * as sns from 'aws-cdk-lib/aws-sns';
import { Construct } from 'constructs';

// ─────────────────────────────────────────────────────────────────────
// AkwadonaMonitoringStack (ADR-013, 2026-11-09).
//
// Alarms, the SNS topic they publish to, and (next) the EventBridge rules
// that will run the isolation probe and the WAF association. Lives in its
// own stack so adding an alarm never competes with a Lambda or a route for
// the 500-resource budget. Subscribe your e-mail once after deploy:
//
//   aws sns subscribe --topic-arn <AlarmTopicArn output> \
//     --protocol email --notification-endpoint you@example.com
// ─────────────────────────────────────────────────────────────────────

export interface AkwadonaMonitoringStackProps extends cdk.StackProps {
    api: apigwv2.HttpApi;
}

export class AkwadonaMonitoringStack extends cdk.Stack {
    public readonly alarmTopic: sns.Topic;

    constructor(scope: Construct, id: string, props: AkwadonaMonitoringStackProps) {
        super(scope, id, props);
        const { api } = props;

        const alarmTopic = new sns.Topic(this, 'AkwadonaAlarmTopic', {
            topicName: 'akwadona-alarms',
            displayName: 'Akwadona platform alarms'
        });

        const api5xxAlarm = new cloudwatch.Alarm(this, 'AkwadonaApi5xxAlarm', {
            alarmName: 'akwadona-api-5xx',
            alarmDescription: 'HTTP API returned one or more 5xx in the last 5 minutes.',
            metric: new cloudwatch.Metric({
                namespace: 'AWS/ApiGateway',
                metricName: '5xx',
                dimensionsMap: { ApiId: api.apiId },
                statistic: 'Sum',
                period: cdk.Duration.minutes(5)
            }),
            threshold: 1,
            evaluationPeriods: 1,
            comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
            treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING
        });
        api5xxAlarm.addAlarmAction(new cwActions.SnsAction(alarmTopic));

        const lambdaErrorsAlarm = new cloudwatch.Alarm(this, 'AkwadonaLambdaErrorsAlarm', {
            alarmName: 'akwadona-lambda-errors',
            alarmDescription: 'One or more Lambda invocations errored (any function) in the last 5 minutes.',
            metric: new cloudwatch.Metric({
                namespace: 'AWS/Lambda',
                metricName: 'Errors',
                statistic: 'Sum',
                period: cdk.Duration.minutes(5)
            }),
            threshold: 1,
            evaluationPeriods: 1,
            comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
            treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING
        });
        lambdaErrorsAlarm.addAlarmAction(new cwActions.SnsAction(alarmTopic));

        // DynamoDB + Cognito alarms — now affordable (own stack budget).
        const ddbThrottleAlarm = new cloudwatch.Alarm(this, 'AkwadonaDdbThrottleAlarm', {
            alarmName: 'akwadona-dynamodb-throttles',
            alarmDescription: 'DynamoDB throttled requests on the Hospital table in the last 5 minutes.',
            metric: new cloudwatch.Metric({ namespace: 'AWS/DynamoDB', metricName: 'ThrottledRequests', dimensionsMap: { TableName: 'Hospital' }, statistic: 'Sum', period: cdk.Duration.minutes(5) }),
            threshold: 1, evaluationPeriods: 1,
            comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
            treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING
        });
        ddbThrottleAlarm.addAlarmAction(new cwActions.SnsAction(alarmTopic));

        const preTokenDurationAlarm = new cloudwatch.Alarm(this, 'AkwadonaPreTokenDurationAlarm', {
            alarmName: 'akwadona-pretoken-slow',
            alarmDescription: 'Pre-token Lambda p99 duration above 4 s — Cognito aborts the trigger at 5 s (login 504 risk).',
            metric: new cloudwatch.Metric({ namespace: 'AWS/Lambda', metricName: 'Duration', dimensionsMap: { FunctionName: 'cognito-pre-token-generation' }, statistic: 'p99', period: cdk.Duration.minutes(5) }),
            threshold: 4000, evaluationPeriods: 1,
            comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD,
            treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING
        });
        preTokenDurationAlarm.addAlarmAction(new cwActions.SnsAction(alarmTopic));

        const api4xxAlarm = new cloudwatch.Alarm(this, 'AkwadonaApi4xxSpikeAlarm', {
            alarmName: 'akwadona-api-4xx-spike',
            alarmDescription: 'More than 200 client errors in 5 minutes — possible scanning / brute force.',
            metric: new cloudwatch.Metric({ namespace: 'AWS/ApiGateway', metricName: '4xx', dimensionsMap: { ApiId: api.apiId }, statistic: 'Sum', period: cdk.Duration.minutes(5) }),
            threshold: 200, evaluationPeriods: 1,
            comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD,
            treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING
        });
        api4xxAlarm.addAlarmAction(new cwActions.SnsAction(alarmTopic));

        this.alarmTopic = alarmTopic;
        new cdk.CfnOutput(this, 'AlarmTopicArn', { value: alarmTopic.topicArn, description: 'SNS topic for alarms → subscribe your e-mail once after deploy' });
    }
}
