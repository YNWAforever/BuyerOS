[CmdletBinding()]
param([switch]$Json)
$ErrorActionPreference = 'Stop'
$checks = [System.Collections.Generic.List[object]]::new()

function Add-Check {
    param([string]$Name, [bool]$Ok, [string]$Detail)
    $checks.Add([pscustomobject]@{ name = $Name; ok = $Ok; detail = $Detail })
}

function Get-EnvValue {
    param([string]$Name)
    return [Environment]::GetEnvironmentVariable($Name)
}

function Test-HasValue {
    param([string]$Name)
    return -not [string]::IsNullOrWhiteSpace((Get-EnvValue $Name))
}

function Test-ExactValue {
    param([string]$Name, [string]$Value)
    return ((Get-EnvValue $Name) -ceq $Value)
}

function Test-UnsetOrZero {
    param([string]$Name)
    $raw = Get-EnvValue $Name
    return ($null -eq $raw -or $raw -ceq '' -or $raw -ceq '0')
}

function Test-PublicFqdn {
    param([string]$HostName)
    if ([string]::IsNullOrEmpty($HostName) -or $HostName.Length -gt 253) { return $false }
    if ($HostName -cnotmatch '^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.[a-z]{2,}$') { return $false }
    foreach ($suffix in @('.localhost', '.local', '.internal', '.localdomain', '.home.arpa')) {
        if ($HostName.EndsWith($suffix, [StringComparison]::Ordinal)) { return $false }
    }
    return $true
}

function Test-PublicOrigin {
    param([string]$Name)
    $raw = Get-EnvValue $Name
    if ([string]::IsNullOrEmpty($raw)) { return $false }
    $match = [regex]::Match($raw, '^https://([a-z0-9.-]+)$')
    if (-not $match.Success) { return $false }
    return Test-PublicFqdn $match.Groups[1].Value
}

function Test-ExternalHttpsUrl {
    param([string]$Name)
    $raw = Get-EnvValue $Name
    if ([string]::IsNullOrWhiteSpace($raw)) { return $false }
    if ($raw -cne $raw.Trim()) { return $false }
    try {
        [uri]$uri = $null
        if (-not [Uri]::TryCreate($raw, [UriKind]::Absolute, [ref]$uri)) { return $false }
        if ($uri.Scheme -cne 'https') { return $false }
        if (-not [string]::IsNullOrEmpty($uri.UserInfo)) { return $false }
        if (-not [string]::IsNullOrEmpty($uri.Query)) { return $false }
        if (-not [string]::IsNullOrEmpty($uri.Fragment)) { return $false }
        if (-not $uri.IsDefaultPort) { return $false }
        if ($uri.Host.EndsWith('.')) { return $false }
        return Test-PublicFqdn ($uri.Host.ToLowerInvariant())
    } catch { return $false }
}

function Test-BoundedText {
    param([string]$Name, [int]$MaxLength)
    $raw = Get-EnvValue $Name
    if ([string]::IsNullOrWhiteSpace($raw)) { return $false }
    $value = $raw.Trim()
    if ($value.Length -lt 1 -or $value.Length -gt $MaxLength) { return $false }
    return ($value -notmatch '[\x00-\x1f\x7f]')
}

function Test-PinnedJwks {
    $raw = Get-EnvValue 'STUDIO_PILOT_OIDC_JWKS'
    if ([string]::IsNullOrWhiteSpace($raw) -or $raw.Length -gt 1000000) { return $false }
    try {
        $document = $raw | ConvertFrom-Json -Depth 32 -ErrorAction Stop
        if ($null -eq $document) { return $false }
        $keys = $null
        if ($document -is [System.Array]) {
            $keys = $document
        } elseif ($document.PSObject.Properties['keys']) {
            $keys = $document.keys
        }
        return (($keys -is [System.Collections.IList]) -and ($keys.Count -gt 0))
    } catch { return $false }
}

function Test-MailFrom {
    $raw = Get-EnvValue 'STUDIO_PILOT_MAIL_FROM'
    if ([string]::IsNullOrWhiteSpace($raw)) { return $false }
    $value = $raw.Trim()
    if ($value.Length -gt 320 -or $value -match '[\x00-\x1f\x7f]') { return $false }
    $domain = $null
    if ($value -match '^[^@\s<>]+@([^@\s<>]+)$') {
        $domain = $Matches[1]
    } elseif ($value -match '<[^@\s<>]+@([^@\s<>]+)>\s*$') {
        $domain = $Matches[1]
    } else {
        return $false
    }
    return Test-PublicFqdn ($domain.ToLowerInvariant())
}

