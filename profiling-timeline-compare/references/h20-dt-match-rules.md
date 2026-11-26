# H20 与 DT 手动算子匹配规则

以下规则来自两份时间线的已保存手动规则。重用时确认当前版本、训练阶段和调用实现。规则用语义范围描述，圈选边界由当前采集重新确定。

| H20 匹配项 | DT 匹配项 | 适用条件与计时说明 |
|---|---|---|
| 精确 `DeepEP dispatch_impl` | 精确 `MoeEpDispatch` + `MoeEpDispatchEpilogue` | 可用于定位主核和尾核。比较逻辑 Dispatch 的首尾跨度时，H20 也加上 `DeepEP dispatch_copy_epilogue_impl`。分别核对模型前向 Dispatch 和 Combine 的反向 Dispatch。 |
| 精确 `DeepEP combine_impl` | 精确 `MoeEpCombine` + `MoeEpCombineEpilogue` | 比较完整逻辑调用时，H20 也加上 `DeepEP combine_reduce_epilogue_impl`。分别核对模型前向 Combine 和 Dispatch 的反向 Combine。尾核之后的 EPBuffer 通信窗口复用栅栏单列。 |
| 精确 `FlashAttnBwdSm90` | 精确 `FlashAttnGrad` | 用于反向主核定位。比较整段 attention 反向时，需要把 H20 前处理与梯度转换后处理纳入同一调用。按分支和 Q/K/V Shape 对齐。 |
| 精确 `Memcpy HtoD (Pinned -> Device)` | 精确 `MEMCPY_ASYNC` | DT 侧先按设备事件的 connection ID 关联运行时下发和宿主搬运方向。只在 H2D 子集中按调用场景、数据量和顺序核对。 |
| 正则 `Memcpy*` | 精确 `MEMCPY_ASYNC` | 原始宽匹配，可做全类检索。正则中的 `*` 量化其前一字符。表达名称前缀可用通配符 `Memcpy*` 或正则 `^Memcpy.*$`。两侧先拆 H2D、D2H 和 D2D，再比较各方向，保留方向未知的记录。 |

当宽匹配和精确匹配同时命中时，先按双侧圈选、整步排序，再按全精确、正则或通配符排序。同级按添加时间从新到旧。宽规则只从两侧未占用的候选配对，报告中分开记录被占用和剩余无对应的调用。

## 附件中使用过的候选

| 候选 | 收窄条件 |
|---|---|
| `Memcpy DtoH (Device -> Pinned)` ↔ `MEMCPY_ASYNC` | 右侧限定 D2H，区分优化器状态回写和其他读回。 |
| `Quack GEMM GemmDefaultSm90` ↔ `aclnnGroupedMatmulV5_GroupedMatmul_GroupedMatmul` | 按上层 grouped GEMM 调用分解。专家前向与输入梯度映射到 GroupedMatmulV5，专家权重梯度映射到 GroupedMatmulAddV2 的相应 Shape。 |
| 正则 `nvjet_sm90_*` ↔ `aclnnMm_MatMulV3Common_MatMulV3` | 只用作检索入口。LM head 前向、重算、输入梯度和权重梯度分别用上层标注、矩阵 Shape 筛选。模型线性层与 Muon 矩阵迭代独立配对。 |
