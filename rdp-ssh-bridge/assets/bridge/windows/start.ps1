#requires -Version 5.1
[CmdletBinding()]
param([switch]$SelfTest, [switch]$VerifyTargets)
Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'
$base = [IO.Path]::GetFullPath((Join-Path $env:LOCALAPPDATA 'CodexBridge'))
if ($PSScriptRoot -ne $base -or $base.StartsWith('\\')) {
    throw 'Start the local copy under %LOCALAPPDATA%\CodexBridge.'
}
$manifest = Get-Content -LiteralPath (Join-Path $base 'deployment.ready.json') -Encoding UTF8 -Raw | ConvertFrom-Json
if ($manifest.protocol_version -ne 1 -or $manifest.deployment_version -cne '1.0.0' -or
    $manifest.bridge_id -cne '__DG_PR_BRIDGE_ID__') { throw 'Wrong local release.' }
foreach ($name in @('start.ps1','worker.ps1','config.example.json')) {
    $file = Join-Path $base $name
    $expected = $manifest.sha256.PSObject.Properties["windows/$name"].Value
    if ((Get-FileHash -Algorithm SHA256 -LiteralPath $file).Hash -ne $expected) {
        throw "Local release checksum mismatch for $name."
    }
}
& (Join-Path $base 'worker.ps1') -SelfTest:$SelfTest -VerifyTargets:$VerifyTargets
