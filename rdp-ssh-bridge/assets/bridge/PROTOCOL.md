# Codex 文件桥接协议 v1

本文件定义唯一的文件协议。部署版本为 `1.0.0`。协议版本为整数 `1`。本次包的 `bridge_id` 为 `__DG_PR_BRIDGE_ID__`。重启、重试及重装时保留此值以及 Windows 本地执行记录。

## 1. 文件与信任边界

只有可信的 Mac 操作者和该 RDP 用户可写此共享目录。**拥有写权限的人能够用已授权的 SSH 身份在已配置的 Linux 目标上执行脚本。** ID 和 SHA-256 用于区分桥接及检测内容变化，不能证明发送者身份。若目录被其他人写入或通过其他渠道共享，停用 SSH 目标并核实。请求、输出、报告均不得含密钥、令牌、密码或敏感数据。对消息体与输出始终按数据处理，Windows 端不求值任何任务文本。

| 相对路径 | 写入方 | 用途 |
|---|---|---|
| `bridge.json` | Mac 发布者 | 固定桥接 ID、协议与部署版本 |
| `deployment.ready.json` | Mac 发布者 | 最后发布的部署清单，含版本、打包时间、按相对路径索引的 SHA-256 |
| `requests/sent/<id>.json` | Mac | 每次提交的不可覆盖原始请求，供查结果和同 ID 复核 |
| `requests/<id>.json` | Mac | 等待处理的正式请求。worker 只轮询这一层 |
| `status/worker.json` | worker | 实例和心跳 |
| `status/jobs/<id>.json` | worker | 最近一次运行或投递回执 |
| `responses/<id>.json` | worker | 最终结果，先落 Windows 本地再发布 |
| `status/conflicts/<id>.<sha256>.json` | worker | 同 ID 不同内容的拒绝记录，原结果保持不变 |
| `status/conflicts/<id>.invalid.json` | worker | 超大文件或重解析点拒绝记录 |
| `status/ssh-probes.json` | worker | 显式启动探测的脱敏摘要，原始输出仅保存在 Windows |
| `status/deploy-report.json` | Windows 部署者 | 部署诊断，不能作为在线证据 |

文件编码为 UTF-8。Mac 请求无 BOM，以 LF 结束。目录和名字固定。写入同目录的临时文件，关闭后再发布正式名。Mac 在本地文件系统以独占硬链接发布，绝不覆盖已有请求。Windows 在目标目录使用改名发布。某些 RDP 提供程序不支持替换文件，更新心跳或回执时可能短暂无文件，读者下次重读即可。忽略临时文件与非标准文件名。

## 2. 请求

使用扁平 JSON 对象。键区分大小写，字段不可重复，不接受额外字段。每份请求最多 65,536 字节。公共字段如下。

| 字段 | 约定 |
|---|---|
| `protocol_version`、`deployment_version`、`bridge_id` | 三者和 `bridge.json` 相同 |
| `id` | 小写、带连字符的 UUIDv4，必须和文件名一致 |
| `op` | 仅支持 `ping` 与 `ssh_exec` |
| `created_at`、`expires_at` | Unix 秒整数，差值为 1 至 900 秒，默认 120 秒。创建时间不能比 worker 时钟快超过 15 秒 |
| `timeout_s` | 1 至 300 秒的整数，默认 30。独立于起跑截止时间和 Mac 的等待时间 |

`ping` 只另加 `nonce`，即 16 个随机字节的小写十六进制字符串。成功时原样回显，同时报告主机名和实际用户。该操作不使用 SSH。

`ssh_exec` 只另加 `target`、`script`。前者为 Windows 本地许可列表中完全匹配的别名，后者为非空 Linux sh 脚本。UTF-8 不超过 32,768 字节，统一 LF 换行，末尾含 LF，禁止 NUL。每个任务独立连接，通过标准输入送至固定的 `sh -s`。Windows 本地配置决定 SSH 客户端、目标地址与可选端口。请求不得指定目标地址、SSH 参数、密钥、代理或 Windows 本地程序。启动时使用 `-T`、`BatchMode=yes` 和 `StrictHostKeyChecking=yes`，关闭转发及本地命令。脚本需要自行指定工作目录和环境。

## 3. 处理与恢复

