[CmdletBinding()]
param(
  [string]$Output = (Join-Path $PSScriptRoot '../dist/windows'),
  [switch]$Verify
)
$ErrorActionPreference = 'Stop'
function Check($name) { if ($LASTEXITCODE -ne 0) { throw "$name exited with code $LASTEXITCODE" } }
$repo = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$root = [IO.Path]::GetFullPath($Output)
[IO.Directory]::CreateDirectory($root) | Out-Null
$build = Join-Path $root ('build-' + [Guid]::NewGuid().ToString('N'))
$bundle = Join-Path $build 'RestoreGate-Recovery'
$app = Join-Path $bundle 'app'
[IO.Directory]::CreateDirectory($app) | Out-Null
dotnet publish (Join-Path $repo 'desktop/App/RestoreGate.Recovery.csproj') -c Release -r win-x64 --self-contained false -o $app -p:NuGetAudit=false -p:DebugType=None
Check 'Desktop publish'
dotnet publish (Join-Path $repo 'desktop/Setup/RestoreGate.Setup.csproj') -c Release -r win-x64 --self-contained false -o $bundle -p:NuGetAudit=false -p:DebugType=None
Check 'Installer publish'
node (Join-Path $repo 'scripts/build-desktop-cloud.mjs') (Join-Path $app 'CloudReview.html')
Check 'Offline cloud viewer'
$zip = Join-Path $root 'RestoreGate-Recovery-win-x64.zip'
Compress-Archive -LiteralPath $bundle -DestinationPath $zip -Force
if ($Verify) {
  $verification = Join-Path $build 'verify'
  $renders = Join-Path $verification 'renders'
  $profile = Join-Path $verification 'profile'
  $extracted = Join-Path $verification 'extracted'
  Expand-Archive -LiteralPath $zip -DestinationPath $extracted
  $setup = Join-Path $extracted 'RestoreGate-Recovery/RestoreGate.Setup.exe'
  $programs = Join-Path $profile 'Programs'
  [IO.Directory]::CreateDirectory($programs) | Out-Null
  $shortcutPath = Join-Path $programs 'RestoreGate Recovery.lnk'
  $shell = New-Object -ComObject WScript.Shell
  $shortcut = $shell.CreateShortcut($shortcutPath)
  $foreignTarget = Join-Path $verification 'Unrelated/1.2.3/RestoreGate.Recovery.exe'
  [IO.Directory]::CreateDirectory((Split-Path -Parent $foreignTarget)) | Out-Null
  Set-Content -LiteralPath $foreignTarget -Value 'unrelated program fixture'
  $shortcut.TargetPath = $foreignTarget
  $shortcut.Save()
  $foreignHash = (Get-FileHash -LiteralPath $shortcutPath).Hash
  $installArgs = '--verify-install "{0}"' -f $profile
  $collision = Start-Process -FilePath $setup -ArgumentList $installArgs -PassThru -Wait -WindowStyle Hidden
  if ($collision.ExitCode -ne 1 -or (Test-Path -LiteralPath (Join-Path $profile 'Recovery')) -or
      (Get-FileHash -LiteralPath $shortcutPath).Hash -ne $foreignHash) {
    throw 'Setup did not preserve an unrelated Start Menu shortcut.'
  }
  Remove-Item -LiteralPath $shortcutPath
  & $setup --verify-install $profile
  Check 'Installer integration'
  & $setup --verify-install $profile
  Check 'Repeated install'
  $installedExe = @(Get-ChildItem -LiteralPath (Join-Path $profile 'Recovery') -Directory | ForEach-Object {
    Join-Path $_.FullName 'RestoreGate.Recovery.exe'
  } | Where-Object { Test-Path -LiteralPath $_ })
  if ($installedExe.Count -ne 1) {
    throw 'The install verification did not find the application.'
  }
  $installedFolder = Split-Path -Parent $installedExe[0]
  if (!(Test-Path -LiteralPath $shortcutPath)) { throw 'Setup did not create the Start Menu shortcut.' }
  $shortcut = $shell.CreateShortcut($shortcutPath)
  if ($shortcut.TargetPath -ne $installedExe[0]) { throw 'The shortcut does not target the verified install.' }
  $priorVersion = if ((Split-Path -Leaf $installedFolder) -eq '0.0.1') { '0.0.0' } else { '0.0.1' }
  $priorFolder = Join-Path (Split-Path -Parent $installedFolder) $priorVersion
  [IO.Directory]::CreateDirectory($priorFolder) | Out-Null
  $priorExe = Join-Path $priorFolder 'RestoreGate.Recovery.exe'
  Copy-Item -LiteralPath $installedExe[0] -Destination $priorExe
  $shortcut.TargetPath = $priorExe
  $shortcut.WorkingDirectory = $priorFolder
  $shortcut.Save()
  & $setup --verify-install $profile
  Check 'Install over a shortcut to a prior version'
  if ($shell.CreateShortcut($shortcutPath).TargetPath -ne $installedExe[0] -or
      !(Test-Path -LiteralPath $priorExe)) {
    throw 'Setup did not update the owned shortcut and preserve the prior install.'
  }
  dotnet (Join-Path $installedFolder 'RestoreGate.Recovery.dll') --render-check $renders
  Check 'Windows render check'
  foreach ($screen in @('bin','disk','image','backup','coverage','cloud')) {
    if (!(Test-Path -LiteralPath (Join-Path $renders ($screen + '.png')))) { throw "Missing $screen preview." }
  }
  Write-Output "UI previews: $renders"
  $userData = Join-Path $profile 'personal-backup.txt'
  $foreignFile = Join-Path $installedFolder 'personal-file.txt'
  Set-Content -LiteralPath $userData -Value 'keep backup'
  Set-Content -LiteralPath $foreignFile -Value 'keep foreign file'
  $uninstallArgs = '--verify-uninstall "{0}"' -f $profile
  $blocked = Start-Process -FilePath $setup -ArgumentList $uninstallArgs -PassThru -Wait -WindowStyle Hidden
  if ($blocked.ExitCode -ne 1 -or !(Test-Path -LiteralPath $installedExe[0]) -or
      (Get-Content -LiteralPath $foreignFile) -ne 'keep foreign file') {
    throw 'Uninstall did not safely refuse an installation containing an unrelated file.'
  }
  Remove-Item -LiteralPath $foreignFile
  $installedFiles = [IO.Directory]::GetFiles($installedFolder)
  $lockedPath = $installedFiles[-1]
  $before = Get-FileHash -LiteralPath ($installedFiles + @($shortcutPath, $priorExe, $userData))
  function Assert-BlockedUninstall($result, $condition) {
    if ($result.ExitCode -ne 1 -or [IO.Directory]::GetFileSystemEntries($installedFolder).Length -ne $installedFiles.Length) {
      throw "Uninstall did not preserve the installed version under $condition."
    }
    foreach ($item in $before) {
      if (!(Test-Path -LiteralPath $item.Path -PathType Leaf) -or
          (Get-FileHash -LiteralPath $item.Path).Hash -ne $item.Hash) {
        throw "Uninstall changed or removed $($item.Path) under $condition."
      }
    }
  }
  foreach ($sharing in @([IO.FileShare]::Read, [IO.FileShare]::None)) {
    $lock = [IO.File]::Open($lockedPath, [IO.FileMode]::Open, [IO.FileAccess]::Read, $sharing)
    try {
      $blocked = Start-Process -FilePath $setup -ArgumentList $uninstallArgs -PassThru -Wait -WindowStyle Hidden
    }
    finally { $lock.Dispose() }
    Assert-BlockedUninstall $blocked "$sharing sharing"
  }
  $attributes = [IO.File]::GetAttributes($lockedPath)
  [IO.File]::SetAttributes($lockedPath, ($attributes -bor [IO.FileAttributes]::ReadOnly))
  try {
    $blocked = Start-Process -FilePath $setup -ArgumentList $uninstallArgs -PassThru -Wait -WindowStyle Hidden
    Assert-BlockedUninstall $blocked 'a read-only program file'
  }
  finally { [IO.File]::SetAttributes($lockedPath, $attributes) }
  & $setup --verify-install $profile
  Check 'Repeated install after blocked uninstall'
  Write-Output 'Blocked uninstalls preserved every program file, the shortcut, prior version and backup.'

  function Assert-RepairedInstall {
    if ([IO.Directory]::GetFileSystemEntries($installedFolder).Length -ne $installedFiles.Length -or
        $shell.CreateShortcut($shortcutPath).TargetPath -ne $installedExe[0] -or
        @(Get-ChildItem -LiteralPath (Split-Path -Parent $installedFolder) -Filter 'install-pending-*').Count -ne 0) {
      throw 'Repair did not restore the version and shortcut or left a staging folder.'
    }
    foreach ($item in $before | Where-Object Path -ne $shortcutPath) {
      if (!(Test-Path -LiteralPath $item.Path -PathType Leaf) -or
          (Get-FileHash -LiteralPath $item.Path).Hash -ne $item.Hash) {
        throw "Repair changed, omitted or incorrectly restored $($item.Path)."
      }
    }
  }

  $missingFile = Join-Path $installedFolder 'CloudReview.html'
  Remove-Item -LiteralPath $missingFile
  $shortcutHash = (Get-FileHash -LiteralPath $shortcutPath).Hash
  function Assert-BlockedRepair($message) {
    $blocked = Start-Process -FilePath $setup -ArgumentList $installArgs -PassThru -Wait -WindowStyle Hidden
    if ($blocked.ExitCode -ne 1 -or
        (Get-FileHash -LiteralPath $shortcutPath).Hash -ne $shortcutHash -or
        @(Get-ChildItem -LiteralPath (Split-Path -Parent $installedFolder) -Filter 'install-pending-*').Count -ne 0) {
      throw "Repair did not safely refuse $message."
    }
  }

  Set-Content -LiteralPath $foreignFile -Value 'keep foreign file'
  Assert-BlockedRepair 'an unrelated program-folder file'
  if ((Test-Path -LiteralPath $missingFile) -or (Get-Content -LiteralPath $foreignFile) -ne 'keep foreign file') {
    throw 'Repair wrote to a partial install containing a foreign file.'
  }
  Remove-Item -LiteralPath $foreignFile

  $changedFile = Join-Path $installedFolder 'RestoreGate.Recovery.runtimeconfig.json'
  Add-Content -LiteralPath $changedFile -Value 'modified file fixture'
  $changedHash = (Get-FileHash -LiteralPath $changedFile).Hash
  Assert-BlockedRepair 'a changed package file'
  if ((Test-Path -LiteralPath $missingFile) -or (Get-FileHash -LiteralPath $changedFile).Hash -ne $changedHash) {
    throw 'Repair wrote to a partial install containing a changed file.'
  }
  Copy-Item -LiteralPath (Join-Path $app 'RestoreGate.Recovery.runtimeconfig.json') -Destination $changedFile

  [IO.Directory]::CreateDirectory($missingFile) | Out-Null
  Assert-BlockedRepair 'a directory occupying a package filename'
  if (!(Test-Path -LiteralPath $missingFile -PathType Container)) {
    throw 'Repair removed the unrelated directory.'
  }
  Remove-Item -LiteralPath $missingFile

  $survivorTime = [datetime]::new(2020, 1, 1, 0, 0, 0, [DateTimeKind]::Utc)
  [IO.File]::SetLastWriteTimeUtc($changedFile, $survivorTime)
  & $setup --verify-install $profile
  Check 'Repair after first deletion'
  Assert-RepairedInstall
  if ([IO.File]::GetLastWriteTimeUtc($changedFile) -ne $survivorTime) {
    throw 'Repair replaced a surviving program file.'
  }

  Remove-Item -LiteralPath $installedFiles
  & $setup --verify-install $profile
  Check 'Repair after final deletion'
  Assert-RepairedInstall
  Write-Output 'Repairs restored the original program hashes and shortcut from partial and empty version folders.'

  & $setup --verify-uninstall $profile
  Check 'Clean uninstall'
  & $setup --verify-uninstall $profile
  Check 'Repeated uninstall'
  if ((Test-Path -LiteralPath $installedFolder) -or (Test-Path -LiteralPath $shortcutPath) -or
      (Get-Content -LiteralPath $userData) -ne 'keep backup' -or
      !(Test-Path -LiteralPath $priorExe)) {
    throw 'Uninstall left program files or did not preserve the backup.'
  }
  & $setup --verify-install $profile
  Check 'Reinstall after uninstall'
  if (!(Test-Path -LiteralPath $installedExe[0]) -or !(Test-Path -LiteralPath $shortcutPath)) {
    throw 'Reinstall did not recreate the application and its shortcut.'
  }
  & $setup --verify-uninstall $profile
  Check 'Cleanup after reinstall'
  Write-Output 'Install lifecycle verified from the extracted ZIP. The test backup was preserved.'
}
Write-Output "Portable app: $app"
Write-Output "Install package: $zip"
Get-FileHash -Algorithm SHA256 -LiteralPath $zip | Select-Object Algorithm,Hash,Path
