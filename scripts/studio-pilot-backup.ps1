[CmdletBinding(DefaultParameterSetName='Backup')]
param(
    [Parameter(Mandatory,ParameterSetName='Backup')]
    [ValidatePattern('^buyeros_test_studio_pilot(_qa_[a-f0-9]{12})?$')][string]$Database,
    [Parameter(ParameterSetName='Backup')][string]$Destination,
    [Parameter(Mandatory,ParameterSetName='Restore')]
    [ValidatePattern('^buyeros_test_studio_pilot(_qa_[a-f0-9]{12})?-[a-f0-9]{32}\.dpapi$')][string]$Restore,
    [Parameter(Mandatory,ParameterSetName='RestoreFrom')][string]$RestoreFrom
)
$ErrorActionPreference='Stop'
$PSNativeCommandUseErrorActionPreference=$true
if (!$IsWindows -or $PSVersionTable.PSVersion -lt [version]'7.4') { throw 'Windows PowerShell 7.4+ required for native streams.' }
$container='buyeros-studio-pilot-20261212'
$identity=docker inspect -f '{{index .Config.Labels "com.buyeros.pilot"}} {{.Config.Image}} {{.State.Running}}' $container
if ($identity -ne 'buyeros-pilot-v2 postgres:16 true' -or (docker port $container 5432/tcp) -ne '127.0.0.1:55223') {
    throw 'Unexpected pilot target.'
}
$root=(Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$directory=Join-Path $root 'test-results/studio-pilot/backups'
$python=Join-Path $root 'services/api/.venv/Scripts/python.exe'
$statusPath=Join-Path $root 'test-results/studio-pilot/recovery-status.json'
function Set-RecoveryStatus([hashtable]$changes) {
    $current=@{}
    if (Test-Path -LiteralPath $statusPath) {
        try {
            $parsed=Get-Content -LiteralPath $statusPath -Raw | ConvertFrom-Json -AsHashtable
            if ($parsed -is [hashtable]) { $current=$parsed }
        } catch { $current=@{} }
    }
    foreach ($key in $changes.Keys) { $current[$key]=$changes[$key] }
    New-Item -ItemType Directory -Path (Split-Path -Parent $statusPath) -Force | Out-Null
    [IO.File]::WriteAllText($statusPath, ($current | ConvertTo-Json -Depth 5))
}
New-Item -ItemType Directory -Path $directory -Force | Out-Null
Push-Location -LiteralPath (Join-Path $root 'services/api')
try {
    if ($Database) {
        $name=$Database + '-' + [guid]::NewGuid().ToString('N') + '.dpapi'
        $path=Join-Path $directory $name
        docker exec $container pg_dump -U postgres -Fc -n studio_pilot --exclude-table-data=studio_pilot.sessions --exclude-table-data=studio_pilot.gmail_oauth_states --exclude-table-data=studio_pilot.worker_heartbeat $Database |
            & $python -m buyeros_api.studio_pilot.backup backup $path
        & $python -m buyeros_api.studio_pilot.backup restore $path | docker exec -i $container pg_restore --file=/dev/null
        if ($Destination) {
            if (!(Test-Path -LiteralPath $Destination -PathType Container)) { throw 'Backup destination directory does not exist.' }
            $copy=Join-Path $Destination $name
            Copy-Item -LiteralPath $path -Destination $copy
            if ((Get-FileHash -Algorithm SHA256 -LiteralPath $copy).Hash -ne (Get-FileHash -Algorithm SHA256 -LiteralPath $path).Hash) {
                throw 'Backup copy verification failed.'
            }
            $copyHash=(Get-FileHash -Algorithm SHA256 -LiteralPath $copy).Hash.ToLowerInvariant()
            Set-RecoveryStatus @{
                lastBackupAt=(Get-Date).ToUniversalTime().ToString('o')
                checksum=$copyHash
                encryption=$(if($env:STUDIO_PILOT_BACKUP_KEY){'portable-aes256gcm'}else{'windows-dpapi'})
                backupDestinationConfigured=$true
            }
            Write-Host "Verified backup copy: $copy"
        }
        Write-Output $name
    } else {
        $path=if ($RestoreFrom) { (Resolve-Path -LiteralPath $RestoreFrom).Path } else { Join-Path $directory $Restore }
        $leaf=Split-Path -Leaf $path
        if ($leaf -notmatch '^buyeros_test_studio_pilot(_qa_[a-f0-9]{12})?-[a-f0-9]{32}\.dpapi$' -or !(Test-Path -LiteralPath $path -PathType Leaf)) {
            throw 'Unexpected Studio backup file.'
        }
        & $python -m buyeros_api.studio_pilot.backup restore $path | docker exec -i $container pg_restore --file=/dev/null
        $target='buyeros_test_studio_pilot_restore_' + [guid]::NewGuid().ToString('N').Substring(0,12)
        docker exec $container createdb -U postgres -T template0 $target
        & $python -m buyeros_api.studio_pilot.backup restore $path | docker exec -i $container pg_restore -U postgres -1 --exit-on-error -d $target
        $sourceHash=(Get-FileHash -Algorithm SHA256 -LiteralPath $path).Hash.ToLowerInvariant()
        Set-RecoveryStatus @{
            lastRestoreVerifiedAt=(Get-Date).ToUniversalTime().ToString('o')
            lastRestoreSourceSha256=$sourceHash
            lastRestoreDatabase=$target
            encryption=$(if($env:STUDIO_PILOT_BACKUP_KEY){'portable-aes256gcm'}else{'windows-dpapi'})
        }
        docker exec $container psql -X -U postgres -d $target -v ON_ERROR_STOP=1 -c 'SELECT current_database(), (SELECT count(*) FROM studio_pilot.actors) AS actors, (SELECT count(*) FROM studio_pilot.workspaces) AS teams, (SELECT count(*) FROM studio_pilot.sessions) AS sessions, (SELECT count(*) FROM studio_pilot.go_calls) AS calls, (SELECT coalesce(sum(charge_micros),0) FROM studio_pilot.go_calls) AS charges'
    }
} finally { Pop-Location }
