---
name: deepep-epbuffer-bandwidth
description: 复测或复算 Ascend ops-transformer DeepEP EPBuffer 单机 EP8 的 Dispatch 和 Combine 通信有效带宽。适用于 defer_epilogue 开关、async 与 deferred_same 两档 Epilogue 时间差、远端包去重和逐 rank GB/s 分析。
---

# DeepEP 单算子带宽评估

先确认目标是独立算子的 defer 差分法。整网通信耗时、Host 排队、单个 kernel 的直接吞吐另行报告。先读[复测口径](references/method.md)，核实设备、脚本版本和统计范围。

## 准备

1. 有历史配对时，先查原始脚本、运行配置、路由与两档逐卡采集。能复算就复算，不重复占卡。
2. 新采集使用同一台节点同一组已授权的 8 卡。遵循现场租约，核实设备映射、空闲状态、CANN、torch_npu、EPBuffer 包的实际加载路径与版本，保存日志及外部进程采样。两档保持一致。
3. 使用包含指定提交的完整 Git 仓库。以下命令在本技能目录运行。预览会生成独立脚本副本，不启动设备。

```bash
git clone --branch epbuf_reduce https://gitcode.com/zhong-zixin/moe_train_test.git
python scripts/run_pair.py ./moe_train_test ./preview
```

## 采集与计算

在已初始化 DeepEP 的环境中，确认 `ASCEND_RT_VISIBLE_DEVICES` 对应现场分配的 8 卡。运行目录必须尚未创建。启动器使用同一 Python，按 off、on 顺序运行两个独立进程。无需套第二层 torchrun。

```bash
python scripts/run_pair.py ./moe_train_test ./pair01 --run
python scripts/bandwidth.py ./pair01
```

- 启动器从 Git 对象读取固定提交，修改副本的预热和采样次数，额外记录路由指纹。原仓库不变。保留 `pair.json`、两档 `overrides.json`、`run.log`、`route.sha256`、`combine_communication_volume.json` 及 profiler 目录。
- 默认解析每档 `Profiling_Result_epbuffer_continue` 下的 `op_summary*.csv`。若工具只导出了 `kernel_details*.csv`，改用 `--format kernel`。若只有原始采集，先用配套 profiler 导出带设备号、算子名和微秒时长的 CSV。每档每卡每个 Epilogue 应各有 6 笔。
- 查时间线验证两档的独立矩阵乘、通信流、主核和 Epilogue 顺序。若任务失败、设备映射不明、路径未生效、路由变动、样本缺失、混入其他作业或时间差非正，标注原因，该组不发布带宽。
- 输出 `rank-bandwidth.csv` 与 `summary.csv`。分 Dispatch、Combine 列出物理设备、样本数、两档时长、差值、远端字节量、每卡带宽及八卡均值和范围。附脚本提交、包版本、两档日志、原始轨迹与计算命令。写明重叠假设及未覆盖项，避免推算整网收益。
