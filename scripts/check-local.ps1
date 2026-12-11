[CmdletBinding()]
param([ValidateSet('Regression', 'Package')][string]$Mode = 'Regression')

$ErrorActionPreference = 'Stop'
$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$rootPrefix = [IO.Path]::TrimEndingDirectorySeparator($root) + [IO.Path]::DirectorySeparatorChar
$paths = @(git -C $root -c core.quotepath=false ls-files --cached --others --exclude-standard)
if ($LASTEXITCODE -ne 0 -or $paths.Count -eq 0) { throw 'Could not enumerate the RestoreGate checkout.' }

$ordinaryDirectories = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
function Assert-OrdinaryDirectory([string]$Directory) {
    $current = $Directory
    while ($current -and -not $ordinaryDirectories.Contains($current)) {
        if (([IO.File]::GetAttributes($current) -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
            throw "The check cannot copy through a linked directory: $current"
        }
        $current = [IO.Path]::GetDirectoryName($current)
    }
    $current = $Directory
    while ($current -and $ordinaryDirectories.Add($current)) {
        $current = [IO.Path]::GetDirectoryName($current)
    }
}

$temp = [IO.Path]::TrimEndingDirectorySeparator([IO.Path]::GetFullPath([IO.Path]::GetTempPath()))
Assert-OrdinaryDirectory $temp
$snapshot = [IO.Directory]::CreateTempSubdirectory('restoregate-local-check-').FullName
try {
    foreach ($relative in $paths) {
        $source = [IO.Path]::GetFullPath((Join-Path $root $relative))
        if (-not $source.StartsWith($rootPrefix, [StringComparison]::OrdinalIgnoreCase)) {
            throw 'A listed project file is outside the checkout.'
        }
        if (-not (Test-Path -LiteralPath $source -PathType Leaf)) { continue }
        Assert-OrdinaryDirectory ([IO.Path]::GetDirectoryName($source))
        if (([IO.File]::GetAttributes($source) -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
            throw "A listed project file is a symbolic link: $relative"
        }
        $target = Join-Path $snapshot $relative
        [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($target)) | Out-Null
        [IO.File]::Copy($source, $target)
    }

    Push-Location -LiteralPath $snapshot
    try {
        if ($Mode -eq 'Regression') {
            node --test --test-isolation=none --test-reporter=dot
            if ($LASTEXITCODE -ne 0) { throw "Node regression tests exited with $LASTEXITCODE." }
            dotnet run --project desktop/Tests/RestoreGate.Tests.csproj -p:NuGetAudit=false
            if ($LASTEXITCODE -ne 0) { throw "Windows regression tests exited with $LASTEXITCODE." }
            & ./scripts/test-local-check-receipts.ps1
        }
        else {
            & ./scripts/build-windows.ps1 -Output (Join-Path $snapshot 'dist') -Verify
            if ($LASTEXITCODE -ne 0) { throw "Windows package verification exited with $LASTEXITCODE." }
        }
        Write-Output "RestoreGate $Mode check passed."
    }
    finally { Pop-Location }
}
finally {
    $resolved = (Resolve-Path -LiteralPath $snapshot).Path
    if ([IO.Path]::GetDirectoryName($resolved) -ne $temp -or
        -not [IO.Path]::GetFileName($resolved).StartsWith('restoregate-local-check-') -or
        ([IO.File]::GetAttributes($resolved) -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'The temporary checkout could not be verified for cleanup.'
    }
    Remove-Item -LiteralPath $resolved -Recurse -Force
}
