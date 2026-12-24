# 时间线数据格式

页面脚本只读取一份 JSON。字段名、单位和小节里的约定都是固定的；除标明可选的字段外都要提供。`examples/minimal_data.json` 是一份可直接生成的最小样例。

## 单位与坐标

- 时间一律用整数纳秒，不用浮点，不做四舍五入后再换算。
- 事件和阶段的时间都相对于本侧自己的起点（`origins`）。两侧的 0 不要求是同一时刻，对齐由页面按阶段平移完成。
- 绝对时间戳（如采集边界）只放在 `captureBounds` 里留作来源记录，页面脚本不读取。

## 顶层字段

| 字段 | 必填 | 含义 |
|---|---|---|
| `traceRanges` | 是 | `[[start, end], [start, end]]`，每侧所选训练步或采集区间，相对本侧起点。整步阶段必须等于它。 |
| `devices` | 是 | 长度恒为 2。下标 0 是 GPU 侧，下标 1 是 NPU 侧。 |
| `phases` | 是 | 训练流程阶段树，见下文。 |
| `pairs` | 是 | 两侧算子的连线，见下文。 |
| `origins` | 建议 | 两个字符串，说明每侧的 0 对应什么，例如 `"H20 ProfilerStep#49 起点"`。显示在「时间坐标与匹配规则」里。 |
| `sideLabels` | 否 | 两个短名，例如 `["H20", "DT"]`。缺省时取 `devices[i].name`。页面上所有提到某一侧的文字都用它。 |
| `title` | 否 | 浏览器标签标题。缺省为 `"{左侧} 与 {右侧} 设备时间线"`。 |
| `profile` | 否 | `{"id", "label", "file"}`。`id` 用作浏览器本地保存手动规则的键，同一份采集要保持不变；缺省取数据文件名。 |
| `defaultPhase` | 否 | 打开页面时「示例区间」按钮对应的阶段 id，缺省 `"microbatch0"`；该阶段不存在时回退到整步。按钮文字取该阶段的标题。 |
| `initialRules` | 否 | 打开页面时预置的手动匹配规则，见下文。 |
| `ruleSubsets` | 否 | 预设规则的事件白名单和说明，见下文。 |
| `scopeShortcuts` | 否 | 工具栏上的快捷圈选按钮，见下文。 |
| `collectiveLabels` | 否 | 通信组的用途名称，见下文。 |
| `collectiveGroupLabels` | 否 | 通信组 ID 前 8 位到名称的映射，作为 `collectiveLabels` 的兜底。 |
| `timelineImpact` | 否 | 提供「Timeline 分类」「Timeline 影响」「算子实现」三列，见下文。不提供时这三列隐藏。 |
| `communicationBandwidth` | 否 | 提供「通信量 / 计算带宽」列，见下文。不提供时该列隐藏。 |
| `eventQuery` | 否 | `{"scopes": [{"label", "tracks"}]}`，是「圈选统计与事件查询」里的事件范围下拉，见下文。缺省只有「全部设备记录」一项，此时不显示下拉。 |
| `sourceNote` | 否 | 一段文字，说明数据来自哪些表或文件，显示在「时间坐标与匹配规则」里。不提供时不显示这一行。 |
| `captureBounds`、`anchors`、`dtSelectedNative`、`dtOtherNativeStep` | 否 | 来源记录。页面脚本不读取。 |

## devices[i]

| 字段 | 必填 | 含义 |
|---|---|---|
| `name` | 是 | 采集平台名。 |
| `names` | 是 | 两侧共用同一份去重后的完整算子名列表，保持原始符号。先求名称并集再给两侧编号。查询面板按名称下标与泳道归并，单侧独有的名称也要在另一侧名称表中保留相同位置。 |
| `events` | 是 | 设备事件数组，按开始时间升序。 |
| `collectives` | 是，可为空对象 | `{"<事件下标>": [通信组 ID, 类型, dtype, rank 数, 每 rank 元素数, 通信序号]}`。 |
| `labels` | 是，可为空对象 | `{"<事件下标>": "用途"}`。只在 GPU 侧显示，例如 `"PP 激活/梯度 P2P"`。 |
| `shapeDefs` | 是，可为空数组 | `[来源, 输入维度, 输出维度, 宿主 API]`。来源是 `"host"` 或 `"device"`；维度是嵌套数组，每项是一个张量的形状；没有记录的位置填 `null`。 |
| `shapeIds` | 是 | 与 `events` 等长。值为 `shapeDefs` 的下标，没有 Shape 记录时为 `-1`。 |

`events[j]` 固定为 6 个元素：

```
[开始时间, 结束时间, 算子名在 names 中的下标, 泳道 0–3, 流号字符串, 运行时 ID 字符串]
```

- 第二项是结束时间，不是时长。要求开始时间小于结束时间。
- 泳道：`0` 计算，`1` 集合通信或点对点通信，`2` DeepEP，`3` 搬运。
- 流号和运行时 ID 写成字符串，没有时给空字符串。
- 事件可以从区间内开始、在区间结束后结束。开始时间必须落在 `traceRanges` 内。
- 不要自行插入空隙事件。页面按所有设备事件的并集推导 `event wait`。

