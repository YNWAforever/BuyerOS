[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'

$repoRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$target = (Resolve-Path -LiteralPath (Join-Path $repoRoot 'scripts/studio-pilot-launch-check.ps1')).Path
$shell = (Get-Process -Id $PID).Path
if ([string]::IsNullOrWhiteSpace($shell)) { throw 'Could not resolve the current PowerShell host.' }

$managed = @(
    'STUDIO_PILOT_HOSTED', 'STUDIO_PILOT_LEGACY_SAMPLE', 'STUDIO_PILOT_GO', 'STUDIO_PILOT_WORKER',
    'STUDIO_PILOT_OIDC_PROVIDER', 'STUDIO_PILOT_OIDC_ISSUER',
    'STUDIO_PILOT_OIDC_AUTHORIZATION_ENDPOINT', 'STUDIO_PILOT_OIDC_TOKEN_ENDPOINT',
    'STUDIO_PILOT_OIDC_JWKS_URI', 'STUDIO_PILOT_OIDC_JWKS', 'STUDIO_PILOT_OIDC_CLIENT_ID',
    'STUDIO_PILOT_OIDC_CLIENT_SECRET', 'STUDIO_PILOT_OIDC_AUDIENCE',
    'STUDIO_PILOT_OIDC_ALLOW_LOOPBACK', 'STUDIO_PILOT_PUBLIC_URL', 'STUDIO_PILOT_MAIL_MODE',
    'STUDIO_PILOT_MAIL_KEY', 'STUDIO_PILOT_MAIL_FROM', 'STUDIO_PILOT_DSN',
    'STUDIO_PILOT_WORKER_DSN', 'STUDIO_PILOT_SETUP_DSN', 'STUDIO_PILOT_BACKUP_DESTINATION',
    'BUYEROS_STUDIO_PILOT'
)
$original = @{}
foreach ($name in $managed) { $original[$name] = [Environment]::GetEnvironmentVariable($name) }

$backupDirectory = [IO.Path]::GetTempPath().TrimEnd([IO.Path]::DirectorySeparatorChar, [IO.Path]::AltDirectorySeparatorChar)
if (-not (Test-Path -LiteralPath $backupDirectory -PathType Container)) { throw 'A local temporary directory is required.' }

$fakeAppValue = 'fake-value-app-001'
$fakeWorkerValue = 'fake-value-worker-002'
$fakeMailKey = 'fake-mail-key-sentinel'
$databaseName = 'buyeros_test_studio_pilot_launch'
$base = @{
    STUDIO_PILOT_HOSTED = '1'
    STUDIO_PILOT_LEGACY_SAMPLE = '0'
    STUDIO_PILOT_GO = '0'
    STUDIO_PILOT_WORKER = '1'
    STUDIO_PILOT_OIDC_PROVIDER = 'Fake OIDC'
    STUDIO_PILOT_OIDC_ISSUER = 'https://id.example.test/issuer'
    STUDIO_PILOT_OIDC_AUTHORIZATION_ENDPOINT = 'https://id.example.test/authorize'
    STUDIO_PILOT_OIDC_TOKEN_ENDPOINT = 'https://id.example.test/token'
    STUDIO_PILOT_OIDC_JWKS_URI = 'https://id.example.test/jwks'
    STUDIO_PILOT_OIDC_CLIENT_ID = 'fake-client-id-sentinel'
    STUDIO_PILOT_PUBLIC_URL = 'https://pilot.example.test'
    STUDIO_PILOT_MAIL_MODE = 'resend'
    STUDIO_PILOT_MAIL_KEY = $fakeMailKey
    STUDIO_PILOT_MAIL_FROM = 'BuyerOS <pilot@example.test>'
    STUDIO_PILOT_DSN = "postgresql://studio_pilot_app_local:${fakeAppValue}@127.0.0.1:55223/$databaseName"
    STUDIO_PILOT_WORKER_DSN = "postgresql://studio_pilot_worker_local:${fakeWorkerValue}@127.0.0.1:55223/$databaseName"
    STUDIO_PILOT_BACKUP_DESTINATION = $backupDirectory
}

function Set-TestEnvironment {
    param([System.Collections.IDictionary]$Values)
    foreach ($name in $managed) { [Environment]::SetEnvironmentVariable($name, $null) }
    foreach ($key in $Values.Keys) {
        $value = $Values[$key]
        if ($null -ne $value) { [Environment]::SetEnvironmentVariable($key, [string]$value) }
    }
}

function Invoke-Preflight {
    param(
        [System.Collections.IDictionary]$Overrides = @{},
        [string[]]$Remove = @(),
        [switch]$TextOnly
    )
    $values = @{}
    foreach ($key in $base.Keys) { $values[$key] = $base[$key] }
    foreach ($key in $Overrides.Keys) { $values[$key] = $Overrides[$key] }
    foreach ($key in $Remove) { $values.Remove($key) }
    Set-TestEnvironment $values
    $arguments = @('-NoLogo', '-NoProfile', '-NonInteractive', '-File', $target)
    if (-not $TextOnly) { $arguments += '-Json' }
    $output = & $shell @arguments 2>&1
    $code = $LASTEXITCODE
    $text = (($output | ForEach-Object { [string]$_ }) -join "`n").Trim()
    $json = $null
    if (-not $TextOnly) {
        try { $json = $text | ConvertFrom-Json -ErrorAction Stop } catch { $json = $null }
    }
    return [pscustomobject]@{ Code = $code; Text = $text; Json = $json }
}

function Assert-That {
    param([bool]$Condition, [string]$Message)
    if (-not $Condition) { throw $Message }
}

function Get-CheckResult {
    param($Result, [string]$Name)
    if ($null -eq $Result.Json) { throw 'The preflight did not return valid JSON.' }
    $matches = @($Result.Json.checks | Where-Object { $_.name -eq $Name })
    if ($matches.Count -ne 1) { throw "Expected exactly one check named $Name." }
    return $matches[0]
}

function Assert-Check {
    param($Result, [string]$Name, [bool]$Expected)
    $check = Get-CheckResult $Result $Name
    Assert-That ([bool]$check.ok -eq $Expected) "Check $Name expected $Expected but was $($check.ok)."
}

function Assert-NoLeak {
    param($Result)
    $sentinels = @(
        $fakeAppValue, $fakeWorkerValue, $fakeMailKey,
        'fake-userinfo-user', 'fake-value-userinfo-003', 'fake-public-kid-sentinel',
        'not-json-sentinel', 'fake-secret-query', 'fake-value-admin-004',
        'example.test', $databaseName, 'fake-client-id-sentinel'
    )
    foreach ($sentinel in $sentinels) {
        if ($Result.Text.Contains($sentinel, [StringComparison]::Ordinal)) {
            throw 'The preflight output echoed a fake input value.'
        }
    }
}

$script:passed = 0
$script:failed = [System.Collections.Generic.List[string]]::new()

function Test-Case {
    param([string]$Name, [scriptblock]$Body)
    try {
        & $Body
        $script:passed++
        Write-Host "PASS $Name"
    } catch {
        $script:failed.Add("${Name}: $($_.Exception.Message)")
        Write-Host "FAIL $Name"
    }
}

try {
    $source = Get-Content -LiteralPath $target -Raw
    foreach ($forbidden in @('Invoke-WebRequest', 'Invoke-RestMethod', 'Start-Process', 'New-Item', 'Remove-Item', 'Set-Content')) {
        if ($source.Contains($forbidden, [StringComparison]::Ordinal)) {
            throw "The preflight must stay read-only; found $forbidden."
        }
    }

    Test-Case 'valid staging URI configuration is ready and output is safe' {
        $result = Invoke-Preflight
        Assert-That ($result.Code -eq 0) 'Expected exit code 0.'
        Assert-That ($result.Json.ready -eq $true) 'Expected a ready result.'
        Assert-That ($result.Json.passed -eq $result.Json.total) 'Expected all checks to pass.'
        foreach ($name in @(
            'hosted_mode', 'clean_tenant', 'no_live_go', 'worker_enabled', 'no_oidc_loopback',
            'public_url', 'mail_mode', 'web_dsn', 'worker_dsn', 'same_staging_database',
            'separate_service_credentials', 'backup_destination_configured'
        )) { Assert-Check $result $name $true }
        Assert-NoLeak $result
    }

    Test-Case 'keyword-value DSNs keep the same pinned role and database constraints' {
        $result = Invoke-Preflight @{
            STUDIO_PILOT_DSN = "host=127.0.0.1 port=55223 dbname=$databaseName user=studio_pilot_app_local password=${fakeAppValue}"
            STUDIO_PILOT_WORKER_DSN = "user=studio_pilot_worker_local host=127.0.0.1 dbname=$databaseName port=55223 password=${fakeWorkerValue}"
        }
        Assert-That ($result.Code -eq 0) 'Expected keyword-value DSNs to pass.'
        Assert-That ($result.Json.ready -eq $true) 'Expected ready for keyword-value DSNs.'
        Assert-NoLeak $result
    }

    Test-Case 'offline human cohort databases cannot be used as staging' {
        $result = Invoke-Preflight @{
            STUDIO_PILOT_DSN = "host=127.0.0.1 port=55223 dbname=buyeros_test_studio_pilot_cohort_demo27 user=studio_pilot_app_local password=${fakeAppValue}"
            STUDIO_PILOT_WORKER_DSN = "user=studio_pilot_worker_local host=127.0.0.1 dbname=buyeros_test_studio_pilot_cohort_demo27 port=55223 password=${fakeWorkerValue}"
        }
        Assert-That ($result.Code -eq 1) 'Expected cohort staging to be blocked.'
        foreach ($name in @('web_dsn', 'worker_dsn', 'same_staging_database')) { Assert-Check $result $name $false }
        Assert-NoLeak $result
    }

    Test-Case 'pinned public JWKS is accepted without an HTTPS JWKS URI' {
        $pinned = '{"keys":[{"kty":"RSA","kid":"fake-public-kid-sentinel","n":"fake","e":"AQAB"}]}'
        $result = Invoke-Preflight -Overrides @{ STUDIO_PILOT_OIDC_JWKS = $pinned } -Remove @('STUDIO_PILOT_OIDC_JWKS_URI')
        Assert-That ($result.Code -eq 0) 'Expected pinned JWKS to pass.'
        Assert-Check $result 'oidc_jwks' $true
        Assert-NoLeak $result
    }

    Test-Case 'invalid pinned JWKS is blocked without echoing its value' {
        $result = Invoke-Preflight -Overrides @{ STUDIO_PILOT_OIDC_JWKS = 'not-json-sentinel' } -Remove @('STUDIO_PILOT_OIDC_JWKS_URI')
        Assert-That ($result.Code -eq 1) 'Expected invalid pinned JWKS to block.'
        Assert-Check $result 'oidc_jwks' $false
        Assert-NoLeak $result
    }

    Test-Case 'hosted mode worker mail and spending flags are required' {
        $result = Invoke-Preflight @{ STUDIO_PILOT_HOSTED = '0' }
        Assert-Check $result 'hosted_mode' $false
        $result = Invoke-Preflight -Remove @('STUDIO_PILOT_WORKER')
        Assert-Check $result 'worker_enabled' $false
        $result = Invoke-Preflight @{ STUDIO_PILOT_MAIL_MODE = 'capture' }
        Assert-Check $result 'mail_mode' $false
        $result = Invoke-Preflight @{ STUDIO_PILOT_GO = '1' }
        Assert-Check $result 'no_live_go' $false
        $result = Invoke-Preflight @{ STUDIO_PILOT_GO = ' ' }
        Assert-Check $result 'no_live_go' $false
        $result = Invoke-Preflight @{ STUDIO_PILOT_LEGACY_SAMPLE = '1' }
        Assert-Check $result 'clean_tenant' $false
        Assert-That ($result.Code -eq 1) 'Expected blocked launch flags.'
    }

    Test-Case 'public URL must be a strict lowercase external HTTPS origin' {
        foreach ($value in @(
            'http://pilot.example.test',
            'https://Pilot.example.test',
            'https://pilot.example.test/',
            'https://pilot.example.test/path',
            'https://pilot.example.test:443',
            'https://fake-userinfo-user:fake-value-userinfo-003@pilot.example.test',
            'https://localhost',
            'https://sub.localhost',
            'https://127.0.0.1',
            'https://pilot.local',
            'https://pilot.example.123'
        )) {
            $result = Invoke-Preflight @{ STUDIO_PILOT_PUBLIC_URL = $value }
            Assert-That ($result.Code -eq 1) 'Expected an invalid public URL to block.'
            Assert-Check $result 'public_url' $false
            Assert-NoLeak $result
        }
    }

    Test-Case 'OIDC endpoints reject HTTP loopback userinfo custom ports and loopback opt-in' {
        $result = Invoke-Preflight @{ STUDIO_PILOT_OIDC_ISSUER = 'http://id.example.test/issuer' }
        Assert-Check $result 'oidc_issuer' $false
        $result = Invoke-Preflight @{ STUDIO_PILOT_OIDC_ISSUER = 'https://127.0.0.1:55225' }
        Assert-Check $result 'oidc_issuer' $false
        $result = Invoke-Preflight @{ STUDIO_PILOT_OIDC_AUTHORIZATION_ENDPOINT = 'https://fake-userinfo-user:fake-value-userinfo-003@id.example.test/authorize' }
        Assert-Check $result 'oidc_authorization' $false
        $result = Invoke-Preflight @{ STUDIO_PILOT_OIDC_TOKEN_ENDPOINT = 'https://id.example.test:8443/token' }
        Assert-Check $result 'oidc_token' $false
        $result = Invoke-Preflight @{
            STUDIO_PILOT_OIDC_ALLOW_LOOPBACK = '1'
            STUDIO_PILOT_OIDC_ISSUER = 'http://127.0.0.1:55225'
        }
        Assert-Check $result 'no_oidc_loopback' $false
        Assert-Check $result 'oidc_issuer' $false
        Assert-NoLeak $result
    }

    Test-Case 'DSNs require distinct local staging logins and one dedicated database' {
        $validWorker = $base.STUDIO_PILOT_WORKER_DSN
        $cases = @(
            @{ Overrides = @{ STUDIO_PILOT_WORKER_DSN = "postgresql://studio_pilot_app_local:${fakeWorkerValue}@127.0.0.1:55223/$databaseName" }; Check = 'worker_dsn' },
            @{ Overrides = @{ STUDIO_PILOT_DSN = "postgresql://postgres:fake-value-admin-004@127.0.0.1:55223/$databaseName" }; Check = 'web_dsn' },
            @{ Overrides = @{ STUDIO_PILOT_DSN = "postgresql://studio_pilot_app_local:${fakeAppValue}@db.example.test:55223/$databaseName" }; Check = 'web_dsn' },
            @{ Overrides = @{ STUDIO_PILOT_DSN = "postgresql://studio_pilot_app_local:${fakeAppValue}@127.0.0.1:5432/$databaseName" }; Check = 'web_dsn' },
            @{ Overrides = @{ STUDIO_PILOT_DSN = "postgresql://studio_pilot_app_local:${fakeAppValue}@127.0.0.1:55223/buyeros_test_studio_pilot" }; Check = 'web_dsn' },
            @{ Overrides = @{ STUDIO_PILOT_DSN = "postgresql://studio_pilot_app_local:${fakeAppValue}@127.0.0.1:55223/buyeros_prod" }; Check = 'web_dsn' },
            @{ Overrides = @{ STUDIO_PILOT_DSN = "postgresql://studio_pilot_app_local:${fakeAppValue}@127.0.0.1:55223/buyeros_test_studio_pilot_launch?sslmode=require" }; Check = 'web_dsn' },
            @{ Overrides = @{ STUDIO_PILOT_WORKER_DSN = "postgresql://studio_pilot_worker_local:${fakeWorkerValue}@127.0.0.1:55223/buyeros_test_studio_pilot_other" }; Check = 'same_staging_database' },
            @{ Overrides = @{ STUDIO_PILOT_WORKER_DSN = "host=127.0.0.1 hostaddr=127.0.0.1 port=55223 dbname=$databaseName user=studio_pilot_worker_local password=${fakeWorkerValue}" }; Check = 'worker_dsn' }
        )
        foreach ($case in $cases) {
            $result = Invoke-Preflight $case.Overrides
            Assert-That ($result.Code -eq 1) 'Expected invalid DSN to block.'
            Assert-Check $result $case.Check $false
            Assert-NoLeak $result
        }
        $sameLogin = Invoke-Preflight @{
            STUDIO_PILOT_DSN = $validWorker
            STUDIO_PILOT_WORKER_DSN = $validWorker
        }
        Assert-Check $sameLogin 'separate_service_credentials' $false
    }

    Test-Case 'backup destination is configuration only and must be outside the checkout' {
        $inside = Invoke-Preflight @{ STUDIO_PILOT_BACKUP_DESTINATION = $repoRoot }
        Assert-Check $inside 'backup_destination_configured' $false
        $missing = Join-Path $backupDirectory 'buyeros-fake-missing-backup-directory-sentinel'
        $absent = Invoke-Preflight @{ STUDIO_PILOT_BACKUP_DESTINATION = $missing }
        Assert-Check $absent 'backup_destination_configured' $false
        $configured = Invoke-Preflight
        Assert-Check $configured 'backup_destination_configured' $true
        $check = Get-CheckResult $configured 'backup_destination_configured'
        Assert-That ($check.detail -match 'operator proof') 'Backup check must state that operator proof remains required.'
        Assert-That ($configured.Json.note -match 'does not prove') 'Summary must not overclaim external proof.'
    }

    Test-Case 'missing hosted configuration remains blocked' {
        $result = Invoke-Preflight -Remove @($base.Keys)
        Assert-That ($result.Code -eq 1) 'Expected missing hosted configuration to block.'
        Assert-That ($result.Json.ready -eq $false) 'Expected not ready.'
        Assert-Check $result 'hosted_mode' $false
        Assert-Check $result 'worker_enabled' $false
        Assert-Check $result 'web_dsn' $false
        Assert-NoLeak $result
    }

    Test-Case 'hostile fake values are never echoed in JSON or table output' {
        $hostile = @{
            STUDIO_PILOT_PUBLIC_URL = 'https://fake-userinfo-user:fake-value-userinfo-003@pilot.example.test'
            STUDIO_PILOT_OIDC_ISSUER = 'https://fake-userinfo-user:fake-value-userinfo-003@id.example.test/issuer'
            STUDIO_PILOT_DSN = "postgresql://fake-userinfo-user:${fakeAppValue}@db.example.test:55223/fake_db?fake-secret-query"
            STUDIO_PILOT_WORKER_DSN = "postgresql://studio_pilot_worker_local:${fakeWorkerValue}@127.0.0.1:55223/fake-prod-db"
            STUDIO_PILOT_OIDC_JWKS_URI = ''
            STUDIO_PILOT_OIDC_JWKS = 'not-json-sentinel'
        }
        $jsonResult = Invoke-Preflight $hostile
        Assert-That ($jsonResult.Code -eq 1) 'Expected hostile configuration to block.'
        Assert-NoLeak $jsonResult
        $textResult = Invoke-Preflight $hostile -TextOnly
        Assert-That ($textResult.Code -eq 1) 'Expected hostile configuration to block in table mode.'
        Assert-NoLeak $textResult
    }
} finally {
    foreach ($name in $managed) { [Environment]::SetEnvironmentVariable($name, $original[$name]) }
}

Write-Host "Launch-check tests: $script:passed passed, $($script:failed.Count) failed"
if ($script:failed.Count -gt 0) {
    foreach ($failure in $script:failed) { Write-Host "FAILED $failure" }
    exit 1
}
