[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$CoreAssembly,
    [ValidateRange(1, 10000)][int]$FileCount = 2000
)

$ErrorActionPreference = 'Stop'
[void][Reflection.Assembly]::LoadFrom((Resolve-Path -LiteralPath $CoreAssembly).Path)
$parent = [IO.Path]::TrimEndingDirectorySeparator([IO.Path]::GetFullPath([IO.Path]::GetTempPath()))
$fixture = [IO.Directory]::CreateTempSubdirectory('restoregate-measure-').FullName

try {
    $source = [IO.Directory]::CreateDirectory((Join-Path $fixture 'source')).FullName
    $storage = [IO.Directory]::CreateDirectory((Join-Path $fixture 'storage')).FullName
    $destination = [IO.Directory]::CreateDirectory((Join-Path $fixture 'restored')).FullName
    $payload = [byte[]]::new(4096)
    for ($index = 0; $index -lt $FileCount; $index++) {
        $batch = [int][Math]::Floor($index / 100)
        $folder = [IO.Directory]::CreateDirectory((Join-Path $source "batch-$batch")).FullName
        $payload[0] = [byte]($index % 256)
        [IO.File]::WriteAllBytes((Join-Path $folder "sample-$index.dat"), $payload)
    }

    $token = [Threading.CancellationToken]::None
    $before = [GC]::GetAllocatedBytesForCurrentThread()
    $timer = [Diagnostics.Stopwatch]::StartNew()
    $snapshot = [RestoreGate.Core.Backups]::Create($source, $storage, $token, $null)
    $createMs = $timer.ElapsedMilliseconds
    $createAlloc = [GC]::GetAllocatedBytesForCurrentThread() - $before

    $before = [GC]::GetAllocatedBytesForCurrentThread()
    $timer.Restart()
    $restored = [RestoreGate.Core.Backups]::Restore($snapshot.Folder, $destination, $token, $null)
    $restoreMs = $timer.ElapsedMilliseconds
    $restoreAlloc = [GC]::GetAllocatedBytesForCurrentThread() - $before
    if ($restored.Files -ne $FileCount) { throw 'The restore returned an unexpected file count.' }

    $coverageMs = $null
    $coverageAlloc = $null
    if ('RestoreGate.Core.BackupCoverage' -as [type]) {
        $before = [GC]::GetAllocatedBytesForCurrentThread()
        $timer.Restart()
        $coverage = [RestoreGate.Core.BackupCoverage]::Check($source, $snapshot.Folder, $token, $null)
        $coverageMs = $timer.ElapsedMilliseconds
        $coverageAlloc = [GC]::GetAllocatedBytesForCurrentThread() - $before
        if ($coverage.Matched -ne $FileCount) { throw 'Coverage missed an unchanged file.' }
    }
    [pscustomobject]@{
        Files = $FileCount
        FileBytes = $payload.Length
        CreateMs = $createMs
        CreateAllocatedBytes = $createAlloc
        RestoreMs = $restoreMs
        RestoreAllocatedBytes = $restoreAlloc
        CoverageMs = $coverageMs
        CoverageAllocatedBytes = $coverageAlloc
    } | ConvertTo-Json -Compress
}
finally {
    $resolved = (Resolve-Path -LiteralPath $fixture).Path
    if ([IO.Path]::GetDirectoryName($resolved) -ne $parent -or
        -not [IO.Path]::GetFileName($resolved).StartsWith('restoregate-measure-') -or
        ([IO.File]::GetAttributes($resolved) -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'The benchmark could not confirm ownership of its temporary folder.'
    }
    Remove-Item -LiteralPath $resolved -Recurse -Force
}
