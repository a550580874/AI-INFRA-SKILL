# Windows 部署说明 · Codex 文件桥接 1.0.0

使用当前 RDP 用户的普通 Windows PowerShell 5.1。无需管理员权限、安装软件、注册服务、开机自启或打开网络端口。只运行已核实的本地副本。远程会话需保持连接，重定向路径随会话而变化。

## 1. 确认本次发布和安装目录

预期共享路径为 `\\tsclient\codex-bridge`。若实际名称不同，先核实当前 RDP 映射，改用真实的 `\\tsclient\…` 路径。不要把旧报告视为本次检查。首先核对用户、会话、PowerShell、策略及共享路径。若已有同 ID 的活动心跳，先核查进程和窗口，复用正常实例，不覆盖运行中的程序。

```powershell
$ErrorActionPreference = 'Stop'
$share = '\\tsclient\codex-bridge'
$local = Join-Path $env:LOCALAPPDATA 'CodexBridge'
whoami.exe
query.exe session (Get-Process -Id $PID).SessionId
$PSVersionTable.PSVersion
Get-ExecutionPolicy
Get-ChildItem -LiteralPath $share -Force -Name
Get-Command ssh.exe -ErrorAction SilentlyContinue
$manifestPath = Join-Path $share 'deployment.ready.json'
$manifest = Get-Content -LiteralPath $manifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
$identity = Get-Content -LiteralPath (Join-Path $share 'bridge.json') -Raw -Encoding UTF8 | ConvertFrom-Json
foreach ($m in @($manifest, $identity)) {
    if ($m.bridge_id -cne $identity.bridge_id -or
        $m.protocol_version -ne 1 -or $m.deployment_version -cne '1.0.0') { throw 'Wrong release' }
}
[guid]$bridgeGuid = [guid]::Empty
if (![guid]::TryParse([string]$identity.bridge_id, [ref]$bridgeGuid)) { throw 'Invalid bridge ID' }
$manifestHash = (Get-FileHash -LiteralPath $manifestPath -Algorithm SHA256).Hash
$manifestHash
foreach ($entry in $manifest.sha256.PSObject.Properties) {
    if ($entry.Name -cnotmatch '\A(?:windows/|mac/)?[A-Za-z0-9_][A-Za-z0-9_.-]*\z') { throw 'Unsafe manifest path' }
    $path = Join-Path $share ($entry.Name.Replace('/','\'))
    if ((Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash -ne $entry.Value) {
        throw "Hash mismatch $($entry.Name)"
    }
}
```

如收到 Mac 单独提供的清单 SHA-256，同时比对 `$manifestHash`。只在确认目录仅由可信人员写入时部署。使用不同共享目录时，先用远程资源管理器确认映射，再改示例中的 `$share`。若共享的 `requests` 根目录内已有待执行的 JSON，先向用户核实来源和授权，不用已有任务做部署测试。不要打开认证材料。

读写检查仅在 `status` 创建随机临时文件，读回同一份内容并清理。

```powershell
$nonce = [guid]::NewGuid().ToString('N')
$tmp = Join-Path $share "status\io-$nonce.tmp"
$utf = [Text.UTF8Encoding]::new($false)
try {
    [IO.File]::WriteAllText($tmp, $nonce, $utf)
    if ([IO.File]::ReadAllText($tmp, $utf) -cne $nonce) { throw 'RDP readback mismatch' }
} finally {
    if ([IO.File]::Exists($tmp)) { [IO.File]::Delete($tmp) }
}
```

## 2. 复制本地固定版本

下列命令仅复制清单及三个 Windows 文件。已有同版本文件会复核摘要。若已有不同版本，先停止旧实例、备份原文件并核实版本，不覆盖用户配置和 `data`。不要从共享目录运行任何 PS1 文件。

