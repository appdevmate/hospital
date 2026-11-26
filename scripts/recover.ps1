# =============================================================================
# Akwadona -- Full recover script (T.2). The opposite of teardown.ps1.
#
# Automates EVERYTHING learned from the Aug-2026 rebuild cycle:
#
#   1. Cancels pending per-tenant KMS key deletions (7-day window only).
#   2. PHASE 1 deploy: `cdk deploy --all -c skipAliases=1` -- creates all three
#      stack WITHOUT CloudFront aliases. This dodges CloudFront's anti-hijack
#      check, which rejects aliases while GoDaddy CNAMEs still point at the
#      old (destroyed) distribution.
#   3. Upserts Route 53 records (NO manual DNS work): apex ALIAS +
#      www/tiryaq/alshifaa CNAMEs -> new CloudFront domain, then waits for
#      the change to be INSYNC.
#   4. PHASE 2 deploy: `cdk deploy --all` -- attaches the aliases.
#   5. Cognito custom domain auth.akwadona.com: deletes the stale `auth`
#      record from Route 53, creates the Cognito domain, then upserts the
#      `auth` CNAME at the new Cognito CloudFront target. Fully automatic.
#   6. Ensures the PreTokenGeneration V3 trigger is attached (safety net).
#   7. Patches frontend config files with the new pool / client / API IDs
#      straight from the stack outputs (no manual editing).
#   8. Creates the operator user `sami` (permanent password, name attribute,
#      Operator group, custom:tenantId=OPERATOR).
#   9. Builds + ships the Angular frontend to S3 + invalidates CloudFront.
#
# Recovery scope:
#   - KMS keys inside the 7-day window ==> undeleted, tenant data usable.
#   - KMS keys already destroyed ==> wizard-onboarded tenants must be
#     re-onboarded via the operator console (new keys created for each).
#
# Usage:
#
#     .\scripts\recover.ps1
# =============================================================================

$ErrorActionPreference = 'Continue'

# --- Configuration -----------------------------------------------------------
# ADR-013 (2026-11-09): three stacks. Outputs are looked up across all of them.
$STACKS         = @('AkwadonaCoreStack','AkwadonaApiStack','AkwadonaModulesStack','AkwadonaMonitoringStack')
$STACK_NAME     = 'AkwadonaCoreStack'   # kept for messages
$USER_POOL_NAME = 'akwadona-user-pool'
$CDK_FOLDER     = "$PSScriptRoot\..\akwadona-cdk"
$APP_FOLDER     = "$PSScriptRoot\.."
$FRONTEND_DIST  = 'dist\verona-ng\browser'
# Route 53 hosted zone for akwadona.com (created once, survives teardowns).
# GoDaddy's only remaining job is domain ownership -- DNS lives here.
$R53_ZONE_ID    = 'Z07074793TXLIBMDZZY3I'
# CloudFront's fixed global hosted zone ID (same for every distribution).
$CF_HOSTED_ZONE = 'Z2FDTNDATAQYW2'
$OPERATOR_USER  = 'sami'
$OPERATOR_EMAIL = 'sami.t.taha98@gmail.com'
$OPERATOR_NAME  = 'Sami'
# 2026-11-26 -- the password is no longer written in this file (it is in git
# history, so the old one must be treated as known). Step 8 reads it from
# $env:AKW_OPERATOR_PASS, or asks for it, and only when the user is created.

