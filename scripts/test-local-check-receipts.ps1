[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$checker = Join-Path $PSScriptRoot 'read-local-check.ps1'
$fixture = [IO.Directory]::CreateTempSubdirectory('restoregate-receipt-test-').FullName
$temp = [IO.Path]::TrimEndingDirectorySeparator([IO.Path]::GetFullPath([IO.Path]::GetTempPath()))

function Write-Receipt($name, $mode, $started, $exitCode, $logName = "$name.log") {
    $timestamp = [DateTimeOffset]::Parse($started)
    @{
        Mode = $mode; StartedUtc = $timestamp.ToString('o'); FinishedUtc = $timestamp.AddSeconds(10).ToString('o')
        ExitCode = $exitCode; Log = $logName
    } | ConvertTo-Json -Compress | Set-Content -LiteralPath (Join-Path $fixture "$name.json")
}

function Read-Result($mode, $now = '2026-12-11T11:20:00+05:30') {
    & $checker -Mode $mode -ReceiptDirectory $fixture -Now $now | ConvertFrom-Json
}

try {
    if ((Read-Result 'Regression').Status -ne 'Missed') { throw 'Missing receipt did not alert.' }
    Write-Receipt 'Package-20261204-053002-525a6e00' 'Package' '2026-12-04T05:30:02Z' 0
    if ((Read-Result 'Package').Status -ne 'Missed') { throw 'Stale success hid a missed run.' }
    if ((Read-Result 'Package' '2026-12-05T11:20:00+05:30').Status -ne 'Passed') { throw 'Weekend lookup lost Friday receipt.' }
    Write-Receipt 'Package-20261211-101215-a1f543df' 'Package' '2026-12-11T10:12:15Z' 0
    if ((Read-Result 'Package' '2026-12-11T16:00:00+05:30').Status -ne 'Missed') { throw 'An afternoon run hid a missed morning schedule.' }
    Write-Receipt 'Regression-20261211-043004-a1f543df' 'Regression' '2026-12-11T04:30:04Z' 0
    if ((Read-Result 'Regression').Status -ne 'Passed') { throw 'Fresh success was not recognized.' }
    Write-Receipt 'Regression-20261211-043005-deadbeef' 'Regression' '2026-12-11T04:30:05Z' 7
    Set-Content -LiteralPath (Join-Path $fixture 'Regression-20261211-043005-deadbeef.log') -Value 'Intentional fixture failure.'
    Write-Receipt 'Regression-20261211-043006-abcdef01' 'Regression' '2026-12-11T04:30:06Z' 0 '..\outside.log'
    $failed = Read-Result 'Regression'
    if ($failed.Status -ne 'Failed' -or $failed.ExitCode -ne 7 -or $failed.InvalidReceipts -ne 1 -or
        [IO.Path]::GetFileName($failed.LogPath) -ne 'Regression-20261211-043005-deadbeef.log') {
        throw 'Failure or its related log was not reported correctly.'
    }
    'RestoreGate receipt checks passed.'
}
finally {
    $resolved = (Resolve-Path -LiteralPath $fixture).Path
    if ([IO.Path]::GetDirectoryName($resolved) -ne $temp -or
        -not [IO.Path]::GetFileName($resolved).StartsWith('restoregate-receipt-test-') -or
        ([IO.File]::GetAttributes($resolved) -band [IO.FileAttributes]::ReparsePoint)) { throw 'Unexpected test fixture path.' }
    Remove-Item -LiteralPath $resolved -Recurse -Force
}
