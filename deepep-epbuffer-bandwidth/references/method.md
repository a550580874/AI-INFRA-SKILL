# EP8 defer 差分法

## 锁定测试脚本

- [上游入口](https://gitcode.com/zhong-zixin/moe_train_test/blob/e13baf7407c5f7f066a13559680d04ad6242156f/moe_train_test_epbuffer.py) 与 [使用说明](https://gitcode.com/zhong-zixin/moe_train_test/blob/e13baf7407c5f7f066a13559680d04ad6242156f/docs/epbuffer/README_EPBUFFER.md)。
- [EPBuffer 开发分支](https://gitcode.com/zhong-zixin/ops-transformer/tree/cmb_code) 供检查接口。测试仓提交不能证明安装的算子包版本，另存构建提交、包哈希、设备及运行时版本。
- [双档启动器](../scripts/run_pair.py) 与 [逐卡计算器](../scripts/bandwidth.py) 用于复现这套方法。上游默认 105 轮取末 50 轮，复测副本使用 11 轮取末 6 轮。不能把不同采样配置混算。

## 两档只改变 defer

单机 EP8，连续 Dispatch 和 Combine。每 rank 4,096 token，hidden 7,168，BF16，256 专家，TopK 8，seed 1099，行对齐 1，AIC/AIV 16/32。Dispatch 带权重且不用已有 handle，CPU 同步关闭。Combine 不带权重，开启 multiple reduction。运行前核对当前包的实际控核和 stream 配置。

| 项目 | off | on |
| --- | --- | --- |
| dispatch_event_mode 与 combine_event_mode | async | deferred_same |
| defer_epilogue | False | True |
| performance_overlap_compute | True | True |
| async_with_compute_stream 与 allocate_on_comm_stream | True | True |

两档通过 `EP_CASE_OVERRIDES` 注入模式并设 `EP_COMBINE_ASYNC_COMPUTE=1`。两档均安排独立的 3584 × 3584 × 3584 FP32 矩阵乘。

- off 先用 `buffer.capture()` 记录输入就绪点，再在调用流提交独立矩阵乘，随后才调用算子。通信流只需等到捕获点即可顺序运行 Main、Epilogue，调用流最后通过 `event.current_stream_wait()` 等待结果。先提交矩阵乘不要求通信等矩阵乘结束。
- on 提交 Main 后调用 `event.event.current_stream_wait()`，在原调用流执行独立计算，随后调用包装层 `event.current_stream_wait()` 提交延后的 Epilogue。若先调用包装层 wait，计算就无法覆盖预期的通信阶段。
- 检查真实轨迹中的顺序与间隔。两档都只取 `MoeEpDispatchEpilogue` 或 `MoeEpCombineEpilogue` 的设备 Task Duration，排除 Main、主机 API 和中间计算。若独立计算未充分覆盖等待，时间差可能偏小，估算值可能偏高。

## 计算分子和分母

按 token 实际选出的 expert ID 还原目标 owner，连续分配时为 `expert_id // 32`。Dispatch 排除本卡，按 (源 rank, 源 token, 目标 rank) 去重。Combine 启用多次归约，方向相反。每包只计 BF16 激活，7,168 × 2 = 14,336 B。改变布局、精度、权重传输或归并方式时重新推导。

示例路由有 229,272 条跨卡专家记录，去重后每个算子 151,626 个远端包，合计 2,173,710,336 B。rank 0 的 Combine 发送 271,495,168 B、接收 271,308,800 B。复测优先读取实际字节表并核对两档路由指纹。

1. 每个 rank 取 B = max(远端发送 B, 远端接收 B)，避免把双向流量相加。
2. 对同一算子、同一 rank，先各取 6 笔设备时长的算术平均。Δt = mean(off) − mean(on)，单位 μs。
3. 每卡 BW = B ÷ (1000 × Δt)，单位为十进制 GB/s。Δt ≤ 0 时不取绝对值、不舍弃该卡继续报均值。
4. 八卡等权平均每卡比值，另报最小与最大值。包量 JSON 的预设参考带宽不能用作实测值。

该估算依赖 Epilogue 其他工作量可比、defer 能隐藏等待、两档并发负载一致等前提。它只描述这套配置的有效负载带宽，不能解释为物理链路峰值或整网可回收时间。

## 原目录复算

历史启动脚本使用两次独立进程，给 Dispatch 和 Combine 一起设置模式。对应[上游事件代码](https://gitcode.com/zhong-zixin/moe_train_test/blob/e13baf7407c5f7f066a13559680d04ad6242156f/moe_train_test_epbuffer.py#L1176)。两档都设 `performance_overlap_compute=true`。该提交默认值为 false，会把独立计算排到收尾之后。预跑的 7 轮取 2 轮，以及直接用 kernel 时长算吞吐的旧实验，均不能混入本次 11 轮取 6 轮的比较。

保留原目录时，在技能根目录运行[历史计算器](../scripts/ep8-bandwidth.py)。每个输入根目录包含同一组物理卡的两个子目录，例如 `devices-0-7-async` 和 `devices-0-7-deferred_same`。最后一个参数是起始物理卡号。输出文件使用新路径，已有同名文件会被覆盖。

```bash
python scripts/ep8-bandwidth.py result-0-7.json ./original-group-a 0
python scripts/ep8-bandwidth.py result-8-15.json ./original-group-b 8
```

原脚本针对 16 卡 DT 节点。每档保留 `case.exit`、`npu-before.txt`、`exclusivity.log`、`combine_communication_volume.json` 与原始 `op_summary*.csv`。它检查 16 卡启动前空闲标记、运行期间的独占记录和两档流量表。原记录约每 5 秒采样全机进程。缺少证据时不要生成占位日志。

原脚本按物理卡号和算子名汇总，以开始时间和时长去重，按时间排序后取末 6 笔。Main 和 Epilogue 都需齐全，只有 Epilogue 进入分母。查看 `operations.MoeEpDispatch.per_device` 和 `operations.MoeEpCombine.per_device`，核对每卡收发量、两档均值及差值。旧采集没有路由指纹时，只能核对流量表和种子，不能据此证明路由逐项相等。新采集使用双档启动器和 `bandwidth.py`，额外校验路由指纹且要求每个 Epilogue 恰好 6 笔。
