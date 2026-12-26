#requires -Version 5.1
[CmdletBinding()]
param(
    [Parameter(Mandatory=$true)][string]$Share,
    [Parameter(Mandatory=$true)][ValidatePattern('^[0-9a-fA-F]{64}$')][string]$ManifestHash
)
Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'
$local = [IO.Path]::GetFullPath((Join-Path $env:LOCALAPPDATA 'CodexBridge'))
if ($PSScriptRoot -ne $local) { throw 'Run the verified installer copy from the local CodexBridge folder.' }
if ($Share -notmatch '\A\\\\tsclient\\[^\\/:*?"<>|]+(?:\\[^\\/:*?"<>|]+)*\z' -or
    $Share -match '(?:^|\\)\.{1,2}(?:\\|$)') { throw 'Use the verified RDP redirect path.' }
$release = Join-Path $Share 'deployment.ready.json'
if ((Get-FileHash -LiteralPath $release).Hash -ne $ManifestHash) { throw 'Deployment manifest checksum mismatch.' }
$m = Get-Content -LiteralPath $release -Raw -Encoding UTF8 | ConvertFrom-Json
$b = Get-Content -LiteralPath (Join-Path $Share 'bridge.json') -Raw -Encoding UTF8 | ConvertFrom-Json
if ($m.bridge_id -cne '__DG_PR_BRIDGE_ID__' -or $b.bridge_id -cne $m.bridge_id -or
    $m.protocol_version -ne 1 -or $b.protocol_version -ne 1 -or
    $m.deployment_version -cne '1.0.0' -or $b.deployment_version -cne $m.deployment_version) {
    throw 'Mismatched bridge identity or release.'
}
foreach ($entry in $m.sha256.PSObject.Properties) {
    if ($entry.Name -cnotmatch '\A(?:windows/|mac/)?[A-Za-z0-9_][A-Za-z0-9_.-]*\z') { throw 'Unsafe manifest path.' }
    $src = Join-Path $Share ($entry.Name.Replace('/','\'))
    if ((Get-FileHash -LiteralPath $src).Hash -ne $entry.Value) { throw "Checksum mismatch $($entry.Name)" }
}
if ((Get-FileHash -LiteralPath $PSCommandPath).Hash -ne $m.sha256.PSObject.Properties['windows/install.ps1'].Value) {
    throw 'Local installer checksum mismatch.'
}
$utf = [Text.UTF8Encoding]::new($false)
$nonce = [guid]::NewGuid().ToString('N')
$probe = Join-Path $Share "status\io-$nonce.tmp"
try {
    [IO.File]::WriteAllText($probe, $nonce, $utf)
    if ([IO.File]::ReadAllText($probe, $utf) -cne $nonce) { throw 'RDP read/write check failed.' }
} finally {
    if ([IO.File]::Exists($probe)) { [IO.File]::Delete($probe) }
}
foreach ($name in @('deployment.ready.json','start.ps1','worker.ps1','config.example.json')) {
    $to = Join-Path $local $name
    if ($name -eq 'deployment.ready.json') {
        $from = $release
        $sha = $ManifestHash
    } else {
        $from = Join-Path $Share "windows\$name"
        $sha = $m.sha256.PSObject.Properties["windows/$name"].Value
    }
    if (!(Test-Path -LiteralPath $to)) { [IO.File]::Copy($from, $to, $false) }
    if ((Get-FileHash -LiteralPath $to).Hash -ne $sha) { throw "Existing local file mismatch $name" }
}
$config = Join-Path $local 'config.json'
if (!(Test-Path -LiteralPath $config)) {
    $c = Get-Content -LiteralPath (Join-Path $local 'config.example.json') -Raw -Encoding UTF8 | ConvertFrom-Json
    $c.share = $Share
    $standard = Join-Path $env:SystemRoot 'System32\OpenSSH\ssh.exe'
    if (Test-Path -LiteralPath $standard -PathType Leaf) { $c.ssh_path = $standard }
    [IO.File]::WriteAllText($config, (ConvertTo-Json -InputObject $c -Depth 5), $utf)
}
$configReadback = Get-Content -LiteralPath $config -Raw -Encoding UTF8 | ConvertFrom-Json
if ($configReadback.bridge_id -cne $m.bridge_id -or $configReadback.share -ne $Share) {
    throw 'Existing local config belongs to a different bridge or share.'
}
& (Join-Path $local 'start.ps1') -SelfTest
Write-Output "Verified local files and offline self-test. Installation path $local"
