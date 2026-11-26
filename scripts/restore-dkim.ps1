# Repair SES DKIM for akwadona.com (2026-11-26). Safe to run more than once.
#
# DKIM is the signature that tells Gmail and Outlook an e-mail from
# noreply@akwadona.com is really from us. SES checks three CNAME records in
# Route 53. recover.ps1 (first version of the 2026-11-26 fix) deleted them;
# SES noticed and set DKIM to FAILED. AWS: "If your DKIM setup is revoked, you
# must restart the DKIM set-up procedure from the beginning."
#
# What this does:
#   1. If DKIM is FAILED (or not set up), restart Easy DKIM in SES.
#   2. Read the CURRENT three tokens from SES (they may be new after a restart).
#   3. Upsert the three CNAME records in Route 53.
#   4. Show the status. PENDING is normal for minutes up to a few hours; then SUCCESS.
#
#   .\scripts\restore-dkim.ps1

$R53_ZONE_ID = 'Z07074793TXLIBMDZZY3I'
$DOMAIN      = 'akwadona.com'

$status = aws sesv2 get-email-identity --email-identity $DOMAIN --query "DkimAttributes.Status" --output text
Write-Host "DKIM status before: $status"
if ($status -eq 'FAILED' -or $status -eq 'NOT_STARTED' -or -not $status -or $status -eq 'None') {
    Write-Host "Restarting Easy DKIM for $DOMAIN..."
    # Easy DKIM needs the key length (2048-bit is the current SES default).
    aws sesv2 put-email-identity-dkim-signing-attributes --email-identity $DOMAIN `
        --signing-attributes-origin AWS_SES --signing-attributes NextSigningKeyLength=RSA_2048_BIT `
        --query "DkimStatus" --output text
    Start-Sleep -Seconds 5
}

$tokens = aws sesv2 get-email-identity --email-identity $DOMAIN --query "DkimAttributes.Tokens" --output json | ConvertFrom-Json
if (-not $tokens -or @($tokens).Count -lt 1) { Write-Host "SES returned no DKIM tokens. Stop and send me this output." -ForegroundColor Red; exit 1 }

$changes = @()
foreach ($t in @($tokens)) {
    Write-Host "  $t._domainkey.$DOMAIN -> $t.dkim.amazonses.com"
    $changes += @{
        Action = 'UPSERT'
        ResourceRecordSet = @{
            Name = "$t._domainkey.$DOMAIN."
            Type = 'CNAME'
            TTL  = 1800
            ResourceRecords = @(@{ Value = "$t.dkim.amazonses.com" })
        }
    }
}
$tmp = "$env:TEMP\akw-dkim.json"
(@{ Changes = $changes } | ConvertTo-Json -Depth 10 -Compress) | Out-File -Encoding ascii -FilePath $tmp
$id = aws route53 change-resource-record-sets --hosted-zone-id $R53_ZONE_ID --change-batch "file://$tmp" --query "ChangeInfo.Id" --output text
Remove-Item $tmp -ErrorAction SilentlyContinue
Write-Host "Route 53 change: $id"

Start-Sleep -Seconds 10
$after = aws sesv2 get-email-identity --email-identity $DOMAIN --query "DkimAttributes.Status" --output text
Write-Host "DKIM status now: $after   (PENDING is fine; check again later -- it should become SUCCESS)"
Write-Host "Check later with: aws sesv2 get-email-identity --email-identity $DOMAIN --query DkimAttributes.Status --output text"
