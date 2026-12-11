[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidateSet('Regression', 'Package')][string]$Mode,
    [string]$ReceiptDirectory = (Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'RestoreGate/Checks'),
    [DateTimeOffset]$Now = [DateTimeOffset]::Now
)

$ErrorActionPreference = 'Stop'
$expectedDay = $Now.Date
$hour = if ($Mode -eq 'Regression') { 10 } else { 11 }
if ($Now.TimeOfDay -lt [TimeSpan]::FromHours($hour)) { $expectedDay = $expectedDay.AddDays(-1) }
if ($Mode -eq 'Regression') {
    while ($expectedDay.DayOfWeek -in 'Saturday','Sunday') { $expectedDay = $expectedDay.AddDays(-1) }
}
else {
    while ($expectedDay.DayOfWeek -ne 'Friday') { $expectedDay = $expectedDay.AddDays(-1) }
}
$expected = [DateTimeOffset]::new($expectedDay.AddHours($hour), $Now.Offset)
$oldest = $expected.AddSeconds(-60)
$latestStart = $expected.AddMinutes(20)
$latest = $null
$scheduled = $null
$invalid = 0
$files = if (Test-Path -LiteralPath $ReceiptDirectory -PathType Container) {
    Get-ChildItem -LiteralPath $ReceiptDirectory -Filter "$Mode-*.json" -File
}
foreach ($file in $files) {
    if ($file.Name -notmatch "^$Mode-\d{8}-\d{6}-[0-9a-f]{8}\.json$" -or $file.Length -gt 16KB -or
        ($file.Attributes -band [IO.FileAttributes]::ReparsePoint)) { $invalid++; continue }
    try {
        $receipt = Get-Content -LiteralPath $file.FullName -Raw | ConvertFrom-Json -DateKind String
        $started = [DateTimeOffset]::Parse($receipt.StartedUtc, [Globalization.CultureInfo]::InvariantCulture)
        $finished = [DateTimeOffset]::Parse($receipt.FinishedUtc, [Globalization.CultureInfo]::InvariantCulture)
        $logName = $file.BaseName + '.log'
        if ($receipt.Mode -ne $Mode -or $receipt.Log -cne $logName -or $finished -lt $started -or
            $finished -gt $Now -or ($receipt.ExitCode -isnot [long] -and $receipt.ExitCode -isnot [int])) {
            $invalid++
            continue
        }
        $entry = [pscustomobject]@{ Started = $started; Finished = $finished; ExitCode = $receipt.ExitCode; Log = $logName }
        if (-not $latest -or $started -gt $latest.Started -or
            ($started -eq $latest.Started -and $finished -gt $latest.Finished)) {
            $latest = $entry
        }
        if ($started -ge $oldest -and $started -le $latestStart -and
            (-not $scheduled -or $started -gt $scheduled.Started -or
             ($started -eq $scheduled.Started -and $finished -gt $scheduled.Finished))) {
            $scheduled = $entry
        }
    }
    catch { $invalid++ }
}

$status = if (-not $scheduled) { 'Missed' }
    elseif ($scheduled.ExitCode -ne 0) { 'Failed' }
    else { 'Passed' }
$logPath = $null
if ($status -eq 'Failed') {
    $candidate = Get-Item -LiteralPath (Join-Path $ReceiptDirectory $scheduled.Log) -ErrorAction SilentlyContinue
    if ($candidate -is [IO.FileInfo] -and -not ($candidate.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        $logPath = $candidate.FullName
    }
}
[pscustomobject]@{
    Mode = $Mode; Status = $status; Expected = $expected.ToString('o')
    LastRun = $latest.Started; CheckedRun = $scheduled.Started; ExitCode = $scheduled.ExitCode
    LogPath = $logPath; InvalidReceipts = $invalid
} | ConvertTo-Json -Compress
