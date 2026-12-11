[CmdletBinding(DefaultParameterSetName = 'Prepare')]
param(
    [Parameter(Mandatory, ParameterSetName = 'Prepare')][string]$CoreAssembly,
    [Parameter(Mandatory, ParameterSetName = 'Verify')][string]$Fixture
)

$ErrorActionPreference = 'Stop'
$currentFolder = 'Current files'
$storageFolder = 'Saved backups'
$outputFolder = 'Test output'
$invoice = 'Invoices/April.txt'
$sentinel = 'Existing file.txt'

function Get-TreeHashes([string]$Path) {
    $directory = Get-Item -LiteralPath $Path -Force
    if (!$directory.PSIsContainer -or ($directory.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw "Expected an ordinary pilot folder: $Path"
    }
    $entries = @(Get-ChildItem -LiteralPath $Path -Recurse -Force)
    $hashes = [ordered]@{}
    foreach ($entry in $entries) {
        if ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) {
            throw "The pilot fixture contains a linked entry: $($entry.Name)"
        }
        $relative = [IO.Path]::GetRelativePath($directory.FullName, $entry.FullName).Replace('\', '/')
        $hashes[$relative] = if ($entry.PSIsContainer) { 'Directory' }
            else { (Get-FileHash -LiteralPath $entry.FullName).Hash }
    }
    return $hashes
}

function Assert-InputHashes($Expected, $Actual, [string]$Description) {
    if ($Actual.Count -ne $Expected.Count) { throw "$Description file count changed." }
    foreach ($name in $Expected.Keys) {
        if ($Actual[$name] -cne $Expected[$name]) { throw "$Description changed at '$name'." }
    }
}

if ($PSCmdlet.ParameterSetName -eq 'Prepare') {
    $assembly = (Resolve-Path -LiteralPath $CoreAssembly).Path
    [void][Reflection.Assembly]::LoadFrom($assembly)
    $root = [IO.Directory]::CreateTempSubdirectory('restoregate-backup-pilot-')
    $current = $root.CreateSubdirectory($currentFolder)
    $storage = $root.CreateSubdirectory($storageFolder)
    $output = $root.CreateSubdirectory($outputFolder)
    $current.CreateSubdirectory('Invoices') | Out-Null
    [IO.File]::WriteAllText((Join-Path $current.FullName $invoice), 'April invoice · recorded total 4500')
    [IO.File]::WriteAllText((Join-Path $current.FullName 'Contacts.txt'), 'Local demo contact list')
    $plan = Join-Path $current.FullName 'Project plan.txt'
    [IO.File]::WriteAllText($plan, 'Send version A')

    $token = [Threading.CancellationToken]::None
    $backup = [RestoreGate.Core.Backups]::Create($current.FullName, $storage.FullName, $token, $null)
    [IO.File]::WriteAllText($plan, 'Send version B')
    [IO.File]::WriteAllText((Join-Path $current.FullName 'New notes.txt'), 'Added after the backup')
    $sentinelPath = Join-Path $output.FullName $sentinel
    [IO.File]::WriteAllText($sentinelPath, 'This destination already has a file.')

    $expected = @{
        $invoice = 'Match'
        'Contacts.txt' = 'Match'
        'Project plan.txt' = 'DifferentVersion'
        'New notes.txt' = 'NoCopy'
    }
    $checked = [RestoreGate.Core.BackupCoverage]::Check($current.FullName, $backup.Folder, $token, $null)
    if ($checked.Files.Count -ne $expected.Count -or $checked.Matched -ne 2 -or $checked.SkippedLinks -ne 0) {
        throw 'Unexpected coverage totals in the new pilot fixture.'
    }
    foreach ($file in $checked.Files) {
        if ($file.Status.ToString() -cne $expected[$file.RelativePath.Replace('\', '/')]) {
            throw "Unexpected coverage for '$($file.RelativePath)'."
        }
    }
    [ordered]@{
        CoreAssemblySHA256 = (Get-FileHash -LiteralPath $assembly).Hash
        Current = (Get-TreeHashes $current.FullName)
        Backup = (Get-TreeHashes $storage.FullName)
        ExistingOutput = (Get-FileHash -LiteralPath $sentinelPath).Hash
    } | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $root.FullName 'facilitator-evidence.json')

    [pscustomobject]@{
        Fixture = $root.FullName
        CurrentFolder = $current.FullName
        BackupLocation = $storage.FullName
        TestOutput = $output.FullName
    }
    return
}

$root = (Resolve-Path -LiteralPath $Fixture).Path
$baseline = Get-Content -LiteralPath (Join-Path $root 'facilitator-evidence.json') -Raw | ConvertFrom-Json -AsHashtable
$current = Join-Path $root $currentFolder
$storage = Join-Path $root $storageFolder
$destination = Join-Path $root $outputFolder
Assert-InputHashes $baseline.Current (Get-TreeHashes $current) 'Current folder'
Assert-InputHashes $baseline.Backup (Get-TreeHashes $storage) 'Backup'
$outputEvidence = Get-TreeHashes $destination
if ($outputEvidence[$sentinel] -cne $baseline.ExistingOutput) {
    throw 'The existing destination file changed.'
}

$entries = @(Get-ChildItem -LiteralPath $destination -Force | Where-Object Name -cne $sentinel)
if ($entries.Count -eq 0) {
    [pscustomobject]@{ Status = 'Ready'; RestoredFiles = 0 }
    return
}
if ($entries.Count -ne 1 -or !$entries[0].PSIsContainer -or
    ($entries[0].Attributes -band [IO.FileAttributes]::ReparsePoint) -or
    $entries[0].Name -notlike 'Restored-*' -or $entries[0].Name.EndsWith('.pending')) {
    throw 'Expected one completed restore folder beside the existing destination file.'
}

$hashes = Get-TreeHashes $entries[0].FullName
if ($hashes.Count -ne 2 -or $hashes['Invoices'] -cne 'Directory' -or $hashes[$invoice] -cne $baseline.Current[$invoice]) {
    throw 'The output must contain exactly the April invoice with its original SHA-256 hash.'
}
[pscustomobject]@{ Status = 'Verified'; RestoredFiles = 1; File = $invoice; SHA256 = $hashes[$invoice] }
