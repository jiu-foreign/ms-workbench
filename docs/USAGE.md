# 使用教程

目标：**你给结构 + 一句话，插件先出方案；你核对后，才生成 Perl。**

---

## 0. 先理解三个工具

| 工具 | 什么时候用 | 会不会动文件 |
|---|---|---|
| `ms_structure` | 刚拿到一个 CIF/XSD，想先看里面有什么 | 不写 |
| `ms_plan` | 要出/改计算方案 | 写 `plan.json` / `plan.md` |
| `ms_script` | 你已经核对并同意方案 | 写 `run_ms.pl` / `run_steps.md` |

> **不要在没看方案的情况下直接让模型调 `ms_script`。**
> 插件会校验 `plan_hash`，但它防的是"看 A 跑 B"，不是替你做物理判断。

---

## 1. 看结构（可选，但推荐）

对话里：

```text
@D:\structures\my_structure.cif 先看看这个结构
```

模型会调用 `ms_structure`，返回：

- 化学式、晶胞内原子数、晶胞参数、体积、密度；
- 空间群与展开操作数、最短原子间距；
- 可被替代的元素（非阴离子，按数量排序）；
- 各元素的位点分类（几何近邻聚类，含位点数/异号近邻数/平均距离）。

**你要核对**：

- 化学式/原子数是否和你的预期一致（CIF 只给不对称单元时会展开）；
- 密度是否合理（明显偏离说明晶胞或元素读错了）；
- 最短原子间距是否 ≥ 1 Å（出现 0.5 Å 说明有重叠原子/占位问题）。

---

## 2. 出方案

### 2.1 一句话意图 + 参数

```text
@D:\structures\my_structure.cif
Eu 替 Sr，目标 6.25%，几何优化 + 能带 + DOS，用 medium 档
```

模型应调用：

```json
{
  "file": "D:\\structures\\my_structure.cif",
  "goal": "Eu 替 Sr，目标 6.25%，几何优化 + 能带 + DOS，用 medium 档",
  "operation": "substitution",
  "host_element": "Sr",
  "dopant": "Eu",
  "concentration": "6.25%",
  "tasks": ["geomopt", "bands", "dos"],
  "quality": "medium"
}
```

### 2.2 参数怎么给

| 你想要 | 参数 |
|---|---|
| 替位掺杂 | `operation: "substitution"`, `host_element`, `dopant` |
| 空位 | `operation: "vacancy"`, `host_element`, `count` |
| 间隙 | `operation: "interstitial"`, `dopant`, `site_frac: [x,y,z]` |
| 只算原胞 | `operation: "pristine"` |
| 按浓度 | `concentration: 0.0625` 或 `"6.25%"` |
| 按个数 | `count: 1`（优先于 concentration） |
| 指定超胞 | `supercell: [2,1,1]` |
| 指定某一类位点 | `site_class: 1`（来自 `ms_structure` 的 class_id） |
| 任务链 | `tasks: ["geomopt","energy","bands","dos"]` |
| 精度档 | `quality: "coarse" / "medium" / "fine" / "ultra-fine"` |
| 固定晶胞 | `relax_cell: false` |
| 强制自旋 | `spin: true` |
| 改 U 值 | `u: {"Eu": 5.5}` |
| 加色散 | `dispersion: true` |
| 开 SOC | `soc: true` |
| 带电胞背景补偿 | `charge_compensation: "background"` |
| 联网核对 | `online: true` |
| 模型自己查到的结论 | `model_checks: ["PBE 带隙实验值 4.1 eV (DOI ...)", "..."]` |

### 2.3 方案里必须核对的东西

1. **结构核对**：晶胞、原子数、密度、最短键长；
2. **浓度**：名义 vs 实际（整数原子数限制），相对误差是否可接受；
3. **超胞**：原子数、`n_atoms` 是否超出你的机时预算；
4. **位点**：选中的位点是否在你要的 Wyckoff 位/层/链上；
5. **参数**：截断能、k 点、自旋、U、电荷；
6. **问题清单**：`Q_CONC_SCOPE`、`Q_CHARGE` 等，逐条回答；
7. **风险**：位点过近、U 未校准、PBE 带隙低估等。

### 2.4 改方案

用**同一个 `plan_id`** 再调 `ms_plan`，只给要改的项：

```text
还是这个方案，quality 改成 fine，U 用 5.5，超胞改 2×1×1
```

```json
{
  "plan_id": "p20260101000000-abcd",
  "quality": "fine",
  "u": { "Eu": 5.5 },
  "supercell": [2,1,1]
}
```

- 未给的项沿用上一次；
- 方案会重算，`plan_hash` 变化；
- **旧确认自动作废**。

### 2.5 确认

你看完后回复"确认"，或明确说"按这个来"。

模型随后调用：

```json
{
  "plan_id": "p20260101000000-abcd",
  "plan_hash": "<方案里的 64 位 hash>",
  "approved": true,
  "run_now": false
}
```

