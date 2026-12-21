# Prueba en Windows: carga la DLL de la barra en un "juego" de prueba con el inyector
# real y comprueba que la barra aparece en su imagen.
#   pwsh native/tests/run-overlay-test.ps1 -Bits 64 -Tests native/build64/tests -Mode d3d12 -Api 3
param([string]$Bits = '64', [string]$Tests, [string]$Mode = 'd3d11-flip', [int]$Api = 1)
$ErrorActionPreference = 'Stop'
$bin = Resolve-Path (Join-Path $PSScriptRoot '..\bin')
$tmp = Join-Path $env:RUNNER_TEMP "aurora-test-$Bits-$Mode"
New-Item -ItemType Directory -Force $tmp | Out-Null

$fa = Start-Process (Join-Path $Tests 'fake_aurora.exe') -ArgumentList '25' -PassThru -NoNewWindow -RedirectStandardOutput "$tmp\aurora.txt"
Start-Sleep -Seconds 1
$game = Start-Process (Join-Path $Tests 'gfx_game.exe') -ArgumentList $Mode -PassThru -NoNewWindow -RedirectStandardOutput "$tmp\game.txt"
Start-Sleep -Seconds 2
$inj = Start-Process (Join-Path $bin "aurora_inject$Bits.exe") -ArgumentList $game.Id, "`"$bin\aurora_overlay$Bits.dll`"" -PassThru -NoNewWindow -Wait
Write-Host "inyector: código $($inj.ExitCode)"
$game.WaitForExit(60000) | Out-Null
$fa.WaitForExit(40000) | Out-Null
$gameOut = Get-Content "$tmp\game.txt" -Raw
$auroraOut = Get-Content "$tmp\aurora.txt" -Raw
Write-Host $gameOut
Write-Host $auroraOut
$apiOk = $auroraOut -match "api=$Api "
if ($inj.ExitCode -ne 0 -or $game.ExitCode -ne 0 -or -not $apiOk) {
  Write-Host "::warning::La prueba de la barra dentro del juego ($Bits bits, $Mode) ha fallado"
  exit 1
}
Write-Host "Prueba superada ($Bits bits, $Mode)"
