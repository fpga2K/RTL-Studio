param(
  [string]$InstallDir = "$env:USERPROFILE",
  [switch]$WithVaporView,
  [switch]$Force
)

$ErrorActionPreference = "Stop"

$SuiteDir = Join-Path $InstallDir "oss-cad-suite"
$YosysBin = Join-Path $SuiteDir "bin\yosys.exe"
$GhdlBin = Join-Path $SuiteDir "bin\ghdl.exe"
$GhdlPrefix = Join-Path $SuiteDir "lib\ghdl"

function Verify-Ghdl {
  if (Test-Path $GhdlBin) {
    $ghdlVer = (& $GhdlBin --version | Select-Object -First 1)
    Write-Host "[RTL Studio] GHDL (VHDL lint & schematics): $ghdlVer"
    if (Test-Path $GhdlPrefix) {
      $env:GHDL_PREFIX = $GhdlPrefix
      try {
        & $YosysBin -m ghdl -p "help ghdl" | Out-Null
        Write-Host "[RTL Studio] Verified Yosys GHDL plugin (yosys -m ghdl) for VHDL schematics."
      } catch {}
    }
    Write-Host "RTL_STUDIO_GHDL_PATH=$GhdlBin"
  } else {
    Write-Warning "[RTL Studio] GHDL not found at $GhdlBin. Install GHDL for VHDL linting and schematics."
  }
}

if (-not $Force -and (Test-Path $YosysBin)) {
  try {
    & $YosysBin -V | Out-Null
    Write-Host "[RTL Studio] OSS CAD Suite is already installed at $SuiteDir"
    & $YosysBin -V
    Verify-Ghdl
    Write-Host "RTL_STUDIO_YOSYS_PATH=$YosysBin"
    exit 0
  } catch {}
}

$ApiUrl = "https://api.github.com/repos/YosysHQ/oss-cad-suite-build/releases/latest"
Write-Host "[RTL Studio] Querying latest OSS CAD Suite release for windows-x64..."

$Headers = @{ Accept = "application/vnd.github+json"; "User-Agent" = "RTL-Studio-Installer" }
$Release = Invoke-RestMethod -Uri $ApiUrl -Headers $Headers
$Asset = $Release.assets | Where-Object { $_.name -like "oss-cad-suite-windows-x64-*.tgz" } | Select-Object -First 1
if (-not $Asset) {
  $Asset = $Release.assets | Where-Object { $_.name -like "oss-cad-suite-windows-x64-*.exe" } | Select-Object -First 1
}
if (-not $Asset) {
  throw "Could not find windows-x64 OSS CAD Suite asset in latest release."
}

$TempArchive = Join-Path $env:TEMP $Asset.name
Write-Host "[RTL Studio] Downloading $($Asset.browser_download_url)..."
Invoke-WebRequest -Uri $Asset.browser_download_url -Headers @{ "User-Agent" = "RTL-Studio-Installer" } -OutFile $TempArchive

New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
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

if (-not (Test-Path $YosysBin)) {
  throw "Extraction succeeded but $YosysBin was not found."
}

if ($WithVaporView -and (Get-Command code -ErrorAction SilentlyContinue)) {
  Write-Host "[RTL Studio] Installing VaporView VS Code extension (lramseyer.vaporview)..."
  code --install-extension lramseyer.vaporview
}

Write-Host "[RTL Studio] Verifying installed toolchain (yosys, slang, dot, ghdl):"
& $YosysBin -V
Verify-Ghdl
Write-Host "RTL_STUDIO_YOSYS_PATH=$YosysBin"
