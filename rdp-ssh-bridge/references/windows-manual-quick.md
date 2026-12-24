# Windows 手工部署 · 一段式

在远程桌面当前用户的普通 Windows PowerShell 5.1 窗口运行。Mac 已生成完整交付包，且另行提供了清单 SHA-256。检查任务队列来源及已有 worker，避免两个实例同时运行。

从资源管理器核实实际 `\\tsclient\…` 目录。修改下面命令里的路径，然后在提示时粘贴来自 Mac 的清单 SHA-256。此脚本复制并校验本地文件，试写临时文件并完成离线自测。保持第一个窗口，以便读取随后启动的 worker 状态。

```powershell
$ErrorActionPreference = 'Stop'
$share = '\\tsclient\codex-bridge'
$local = Join-Path $env:LOCALAPPDATA 'CodexBridge'
$expected = (Read-Host 'Manifest SHA-256 supplied by the Mac operator').Trim()
whoami.exe
query.exe session (Get-Process -Id $PID).SessionId
$PSVersionTable.PSVersion

if ($expected -notmatch '^[0-9a-f]{64}$') { throw 'A valid manifest SHA-256 is required.' }
$manifestPath = Join-Path $share 'deployment.ready.json'
if ((Get-FileHash -LiteralPath $manifestPath).Hash -ne $expected) { throw 'Manifest hash mismatch.' }
if (Get-ChildItem -LiteralPath (Join-Path $share 'requests') -File -Filter *.json) {
    throw 'A pending request exists. Confirm its origin before starting the worker.'
}
$manifest = Get-Content -LiteralPath $manifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
$from = Join-Path $share 'windows\install.ps1'
$to = Join-Path $local 'install.ps1'
$installerSha = $manifest.sha256.PSObject.Properties['windows/install.ps1'].Value
if (!$installerSha -or (Get-FileHash -LiteralPath $from).Hash -ne $installerSha) { throw 'Installer hash mismatch.' }
[void][IO.Directory]::CreateDirectory($local)
if (!(Test-Path -LiteralPath $to)) { [IO.File]::Copy($from, $to, $false) }
if ((Get-FileHash -LiteralPath $to).Hash -ne $installerSha) { throw 'Local installer hash mismatch.' }
& $to -Share $share -ManifestHash $expected
```

看到 `Offline self-test completed` 后，若没有其他 worker 正在运行，在独立、可见的普通 PowerShell 窗口启动。

```powershell
powershell.exe -NoLogo -NoProfile -NoExit -File "$env:LOCALAPPDATA\CodexBridge\start.ps1"
```

当目标已按 `WINDOWS_SSH.md` 配置，并且所有已配置目标都允许本轮探测时，可在启动命令末尾加 `-VerifyTargets`。若执行策略阻止本地副本，保留错误并按组织批准路径处理。

用第二个普通 PowerShell 窗口观察两次心跳，确保同一实例且时间前进。将实际映射赋值给 `$share`。

```powershell
$share = '\\tsclient\codex-bridge'
$beatPath = Join-Path $share 'status\worker.json'
$first = Get-Content -LiteralPath $beatPath -Raw -Encoding UTF8 | ConvertFrom-Json
Start-Sleep -Seconds 10
$second = Get-Content -LiteralPath $beatPath -Raw -Encoding UTF8 | ConvertFrom-Json
if ($first.instance_id -cne $second.instance_id -or $second.heartbeat_at -le $first.heartbeat_at -or
    $second.file_channel -ne 'ok' -or $second.state -notin @('idle','busy')) { throw 'Heartbeat not confirmed.' }
$second | ConvertTo-Json -Depth 5
```

暂停在文件被替换的短暂间隙时，可以重读。保持 worker 窗口和 RDP 会话，通知 Mac 发随机 ping，并在获准时按目标做 SSH 验证。从 `DEPLOY_WINDOWS.md` 可查看逐项诊断与日志记录步骤。

正常停止时，仅在同一用户的普通 PowerShell 窗口运行下面的命令，然后等待原窗口显示 `Stopped.`。

```powershell
[IO.File]::WriteAllText((Join-Path $env:LOCALAPPDATA 'CodexBridge\stop.request'), 'stop')
```
