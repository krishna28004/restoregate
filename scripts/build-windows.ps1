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
if ($Verify) {
  $verification = Join-Path $build 'verify'
  $renders = Join-Path $verification 'renders'
  $verifiedInstall = Join-Path $verification 'installed'
  dotnet (Join-Path $bundle 'RestoreGate.Setup.dll') --verify-install $verifiedInstall
  Check 'Installer integration'
  dotnet (Join-Path $bundle 'RestoreGate.Setup.dll') --verify-install $verifiedInstall
  Check 'Repeated install'
  $installedExe = Get-ChildItem -LiteralPath $verifiedInstall -Directory | ForEach-Object {
    Join-Path $_.FullName 'RestoreGate.Recovery.exe'
  } | Where-Object { Test-Path -LiteralPath $_ }
  if (@($installedExe).Count -ne 1) {
    throw 'The install verification did not find the application.'
  }
  dotnet (Join-Path (Split-Path -Parent @($installedExe)[0]) 'RestoreGate.Recovery.dll') --render-check $renders
  Check 'Windows render check'
  foreach ($screen in @('bin','disk','backup','cloud')) {
    if (!(Test-Path -LiteralPath (Join-Path $renders ($screen + '.png')))) { throw "Missing $screen preview." }
  }
  Write-Output "UI previews: $renders"
}
$zip = Join-Path $root 'RestoreGate-Recovery-win-x64.zip'
Compress-Archive -LiteralPath $bundle -DestinationPath $zip -Force
Write-Output "Portable app: $app"
Write-Output "Install package: $zip"
Get-FileHash -Algorithm SHA256 -LiteralPath $zip | Select-Object Algorithm,Hash,Path
