# Prueba en Windows: carga la DLL en un "juego" DirectX 11 con el inyector real y
# comprueba que la barra aparece en su imagen.
#   pwsh native/tests/run-d3d11-test.ps1 -Bits 64 -Tests native/build64/Release -Mode flip
param([string]$Bits = '64', [string]$Tests, [string]$Mode = 'flip')
$ErrorActionPreference = 'Stop'
$bin = Resolve-Path (Join-Path $PSScriptRoot '..\bin')
$tmp = Join-Path $env:RUNNER_TEMP "aurora-test-$Bits-$Mode"
New-Item -ItemType Directory -Force $tmp | Out-Null

$fa = Start-Process (Join-Path $Tests 'fake_aurora.exe') -ArgumentList '25' -PassThru -NoNewWindow -RedirectStandardOutput "$tmp\aurora.txt"
Start-Sleep -Seconds 1
$game = Start-Process (Join-Path $Tests 'd3d11_game.exe') -ArgumentList $Mode -PassThru -NoNewWindow -RedirectStandardOutput "$tmp\game.txt"
Start-Sleep -Seconds 2
$inj = Start-Process (Join-Path $bin "aurora_inject$Bits.exe") -ArgumentList $game.Id, "`"$bin\aurora_overlay$Bits.dll`"" -PassThru -NoNewWindow -Wait
Write-Host "inyector: código $($inj.ExitCode)"
$game.WaitForExit(60000) | Out-Null
$fa.WaitForExit(40000) | Out-Null
Get-Content "$tmp\game.txt"
Get-Content "$tmp\aurora.txt"
if ($inj.ExitCode -ne 0 -or $game.ExitCode -ne 0) { Write-Host "::warning::La prueba de la barra dentro del juego ($Bits bits, $Mode) ha fallado"; exit 1 }
Write-Host "Prueba superada ($Bits bits, $Mode)"
