[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$CoreAssembly,
    [switch]$Unattended,
    [switch]$FromApp,
    [ValidateRange(1, 1500)][int]$PayloadLines = 1500,
    [switch]$FixedImages,
    [ValidateRange(48,192)][int]$ImageSizeMiB = 192,
    [ValidateSet('Regular', 'Extensive')][string]$Mode,
    [ValidateSet('NTFS', 'exFAT')][string]$SourceFileSystem = 'NTFS',
    [ValidateSet('permanent-delete', 'emptied-bin', 'overwritten')][string[]]$Cases,
    [string]$FixtureFile,
    [switch]$PngSignature,
    [string]$PhotoRecExecutable,
    [switch]$BackupCapacityControl
)

$ErrorActionPreference = 'Stop'
if ($FromApp -and $Unattended) { throw 'Select either the app button or the unattended command.' }
if (-not $Mode) { $Mode = if ($SourceFileSystem -eq 'exFAT') { 'Extensive' } else { 'Regular' } }
if ($SourceFileSystem -eq 'exFAT' -and $Mode -ne 'Extensive') {
    throw 'The exFAT recovery test requires Extensive mode.'
}
if (-not $Cases) {
    $Cases = if ($SourceFileSystem -eq 'exFAT') { @('permanent-delete') } else { @('permanent-delete', 'emptied-bin') }
}
if ($PngSignature -and (-not $Unattended -or -not $FixtureFile -or
    [IO.Path]::GetExtension($FixtureFile) -ne '.png' -or @($Cases).Count -ne 1 -or $Cases[0] -ne 'permanent-delete')) {
    throw 'The PNG signature control requires the unattended permanent-delete case with a PNG fixture.'
}
if ($PhotoRecExecutable -and ($SourceFileSystem -ne 'exFAT' -or -not $FixedImages -or -not $FixtureFile -or
    $FromApp -or $PngSignature -or @($Cases).Count -ne 1 -or $Cases[0] -ne 'permanent-delete')) {
    throw 'The PhotoRec adapter test requires a fixed exFAT image and one permanently deleted fixture.'
}
if ($Cases -contains 'overwritten' -and (-not $FixedImages -or $FromApp -or $FixtureFile)) {
    throw 'The overwrite control requires fixed images, the built-in payload, and a command-driven scan.'
}
if ($Cases -contains 'overwritten' -and $PayloadLines -lt 64) {
    throw 'Use at least 64 lines for an overwrite fixture stored outside file metadata.'
}
$fixtureExtension = if ($FixtureFile) { [IO.Path]::GetExtension($FixtureFile) } else { '.txt' }
if ($fixtureExtension -notmatch '^\.[A-Za-z0-9]{1,10}$') { throw 'The fixture must have a simple file extension.' }
$principal = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'Open PowerShell 7 as administrator to run the disposable WinFR lab.'
}
$winfr = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Microsoft/WindowsApps/winfr.exe'
if (-not $BackupCapacityControl -and -not $PhotoRecExecutable -and -not (Test-Path -LiteralPath $winfr -PathType Leaf)) {
    throw 'Install Windows File Recovery from the Microsoft Store for this account.'
}
[void][Reflection.Assembly]::LoadFrom((Resolve-Path -LiteralPath $CoreAssembly).Path)
Add-Type -AssemblyName Microsoft.VisualBasic.Core
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class RestoreGateLabShell {
    [DllImport("shell32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    public static extern int SHEmptyRecycleBinW(IntPtr owner, string root, uint flags);
}

public static class RestoreGateLabImage {
    public static long OverwriteFixture(string path, byte[] original, byte[] replacement) {
        using var image = new System.IO.FileStream(path, System.IO.FileMode.Open, System.IO.FileAccess.ReadWrite,
            System.IO.FileShare.None, 4096, System.IO.FileOptions.WriteThrough);
        if (image.Length > 256L * 1024 * 1024 || original.Length != replacement.Length || original.Length < 4096)
            throw new InvalidOperationException("Unexpected fixed image or overwrite payload size.");
        // The final 512 bytes are the fixed VHD footer.
        var bytes = new byte[(int)image.Length - 512];
        image.ReadExactly(bytes);
        int offset = bytes.AsSpan().IndexOf(original);
        if (offset < 0 || offset % 512 != 0 || bytes.AsSpan(offset + 1).IndexOf(original) >= 0)
            throw new InvalidOperationException("The original payload was not found at one unique sector-aligned extent.");
        image.Position = offset;
        image.Write(replacement);
        image.Flush(true);
        image.Position = offset;
        var observed = new byte[replacement.Length];
        image.ReadExactly(observed);
        if (!observed.AsSpan().SequenceEqual(replacement))
            throw new InvalidOperationException("The overwrite failed read-back verification.");
        return offset;
    }
}
'@

$lab = [IO.Directory]::CreateTempSubdirectory('restoregate-winfr-lab-').FullName
$created = [Collections.Generic.List[string]]::new()
$occupied = [IO.DriveInfo]::GetDrives().Name + @('A:', 'B:', 'C:', 'D:')
$letters = @(90..69 | ForEach-Object { [char]$_ } | Where-Object { "${_}:\" -notin $occupied })
if ($letters.Count -lt 2) { throw 'Two unused drive letters are required.' }

function New-LabDrive([string]$Name, [char]$Letter, [string]$FileSystem) {
    $image = Join-Path $lab "$Name.vhd"
    $commands = Join-Path $lab "$Name.diskpart.txt"
    if (Test-Path -LiteralPath $image) { throw 'The test image already exists.' }
    $allocation = if ($FixedImages) { 'fixed' } else { 'expandable' }
    Set-Content -LiteralPath $commands -Value ('create vdisk file="{0}" maximum={1} type={2}' -f $image, $ImageSizeMiB, $allocation) -Encoding ascii
    & "$env:SystemRoot/System32/diskpart.exe" /s $commands | Out-Host
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $image -PathType Leaf)) {
        throw 'DiskPart did not create the new disposable image.'
    }
    $created.Add($image)
    $mounted = Mount-DiskImage -ImagePath $image -NoDriveLetter -PassThru
    $disk = @($mounted | Get-Disk)
    if ($disk.Count -ne 1 -or $disk[0].PartitionStyle -ne 'RAW' -or $disk[0].IsBoot -or $disk[0].IsSystem -or
        $disk[0].Size -gt 256MB) { throw 'The mounted image is not the expected disposable RAW disk.' }
    $initialized = Initialize-Disk -InputObject $disk[0] -PartitionStyle MBR -PassThru
    $partition = New-Partition -InputObject $initialized -UseMaximumSize
    Format-Volume -Partition $partition -FileSystem $FileSystem -NewFileSystemLabel $Name -Confirm:$false | Out-Null
    Set-Partition -InputObject $partition -NewDriveLetter $Letter
    $volume = Get-Volume -DriveLetter $Letter
    if ($volume.DriveLetter -ne $Letter -or $volume.FileSystemLabel -ne $Name) {
        throw 'The disposable drive did not get the expected identity.'
    }
    return [pscustomobject]@{ Root = "${Letter}:\"; Letter = "${Letter}:"; Label = $Name; Image = $image; FileSystem = $FileSystem }
}

function Assert-LabDrive($Drive) {
    $volume = Get-Volume -DriveLetter $Drive.Letter[0]
    $partition = Get-Partition -DriveLetter $Drive.Letter[0]
    $disk = Get-DiskImage -ImagePath $Drive.Image | Get-Disk
    if ($volume.FileSystemLabel -ne $Drive.Label -or $volume.FileSystem -ne $Drive.FileSystem -or
        $partition.DiskNumber -ne $disk.Number -or
        $disk.IsBoot -or $disk.IsSystem) { throw 'Disposable volume identity changed.' }
}

function Test-FullBackupDestination($Source, $Destination) {
    Assert-LabDrive $Source
    Assert-LabDrive $Destination
    $sourceFolder = [IO.Directory]::CreateDirectory((Join-Path $Source.Root 'fixture')).FullName
    $file = Join-Path $sourceFolder 'fixture.dat'
    [IO.File]::WriteAllBytes($file, [Security.Cryptography.RandomNumberGenerator]::GetBytes(16MB))
    $nested = [IO.Directory]::CreateDirectory((Join-Path $sourceFolder 'nested')).FullName
    $note = Join-Path $nested 'keep-this.txt'
    [IO.File]::WriteAllText($note, "RestoreGate disposable source $([guid]::NewGuid())")
    $files = @($file, $note)
    $original = @($files | Get-FileHash -Algorithm SHA256)
    $existing = Join-Path $Destination.Root 'existing.txt'
    [IO.File]::WriteAllText($existing, 'RestoreGate disposable destination sentinel')
    $existingHash = (Get-FileHash -LiteralPath $existing).Hash
    $padding = Join-Path $Destination.Root 'capacity-control.dat'
    $remaining = [IO.DriveInfo]::new($Destination.Root).AvailableFreeSpace
    if ($remaining -lt 24MB -or $remaining -gt 256MB) { throw 'Unexpected capacity for the disposable destination.' }
    $stream = [IO.FileStream]::new($padding, 'CreateNew', 'Write', 'None')
    try {
        $stream.SetLength($remaining - 4MB)
        $stream.Flush($true)
    }
    finally { $stream.Dispose() }
    $space = [IO.DriveInfo]::new($Destination.Root).AvailableFreeSpace
    if ($space -ge (Get-Item -LiteralPath $file).Length) { throw 'The capacity fixture did not fill the destination.' }
    try {
        [void][RestoreGate.Core.Backups]::Create($sourceFolder, $Destination.Root,
            [Threading.CancellationToken]::None, $null)
        throw 'A full destination was reported as a completed backup.'
    }
    catch {
        $cause = $_.Exception.GetBaseException()
        if ($cause -isnot [IO.IOException]) { throw }
        $errorCode = $cause.HResult
        if (($errorCode -band 0xffff) -notin 39,112) { throw }
    }
    $listed = [RestoreGate.Core.Backups]::List($Destination.Root, [Threading.CancellationToken]::None)
    $after = @($files | Get-FileHash -Algorithm SHA256)
    if ($listed.Snapshots.Count -ne 0 -or $listed.Unreadable -ne 0 -or
        @(Compare-Object $original $after -Property Path,Hash).Count -ne 0 -or
        (Get-FileHash -LiteralPath $existing).Hash -ne $existingHash) {
        throw 'The failed operation published a backup or changed an existing file.'
    }
    $pending = @(Get-ChildItem -LiteralPath $Destination.Root -Directory -Filter 'Backup-*.pending').Count
    $receipt = [ordered]@{
        Scenario='Full backup destination'; FreeBytesBeforeAttempt=$space; Win32Error=($errorCode -band 0xffff)
        ErrorCode=('0x{0:X8}' -f $errorCode); PublishedSnapshots=$listed.Snapshots.Count
        PendingSnapshots=$pending; SourceUnchanged=$true; ExistingDestinationFileUnchanged=$true
        SourceFiles=@(for ($i = 0; $i -lt $files.Count; $i++) {
            [ordered]@{ Path=[IO.Path]::GetRelativePath($sourceFolder, $files[$i])
                Before=$original[$i].Hash; After=$after[$i].Hash }
        })
        RetryPublished=$false
    }
    Assert-LabDrive $Destination
    [IO.File]::Delete($padding)
    $retry = [RestoreGate.Core.Backups]::Create($sourceFolder, $Destination.Root,
        [Threading.CancellationToken]::None, $null)
    $coverage = [RestoreGate.Core.BackupCoverage]::Check($sourceFolder, $retry.Folder,
        [Threading.CancellationToken]::None, $null)
    if ($retry.ItemCount -ne $files.Count -or $coverage.Matched -ne $files.Count) {
        throw 'The retry after freeing space did not preserve both files.'
    }
    $receipt.RetryPublished = $true
    $receipt | ConvertTo-Json -Depth 5 -Compress | Set-Content -LiteralPath (Join-Path $lab 'capacity-results.json')
    Write-Output 'Full destination control passed. Existing files were unchanged and a retry verified both source files.'
}

function Overwrite-LabFixture($Drive, [byte[]]$Original) {
    Assert-LabDrive $Drive
    $path = (Resolve-Path -LiteralPath $Drive.Image).Path
    if ([IO.Path]::GetDirectoryName($path) -ne $lab -or $path -notin $created -or
        ([IO.File]::GetAttributes($path) -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'The overwrite target is not a lab-owned image.'
    }
    Dismount-DiskImage -ImagePath $path | Out-Null
    if ((Get-DiskImage -ImagePath $path).Attached) { throw 'The overwrite image is still attached.' }
    $replacement = [Security.Cryptography.RandomNumberGenerator]::GetBytes($Original.Length)
    $offset = [RestoreGateLabImage]::OverwriteFixture($path, $Original, $replacement)
    $mounted = Mount-DiskImage -ImagePath $path -NoDriveLetter -PassThru
    $disk = @($mounted | Get-Disk)
    if ($disk.Count -ne 1 -or $disk[0].IsBoot -or $disk[0].IsSystem -or $disk[0].PartitionStyle -ne 'MBR') {
        throw 'Unexpected disk identity after reattaching the overwritten fixture.'
    }
    $partition = @(Get-Partition -DiskNumber $disk[0].Number)
    if ($partition.Count -ne 1) { throw 'Expected exactly one disposable partition.' }
    if ($partition[0].DriveLetter -ne $Drive.Letter[0]) {
        Set-Partition -InputObject $partition[0] -NewDriveLetter $Drive.Letter[0]
    }
    Assert-LabDrive $Drive
    return [pscustomobject]@{
        Offset = $offset; Bytes = $Original.Length
        ReplacementSha256 = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($replacement))
    }
}

function Invoke-RecoveryCase($Source, $Destination, [string]$Case) {
    Assert-LabDrive $Source
    Assert-LabDrive $Destination
    $Recycle = $Case -eq 'emptied-bin'
    $name = 'restoregate-' + $Case + '-' + [Guid]::NewGuid().ToString('N').Substring(0, 12) + $fixtureExtension
    $file = Join-Path $Source.Root $name
    $token = [Guid]::NewGuid().ToString('N')
    $payload = if ($FixtureFile) { [IO.File]::ReadAllBytes((Resolve-Path -LiteralPath $FixtureFile).Path) }
        else { [Text.Encoding]::UTF8.GetBytes("RestoreGate disposable fixture $token`r`n" * $PayloadLines) }
    $stream = [IO.FileStream]::new($file, 'CreateNew', 'Write', 'None', 4096, 'WriteThrough')
    try {
        $stream.Write($payload, 0, $payload.Length)
        $stream.Flush($true)
    }
    finally { $stream.Dispose() }
    $expected = (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash
    $previous = @(Get-ChildItem -LiteralPath $Destination.Root -Force -Directory -Filter 'Recovery_*' | ForEach-Object FullName)
    if ($Recycle) {
        [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($file, 'OnlyErrorDialogs', 'SendToRecycleBin')
        $entries = [RestoreGate.Core.RecycleBin]::ScanCurrentUser([Threading.CancellationToken]::None).Items
        if (-not ($entries | Where-Object OriginalPath -EQ $file)) { throw 'The fixture did not enter the Recycle Bin.' }
        Assert-LabDrive $Source
        $result = [RestoreGateLabShell]::SHEmptyRecycleBinW([IntPtr]::Zero, $Source.Root, 7)
        if ($result -ne 0) { throw "Windows could not empty the disposable volume's Recycle Bin (HRESULT $result)." }
    }
    else {
        [IO.File]::Delete($file)
    }
    if ([IO.File]::Exists($file)) { throw 'The fixture was not deleted.' }
    $entries = [RestoreGate.Core.RecycleBin]::ScanCurrentUser([Threading.CancellationToken]::None).Items
    if ($entries | Where-Object OriginalPath -EQ $file) { throw 'The fixture remains in the Recycle Bin.' }

    if ($PhotoRecExecutable) {
        Assert-LabDrive $Source
        Assert-LabDrive $Destination
        Dismount-DiskImage -ImagePath $Source.Image | Out-Null
        $before = (Get-FileHash -LiteralPath $Source.Image -Algorithm SHA256).Hash
        $kind = switch ($fixtureExtension.ToLowerInvariant()) {
            '.png' { 'Png' }
            '.jpg' { 'Jpeg' }
            default { throw 'Choose a PNG or JPG fixture.' }
        }
        $result = [RestoreGate.Core.ImageRecovery]::Recover($PhotoRecExecutable, $Source.Image, $lab,
            $kind, [Threading.CancellationToken]::None).GetAwaiter().GetResult()
        $observed = @(Get-ChildItem -LiteralPath $result.OutputFolder -Filter "*$fixtureExtension" -Recurse -File |
            ForEach-Object { [pscustomobject]@{ Name = $_.Name; Bytes = $_.Length; Sha256 = (Get-FileHash -LiteralPath $_.FullName).Hash } })
        $unchanged = (Get-FileHash -LiteralPath $Source.Image -Algorithm SHA256).Hash -eq $before
        $matched = @($observed | Where-Object Sha256 -EQ $expected).Count -gt 0
        $report = [pscustomobject]@{
            Case = $Case; FileSystem = 'exFAT'; Mode = "RestoreGate PhotoRec $kind"; Bytes = $payload.Length
            Sha256 = $expected; ExactMatch = $matched; Passed = ($matched -and $unchanged -and $result.Candidates -gt 0)
            ImageUnchanged = $unchanged; Observed = $observed
        }
        $report | ConvertTo-Json -Depth 6 -Compress | Add-Content -LiteralPath (Join-Path $lab 'results.jsonl')
        return $report
    }

    $overwrite = if ($Case -eq 'overwritten') { Overwrite-LabFixture $Source $payload }
    $filter = if ($Recycle) { [RestoreGate.Core.PermanentRecovery]::EmptiedBinFilter("*$fixtureExtension") } else { "\$name" }
    $command = [RestoreGate.Core.PermanentRecovery]::Build($Source.Letter, $Destination.Letter, $Mode, $filter)
    [RestoreGate.Core.PermanentRecovery]::CheckDrives($command)
    $exitCode = $null
    if ($FromApp) {
        $fixture = [pscustomobject]@{
            Case = $Case; Source = $Source.Letter; Destination = $Destination.Letter
            SourceLabel = $Source.Label; DestinationLabel = $Destination.Label
            Field = $(if ($Recycle) { "*$fixtureExtension" } else { "\$name" })
            EmptiedBin = [bool]$Recycle; Mode = $Mode; ExpectedBytes = $payload.Length; ExpectedSha256 = $expected
        }
        $fixture | ConvertTo-Json -Compress | Add-Content -LiteralPath (Join-Path $lab 'app-fixtures.jsonl')
        Write-Host "Ready for the app button: $($fixture | ConvertTo-Json -Compress)"
        $until = [DateTime]::UtcNow.AddMinutes(8)
        do {
            Start-Sleep -Seconds 1
            $stillRunning = Get-Process -Name WinFR -ErrorAction SilentlyContinue
            $outputReady = @(Get-ChildItem -LiteralPath $Destination.Root -Force -Directory -Filter 'Recovery_*' |
                Where-Object FullName -NotIn $previous).Count -gt 0
        } while ([DateTime]::UtcNow -lt $until -and ($stillRunning -or -not $outputReady))
        if (-not $outputReady -or $stillRunning) { throw "Timed out waiting for the app's $Case scan." }
    }
    else {
        $arguments = $command.Arguments | ForEach-Object { $_ }
        if ($PngSignature) { $arguments = @($Source.Letter, $Destination.Letter, '/signature', '/y:PNG') }
        if ($Unattended) { $arguments = @($arguments) + '/a' }
        Write-Host "Starting $Case recovery."
        if (-not $Unattended) { Write-Host 'Confirm the scan with Y if Windows File Recovery asks.' }
        & $winfr @arguments | ForEach-Object { $_.Replace([string][char]0, '') } | Out-Host
        $exitCode = $LASTEXITCODE
    }
    $outputs = @(Get-ChildItem -LiteralPath $Destination.Root -Force -Directory -Filter 'Recovery_*' |
        Where-Object FullName -NotIn $previous)
    $observed = @(foreach ($output in $outputs) {
        foreach ($candidate in Get-ChildItem -LiteralPath $output.FullName -Recurse -Force -File -Filter "*$fixtureExtension") {
            [pscustomobject]@{
                Name = $candidate.Name
                Bytes = $candidate.Length
                Sha256 = (Get-FileHash -LiteralPath $candidate.FullName -Algorithm SHA256).Hash
            }
        }
    })
    $match = @($observed | Where-Object Sha256 -EQ $expected).Count -gt 0
    $expectedMatch = $Case -ne 'overwritten'
    $report = [pscustomobject]@{
        Case = $Case; FileSystem = $Source.FileSystem
        Mode = $(if ($PngSignature) { 'Signature (PNG)' } else { $Mode })
        ExitCode = $exitCode; Bytes = $payload.Length
        Sha256 = $expected; ExactMatch = $match; ExpectedMatch = $expectedMatch
        Passed = ($match -eq $expectedMatch -and ($FromApp -or $exitCode -eq 0))
        Overwrite = $overwrite; Observed = $observed
    }
    $report | ConvertTo-Json -Compress | Add-Content -LiteralPath (Join-Path $lab 'results.jsonl')
    return $report
}

Write-Output "WinFR lab evidence folder: $lab"
try {
    $source = New-LabDrive ("RG-SRC-" + [Guid]::NewGuid().ToString('N').Substring(0, 4)) $letters[0] $SourceFileSystem
    $destination = New-LabDrive ("RG-OUT-" + [Guid]::NewGuid().ToString('N').Substring(0, 6)) $letters[1] 'NTFS'
    if ($BackupCapacityControl) {
        Test-FullBackupDestination $source $destination
    }
    else {
        $results = @(foreach ($case in $Cases) { Invoke-RecoveryCase $source $destination $case })
        $results | Format-Table Case,FileSystem,Mode,Bytes,ExactMatch,ExpectedMatch,Passed -AutoSize
        if ($results | Where-Object Passed -EQ $false) {
            throw 'The lab observed an unexpected recovery result. Review results.jsonl and the disposable images.'
        }
    }
}
finally {
    foreach ($image in $created) {
        try {
            $state = Get-DiskImage -ImagePath $image
            if ($state.Attached) { Dismount-DiskImage -ImagePath $image | Out-Null }
        }
        catch { Write-Warning "Could not detach disposable image $image. $($_.Exception.Message)" }
    }
}
