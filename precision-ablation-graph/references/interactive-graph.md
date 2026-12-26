# 交互图实现与验证

## 数据与编排

用可编辑的图规格和独立的数据源生成离线 HTML。使用 Archify 时可把图节点与线写成 `dataflow`，详情写成 `explainer` 面板。保留证据来源，一条入线保留一个实际输入名。

| 字段 | 表示 |
|---|---|
| `label` | 框架接口，例如 `FusedProjection.forward` |
| `sublabel` | 核心算子签名或对照值，例如 `gemm_bf16_nt(x, w)` |
| `tag` | 固定输入、固定输出和 `Δ`。百分比与百分点的口径在图头声明 |
| `sources` | 当前版本的源文件、行号或真实运行证据 |
| 入线 `payload` | 输出至入参的准确映射、该输入被单独固定的指标及验证范围 |
| 正文面板 | 配方、成对实验、逐输入结果、无效项或缺失情况 |

保留固定输出和固定输入的同配方行。新增兼容实现时，在原框可读空间里为它增加一行，或把它放到次要标签，保留原生对照。输入等价的多条分支在明细里各列一行。将用户留在图源里的 `【修改：…】` 逐条核对并更新，保留用户先前的明确要求。

## 用 Archify 生成离线 HTML

1. 获取 [Archify](https://github.com/tt-a1i/archify)，保留本次使用的版本或提交。把实验汇总作为数字来源，编写 `graph.json`（`dataflow`）与 `inline-node-details.json`（按节点 ID 映射面板）。也可用交付规格中的 `payload` 显示连线详情。
2. 节点建议采用三行。标题为实际算子，下方保留原生配对值（固定全部输入重算 → 固定输出），第三行写兼容实现 + 固定输入的实测值及百分点差。自然前向整网组合结果在详情中标明配方，避免误记为该算子的独立贡献。
3. 如果采用本配色，以未四舍五入的 `|Δ|` 判定。大于 0.10 个百分点标红，大于 0.01 且不超过 0.10 标黄，0.01 及以下标绿，缺少有效配对标灰。仅修改标签时也重新计算节点类型。Archify `dataflow` 的 `security` 可用作红色类型，其他颜色以当前主题的实渲染为准。在图例声明规则。
4. 按下方同页展开接入随 skill 提供的 CSS、JS 与 JSON。用项目隔离的 Archify 模板插入 CSS 到 `</head>` 前，将序列化数据及 JS 依次插入 `</body>` 前。校验模板的目标位置与 DOM 约定，原模板留在源仓或可恢复副本中。默认可见的数值行要显式保留，避免低缩放等级隐藏。
5. 从已接好模板的隔离副本运行以下命令。使用新的检查目录保存每次版本的回执和截图。

```bash
node "$ARCHIFY/bin/archify.mjs" validate dataflow graph.json --repo-root "$MODEL_REPO" --quality showcase
node "$ARCHIFY/bin/archify.mjs" finalize dataflow graph.json topk.html --repo-root "$MODEL_REPO" --quality showcase --out-dir checks-v1 --json
node "$ARCHIFY/bin/archify.mjs" visual-check topk.html --summary --out-dir screenshots-v1
```

检查最终 HTML 里的 node type、节点三行内容、每条入线的源和参数、同页详情、完整算子名复制与配方标签。命中交叉或走线重叠时先修相关节点尺寸或走线，保留其他边和已验收结果。需要重生成时更新图源和数据来源。

## 同页展开

Archify 为节点配置单个 HTML `drilldowns` 时，可能把该节点渲染成直接导航链接。先把这些引用映射为当前页面内的面板 ID，再从用于交付的规格中移除外跳 `drilldowns`。保留原始引用或映射，便于后续编辑。如果用户需要独立页面，把它放在详情里的明确链接上。

可将 [inline-details.js](../assets/inline-details.js) 和 [inline-details.css](../assets/inline-details.css) 接入项目使用的 Archify 渲染模板。模板需包含 `focus-chip`、`focus-id`、`focus-label` 和 `relationship-lens-list`。将下列结构序列化为 `<script type="application/json" id="inline-node-data">`，先于控件脚本插入 `</body>`。生成时将 JSON 中的 `<` 转义为 `\u003c`。页面使用 `textContent` 渲染证据文本，不把数据拼成可执行 HTML。

```json
{
  "nodes": {
    "projection": {
      "panel": "projection",
      "label": "FusedProjection.forward",
      "copyLabel": "FusedProjection.forward（gemm_bf16_nt(x, w)）",
      "sublabel": "gemm_bf16_nt(x, w)",
      "explanation": "x 来自上游激活，w 来自 checkpoint。"
    }
  },
  "panels": {
    "projection": {
      "title": "投影消融",
      "blocks": [
        {
          "type": "comparison",
          "labelColumn": "固定项",
          "columns": ["未对齐"],
          "rows": [{"label": "固定输入", "cells": [{"text": "18 / 1000"}]}]
        }
      ]
    }
  }
}
```

使用项目隔离的模板或渲染入口。若必须临时调整模板，在 `finally` 恢复。应以最终 HTML 执行 Archify `finalize`、`visual-check` 或现有等效检查，使检查结果与交付文件哈希相同。

## 验收

- 尽量在实际布局中查看常用桌面分辨率、主题和缩放。确认堆叠标签、箭头和标题可读，固定输入、输出及差值不会被默认细节层级隐藏。
- 点主链节点、至少一条旁路和一条入线。确认同页展开正确节点或连接、焦点可关闭、实验读区在关系列表上方，且有足够高度浏览。编号或权重节点可映射到同一个实验面板。
- 复制算子名和说明，检查纯文本保留完整名称、数字和表格列。浏览器允许时使用 `navigator.clipboard.writeText`，离线 `file://` 场景准备 `execCommand('copy')` 回退和手动选择。不能写入时明确提示，并保留文本选择。
- 核对表格数字与汇总文件一致，同一配方的差值用未四舍五入的比例计算后再显示。抽查旧节点仍保留已验收结果。提交通用实现时，测试数据使用合成示例。