- `approved` 必须为 `true`；
- `plan_hash` 必须是**你刚看过的那份**；
- `run_now: false`（默认）只建模+设参数；
- `run_now: true` 会在脚本末尾直接提交 CASTEP。

---

## 3. 在 Materials Studio 2023 里运行

1. 打开 MS 2023，新建/打开工程（脚本会把结构导入当前工程）；
2. **Tools > Run Script...**，选中 `run_ms.pl`；
3. 看输出窗口：
   - `[OK]` / `[FAIL]` 逐项设置；
   - `replace Sr by Eu at ... (d=...)` 逐位点替换；
   - `atoms after supercell: ... (expected ...)` 数量核对；
4. 有 `[FAIL]`：按提示到 **Modules > CASTEP > Calculation** 手动补；
5. 默认不提交：在 CASTEP 对话框 **Job Control** 选核数，按 **Run**；
6. 想脚本直接提交：把脚本第 3 行附近 `$RUN_NOW = 0;` 改成 `1`。

> 脚本正文是 ASCII，中文只出现在方案/说明里；中文路径会 hex 解码传入。
> 若 Import 仍失败：把结构复制到 `C:/mswb/`，改脚本顶部 `$DOC_PATH`，或设环境变量 `MSWB_INPUT`。

---

## 4. 三个完整例子

### 例 1：Eu 替 Sr（替位 + 能带/DOS）

```text
@D:\structures\SrTiO3_4x4x1.cif
Eu 替 Sr，6.25%，几何优化 + 能带 + DOS
```

方案会告诉你：

- 晶胞内 80 原子、16 个 Sr 位点；
- 6.25% → 1 个 Eu（正好 6.25%）；
- DFT+U：Eu 4f 起始 U=6.0 eV（需校准）；
- 风险：PBE 带隙低估、单掺杂超胞尺寸对缺陷形成能的影响。

> 示例是合成的 SrTiO₃ 超胞，只用来跑通流程；真实体系请按你的结构给 `host_element` 与浓度。

### 例 2：Si 掺 P（按个数，小超胞）

```text
@D:\structures\Si.cif
Si 位掺 P，每个超胞 1 个，2×1×1，只做单点，coarse
```

```json
{
  "operation": "substitution",
  "host_element": "Si",
  "dopant": "P",
  "count": 1,
  "supercell": [2,1,1],
  "tasks": ["energy"],
  "quality": "coarse"
}
```

### 例 3：O 空位

```text
@D:\structures\my_structure.cif
去掉一个 O 做空位，几何优化
```

```json
{
  "operation": "vacancy",
  "host_element": "O",
  "count": 1,
  "tasks": ["geomopt", "energy"]
}
```

会出现 `Q_CHARGE`：O²⁻ 空位使胞带 +2，选"背景电荷"或"先按中性跑"。

---

## 5. 文件落在哪

```text
<workspace>/ms_jobs/plans/<plan_id>/
├── plan.json       机器可读方案（含 hash、意图、参数）
├── plan.md         给你看的方案
├── run_ms.pl       确认后生成
└── run_steps.md    运行说明
```

- 用 `ms_plan_list` 列历史方案；
- 用 `ms_workbench_read` 读这些文件（只读）；
- 方案可以反复改，`plan_id` 不变。

---

## 6. 常见错误

| 报错 | 含义 | 怎么办 |
|---|---|---|
| `缺少 file` | 没给结构路径 | 给绝对路径，或先 `ms_structure` |
| `结构里没有元素 Xx` | host/dopant 写错 | 看 `ms_structure` 的元素列表 |
| `interstitial 需要 site_frac` | 间隙位没给坐标 | 先看结构，给一个候选分数坐标 |
| `plan_hash 不匹配` | 方案改过 | 重新展示方案、重新确认 |
| `未确认` | `approved` 不是 true | 先让用户看方案 |
| `没有可用的超胞` | 原子数超过 400 上限 | 手动给 `supercell` 或减少原子数 |
| `no Sr atom within 0.5 A` | 超胞/位点坐标对不上 | 检查超胞倍数与位点列表 |

---

## 7. 关于"缩小晶胞"

当前版本**不支持**自动把超胞缩回最简胞（`PrimitiveCell` 只对带心晶格有效，
对 2×2 超胞无效）。如果结构是超胞：

1. 先用 `ms_structure` 确认原子数/晶胞；
2. 在 MS 里手工 `Build > Symmetry > Primitive Cell` / 重定义晶格，或
3. 把这作为需求提给插件作者，增加 `reduce` 操作（生成 reduced CIF + 导入脚本）。

---

## 8. 最小工作流（背下来）

```text
ms_structure  →  ms_plan  →  你核对  →  ms_script  →  MS Run Script
```

任何一步不确定，就停在方案上问，不要跳到脚本。