function ConvertFrom-ConninfoValue {
    param([string]$Value)
    if ($Value.Length -ge 2 -and (($Value[0] -eq "'" -and $Value[$Value.Length - 1] -eq "'") -or
            ($Value[0] -eq '"' -and $Value[$Value.Length - 1] -eq '"'))) {
        $inner = $Value.Substring(1, $Value.Length - 2)
        $output = [Text.StringBuilder]::new()
        for ($index = 0; $index -lt $inner.Length; $index++) {
            if ($inner[$index] -eq '\' -and $index + 1 -lt $inner.Length) {
                $index++
                [void]$output.Append($inner[$index])
            } else {
                [void]$output.Append($inner[$index])
            }
        }
        return $output.ToString()
    }
    return $Value
}

function Get-DsnInfo {
    param([string]$Raw)
    $invalid = [pscustomobject]@{ Valid = $false; Host = ''; Port = 0; Database = ''; User = '' }
    try {
        if ([string]::IsNullOrWhiteSpace($Raw)) { return $invalid }
        if ($Raw.Length -gt 4096 -or $Raw -match '[\x00-\x1f\x7f]') { return $invalid }
        if ($Raw.Contains('?') -or $Raw.Contains('#')) { return $invalid }
        $user = ''
        $hostName = ''
        $port = 0
        $database = ''

        if ($Raw -match '^(?i:postgres(?:ql)?)://') {
            [uri]$uri = $null
            if (-not [Uri]::TryCreate($Raw, [UriKind]::Absolute, [ref]$uri)) { return $invalid }
            if (@('postgres', 'postgresql') -notcontains $uri.Scheme.ToLowerInvariant()) { return $invalid }
            if (-not [string]::IsNullOrEmpty($uri.Query) -or -not [string]::IsNullOrEmpty($uri.Fragment)) { return $invalid }
            $info = $uri.UserInfo
            if ([string]::IsNullOrEmpty($info)) { return $invalid }
            $colon = $info.IndexOf(':')
            if ($colon -eq 0) { return $invalid }
            $userPart = if ($colon -lt 0) { $info } else { $info.Substring(0, $colon) }
            $user = [Uri]::UnescapeDataString($userPart)
            if ($colon -ge 0) {
                $password = [Uri]::UnescapeDataString($info.Substring($colon + 1))
                if ($password -match '[\x00-\x1f\x7f]') { return $invalid }
            }
            if ([string]::IsNullOrEmpty($user) -or $user -match '[\x00-\x1f\x7f]') { return $invalid }
            $hostName = $uri.Host
            $port = $uri.Port
            $path = $uri.AbsolutePath
            if ([string]::IsNullOrEmpty($path) -or -not $path.StartsWith('/')) { return $invalid }
            $encodedDatabase = $path.Substring(1)
            if ($encodedDatabase.Contains('/')) { return $invalid }
            $database = [Uri]::UnescapeDataString($encodedDatabase)
        } else {
            $parameters = @{}
            $tokenPattern = [regex]'([A-Za-z_]+)\s*=\s*(''(?:[^''\\]|\\.)*''|"(?:[^"\\]|\\.)*"|[^\s]+)'
            $text = $Raw.Trim()
            $position = 0
            foreach ($match in $tokenPattern.Matches($text)) {
                if ($text.Substring($position, $match.Index - $position).Trim().Length -ne 0) { return $invalid }
                $key = $match.Groups[1].Value.ToLowerInvariant()
                if ($parameters.ContainsKey($key)) { return $invalid }
                $value = ConvertFrom-ConninfoValue $match.Groups[2].Value
                if ($value -match '[\x00-\x1f\x7f]') { return $invalid }
                $parameters[$key] = $value
                $position = $match.Index + $match.Length
            }
            if ($position -eq 0 -or $text.Substring($position).Trim().Length -ne 0) { return $invalid }
            $allowed = @('user', 'password', 'host', 'port', 'dbname')
            foreach ($key in $parameters.Keys) {
                if ($allowed -notcontains $key) { return $invalid }
            }
            foreach ($key in @('user', 'host', 'port', 'dbname')) {
                if (-not $parameters.ContainsKey($key)) { return $invalid }
            }
            if ([string]::IsNullOrEmpty($parameters['user']) -or
                [string]::IsNullOrEmpty($parameters['host']) -or [string]::IsNullOrEmpty($parameters['dbname'])) {
                return $invalid
            }
            if ($parameters['port'] -notmatch '^[0-9]{1,5}$') { return $invalid }
            $user = $parameters['user']
            $hostName = $parameters['host']
            $port = [int]$parameters['port']
            $database = $parameters['dbname']
        }

        if ($port -lt 1 -or $port -gt 65535) { return $invalid }
        return [pscustomobject]@{ Valid = $true; Host = $hostName; Port = $port; Database = $database; User = $user }
    } catch {
        return $invalid
    }
}

