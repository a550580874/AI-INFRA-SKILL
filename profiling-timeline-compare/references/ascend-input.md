# Ascend 采集输入与准备配置

从 [配置示例](../examples/ascend-compare.json) 开始。命令行接收左、右两份采集、`--config` 和 `-o`。输出字段见 [数据格式](data-schema.md)。分析正文由使用者根据当次结果编写。

## 选择数据库和采集步

- `sides` 固定为两个对象，各自的 `name` 为页面侧名，`origin` 可补充时间起点说明。侧配置可覆盖顶层提取规则，按字段整体替换，不递归合并。
- 目录按 `ascend_pytorch_profiler_{rank}.db` 递归寻找。可设置 `dbGlob` 改文件名模式。无 rank 时匹配所有 rank，存在多份就指定文件。指定 `rank` 时用 `RANK_DEVICE_MAP` 验证，缺表时改为指定数据库和 `device`。多设备不自动取第一个。
- `step` 精确匹配 `STEP_TIME.id`，只有一个时间窗口时可以省略。可用 `expectedBounds` 提供两个十进制字符串复核原始起止纳秒。相对时间只减本侧步起点，保留起点在步内而结束跨界的事件。选取区间为左闭右开。
- 只使用完成解析的稳定采集。读取有 WAL 或 Windows 超长路径的库时，在系统临时目录创建独立快照。需要为数据库和 WAL 留出空间。缺必要表、步或设备不唯一、配置的边界核未找到时停止，先查采集再调整参数。
- 查看可用步及设备可执行以下只读查询。

```sql
SELECT id, startNs, endNs FROM STEP_TIME ORDER BY startNs;
SELECT rankId, deviceId FROM RANK_DEVICE_MAP ORDER BY rankId;
```

## 提取和分类

| 配置 | 处理规则 |
|---|---|
| `copyTypes` | `TASK.taskType` 通过 `STRING_IDS` 解码。计算用 `globalTaskId` 关联 `COMPUTE_TASK_INFO`，另收录指定搬运类型。通信只取 `COMMUNICATION_OP` 父记录。未重复纳入 CCU 子任务、event/notify 等同步任务。 |
| `lanes` | 按 `source`（task 或 communication）和核名正则全文匹配，第一条命中生效。track 0–3 依次是计算、通信、DeepEP、搬运。示例把特定 AllToAll 放在 DeepEP，若不符合当前模型应改规则。 |
| `shape` | `tensorSeparator` 分隔张量，`axisSeparator` 分隔维度，`missing` 指定无记录标记。保留缺失槽位和负维度。设备输入输出均无可用维度时，`hostFallback` 允许由 `TASK.connectionId → CONNECTION_IDS.id → PYTORCH_API.inputShapes` 查唯一的宿主输入。不能唯一确认时填 `-1`。 |
| `communication` | 只对通信名应用 `instanceSuffix` 正则去除已核实的实例后缀，`types` 将核名映射到类型。组名取 groupName，dtype 用 ENUM_HCCL_DATA_TYPE 解码，rankSize 和 count 取通信父记录。核对 count 是否表示该类型每 rank 的元素数。 |
| `bytesPerElement`、`byteFactors` | 这两项设在 communication 下。因子 `[a,b]` 表示单 rank 等效字节为 `count × 类型字节数 × a × (N−1) × N^b`，N 为 rank 数。仅配置已证实的类型，缺少依据就省略，不能把等效流量当作物理链路实测。 |
| `groupMap`、`collectiveLabels` | 各侧用 groupMap 将已核实为同一组的原始组 ID 映射到同一键。顶层 collectiveLabels 以映射后的键指定显示用途，未配置时显示规模与组 ID。组规模相同本身不足以配对。 |

## 分段、连线、交互

- 顶层 `segments` 依次配置根下的连续阶段。除最后一段外，每段的 `until` 用实际核名 `pattern`、`field`（start/end）和 `occurrence`（first/last）求边界。首段从步起点开始，末段止于步终点。阶段必须严格递增。缺少语义标记时可清空数组，只保留整步。用 `defaultPhase` 设置默认阶段。
- 顶层 `matching.communication` 按组、类型、dtype、rank 数、元素数和组内同类型调用序号匹配。候选限 `candidateTracks`，要求同阶段、同流、同名、同设备 Shape、同签名次数一致。`compareFields` 可加 types（输入输出 dtype）和 blocks（BlockNum）。`requireBothFields` 排除缺失输入或输出字段的候选，`checkGlobalOrder` 再检查全步内同签名顺序。不同流号没有映射证据时保留独立事件。不会自动标为 0 级已复核锚点。
- `presets` 每项填唯一 id、title、完整 kernel 名和 evidence，可选 label。两侧都须存在该核。脚本生成成员下标、各次调用的区间、范围汇总规则和快捷按钮，不把首尾之间其他时间纳入圈选。
- 两侧同时指定 `mainStream` 后生成 timelineImpact。优先填核实过的流号，`auto` 仅按计算调用次数最多的流推定，需要复核。没有 Host 等待证据时 copyHost 留空。`tritonPatterns` 仅填有源码或符号依据的正则。未经验证的核不会被标记为 Triton。
- 顶层 `sourceNote` 补充来源和局限，`eventQuery.scopes` 按泳道过滤。可选 `profile`、`title`、`subtitle` 直接写入输出，最终页面标题以生成命令为准。

## 可选输入：逐事件导出

只有 Ascend 事件表导出时，可把对应位置参数改为 JSON 文件，并在该侧用 `exportSide`（从 0 开始）代替 step、rank、device，推荐填写 expectedBounds。文件需要顶层 names、meta、sides。每侧须含 origin、end、duration、counts（按原泳道编号统计）和 events。此模式不会读取任何旧连线、阶段划分或对比结果。缺少宿主表时不补猜 Shape。

每个事件前九项依次是相对起止纳秒、展示名下标、原泳道、流号、运行时 ID、关联 ID、meta 下标、原名下标。按 `exportLanes` 选择 task、communication、mixed 或 skip。mixed 用元数据长度区分。task 元数据长 15，前四项是输入输出 Shape 与输入输出类型，下标 12 为 BlockNum。communication 元数据长 11，下标 2、3、4、6 为 dtype、元素数文本、组 ID、rank 数。`communication.exportCount` 的第一个捕获组提取整数。其他 JSON 格式应先提供独立适配，禁止把页面数据当成原始采集。