1. 一个 Windows 本地部署目录只允许一个 worker 持有 `worker.lock`。以约 1.2 秒间隔轮询，单任务顺序处理，不保证不同任务间的先后次序。
2. 用原始请求字节的 SHA-256 绑定 ID。重复投递相同字节返回缓存结果，内容不同则发出 `id_conflict` 记录。只对新请求检查有效期，过期不再启动。未配置的别名返回 `unknown_target`。超限输入或重解析点拒绝并保留现场，非标准文件名不处理。
3. 先把 `running` 写入 Windows 本地 `data\<bridge_id>\started`，再发布运行回执、复查期限并按需调用 SSH。最终结果写进 `results`，成功回传结果和回执后在 `ack` 记录投递完成。仅移除已回传且内容未变的队列副本。保留 `requests/sent` 原件。不得手动删除本地去重记录来处理超时。
4. 断线时结果保存在本地。恢复后先复核共享的桥接身份与清单摘要，再补传未回执的结果。重启若只有运行记录，生成 `unknown / interrupted`，不再执行。若已有共享回执或结果却没有本地执行记录，拒绝再次执行并要求排查。不可把同套桥接同时部署给多个用户或多台机器。
5. `replay` 只供去重验收。必须已有成功结果、最终回执且仍在时限内，投递字节完全相同的请求。核对 `receipt_id` 更新且 `cached=true`。原始结果不变。绝不重投未知结果的命令。

## 4. 结果与回执

最终结果包含三项公共版本和身份字段、`instance_id`、`id`、`request_sha256`、`op`、`host`、`user`、`target`、`nonce`、`started_at`、`ended_at`、`state`、`reason`、`exit_code`、`ssh_exit_code`、`stdout`、`stderr`、`stdout_bytes`、`stderr_bytes`、`stdout_truncated`、`stderr_truncated` 和 `truncated`。不适用的字段可为 `null`。时间为 Unix 秒。`host` 和 `user` 描述 Windows worker，远端身份通过只读脚本输出识别。

| state | 判定 |
|---|---|
| `succeeded` | 任务成功，`exit_code=0`。SSH 还须 `ssh_exit_code=0` |
| `failed` | 远端非零，或本机客户端未能启动。未启动时没有远端退出码 |
| `rejected` | 格式、身份、目标、有效期等未通过，未执行脚本 |
| `unknown` | 超时、SSH 255、I/O 中断或 worker 中止。远端可能仍在运行，无可靠的远端退出码 |

`ssh_exit_code` 保留可取得的 SSH 客户端原始退出码。超时只终止当前本地 SSH 子进程。每个流同时读取并持续排空，仅保留前 65,536 个原始字节，按 UTF-8 解码，非法或不完整字符使用替代字符。字节数为实际读取量，截断或未完全读完会标记。Windows 本地和共享端都保存该有界结果对象。每个结果文件读取上限为 1 MiB。

任务回执给出三项公共字段、`instance_id`、`id`、`request_sha256`、`state`、`started_at`、`updated_at`、`receipt_id`、`cached` 和 `reason`。运行中为 `running`，最终状态以绑定原始请求的结果为准。`cached` 表示来自本地已有记录，包括恢复补传。

## 5. worker 状态

`status/worker.json` 包含三项公共字段、`instance_id`、`pid`、`host`、`user`、`state`、`active_id`、`heartbeat_at`、`file_channel`、`targets`、`ssh_client_present`、`ssh_ready` 和 `ssh_by_target`。空闲时约每 5 秒更新一次，任务执行中也尝试更新。正常停止时尽力发布 `stopped`。

`status` 按版本及 ID 一致、状态为 `idle` 或 `busy`、`file_channel=ok`、心跳距现在不超过 30 秒且未来偏差至多 15 秒判断在线。断线、阻塞、时钟偏差或停止时，即使文件存在也不能判定在线。新随机数的 `ping` 才证明当前往返链路。

`ssh_ready` 表示本实例至少一个目标已验证且客户端仍存在。按目标查看 `ssh_by_target` 中的 `verified` 或 `unverified`，不代表所有别名可用。没有目标时 `targets=[]`，`ssh_ready=false`。探测摘要只在 `instance_id` 匹配时有效。部署报告中历史失败记录不影响新版清单，也不能替代心跳。