function Test-BackupDestinationConfigured {
    $raw = Get-EnvValue 'STUDIO_PILOT_BACKUP_DESTINATION'
    if ([string]::IsNullOrWhiteSpace($raw)) { return $false }
    try {
        $resolved = (Resolve-Path -LiteralPath $raw -ErrorAction Stop).Path
        if (-not (Test-Path -LiteralPath $resolved -PathType Container)) { return $false }
        $checkout = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..') -ErrorAction Stop).Path
        $childPath = [IO.Path]::GetFullPath($resolved)
        $checkoutPath = [IO.Path]::GetFullPath($checkout).TrimEnd([IO.Path]::DirectorySeparatorChar, [IO.Path]::AltDirectorySeparatorChar)
        $comparison = if ($IsWindows) { [StringComparison]::OrdinalIgnoreCase } else { [StringComparison]::Ordinal }
        if ($childPath.Equals($checkoutPath, $comparison)) { return $false }
        return -not $childPath.StartsWith($checkoutPath + [IO.Path]::DirectorySeparatorChar, $comparison)
    } catch {
        return $false
    }
}

Add-Check 'hosted_mode' (Test-ExactValue 'STUDIO_PILOT_HOSTED' '1') 'STUDIO_PILOT_HOSTED must be 1'
Add-Check 'clean_tenant' (Test-UnsetOrZero 'STUDIO_PILOT_LEGACY_SAMPLE') 'STUDIO_PILOT_LEGACY_SAMPLE must be unset or 0'
Add-Check 'no_live_go' (Test-UnsetOrZero 'STUDIO_PILOT_GO') 'STUDIO_PILOT_GO must be unset or 0 during the launch gate; spending stays disabled'
Add-Check 'worker_enabled' (Test-ExactValue 'STUDIO_PILOT_WORKER' '1') 'STUDIO_PILOT_WORKER must be 1'
Add-Check 'no_oidc_loopback' (Test-UnsetOrZero 'STUDIO_PILOT_OIDC_ALLOW_LOOPBACK') 'STUDIO_PILOT_OIDC_ALLOW_LOOPBACK must be unset or 0'
Add-Check 'oidc_provider' (Test-BoundedText 'STUDIO_PILOT_OIDC_PROVIDER' 60) 'STUDIO_PILOT_OIDC_PROVIDER must be 1 to 60 characters without control characters'
Add-Check 'oidc_issuer' (Test-ExternalHttpsUrl 'STUDIO_PILOT_OIDC_ISSUER') 'STUDIO_PILOT_OIDC_ISSUER must be an external HTTPS URL without userinfo, query, fragment or custom port'
Add-Check 'oidc_authorization' (Test-ExternalHttpsUrl 'STUDIO_PILOT_OIDC_AUTHORIZATION_ENDPOINT') 'STUDIO_PILOT_OIDC_AUTHORIZATION_ENDPOINT must be an external HTTPS URL without userinfo, query, fragment or custom port'
Add-Check 'oidc_token' (Test-ExternalHttpsUrl 'STUDIO_PILOT_OIDC_TOKEN_ENDPOINT') 'STUDIO_PILOT_OIDC_TOKEN_ENDPOINT must be an external HTTPS URL without userinfo, query, fragment or custom port'
$jwksUriSet = Test-HasValue 'STUDIO_PILOT_OIDC_JWKS_URI'
$jwksPinnedSet = Test-HasValue 'STUDIO_PILOT_OIDC_JWKS'
$jwksOk = ($jwksUriSet -or $jwksPinnedSet) -and
    (-not $jwksUriSet -or (Test-ExternalHttpsUrl 'STUDIO_PILOT_OIDC_JWKS_URI')) -and
    (-not $jwksPinnedSet -or (Test-PinnedJwks))
