# ============================================================
#  بناء مثبّت Lamsa Local لويندوز (Electron + Inno Setup)
#  المتطلبات المجانية: Node.js 22، Inno Setup 6.
#  الاستخدام:
#    powershell -ExecutionPolicy Bypass -File tools/windows/build-installer.ps1
#  خيارات: -Version 3.0.0  -SkipPackage  -Iscc "C:\Program Files (x86)\Inno Setup 6\ISCC.exe"
# ============================================================
param(
  [string]$Version = "3.0.0",
  [switch]$SkipPackage,
  [string]$Iscc = ""
)
$ErrorActionPreference = "Stop"
$root = Resolve-Path (Join-Path $PSScriptRoot "..\..")
Set-Location $root

function Find-Iscc {
  if ($Iscc -and (Test-Path $Iscc)) { return $Iscc }
  $candidates = @(
    "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe",
    "$env:ProgramFiles\Inno Setup 6\ISCC.exe",
    "$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe"
  )
  foreach ($candidate in $candidates) { if (Test-Path $candidate) { return $candidate } }
  return $null
}

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  throw "Node.js 22 غير مثبت. نزّله من https://nodejs.org ثم أعد المحاولة."
}
if (-not (Test-Path "node_modules")) {
  Write-Host "• تثبيت الحزم ..." -ForegroundColor Cyan
  npm ci --no-audit --no-fund
}
if (-not $SkipPackage) {
  Write-Host "• تجهيز ملفات التطبيق ..." -ForegroundColor Cyan
  npm run desktop:pack:win
  if ($LASTEXITCODE -ne 0) { throw "فشل تجهيز التطبيق" }
}

$packaged = Join-Path $root "dist\Lamsa Local-win32-x64\Lamsa Local.exe"
if (-not (Test-Path $packaged)) { throw "لم يُعثر على $packaged — نفّذ npm run desktop:pack:win" }

$iscc = Find-Iscc
if (-not $iscc) {
  Write-Host "Inno Setup 6 غير موجود. نزّله مجاناً من https://jrsoftware.org/isdl.php" -ForegroundColor Yellow
  Write-Host "الملفات الجاهزة موجودة في: dist\Lamsa Local-win32-x64" -ForegroundColor Yellow
  exit 2
}

Write-Host "• بناء المثبّت ..." -ForegroundColor Cyan
& $iscc "/DAppVersion=$Version" (Join-Path $PSScriptRoot "Lamsa.iss")
if ($LASTEXITCODE -ne 0) { throw "فشل Inno Setup" }
$output = Join-Path $root "dist\installer\Lamsa-Setup-$Version.exe"
if (-not (Test-Path $output)) { throw "لم يُنتج المثبّت" }
Write-Host "✔ المثبّت جاهز: $output" -ForegroundColor Green