function Get-StackOutput {
    param([string]$Key)
    foreach ($st in $STACKS) {
        $v = aws cloudformation describe-stacks --stack-name $st `
            --query "Stacks[0].Outputs[?OutputKey=='$Key'].OutputValue|[0]" --output text 2>$null
        if ($v -and $v -ne 'None') { return $v }
    }
    return $null
}

# Upsert a batch of Route 53 records and wait until the change is INSYNC.
function Set-R53Records {
    param([array]$Changes)
    $batch = @{ Changes = $Changes } | ConvertTo-Json -Depth 10 -Compress
    $tmp = "$env:TEMP\akw-r53.json"
    $batch | Out-File -Encoding ascii -FilePath $tmp
    $changeId = aws route53 change-resource-record-sets --hosted-zone-id $R53_ZONE_ID `
        --change-batch "file://$tmp" --query "ChangeInfo.Id" --output text
    Remove-Item $tmp -ErrorAction SilentlyContinue
    if (-not $changeId) { Write-Host "  Route 53 change FAILED" -ForegroundColor Red; return $false }
    for ($i = 0; $i -lt 30; $i++) {
        $st = aws route53 get-change --id $changeId --query "ChangeInfo.Status" --output text 2>$null
        if ($st -eq 'INSYNC') { return $true }
        Start-Sleep -Seconds 5
    }
    Write-Host "  Route 53 change still PENDING after 150s (usually fine, continuing)" -ForegroundColor Yellow
    return $true
}

Write-Host "=== Akwadona recover ===" -ForegroundColor Cyan
Write-Host "Starting at $(Get-Date -Format 'HH:mm:ss')."

# --- Step 1: Cancel pending per-tenant KMS key deletions --------------------
Write-Host ""
Write-Host "--- Step 1: Cancel any pending per-tenant KMS key deletions ---" -ForegroundColor Cyan
$allKeys = aws kms list-keys --query "Keys[].KeyId" --output json | ConvertFrom-Json
$revived = 0
foreach ($k in $allKeys) {
    $tags = aws kms list-resource-tags --key-id $k --query "Tags[?TagKey=='akwadona:tenantId'].TagValue" --output text 2>$null
    if (-not $tags -or $tags.Trim().Length -eq 0) { continue }

    $state = aws kms describe-key --key-id $k --query "KeyMetadata.KeyState" --output text 2>$null
    if ($state -eq 'PendingDeletion') {
        Write-Host "  Cancelling deletion: $k (tenant $tags)"
        aws kms cancel-key-deletion --key-id $k --output text 2>$null | Out-Null
        aws kms enable-key --key-id $k 2>$null | Out-Null
        Write-Host "    Re-enabled."
        $revived++
    } elseif ($state -eq 'Disabled') {
        aws kms enable-key --key-id $k 2>$null | Out-Null
        Write-Host "  Re-enabled disabled key: $k (tenant $tags)"
        $revived++
    }
}
Write-Host "  Revived $revived per-tenant CMKs."

# --- Step 1b: TLS certificate for akwadona.com + *.akwadona.com --------------
# 2026-11-26 -- no more hard-coded certificate ARN. Use an ISSUED certificate
# that covers BOTH names; if there is none (expired, deleted, never renewed),
# request a new one (free), put its DNS validation record in Route 53, and
# wait until ACM issues it (usually 2-10 minutes).
Write-Host ""
Write-Host "--- Step 1b: TLS certificate for akwadona.com + *.akwadona.com ---" -ForegroundColor Cyan
function Find-SiteCert([string]$status) {
    $list = aws acm list-certificates --region us-east-1 --certificate-statuses $status `
        --query "CertificateSummaryList[].CertificateArn" --output json 2>$null | ConvertFrom-Json
    foreach ($arn in @($list)) {
        if (-not $arn) { continue }
        $sans = aws acm describe-certificate --region us-east-1 --certificate-arn $arn `
            --query "Certificate.SubjectAlternativeNames" --output json 2>$null | ConvertFrom-Json
        if (($sans -contains 'akwadona.com') -and ($sans -contains '*.akwadona.com')) { return $arn }
    }
    return $null
}
$SITE_CERT_ARN = Find-SiteCert 'ISSUED'
if ($SITE_CERT_ARN) {
    Write-Host "  Using issued certificate $SITE_CERT_ARN" -ForegroundColor Green
} else {
    $SITE_CERT_ARN = Find-SiteCert 'PENDING_VALIDATION'
    if (-not $SITE_CERT_ARN) {
        Write-Host "  No valid certificate found -- requesting a new one (free)..."
        $SITE_CERT_ARN = aws acm request-certificate --region us-east-1 `
            --domain-name akwadona.com --subject-alternative-names '*.akwadona.com' `
            --validation-method DNS --idempotency-token akwadonasite `
            --query "CertificateArn" --output text
        Start-Sleep -Seconds 10      # ACM needs a moment before it publishes the validation record
    }
    $val = aws acm describe-certificate --region us-east-1 --certificate-arn $SITE_CERT_ARN `
        --query "Certificate.DomainValidationOptions[0].ResourceRecord" --output json | ConvertFrom-Json
    if (-not $val -or -not $val.Name) { Write-Host "  Could not read the validation record. Re-run in 1 minute." -ForegroundColor Red; exit 1 }
    Write-Host "  Adding validation record $($val.Name)"
    Set-R53Records -Changes @(@{ Action = 'UPSERT'; ResourceRecordSet = @{ Name = $val.Name; Type = $val.Type; TTL = 300; ResourceRecords = @(@{ Value = $val.Value }) } }) | Out-Null
    Write-Host "  Waiting for ACM to issue the certificate (up to 40 min, usually a few)..."
    aws acm wait certificate-validated --region us-east-1 --certificate-arn $SITE_CERT_ARN
    if ($LASTEXITCODE -ne 0) { Write-Host "  Certificate not issued yet. Re-run this script later (it is safe to re-run)." -ForegroundColor Red; exit 1 }
    Write-Host "  Certificate issued: $SITE_CERT_ARN" -ForegroundColor Green
}

# --- Step 2: PHASE 1 deploy (no CloudFront aliases) --------------------------
Write-Host ""
Write-Host "--- Step 2: PHASE 1 cdk deploy (skipAliases=1) ---" -ForegroundColor Cyan
Push-Location $CDK_FOLDER
$env:CDK_DEPLOY_ACCOUNT = '483176634665'
$env:CDK_DEPLOY_REGION  = 'us-east-1'
npx cdk deploy --all -c skipAliases=1 -c siteCertArn=$SITE_CERT_ARN --require-approval never
$phase1Ok = $LASTEXITCODE -eq 0
Pop-Location
if (-not $phase1Ok) {
    Write-Host "PHASE 1 deploy FAILED. Fix the error above and re-run." -ForegroundColor Red
    exit 1
}

$cfDomain = (Get-StackOutput 'CloudFrontUrl') -replace '^https://', ''
$distId   = Get-StackOutput 'DistributionId'
Write-Host "  New CloudFront domain: $cfDomain"

# --- Step 3: Upsert Route 53 records -> new CloudFront (fully automatic) -----
Write-Host ""
Write-Host "--- Step 3: Upsert Route 53 records -> $cfDomain ---" -ForegroundColor Cyan
$changes = @()
# Apex ALIAS (A) record -- points akwadona.com itself at CloudFront.
$changes += @{
    Action = 'UPSERT'
    ResourceRecordSet = @{
        Name = 'akwadona.com.'
        Type = 'A'
        AliasTarget = @{
            HostedZoneId = $CF_HOSTED_ZONE
            DNSName = "$cfDomain."
            EvaluateTargetHealth = $false
        }
    }
}
# Wildcard CNAME -- covers www + EVERY tenant slug (present and future).
# New wizard-onboarded tenants work instantly with no DNS change.
# The specific `auth` record (upserted in Step 5) beats the wildcard,
# so Cognito's custom domain keeps routing to its own CloudFront.
$changes += @{
    Action = 'UPSERT'
    ResourceRecordSet = @{
        Name = '*.akwadona.com.'
        Type = 'CNAME'
        TTL  = 300
        ResourceRecords = @(@{ Value = $cfDomain })
    }
}
# 2026-11-09 fix -- delete any SPECIFIC CNAMEs left by older recover runs
# (www / tiryaq / alshifaa / any slug) that still point at a destroyed
# distribution. A specific record beats the wildcard, so a stale one makes
# that hostname unreachable even though the wildcard is correct.
# 2026-11-26 fix -- the filter now runs in PowerShell. The old JMESPath filter
# compared against '\\052' (two backslashes), never matched the wildcard
# record '\052.akwadona.com.', and put a DELETE and an UPSERT of the same
# record in one batch -> InvalidChangeBatch, so NO record was updated.
# Never touched: the wildcard, auth, the apex, and any name starting with
# '_' (ACM certificate validation, DKIM) -- deleting those breaks renewals.
$stale = aws route53 list-resource-record-sets --hosted-zone-id $R53_ZONE_ID `
    --query "ResourceRecordSets[?Type=='CNAME']" --output json 2>$null | ConvertFrom-Json
$keep = @('\052.akwadona.com.', '*.akwadona.com.', 'auth.akwadona.com.', 'akwadona.com.')
foreach ($r in @($stale)) {
    if (-not $r -or -not $r.Name) { continue }
    if ($keep -contains $r.Name) { continue }
    # 2026-11-26 (second fix): skip ANY name with a label that starts with '_' --
    # ACM validation (_abc.akwadona.com) AND SES DKIM (abc._domainkey.akwadona.com).
    # The first fix only checked the start of the name and deleted the DKIM records.
    if (($r.Name.Split('.') | Where-Object { $_.StartsWith('_') }).Count -gt 0) { continue }
    if (-not $r.Name.EndsWith('.akwadona.com.')) { continue }
    if ($r.ResourceRecords -and $r.ResourceRecords[0].Value -ne $cfDomain) {
        Write-Host "  Removing stale CNAME $($r.Name) -> $($r.ResourceRecords[0].Value)"
        $changes += @{ Action = 'DELETE'; ResourceRecordSet = $r }
    }
}
if (Set-R53Records -Changes $changes) {
    Write-Host "  Apex + *.akwadona.com -> $cfDomain (INSYNC)" -ForegroundColor Green
}

# --- Step 4: PHASE 2 deploy (attach aliases) ---------------------------------
Write-Host ""
Write-Host "--- Step 4: PHASE 2 cdk deploy (attach aliases) ---" -ForegroundColor Cyan
Push-Location $CDK_FOLDER
npx cdk deploy --all -c siteCertArn=$SITE_CERT_ARN --require-approval never
$phase2Ok = $LASTEXITCODE -eq 0
Pop-Location
if (-not $phase2Ok) {
    Write-Host "PHASE 2 deploy FAILED. Read the error above: a DNS record still pointing at an old CloudFront needs ~10 min; a certificate error means Step 1b found the wrong certificate. Re-running is safe." -ForegroundColor Red
    exit 1
}

# --- Step 5: Cognito custom domain auth.akwadona.com -------------------------
Write-Host ""
Write-Host "--- Step 5: Cognito custom domain auth.akwadona.com ---" -ForegroundColor Cyan
$poolId = aws cognito-idp list-user-pools --max-results 60 --query "UserPools[?Name=='$USER_POOL_NAME']|[0].Id" --output text 2>$null
$domainStatus = aws cognito-idp describe-user-pool-domain --domain auth.akwadona.com --query "DomainDescription.Status" --output text 2>$null

if ($domainStatus -and $domainStatus -ne 'None') {
    Write-Host "  Custom domain already exists (status: $domainStatus). Skipping creation."
} else {
    # Delete any stale `auth` record first -- Cognito refuses to create the
    # domain while DNS points at another (destroyed) CloudFront distribution.
    $stale = aws route53 list-resource-record-sets --hosted-zone-id $R53_ZONE_ID `
        --query "ResourceRecordSets[?Name=='auth.akwadona.com.']|[0]" --output json 2>$null | ConvertFrom-Json
    if ($stale -and $stale.Type) {
        Write-Host "  Deleting stale 'auth' record ($($stale.Type))..."
        # DELETE requires the record set exactly as currently stored.
        $delJson = @{ Changes = @(@{ Action = 'DELETE'; ResourceRecordSet = $stale }) } | ConvertTo-Json -Depth 10 -Compress
        $tmp = "$env:TEMP\akw-r53-del.json"
        $delJson | Out-File -Encoding ascii -FilePath $tmp
        aws route53 change-resource-record-sets --hosted-zone-id $R53_ZONE_ID --change-batch "file://$tmp" --output text 2>$null | Out-Null
        Remove-Item $tmp -ErrorAction SilentlyContinue
        Start-Sleep -Seconds 15
    }

    # 2026-11-09 fix -- the wildcard *.akwadona.com CNAME (Step 3) makes
    # auth.akwadona.com resolve to OUR distribution, so Cognito rejects the
    # custom domain ("points to another CloudFront distribution"). Remove the
    # wildcard, create the domain, then restore it together with the `auth`
    # record. www/tenants are unresolvable for ~2 minutes during this window.
    Write-Host "  Temporarily removing wildcard *.akwadona.com (Cognito anti-hijack check)..."
    # 2026-11-26 fix -- same escaping bug as Step 3: the JMESPath filter never
    # found the wildcard, so it was never removed and Cognito kept refusing.
    $wild = (aws route53 list-resource-record-sets --hosted-zone-id $R53_ZONE_ID `
        --query "ResourceRecordSets[?Type=='CNAME']" --output json 2>$null | ConvertFrom-Json) |
        Where-Object { $_.Name -eq '\052.akwadona.com.' -or $_.Name -eq '*.akwadona.com.' } | Select-Object -First 1
    if ($wild -and $wild.Type) {
        $wild.Name = '*.akwadona.com.'
        $delJson = @{ Changes = @(@{ Action = 'DELETE'; ResourceRecordSet = $wild }) } | ConvertTo-Json -Depth 10 -Compress
        $tmp = "$env:TEMP\akw-r53-delwild.json"
        $delJson | Out-File -Encoding ascii -FilePath $tmp
        aws route53 change-resource-record-sets --hosted-zone-id $R53_ZONE_ID --change-batch "file://$tmp" --output text 2>$null | Out-Null
        Remove-Item $tmp -ErrorAction SilentlyContinue
        Start-Sleep -Seconds 90
    }

    $certArn = $SITE_CERT_ARN       # the same issued certificate as the website (Step 1b)
    # DNS caches can keep the old answer for a few minutes: try up to 5 times, 60 s apart.
    # 2026-11-26 -- Cognito's error is now shown (it was hidden by 2>$null).
    $authCf = $null
    for ($try = 1; $try -le 5 -and -not $authCf; $try++) {
        $out = aws cognito-idp create-user-pool-domain `
            --user-pool-id $poolId `
            --domain auth.akwadona.com `
            --custom-domain-config CertificateArn=$certArn `
            --query "CloudFrontDomain" --output text 2>&1
        if ($LASTEXITCODE -eq 0 -and $out -and "$out" -ne 'None') {
            $authCf = "$out".Trim()
        } else {
            Write-Host "  Cognito said: $out" -ForegroundColor Yellow
            if ($try -lt 5) { Write-Host "  Attempt $try of 5 -- waiting 60 s..."; Start-Sleep -Seconds 60 }
        }
    }
    if ($authCf -and $authCf -ne 'None') {
        Write-Host "  Cognito domain created. Upserting 'auth' CNAME -> $authCf and restoring wildcard -> $cfDomain"
        $ok = Set-R53Records -Changes @(
            @{ Action = 'UPSERT'; ResourceRecordSet = @{ Name = 'auth.akwadona.com.'; Type = 'CNAME'; TTL = 300; ResourceRecords = @(@{ Value = $authCf }) } },
            @{ Action = 'UPSERT'; ResourceRecordSet = @{ Name = '*.akwadona.com.';    Type = 'CNAME'; TTL = 300; ResourceRecords = @(@{ Value = $cfDomain }) } }
        )
        if ($ok) { Write-Host "  auth.akwadona.com -> $authCf, *.akwadona.com -> $cfDomain (INSYNC)" -ForegroundColor Green }
    } else {
        Write-Host "  Domain creation failed. Restoring wildcard; create the Cognito domain manually (AKW-OPS-08 §6)." -ForegroundColor Red
        if ($wild -and $wild.Type) {
            Set-R53Records -Changes @(@{ Action = 'UPSERT'; ResourceRecordSet = @{ Name = '*.akwadona.com.'; Type = 'CNAME'; TTL = 300; ResourceRecords = @(@{ Value = $cfDomain }) } }) | Out-Null
        }
    }
}

# --- Step 6: CHECK the Cognito PreTokenGeneration V3 trigger -----------------
# 2026-11-26 fix -- this step used to CALL update-user-pool with only
# --lambda-config. AWS resets every setting not passed in that call to its
# default: MFA off, password policy back to 8 characters, threat protection
# off, device tracking off. CDK already attaches the trigger (core stack,
# cfnUserPool.lambdaConfig), so the step now only checks and never writes.
Write-Host ""
Write-Host "--- Step 6: Check Cognito PreTokenGeneration V3 trigger (read-only) ---" -ForegroundColor Cyan
if ($poolId -and $poolId -ne 'None') {
    $trig = aws cognito-idp describe-user-pool --user-pool-id $poolId `
        --query "UserPool.LambdaConfig.PreTokenGenerationConfig.LambdaVersion" --output text 2>$null
    $mfa  = aws cognito-idp describe-user-pool --user-pool-id $poolId --query "UserPool.MfaConfiguration" --output text 2>$null
    if ($trig -eq 'V3_0') { Write-Host "  Trigger attached (V3_0). MFA setting: $mfa" -ForegroundColor Green }
    else { Write-Host "  Trigger NOT attached ($trig). Re-run: npx cdk deploy AkwadonaCoreStack -c siteCertArn=$SITE_CERT_ARN" -ForegroundColor Red }
} else {
    Write-Host "  Skipped (pool not found)." -ForegroundColor Yellow
}

# --- Step 7: Patch frontend config with new IDs from stack outputs -----------
Write-Host ""
Write-Host "--- Step 7: Patch frontend config files with new IDs ---" -ForegroundColor Cyan
$newPool   = Get-StackOutput 'UserPoolId'
$newClient = Get-StackOutput 'AppClientId'
$newApi    = Get-StackOutput 'ApiUrl'

if ($newPool -and $newClient -and $newApi) {
    # app.config.ts -- pool id (authority + issuer + jwks) and clientId
    $f = "$APP_FOLDER\src\app.config.ts"
    $c = Get-Content -Raw $f
    $c = $c -replace 'us-east-1_[A-Za-z0-9]+', $newPool
    $c = $c -replace "clientId:\s*'[a-z0-9]+'", "clientId: '$newClient'"
    Set-Content -Path $f -Value $c -Encoding UTF8 -NoNewline
    Write-Host "  Patched src/app.config.ts (pool=$newPool client=$newClient)"

    # cognito-auth.service.ts -- CLIENT_ID
    $f = "$APP_FOLDER\src\app\services\cognito-auth.service.ts"
    $c = Get-Content -Raw $f
    $c = $c -replace "const CLIENT_ID = '[a-z0-9]+';", "const CLIENT_ID = '$newClient';"
    Set-Content -Path $f -Value $c -Encoding UTF8 -NoNewline
    Write-Host "  Patched src/app/services/cognito-auth.service.ts"

    # services/config.ts -- apiBaseUrl
    $f = "$APP_FOLDER\src\app\services\config.ts"
    $c = Get-Content -Raw $f
    $c = $c -replace "apiBaseUrl = 'https://[a-z0-9]+\.execute-api\.us-east-1\.amazonaws\.com'", "apiBaseUrl = '$newApi'"
    Set-Content -Path $f -Value $c -Encoding UTF8 -NoNewline
    Write-Host "  Patched src/app/services/config.ts (api=$newApi)"

    # services/portal-config.ts -- patient portal app client (separate user pool)
    $newPatientClient = Get-StackOutput 'PatientClientId'
    $f = "$APP_FOLDER\src\app\services\portal-config.ts"
    if ($newPatientClient -and (Test-Path $f)) {
        $c = Get-Content -Raw $f
        $c = $c -replace "clientId: '[A-Za-z0-9_]+'", "clientId: '$newPatientClient'"
        Set-Content -Path $f -Value $c -Encoding UTF8 -NoNewline
        Write-Host "  Patched src/app/services/portal-config.ts (patient client=$newPatientClient)"
    } else {
        Write-Host "  Patient portal client id not found -- set it in src/app/services/portal-config.ts" -ForegroundColor Yellow
    }
} else {
    Write-Host "  Could not read stack outputs -- patch configs manually!" -ForegroundColor Red
}

# --- Step 8: Create operator user --------------------------------------------
Write-Host ""
Write-Host "--- Step 8: Create operator user '$OPERATOR_USER' ---" -ForegroundColor Cyan
$existing = aws cognito-idp admin-get-user --user-pool-id $poolId --username $OPERATOR_USER 2>$null
if ($existing) {
    Write-Host "  Operator user already exists. Skipping."
} else {
    $OPERATOR_PASS = $env:AKW_OPERATOR_PASS
    if (-not $OPERATOR_PASS) {
        $sec = Read-Host "  New password for operator '$OPERATOR_USER' (12+ chars, upper, lower, digit, symbol)" -AsSecureString
        $OPERATOR_PASS = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec))
    }
    aws cognito-idp admin-create-user `
        --user-pool-id $poolId `
        --username $OPERATOR_USER `
        --user-attributes "Name=email,Value=$OPERATOR_EMAIL" "Name=email_verified,Value=true" "Name=name,Value=$OPERATOR_NAME" "Name=custom:tenantId,Value=OPERATOR" `
        --message-action SUPPRESS 2>$null | Out-Null
    aws cognito-idp admin-set-user-password `
        --user-pool-id $poolId `
        --username $OPERATOR_USER `
        --password $OPERATOR_PASS `
        --permanent 2>$null | Out-Null
    if ($LASTEXITCODE -ne 0) { Write-Host "  Password was refused (too weak?). Set it in the console or with admin-set-user-password." -ForegroundColor Red }
    $OPERATOR_PASS = $null
    aws cognito-idp admin-add-user-to-group `
        --user-pool-id $poolId `
        --username $OPERATOR_USER `
        --group-name Operator 2>$null | Out-Null
    Write-Host "  Created + password set + added to Operator group."
}

# --- Step 9: Rebuild + ship Angular frontend ---------------------------------
Write-Host ""
Write-Host "--- Step 9: Build + ship Angular frontend ---" -ForegroundColor Cyan
Push-Location $APP_FOLDER
npm run build -- --configuration=production

if (Test-Path $FRONTEND_DIST) {
    $bucketOutput = Get-StackOutput 'S3BucketName'
    if ($bucketOutput -and $bucketOutput -ne 'None') {
        Write-Host "  s3 sync -> $bucketOutput"
        aws s3 sync $FRONTEND_DIST "s3://$bucketOutput" --delete
    }
    if ($distId -and $distId -ne 'None') {
        Write-Host "  Invalidating CloudFront $distId"
        aws cloudfront create-invalidation --distribution-id $distId --paths "/*" --query "Invalidation.Id" --output text
    }
} else {
    Write-Host "  Build output not found ($FRONTEND_DIST). Skipped ship." -ForegroundColor Yellow
}
Pop-Location

# --- Summary -----------------------------------------------------------------
Write-Host ""
Write-Host "=== Recover complete ===" -ForegroundColor Green
Write-Host "Finished at $(Get-Date -Format 'HH:mm:ss')."
Write-Host ""
Write-Host "Stack outputs:" -ForegroundColor Cyan
foreach ($st in $STACKS) { aws cloudformation describe-stacks --stack-name $st --query "Stacks[0].Outputs" --output table }
Write-Host ""
Write-Host "Next steps:" -ForegroundColor Cyan
Write-Host "  1. Wait ~2 min for the CloudFront invalidation, then sign in at"
Write-Host "     https://www.akwadona.com  as '$OPERATOR_USER' (the password you set)."
Write-Host "     TIP: first attempt within 5 min of deploy may 504 until the"
Write-Host "     pre-token warmer fires. Use a fresh InPrivate window if the"
Write-Host "     service worker serves a stale bundle (Clear site data)."
Write-Host "  2. Onboard tenants via the operator wizard (AKW-OPS-08-Operations-Runbook.md)."
Write-Host "  3. Cognito custom domain takes ~5 min to go ACTIVE:"
Write-Host "     aws cognito-idp describe-user-pool-domain --domain auth.akwadona.com --query DomainDescription.Status --output text"
Write-Host "  4. The alarm topic is new: click 'Confirm subscription' in the AWS e-mail."
Write-Host "  5. DKIM should say SUCCESS (if FAILED, run .\scripts\restore-dkim.ps1):"
Write-Host "     aws sesv2 get-email-identity --email-identity akwadona.com --query DkimAttributes.Status --output text"
