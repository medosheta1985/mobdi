param(
  [switch]$DryRun,
  [switch]$NoPause
)
$ErrorActionPreference = 'Continue'
# The script lives inside the project, so it always finds the right folder.
$project = Split-Path -Parent $PSCommandPath
Set-Location -LiteralPath $project

Write-Host ''
Write-Host '==============================================' -ForegroundColor Cyan
Write-Host '   أداة رفع تحديث مبدع إلى GitHub' -ForegroundColor Cyan
Write-Host '==============================================' -ForegroundColor Cyan
Write-Host ''
Write-Host '[1/3] تجهيز الإصدار وبناء المثبّت...' -ForegroundColor Yellow
Write-Host '      (سيظهر بعد قليل تقدم الرفع بالنسبة المئوية)' -ForegroundColor DarkGray
Write-Host ''

$npmArgs = @('run', 'publish:update')
if ($DryRun) { $npmArgs += @('--', '--dry-run') }

& npm @npmArgs
$code = $LASTEXITCODE

Write-Host ''
Write-Host '----------------------------------------------' -ForegroundColor DarkGray
if ($code -eq 0 -and $DryRun) {
  Write-Host '   انتهت المعاينة — لم يتم رفع أي ملف' -ForegroundColor Yellow
} elseif ($code -eq 0) {
  Write-Host '   تم الانتهاء من الرفع بنجاح  ✓' -ForegroundColor Green
  Write-Host '   الإصدار متاح الآن على GitHub.' -ForegroundColor Green
} else {
  Write-Host '   فشل الرفع  ✗' -ForegroundColor Red
  Write-Host '   راجع الرسائل أعلاه لمعرفة سبب التوقف.' -ForegroundColor Red
}
Write-Host '----------------------------------------------' -ForegroundColor DarkGray
Write-Host ''

if (-not $NoPause) {
  Read-Host 'اضغط Enter للإغلاق'
}
exit $code
