# Windows OpenSSH 目标配置

在桥接已启动且验证文件通信后按需配置。使用当前 Windows 用户的 SSH 客户端。目标由用户给出用户名、主机名或地址和端口。保存的 OpenSSH Host 可以复用，经其他终端登录过则仍需实际验证非交互认证。桥接目标只允许当前用户明确批准的主机。

## 远程 Agent 提示词

请对用户指定目标逐个核对 OpenSSH 的 Host、HostName、User 和 Port，保留已有用户配置。严格验证主机身份并使用 BatchMode 运行 hostname、whoami、pwd。成功且身份一致后，把通过的别名写入 Windows 本地 CodexBridge config.json 的 targets 数组。保持 bridge_id、share 和 ssh_path，记录改动及脱敏验证结果。在用户自己的普通 PowerShell 重启本地 worker 前，先核实当前实例空闲且队列已清空。凭据和本地配置禁止写入共享目录。需要密码、MFA、密钥解锁或首次确认主机指纹时请告知用户。

## 手工 PowerShell

`myhost` 只作示例。先在自己用户的 `%USERPROFILE%\.ssh\config` 编辑已有或新增 Host 段。保留其他连接定义。也可在 bridge 配置中直接使用 `user@host` 和端口。

```sshconfig
Host myhost
    HostName server.example.invalid
    User operator
    Port 22
    StrictHostKeyChecking yes
```

首次主机确认由用户在可信渠道核对真实指纹后处理。不能用关闭校验来代替认证。下方只显示必要连接字段，并使用与 worker 等效的 SSH 选项检查主机、用户和目录。

```powershell
$alias = 'myhost'
$ssh = Join-Path $env:SystemRoot 'System32\OpenSSH\ssh.exe'
& $ssh -G $alias | Select-String -Pattern '^(hostname|user|port) '
$opts = @('-T','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','UpdateHostKeys=no',
          '-o','ConnectTimeout=8','-o','ConnectionAttempts=1','-o','ClearAllForwardings=yes',
          '-o','ForwardAgent=no','-o','ForwardX11=no','-o','PermitLocalCommand=no',
          '-o','ControlMaster=no','-o','ControlPath=none')
& $ssh @opts $alias 'hostname && whoami && pwd'
$LASTEXITCODE
```

核对真实身份及退出码 0 后，用下面的命令把目标加入本地配置。示例使用已经核实的 OpenSSH 别名。对于未完成认证的目标，保留原配置并报告卡在哪个步骤。

```powershell
$path = Join-Path $env:LOCALAPPDATA 'CodexBridge\config.json'
$config = Get-Content -LiteralPath $path -Raw -Encoding UTF8 | ConvertFrom-Json
if (@($config.targets | Where-Object { $_.alias -eq $alias }).Count) { throw 'Alias already exists. Inspect the local mapping.' }
$config.targets = @($config.targets) + @([pscustomobject]@{ alias=$alias; destination=$alias; port=$null })
$scratch = $path + '.' + [guid]::NewGuid().ToString('N') + '.tmp'
$backup = $path + '.' + [guid]::NewGuid().ToString('N') + '.bak'
$enc = [Text.UTF8Encoding]::new($false)
[IO.File]::WriteAllText($scratch, (ConvertTo-Json -InputObject $config -Depth 6), $enc)
$verified = Get-Content -LiteralPath $scratch -Raw -Encoding UTF8 | ConvertFrom-Json
if ($verified.bridge_id -cne $config.bridge_id -or $verified.targets -isnot [array]) { throw 'Invalid local config.' }
[IO.File]::Replace($scratch, $path, $backup)
```

配置只在下次启动生效。按部署说明正常停止当前 worker，保留日志、配置和本地任务记录。等原窗口确认已停止后从用户的普通 PowerShell 启动。仅在已配置的所有目标都在授权范围内时运行探测版。

```powershell
powershell.exe -NoLogo -NoProfile -NoExit -File "$env:LOCALAPPDATA\CodexBridge\start.ps1" -VerifyTargets
```

查看 `status\worker.json` 的实时实例心跳和 `status\ssh-probes.json` 的同实例探测记录。`verified` 可能表示 SSH 已到达远端，但具体脚本非零。查看本地探测结果的 stdout、stderr 和退出码。Mac 仍需执行一次自己的只读身份检查。
