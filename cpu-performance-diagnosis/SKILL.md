---
name: cpu-performance-diagnosis
description: 只读诊断 Linux 宿主机 CPU 性能设置。适用于训练节点性能排查、核对 CPU 是否开启高性能模式、比较多台服务器的 CPUFreq 调频策略。当前检查每个在线逻辑 CPU 的 scaling_governor，定位非 performance 及缺失读数的 CPU。
---

# Linux CPU 性能诊断

## 检查 01 · CPU 调频策略

在用户指定的每台 Linux **宿主机**上分别取数。确认主机身份和时间，保留目标名与输出主机名的映射。只读检查，无需启动训练或修改配置。

有 Python 3 时，从本目录执行以下命令。远程执行时可将脚本通过标准输入传给已授权的 SSH 连接，无需在目标机安装依赖。

```bash
python3 scripts/check_governor.py
ssh "$target" python3 - < scripts/check_governor.py
```

以上两行按所在位置二选一。脚本输出 JSON，`by_governor` 给出每种策略的数量和 CPU 编号范围。退出码 0 表示全部开启，1 表示至少一颗在线 CPU 明确使用其他策略，2 表示证据不足。连接或启动失败单列为未检查，不能把 SSH 退出码解释成策略检测结果。

手动核对或目标没有 Python 时，读取以下原始值。

```bash
cat /sys/devices/system/cpu/online
cat /sys/devices/system/cpu/cpu*/cpufreq/scaling_governor
cat /sys/devices/system/cpu/online
```

将在线集合按编号范围展开，逐个核对 `cpuN/cpufreq/scaling_governor`。通配符输出按路径排序，不要用行号猜 CPU 编号。离线 CPU 不计入分母。

| 结论 | 判定条件 |
|---|---|
| 全部开启 | 在线集合非空且前后相同，每颗在线 CPU 都成功读到 `performance` |
| 未全部开启 | 在线集合稳定，至少一颗读到其他策略。列出策略、CPU 编号及同时存在的缺失项 |
| 无法确认 | 在线集合不可读、为空或采集中变化，或仅有部分 `performance` 读数且其余缺失 |

每台主机报告采集时间、在线数、有效读数、performance 数、其他策略及编号、缺失编号与原因。多机逐台列出，不合并机器计数。没有 `cpufreq` 文件时保留原始错误，不据此推断节能模式。

此项只判断 Linux 调频策略。它不能证明 CPU 始终运行于最高频率，也不能单独判定训练变慢的原因。参见 [Linux CPUFreq 文档](https://docs.kernel.org/admin-guide/pm/cpufreq.html#policy-interface-in-sysfs) 和 [CPU 热插拔及在线状态](https://docs.kernel.org/core-api/cpu_hotplug.html)。
