param(
  [string]$InstallDir = "$env:USERPROFILE\.rtl-studio",
  [switch]$WithVaporView
)

$ErrorActionPreference = "Stop"

$ApiUrl = "https://api.github.com/repos/YosysHQ/oss-cad-suite-build/releases/latest"
Write-Host "[RTL Studio] Querying latest OSS CAD Suite release for windows-x64..."

$Release = Invoke-RestMethod -Uri $ApiUrl -Headers @{ Accept = "application/vnd.github+json" }
$Asset = $Release.assets | Where-Object { $_.name -like "oss-cad-suite-windows-x64-*.tgz" } | Select-Object -First 1
if (-not $Asset) {
  $Asset = $Release.assets | Where-Object { $_.name -like "oss-cad-suite-windows-x64-*.exe" } | Select-Object -First 1
}
if (-not $Asset) {
  throw "Could not find windows-x64 OSS CAD Suite asset in latest release."
}

$TempArchive = Join-Path $env:TEMP $Asset.name
Write-Host "[RTL Studio] Downloading $($Asset.browser_download_url)..."
Invoke-WebRequest -Uri $Asset.browser_download_url -OutFile $TempArchive

New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
$SuiteDir = Join-Path $InstallDir "oss-cad-suite"
if (Test-Path $SuiteDir) {
  Remove-Item -Recurse -Force $SuiteDir
}

Write-Host "[RTL Studio] Extracting to $SuiteDir..."
if ($Asset.name.EndsWith(".tgz")) {
  tar -xzf $TempArchive -C $InstallDir
} else {
  Start-Process -FilePath $TempArchive -ArgumentList "-y", "-o`"$InstallDir`"" -Wait -NoNewWindow
}
Remove-Item -Force $TempArchive -ErrorAction SilentlyContinue

$YosysBin = Join-Path $SuiteDir "bin\yosys.exe"
if (-not (Test-Path $YosysBin)) {
  throw "Extraction succeeded but $YosysBin was not found."
}

if ($WithVaporView -and (Get-Command code -ErrorAction SilentlyContinue)) {
  Write-Host "[RTL Studio] Installing VaporView VS Code extension (lramseyer.vaporview)..."
  code --install-extension lramseyer.vaporview
}

Write-Host "[RTL Studio] Verifying installed toolchain:"
& $YosysBin -V
Write-Host "RTL_STUDIO_YOSYS_PATH=$YosysBin"