## phases

每个阶段包含 `id`、`title`、`parent`、`ranges`、`note`，可选 `anchor`。

- `ranges` 是 `[[start, end], [start, end]]`，分别对应两侧。
- 必须有且只有一个 `parent` 为 `null` 的根阶段，通常 `id` 为 `"whole"`，它的 `ranges` 等于 `traceRanges`。
- 同级阶段按实际执行顺序首尾相接，子阶段合起来恰好覆盖父阶段。
- `note` 写这一段的起止依据。由推定得到的边界要写明推定依据。
- `anchor` 是一对连线的下标。点击对齐该阶段时，页面同时选中这组算子。
- `id` 只用小写字母、数字和下划线，它会出现在页面链接的 `#phases=` 里。

## pairs

每条连线固定为 4 个元素：

```
[GPU 事件下标, [NPU 事件下标, …], 证据等级, 说明文字]
```

- 证据等级：`0` 已按流程和运行时关系复核，`1` 通信组、调用序列和数据签名一致，`2` 同名或同类且按顺序候选，`3` 留给页面里手动添加的规则。
- 预置连线只用 `0`、`1`、`2`。一个事件只能属于一条有效连线。
- 说明文字写匹配依据，例如 `"主词表 AllGather · 微批 0"`。

## initialRules

每条规则包含 `h`、`n`、`window`，可选 `aggregate`、`streams`、`presetId`、`previousDefault`。

- `h` 是 GPU 侧成员序列，`n` 是 NPU 侧成员序列，都是非空数组，顺序即同一流上的核顺序。
- 成员可以是精确名称字符串，也可以是 `{"mode": "glob", "value": "kernel_*"}` 或 `{"mode": "regex", "value": "^kernel_.*$"}`。
- `window` 是 `[[start, end], [start, end]]`，或每侧多段区间 `[[[start,end],…],[[start,end],…]]`，限制规则只在指定范围内生效；`null` 表示整步。
- `aggregate: true` 表示按范围汇总而不逐调用连线。此时必须显式提供非空 `window`，整步汇总用 `traceRanges`，传 `null` 会被页面忽略。此时成员只能是精确名称，并可用 `streams` 限定每个成员的流号，写法如 `["61", "42,40,38"]`。
- `presetId` 对应 `ruleSubsets` 里的键。

## ruleSubsets

`{"<presetId>": {"title", "evidence", "ids"}}`。

- `ids` 是 `[[GPU 事件下标, …], [NPU 事件下标, …]]`，作为该规则的事件白名单。
- `title` 用作圈选说明的标题，`evidence` 写选取依据。

## scopeShortcuts

`[{"label": "圈选 CPU AdamW", "kernel": "_cpu_adam_graph_kernel"}]`。

- 每项在工具栏生成一个按钮。
- 点击时应用 `initialRules` 中 `aggregate` 为真、且 `h` 里含有该 `kernel` 的第一条规则。

## collectiveLabels 与 collectiveGroupLabels

- `collectiveLabels` 的键是通信组 ID：`{"<组 ID>": {"label": "PP 激活/梯度 P2P"}}`，或按通信类型分别命名 `{"<组 ID>": {"AllGather": "AP8 K/V", "AllToAll": "AP8 AllToAll"}}`。
- 没有命中的组显示组 ID 的前 8 位。要让每个组都有名称，就在 `collectiveGroupLabels` 里按前 8 位补齐。

## timelineImpact

包含 `streams`、`copyHost`、`tritonNames`。

- `streams`：`[GPU 主计算流号, NPU 主计算流号]`，例如 `["7", "61"]`。
- `copyHost`：每侧一个对象，键是 Memcpy 设备事件的下标，值是该事件内部判定为 Host-bound 的区间列表 `[[start, end], …]`，区间要落在该事件的起止之内。没有 Host-bound 片段的 Memcpy 事件不写。
- `tritonNames`：每侧一个数组，列出属于 Triton 实现的算子名下标。

## communicationBandwidth

每侧一个对象：`{"<事件下标>": [已知数据量字节数, "collective" 或其他类型]}`。集合通信填单 rank 的等效字节。

## eventQuery

`{"scopes": [{"label": "业务算子与设备搬运", "tracks": [0, 1, 2, 3]}]}`。

- `label` 是下拉里显示的文字；`tracks` 列出这个范围包含的泳道号，不能重复。
- 只统计落在这些泳道里的事件。要让用户在「业务算子」和「全部记录」之间切换，就写两项，前一项是默认值。
- 页面按算子名和泳道归并，所以同一算子出现在几个泳道就有几行。
- 签名规则由页面固定：泳道 1 或 2 且有 `collectives` 记录的事件用 rank 数、数据类型和元素数；其他事件用 `shapeDefs` 里的输入和输出维度；两者都没有时不参与相同率。
