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
