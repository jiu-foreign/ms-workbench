# 架构与数据流

## 总览

```text
┌──────────────────────────── DSH Host ────────────────────────────┐
│  index.js  (注册 7 个 tool)                                       │
│    ├─ ms_structure ──► structure.js ──► parseCif / parseXsd       │
│    ├─ ms_plan ───────► design.js ─────► 方案对象 + Markdown       │
│    │                     └─ research.js（可选联网）                │
│    ├─ ms_script ─────► perl.js ───────► MaterialsScript 文本       │
│    ├─ ms_plan_list ──► plans.js ──────► 索引                      │
│    └─ v1 三件套 ─────► science.js / evidence.js（只读）            │
└──────────────────────────────────────────────────────────────────┘
```

## 模块职责

| 文件 | 职责 | 是否写文件 |
|---|---|---|
| `index.js` | 工具注册、参数校验、工作流编排 | 通过 plans.js |
| `structure.js` | CIF/XSD 解析、对称展开、晶胞/密度/键长、位点分类、超胞/浓度枚举 | 否 |
| `design.js` | 意图解析、默认值、超胞/位点选择、CASTEP 参数、风险、Markdown、plan_hash | 否 |
| `perl.js` | MaterialsScript 代码生成、运行说明 | 否 |
| `plans.js` | workspace 解析、输入读取、方案/脚本落盘、索引 | 是 |
| `research.js` | 可选联网核对（基体化学式 + 物理量） | 否 |
| `science.js` | v1 结果审计（解析 .castep/.param/.cell/.bands） | 否 |
| `evidence.js` | v1 文献/实验值对照 | 否 |

## 方案生命周期

```text
ms_plan(draft)
   │  plan.json / plan.md
   ▼
用户核对 ──► 改参数：ms_plan(同一 plan_id) ──► 新 hash（旧确认作废）
   │
   ▼ 确认 hash
ms_script(approved=true)
   │  校验 hash + 文件存在
   ▼
run_ms.pl + run_steps.md
   │  plan.status = approved
   ▼
Materials Studio 2023：Tools > Run Script
```

## plan_hash

只把**影响计算结果**的字段纳入：

```text
sha256(
  schema,
  输入文件 sha256,
  结构式,
  intent（操作/元素/浓度/任务/档位/自旋/U/电荷...）,
  construction（超胞/原子数/掺杂数/选中位点）,
  castep（全部参数）,
  步骤 id + 标题
)
```

不纳入：时间戳、联网证据、备注、`plan_id`。

作用：把"用户看到的方案"与"生成的脚本"绑定。方案任何物理相关字段变了，hash 变，
`ms_script` 拒绝旧 hash。

## 数据模型（精简）

```json
{
  "schema": "mswb-plan/1",
  "plan_id": "p20260101000000-abcd",
  "status": "draft",
  "goal": "Eu 替 Sr，6.25%，几何优化 + 能带 + DOS",
  "input": { "abs_path": "...", "name": "...", "format": "xsd", "sha256": "..." },
  "structure": { "formula": "...", "atoms_in_cell": 144, "cell": {...}, "site_classes": [...] },
  "intent": { "operation": "substitution", "host_element": "Sr", "dopant": "Eu", "concentration": 0.0625, ... },
  "construction": { "shape": [1,1,1], "n_atoms": 144, "n_dopants": 3, "achieved_percent": 6.383,
                    "sites": [{ "label": "Sr1", "frac": [..], "class_id": 1 }], "options": [...] },
  "charge": { "net": 0, "text": "..." },
  "castep": { "functional": "PBE", "cutoff_ev": 470, "kpoints": [2,2,2], "spin": true,
              "u": { "enabled": true, "values": { "Eu": 6.0 } }, ... },
  "steps": [{ "id": "S1", "title": "...", "gui": [...], "script": "...", "check": "..." }],
  "questions": [{ "id": "Q_CONC_SCOPE", "question": "...", "why": "...", "options": [...] }],
  "risks": [{ "level": "WARN", "text": "..." }],
  "hash": "64 hex"
}
```

## 落盘

```text
<workspace>/ms_jobs/plans/
├── index.json
└── <plan_id>/
    ├── plan.json
    ├── plan.md
    ├── run_ms.pl
    └── run_steps.md
```

写入是同步、就地覆盖；没有数据库。方案可反复重算，`plan_id` 不变。

## workspace 解析

```text
MSWB_WORKSPACE 环境变量
  → config.workspace（cordis.patch.yml）
    → config.local.json（插件目录，gitignore）
      → process.cwd()
```

输入结构文件独立于 workspace，可以用任意绝对路径。

## Perl 生成策略

- 正文全 ASCII，避免中文 Windows 代码页问题；
- 非 ASCII 路径：`decode('UTF-8', pack('H*', hex))`，并允许 `$ENV{MSWB_INPUT}` 覆盖；
- 逐项 `ChangeSettings(Settings(k => v))`，单项失败只记录 `[FAIL]`，不中断；
- 替位：按目标分数坐标找最近宿主原子，`>0.5 Å` 直接 `fail`，防止误改；
- 超胞：`MakeP1` → `BuildSuperCell(a,b,c)`；位点坐标自动除以超胞倍数；
- 默认 `RUN_NOW=0`；`RUN_NOW=1` 时几何优化 → 属性单点（`CalculateBandStructure` / `CalculateDOS`）。

## 便携性设计

- 零 npm 依赖，只用 Node 内置；
- 不假设 MS 安装路径、不调用 `castepexe`；
- 不依赖本机 Python 守护进程；
- workspace/结构路径都可在运行时配置；
- 发布包不含 `config.local.json`、`ms_jobs/`、测试产物。

## 扩展点

想加新操作（例如 `reduce` 缩胞、`slab` 表面、`codope` 共掺）：

1. `structure.js` 加几何/晶格算法；
2. `design.js` 加 `operation` 分支与步骤渲染；
3. `perl.js` 加对应的 MaterialsScript 片段；
4. `index.js` 的 `operation` enum 与描述；
5. `test/harness.mjs` 加场景，`docs/USAGE.md` / `TOOLS.md` 同步。

保持三条铁律：**先方案、hash 门禁、纯 Node**。