```powershell
[void][IO.Directory]::CreateDirectory($local)
foreach ($name in @('deployment.ready.json','start.ps1','worker.ps1','config.example.json')) {
    $dst = Join-Path $local $name
    if ($name -eq 'deployment.ready.json') {
        $src = $manifestPath
        $expected = $manifestHash
    } else {
        $src = Join-Path $share "windows\$name"
        $expected = $manifest.sha256.PSObject.Properties["windows/$name"].Value
    }
    if (!$expected) { throw "Missing manifest entry $name" }
    if (!(Test-Path -LiteralPath $dst)) { [IO.File]::Copy($src, $dst, $false) }
    if ((Get-FileHash -LiteralPath $dst -Algorithm SHA256).Hash -ne $expected) {
        throw "Local file mismatch $name"
    }
}
$configPath = Join-Path $local 'config.json'
if (!(Test-Path -LiteralPath $configPath)) {
    $cfg = Get-Content -LiteralPath (Join-Path $local 'config.example.json') -Raw -Encoding UTF8 | ConvertFrom-Json
    $cfg.share = $share
    $ssh = Get-Command ssh.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($ssh) {
        $ssh.Source
        $ssh.Version
        if ($ssh.Source -eq (Join-Path $env:SystemRoot 'System32\OpenSSH\ssh.exe')) { $cfg.ssh_path = $ssh.Source }
    }
    [IO.File]::WriteAllText($configPath, (ConvertTo-Json -InputObject $cfg -Depth 5), $utf)
}
```

确认本地 `config.json` 的 `bridge_id`、`share` 和 `ssh_path`。已有配置只在本地编辑，绝不复制到共享目录。客户端路径应为经核实的本地 OpenSSH `ssh.exe` 绝对路径。若找不到客户端，保留示例路径和空目标，报告 SSH 未就绪，继续验证文件功能。不要安装软件。

## 3. 配置目标和离线自测

**尚未指定目标时，保留 `"targets": []`，直接进行自测并启动。** 仅在用户明确指定后配置所需别名。已有登录进程、保存的主机列表和图形客户端均不足以授权。禁止读取或导出私钥、登录参数、令牌或完整 SSH 配置。对于明确授权的连接，只需确认本地 OpenSSH 已能识别其主机别名或 `user@host`。示例如下，不能把示例当成目标。

```json
{
  "targets": [
    {"alias": "myhost", "destination": "approved-openssh-alias", "port": null}
  ]
}
```

仅替换本地配置中的 `targets`。`port` 为 `null` 时沿用 OpenSSH 配置，也可填 1 到 65535 的整数。最多 32 个目标。`alias` 是 1 到 63 个 ASCII 字母、数字、点、下划线或连字符，首字符为字母或数字。避免使用 Keys、Count、Values、PSBase、PSObject、ContainsKey。`destination` 只能是简单的 OpenSSH 主机别名、主机名、IPv4 或 `user@host`。不把命令、选项、密码或私钥路径放进字段。只有被授权向该目标提交 Linux 脚本的人才能拥有此目录的写权限。

在同一个普通 PowerShell 中运行本地自测。先检查语法，再用本地临时数据运行实际 worker 的解析、去重、断线恢复和限长逻辑。自测不会连接 SSH、写入正式队列或发布在线心跳。若失败，复制脱敏后的原始报错至部署报告，交给 Mac Codex 修复，不改代码。

```powershell
foreach ($file in @('start.ps1','worker.ps1')) {
    $parseErrors = $null
    $tokens = $null
    $null = [System.Management.Automation.Language.Parser]::ParseFile((Join-Path $local $file), [ref]$tokens, [ref]$parseErrors)
    if ($parseErrors.Count) { $parseErrors; throw "PowerShell parse failed $file" }
}
& (Join-Path $local 'start.ps1') -SelfTest
```

必须看到 `Offline self-test completed`，再执行下一步。若执行策略、AppLocker、组策略或语言模式阻止运行，保留原始错误，不加绕过参数、不解除文件保护、不修改系统策略。

## 4. 在独立的可见窗口启动

使用当前用户。先检查上次留下的任务、心跳和本地日志，避免多开。默认命令不探测任何服务器。

```powershell
$ps = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$start = Join-Path $local 'start.ps1'
$line = '-NoLogo -NoProfile -NoExit -File "' + $start + '"'
$window = Start-Process -FilePath $ps -ArgumentList $line -WorkingDirectory $local -WindowStyle Normal -PassThru
$window.Id
```

