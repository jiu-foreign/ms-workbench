# MS Workbench · Materials Studio 计算方案助手

> 给 DeepSeek Harness（DSH）用的 Materials Studio 2023 插件：**CIF/XSD + 一句话 → 可核对的方案 → 你确认 → 生成 Perl**。
> 不偷偷开算，不写死本机路径，不出卖结构数据。

> [!IMPORTANT]
> **DSH 专用 / DSH-only.** 本插件是 [DeepSeek Harness](https://github.com/jiu-foreign) 的 bundle，
> 依赖 DSH 的 `cordis.patch.yml` bundle 机制与工具注册接口，**不能**在 Claude Code、Cursor、
> VS Code 扩展或其他 agent 框架里直接使用；脱离 DSH 时只能把它当 Node 模块读源码。
>
> **只发布最新版 / latest release only.** 仓库与 Release 仅提供当前版本 **2.0.3**；
> 旧版本（2.0.2 及更早）不再随包发布，需要时从 git 历史或 [CHANGELOG.md](CHANGELOG.md) 查看。
>
> **中英双语 / Bilingual.** 中文见本页，English → [README.en.md](README.en.md)。

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![DSH only](https://img.shields.io/badge/DSH-only-5B6CFF)](#)
[![DSH bundle](https://img.shields.io/badge/DSH-bundle-5B6CFF)](docs/INSTALL.md)
[![Node](https://img.shields.io/badge/node-%E2%89%A520-3C873A)](package.json)
[![Version](https://img.shields.io/badge/version-2.0.3-blue)](CHANGELOG.md)

---

## 这是什么

MS Workbench 把"用 Materials Studio 做第一性原理计算"拆成三步，并强制在中间停下来让你核对：

1. **读结构**：解析 CIF / XSD，给出晶胞、化学式、Z、密度、最短原子间距、可替代元素与位点分类；
2. **出方案**：根据"掺什么、替谁、浓度多少、算什么"生成超胞/替位点/CASTEP 参数/操作步骤/风险/待确认问题；
3. **生成脚本**：你确认 `plan_hash` 后，才生成可在 MS 2023 `Tools > Run Script` 直接运行的 MaterialsScript Perl（默认只建模+设参数，不自动提交）。

它同时保留 v1 的只读看板：查看 `ms_jobs` 运行快照、审计 `.castep` 结果的物理可用性。

## 为什么不是"一键开算"

- 掺杂浓度、替位点、U 值、电荷补偿、磁排序——这些选择会改变物理结论，必须由人拍板；
- 方案的每个默认值都标了来源（用户/默认/推导），有争议的集中到"需要你回答的问题"；
- `plan_hash` 绑定"你看到的方案"与"生成的脚本"，方案改过就必须重新确认。

## 功能

| 能力 | 说明 |
|---|---|
| 结构解析 | CIF（含对称操作展开）、XSD（SpaceGroup 晶胞/对称操作 + Atom3d） |
| 建模方案 | 超胞与可达浓度、对称不等价位点（几何聚类）、替位/空位/间隙/原胞 |
| CASTEP 参数 | 泛函、截断能、k 网格、自旋、DFT+U、DFT-D、SOC、收敛阈值、空带、总电荷 |
| 操作步骤 | S1–S8：导入 → 超胞 → 替位 → 自旋/U → 参数 → 提交 → 能带/DOS → 结果核对 |
| 风险与问题 | 净电荷、U 未校准、位点过近、PBE 带隙低估、部分占位、CIF 缺对称操作 |
| 文献核对 | 可选 `online:true`，只发基体化学式 + 物理量；也可由模型检索后回传 |
| Perl 生成 | 导入结构、`BuildSuperCell`、按分数坐标替位、写 `HubbardU*`/`FormalSpin`、逐项 `ChangeSettings` |
| 只读审计 | 收敛、精度、磁性/DFT+U 前提、DOS 积分、Mulliken 电荷、键长、晶胞漂移 |

## 快速开始

### 1. 安装

把本目录复制到 DSH profile 的 `node_modules/@local/ms-workbench`，并在 profile 的
`package.json` 里把 `@local/ms-workbench` 加进 `dsh.profile.bundles`。
完整步骤（含 Windows 路径、junction、升级、卸载）见 **[docs/INSTALL.md](docs/INSTALL.md)**。

### 2. 配置工作区（可选）

不配置时，方案写到 **DSH 当前工作目录** 下的 `ms_jobs/plans/`。推荐在插件目录建一个
`config.local.json`（不进 git）：

```json
{ "workspace": "D:\\你的工程目录" }
```

优先级：`MSWB_WORKSPACE` 环境变量 → `cordis.patch.yml` 的 `config.workspace` →
`config.local.json` → 当前工作目录。

### 3. 在对话里用

```text
你：@D:\structures\my_structure.cif  Eu 替 Sr，6.25%，几何优化 + 能带 + DOS

DSH：调用 ms_plan，返回方案（结构核对 / 超胞 / 位点 / 步骤 / 参数 / 风险 / 待确认）
你：确认（或：把 quality 改成 medium，U 用 5.5）

DSH：调用 ms_script，生成 run_ms.pl + run_steps.md
你：在 MS 2023 里 Tools > Run Script 运行 run_ms.pl
```

更完整的对话示例与参数写法见 **[docs/USAGE.md](docs/USAGE.md)**。

## 工具

| 工具 | 作用 | 写文件 |
|---|---|---|
| `ms_structure` | 解析 CIF/XSD，输出结构核对与位点分类 | 否 |
| `ms_plan` | 出方案 / 改方案（同一 `plan_id` 重算） | `plan.json`、`plan.md` |
| `ms_script` | 用户确认后生成 Perl；校验 `plan_hash` | `run_ms.pl`、`run_steps.md` |
| `ms_plan_list` | 列出已保存方案 | 否 |
| `ms_workbench_status` | 旧看板：环境/8 态/队列/终态/未定项 | 否 |
| `ms_workbench_read` | 读 `ms_jobs` 内文本文件 | 否 |
| `ms_workbench_science` | 审计 `.castep` 结果是否物理可用 | 否 |

参数、返回格式、错误语义见 **[docs/TOOLS.md](docs/TOOLS.md)**。

## 工作流

```text
CIF/XSD ──► ms_structure ──► ms_plan ──► 用户核对 ──► ms_script ──► run_ms.pl
                                  │                        │
                                  ├─ plan.md / plan.json   └─ run_steps.md
                                  └─ plan_hash（确认凭证）
```

- 方案落在 `<workspace>/ms_jobs/plans/<plan_id>/`；
- 默认 `RUN_NOW = 0`：脚本只建模型、设参数，不提交；
- 要自动提交，把脚本里的 `RUN_NOW = 0` 改成 `1`，或 `ms_script` 时传 `run_now: true`。

## 目录结构

```text
ms-workbench/
├── index.js / structure.js / design.js / perl.js / plans.js   # 核心
├── research.js / science.js / evidence.js                     # 可选 / 只读
├── docs/  examples/  scripts/  test/  locale/
├── README.md  LICENSE  CHANGELOG.md  CONTRIBUTING.md  FILE-TREE.md
└── package.json  cordis.patch.yml  icon.svg  .gitignore  .github/
```

完整文件树（含每个文件的用途、哪些不进发布包）见 **[FILE-TREE.md](FILE-TREE.md)**。

## 便携性

- **纯 Node 内置模块**：`fs`/`path`/`crypto`/`os`/`url`，无 npm 依赖；
- **不依赖**本机 Python 守护进程、MS 安装路径、CASTEP 二进制；
- 结构文件可用绝对路径；生成的 Perl 用 `Documents->Import(绝对路径)`，中文路径用
  UTF-8 hex 解码传入，可用 `MSWB_INPUT` 环境变量覆盖；
- 换电脑只需复制目录 + 改一行 `config.local.json`；运行期凭据/历史 `ms_jobs` 不需要跟着搬。

## 安全与隐私

- 默认**不联网**；`online:true` 只发"基体化学式 + 物理量/方法名"，不含掺杂元素、浓度、位点、文件名、路径；
- 结构、方案、脚本只写本地；不上传；
- 联网结果只作核对线索，白名单外来源不作判据；
- `ms_script` 必须带用户确认过的 `plan_hash`，否则拒绝生成。

## 已知限制

- 位点分类是**几何近邻聚类**，不是空间群 Wyckoff 指认；
- 净电荷只做形式电价估算，`background` 是权宜处理；
- U 值是文献常用**起始值**，不是校准值；
- 截断能/k 点是经验起点，必须做收敛测试；
- 只支持 3D 周期晶体；分子/表面 slab 的真空与偶极修正未建模；
- 暂不支持"缩小晶胞/超胞缩减"（`PrimitiveCell` 只对带心胞有效）；
- 不做声子、GW、BSE、TS 搜索。

完整清单见 **[docs/LIMITATIONS.md](docs/LIMITATIONS.md)**。

## 文档

- [安装与部署](docs/INSTALL.md)
- [使用教程](docs/USAGE.md)
- [工具参数参考](docs/TOOLS.md)
- [架构与数据流](docs/ARCHITECTURE.md)
- [已知限制与物理注意事项](docs/LIMITATIONS.md)
- [FAQ](docs/FAQ.md)
- [插件详情（DSH 插件页）](docs/DETAIL.md)
- [文件树](FILE-TREE.md)
- [更新日志](CHANGELOG.md)

## 开发

```bash
node test/harness.mjs examples/SrTiO3_4x4x1.cif     # 端到端 6 个场景
node --check index.js                        # 语法检查（其余模块同理）
```

生成的 Perl 可用 MS 自带 perl 做**离线语法检查**（`MaterialsScript` 用桩模块替代）：

```powershell
& "<MS安装目录>\bin\perl.exe" -Itest/stub -c <plan_dir>\run_ms.pl
```

## License

[MIT](LICENSE)。Materials Studio / CASTEP 是 BIOVIA 的商标，本项目与 BIOVIA 无隶属关系。

---

### English summary

A DeepSeek Harness bundle for Materials Studio 2023. Give it a CIF/XSD plus one sentence of
intent; it first returns a reviewable plan (supercell, dopant sites, CASTEP settings, steps,
risks, open questions), and only after you confirm the `plan_hash` does it generate a
MaterialsScript Perl for `Tools > Run Script`. Pure Node built-ins, no hard-coded paths,
no auto-submission by default.