Add-Check 'oidc_jwks' $jwksOk 'Provide an external HTTPS STUDIO_PILOT_OIDC_JWKS_URI or pinned STUDIO_PILOT_OIDC_JWKS with a non-empty keys list'
Add-Check 'oidc_client' (Test-BoundedText 'STUDIO_PILOT_OIDC_CLIENT_ID' 200) 'STUDIO_PILOT_OIDC_CLIENT_ID must be 1 to 200 characters without control characters'
Add-Check 'public_url' (Test-PublicOrigin 'STUDIO_PILOT_PUBLIC_URL') 'STUDIO_PILOT_PUBLIC_URL must be a plain lowercase https://<fqdn> origin without path, trailing slash, port, userinfo, query or fragment'
$mailMode = Get-EnvValue 'STUDIO_PILOT_MAIL_MODE'
$mailModeOk = (-not [string]::IsNullOrWhiteSpace($mailMode)) -and ($mailMode.Trim() -ieq 'resend')
Add-Check 'mail_mode' $mailModeOk 'STUDIO_PILOT_MAIL_MODE must be resend; capture mode is not launch-ready'
Add-Check 'mail_key' (Test-HasValue 'STUDIO_PILOT_MAIL_KEY') 'STUDIO_PILOT_MAIL_KEY is required'
Add-Check 'mail_from' (Test-MailFrom) 'STUDIO_PILOT_MAIL_FROM must be a valid external sender address'

$databasePattern = '^buyeros_test_studio_pilot_(?!cohort_)[a-z0-9]+(?:_[a-z0-9]+)*$'
$webInfo = Get-DsnInfo (Get-EnvValue 'STUDIO_PILOT_DSN')
$workerInfo = Get-DsnInfo (Get-EnvValue 'STUDIO_PILOT_WORKER_DSN')
$webDsnOk = $webInfo.Valid -and $webInfo.Host -ceq '127.0.0.1' -and $webInfo.Port -eq 55223 -and
    $webInfo.User -ceq 'studio_pilot_app_local' -and $webInfo.Database -cmatch $databasePattern -and
    $webInfo.Database.Length -le 63
$workerDsnOk = $workerInfo.Valid -and $workerInfo.Host -ceq '127.0.0.1' -and $workerInfo.Port -eq 55223 -and
    $workerInfo.User -ceq 'studio_pilot_worker_local' -and $workerInfo.Database -cmatch $databasePattern -and
    $workerInfo.Database.Length -le 63
Add-Check 'web_dsn' $webDsnOk 'STUDIO_PILOT_DSN must use studio_pilot_app_local on 127.0.0.1:55223 for a dedicated buyeros_test_studio_pilot_<suffix> database with no extra parameters'
Add-Check 'worker_dsn' $workerDsnOk 'STUDIO_PILOT_WORKER_DSN must use studio_pilot_worker_local on 127.0.0.1:55223 for a dedicated buyeros_test_studio_pilot_<suffix> database with no extra parameters'
$sameStagingDatabase = $webInfo.Valid -and $workerInfo.Valid -and
    $webInfo.Host -ceq '127.0.0.1' -and $webInfo.Port -eq 55223 -and
    $webInfo.Host -ceq $workerInfo.Host -and $webInfo.Port -eq $workerInfo.Port -and
    $webInfo.Database -ceq $workerInfo.Database -and $webInfo.Database -cmatch $databasePattern
Add-Check 'same_staging_database' $sameStagingDatabase 'Web and worker DSNs must target the same dedicated disposable staging database on the local pinned PostgreSQL endpoint'
$separateCredentials = $webInfo.Valid -and $workerInfo.Valid -and
    $webInfo.User -ceq 'studio_pilot_app_local' -and $workerInfo.User -ceq 'studio_pilot_worker_local' -and
    $webInfo.User -cne $workerInfo.User
Add-Check 'separate_service_credentials' $separateCredentials 'Web and worker DSNs must use the distinct required service logins'
Add-Check 'backup_destination_configured' (Test-BackupDestinationConfigured) 'STUDIO_PILOT_BACKUP_DESTINATION must be an existing directory outside the checkout; independent off-machine backup and restore still require operator proof'

$failed = @($checks | Where-Object { -not $_.ok })
$result = [pscustomobject]@{
    ready = ($failed.Count -eq 0)
    passed = @($checks | Where-Object { $_.ok }).Count
    total = $checks.Count
    checks = $checks
    note = 'Read-only configuration preflight only: no network, database, process or file changes were made and no environment values, DSNs, secrets, URLs or userinfo were printed. A ready result does not prove deployment, operator credentials, mailbox delivery, external alerts or an operator-independent off-machine backup and restore.'
}
if ($Json) {
    $result | ConvertTo-Json -Depth 4
} else {
    $checks | ForEach-Object {
        [pscustomobject]@{
            check = $_.name
            status = $(if ($_.ok) { 'ok' } else { 'blocked' })
            detail = $_.detail
        }
    } | Format-Table -AutoSize
    Write-Host $result.note
}
if (-not $result.ready) { exit 1 }