若已取得目标授权，且本地列表仅含本次确认的目标，在执行上面的 `Start-Process` **之前**追加 `$line += ' -VerifyTargets'`，只启动一次。此选项对列表中每个目标各执行一次 `hostname && whoami && pwd`。无目标时不要加该选项。需要更新配置时先按下文正常停止，再启动本地副本。禁止关闭主机密钥校验。若需首次确认主机指纹、密码、MFA 或解锁密钥，由用户通过正常登录渠道完成，禁止保存凭据。SSH 255 原因以本地探测 stderr 为准，不能一概断言是密码错误。

## 5. 验证并返回部署结果

等待文件生成后读取两次。核对心跳前进、实例一致、用户正确、进程 ID 与本次启动的窗口一致。`-NoExit` 会在脚本出错后保留窗口，不能只看进程。

```powershell
$beat = Join-Path $share 'status\worker.json'
$until = [DateTime]::UtcNow.AddSeconds(60)
$first = $null
$second = $null
do {
    Start-Sleep -Seconds 2
    try { $b = Get-Content -LiteralPath $beat -Raw -Encoding UTF8 | ConvertFrom-Json } catch { continue }
    if ($b.pid -ne $window.Id -or $b.bridge_id -cne $manifest.bridge_id -or
        $b.protocol_version -ne 1 -or $b.deployment_version -cne '1.0.0' -or
        $b.user -ne [Security.Principal.WindowsIdentity]::GetCurrent().Name -or
        $b.file_channel -ne 'ok' -or $b.state -notin @('idle','busy')) { continue }
    if (!$first) { $first = $b; continue }
    if ($b.instance_id -ceq $first.instance_id -and $b.heartbeat_at -gt $first.heartbeat_at) {
        $second = $b
        break
    }
} while ([DateTime]::UtcNow -lt $until)
if (!$second) { throw 'No advancing heartbeat from this worker. Inspect its window and local worker.log.' }
$second | ConvertTo-Json -Depth 5
```

若使用了 `-VerifyTargets`，等当前实例探测完成后核对 `status\ssh-probes.json` 与 `ssh_by_target`，查看本地 `data\<bridge_id>\probes\<id>.result.json` 的退出码和身份。不得将未经脱敏的内容复制到共享报告。没有目标时保留进程，状态写为“文件通道可用，SSH 未就绪”，随后向用户询问“你平常连接目标服务器使用的 SSH 命令或已保存连接名称是什么？”不索取凭据。

将实际共享路径、本地目录、用户、会话、PowerShell、部署版本、进程 ID、实例 ID、两次心跳、文件读写结果、SSH 目标别名和验证结果写入 `status\deploy-report.json`。保留旧报告历史，使用 `ConvertTo-Json -Depth 12` 序列化，按 UTF-8 写临时文件后发布并读回验证。若失败，注明 `failed_step`、环境、脱敏的原始错误和已完成步骤。若无法写共享目录，直接告知用户。不要编辑 `worker.json`、任务结果或清单。Windows 部署完成后留下窗口，通知 Mac Codex 做随机 ping 和端到端验收。

若 Windows Agent 可以读取却无法用普通进程写入 RDP 共享，记录失败 API 和原始错误。保持同一用户和同一个共享目录，由用户在普通 PowerShell 中复核。以实际推进的心跳和 Mac 随机 ping 为验收依据，保留安全限制。

若探测返回 127，查看其 Windows 本地 stderr。只有当 stderr 实际显示首 token 前存在 U+FEFF，且独立 BatchMode 参数式只读检查通过时，才在 Mac 的联调命令中采用空首行。空首行的诊断可能仍出现在 stderr。验证实际正文输出与退出码。`ssh_ready` 代表 SSH 连接到某个目标，可能同时存在一次失败的探测。

## 6. 正确停止

在同一用户的另一个普通 PowerShell 窗口运行以下命令。worker 完成当前任务后停止取新任务并尽力发布 `stopped`。看到原窗口的 `Stopped.` 后即可关闭它。若网络阻塞，等待 I/O 返回。不要强杀其他 SSH 进程。

```powershell
$stop = Join-Path $env:LOCALAPPDATA 'CodexBridge\stop.request'
[IO.File]::WriteAllText($stop, 'stop')
```

紧急中断时可在 worker 自己的窗口按 Ctrl+C。已开始的远端任务可能仍在运行，下次启动时检查 `unknown`。本机 `worker.log`、`worker.lock`、`config.json` 和 `data` 留在 Windows，不要清除去重记录。
