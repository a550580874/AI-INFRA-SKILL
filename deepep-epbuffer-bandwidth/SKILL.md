---
name: deepep-epbuffer-bandwidth
description: 复测或复算 Ascend ops-transformer DeepEP EPBuffer 单机 EP8 的 Dispatch 和 Combine 通信有效带宽。适用于 defer_epilogue 开关、async 与 deferred_same 两档 Epilogue 时间差、远端包去重和逐 rank GB/s 分析。
---

# DeepEP 单算子带宽评估

先确认目标是独立算子的 defer 差分法。整网通信耗时、Host 排队、单个 kernel 的直接吞吐另行报告。先读[复测口径](references/method.md)，核实设备、脚本版本和统计范围。

## 准备

先按现有数据选择入口，避免重复占用 8 张卡。

| 已有材料 | 使用入口 |
| --- | --- |
| 历史 `devices-0-7-async/`、`devices-0-7-deferred_same/` 或 8–15 对应目录，包含独占日志 | [原始差分脚本](scripts/ep8-bandwidth.py)，见[原目录复算](references/method.md#原目录复算) |
| 新采集的 `pair.json`、`off/` 和 `on/` | `python scripts/bandwidth.py ./pair01` |
| 需要重新采集 | 先生成预览，核对路由、采样和设备映射，再在已分配的设备上启动 |

1. 新采集使用同一台节点同一组已授权的 8 卡。遵循现场租约，核实设备映射、空闲状态、CANN、torch_npu、EPBuffer 包的实际加载路径与版本，保存日志及外部进程采样。两档保持一致。
2. 使用包含指定提交的完整 Git 仓库。以下命令在本技能目录运行。预览会生成独立脚本副本，不启动设备。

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

两次实际运行的入口分别是 `pair01/off/moe_train_test_epbuffer.py` 和 `pair01/on/moe_train_test_epbuffer.py`。两个文件的代码相同，启动器逐次注入各目录的 `overrides.json`。单独执行这两个 Python 文件会漏掉环境变量，可能让两次都走默认模式。启动器不负责申请卡或监控其他作业，运行前后及采样期间另查设备占用。

- 启动器从 Git 对象读取固定提交，修改副本的预热和采样次数，额外记录路由指纹。原仓库不变。保留 `pair.json`、两档 `overrides.json`、`run.log`、`route.sha256`、`combine_communication_volume.json` 及 profiler 目录。
- 默认解析每档 `Profiling_Result_epbuffer_continue` 下的 `op_summary*.csv`。若工具只导出了 `kernel_details*.csv`，改用 `--format kernel`。若只有原始采集，先用配套 profiler 导出带设备号、算子名和微秒时长的 CSV。每档每卡每个 Epilogue 应各有 6 笔。
- 查时间线验证两档的独立矩阵乘、通信流、主核和 Epilogue 顺序。若任务失败、设备映射不明、路径未生效、路由变动、样本缺失、混入其他作业或时间差非正，标注原因，该组不发布带宽。
- 输出 `rank-bandwidth.csv` 与 `summary.csv`。分 Dispatch、Combine 列出物理设备、样本数、两档时长、差值、远端字节量、每卡带宽及八卡均值和范围。附脚本提交、包版本、两档日志、原始轨迹与计算命令。写明重叠假设及未覆盖项，避免推算整网收益。
