# MS 计算工作台（方案优先）

给插件一个 **CIF / XSD** 和一句"要做什么"，它先出**可核对的方案**（建模步骤、超胞与浓度、替位点、CASTEP 参数、风险、要你回答的问题），你确认后再生成一份 **MaterialsScript Perl**，放进 Materials Studio 2023 直接运行。

v2.0 起从"只读看板"扩展为"方案 + 脚本生成"；只读看板（状态/文件/科学性审计）保留兼容。

> 安装/部署见 [INSTALL.md](INSTALL.md)，完整教程见 [USAGE.md](USAGE.md)，参数见 [TOOLS.md](TOOLS.md)。
> 本机 workspace：`MSWB_WORKSPACE` → `config.workspace` → `config.local.json` → 当前目录。

## 工具

| 工具 | 作用 | 写文件 |
|---|---|---|
| `ms_structure` | 解析 CIF/XSD：晶胞、化学式、Z、密度、最短键长、可替代元素、位点分类 | 否 |
| `ms_plan` | 出方案 / 改方案：结构核对、超胞与可达浓度、替位点、操作步骤、CASTEP 参数、风险、待确认问题、可选联网核对 | 只写 `plan.json` / `plan.md` |
| `ms_script` | **用户确认后**生成 Perl；校验 `plan_id + plan_hash`；默认只建模+设参数、不提交 | 写 `run_ms.pl` / `run_steps.md` |
| `ms_plan_list` | 列出已保存方案 | 否 |
| `ms_workbench_status` | 旧看板：env/8 态/队列/终态/未定项 | 否 |
| `ms_workbench_read` | 读 `ms_jobs` 内文本文件 | 否 |
| `ms_workbench_science` | 审计 `.castep` 等结果的物理可用性 | 否 |

## 典型流程

1. 你说：`D:\...\my_structure.cif`，"Eu 替 Sr，6.25%，几何优化 + 能带 + DOS"。
2. 模型调 `ms_plan`（`operation=substitution, host_element=Sr, dopant=Eu, concentration="6.25%", tasks=[geomopt,bands,dos]`）。
3. 插件返回方案：结构核对表、超胞/浓度候选、选中位点、S1–S8 步骤、参数表、风险、`Q_CONC_SCOPE` 等问题，以及 `plan_hash`。
4. 你检查并回复"确认"或要改的项。改参数就用同一 `plan_id` 再调 `ms_plan`，hash 会变（旧确认自动作废）。
5. 模型调 `ms_script`（`plan_id` + 你确认的那份 `plan_hash` + `approved=true`）。
6. 生成 `run_ms.pl` 与 `run_steps.md`。你在 MS 2023 里 **Tools > Run Script...** 选它；默认只建模型/设参数，不提交。

## 方案里有什么

- **结构核对**：晶胞、角度、体积、密度、Z、空间群、最短原子间距、读取告警。
- **建模**：超胞形状与倍数；目标浓度在整数原子数下的实际值与相对误差；多个超胞候选；替位点按几何近邻指纹聚类的"不等价类"（不是 Wyckoff 指认）。
- **步骤**：GUI 操作 + 脚本对应动作 + 每步检查点（S1 导入 → 超胞 → 替位/空位/间隙 → 自旋/U → CASTEP 参数 → 提交 → 能带/DOS → 结果核对）。
- **参数**：泛函、截断能（元素经验下限 × 档位系数）、k 网格、自旋、DFT+U 起始值、DFT-D、SOC、晶胞优化、收敛阈值、空带数、总电荷。每项写"依据"。
- **风险**：PBE 带隙低估、U 未校准、掺杂位点过近、净电荷、输入已含掺杂、部分占位等。
- **待确认问题**：只列真正会改变结果的选择（浓度口径、电荷补偿、磁排序等）。
- **联网核对（可选）**：`online: true` 只发基体化学式 + 物理量/方法名，检索带隙/晶格/U/收敛；只有期刊/数据库白名单来源被标"可信"，其余仅作线索。

## Perl 脚本做什么

- `Documents->Import(绝对路径)` 或按文档名取；`MakeP1`；`BuildSuperCell(a,b,c)`。
- 按分数坐标找最近的宿主原子（>0.5 Å 即报错停止），逐个改 `ElementSymbol`；空位 `Delete`；间隙 `CreateAtom`。
- 逐原子写 `HubbardUf/Ud/Up` 与 `FormalSpin`。
- 逐项 `Modules->CASTEP->ChangeSettings(Settings(...))`，每项回显 `[OK]/[FAIL]`；失败项不拖垮其它设置。
- 默认 `RUN_NOW = 0`：只建模 + 设参数。改成 `1` 才会 `GeometryOptimization->Run` / `Energy->Run`（能带/DOS 作为 Energy 的属性）。
- 全 ASCII 提示（避免中文 Windows 代码页问题）；非 ASCII 路径用 `decode('UTF-8', pack('H*', ...))` 传入，并支持 `$ENV{MSWB_INPUT}` 覆盖。

## plan_hash 门禁

`plan_hash = sha256(输入文件 sha256, 结构式, 意图, 超胞, 选中的位点, CASTEP 参数, 步骤标题)`。

- 只影响结果的东西进 hash；时间戳、联网证据、备注不进。
- `ms_script` 的 `plan_hash` 与当前 `plan.json` 不一致就拒绝生成——防止"你看的是 A、跑的是 B"。
- 改方案 → hash 变 → 必须重新确认。

## 便携性

- 纯 Node 内置模块（`fs/path/crypto/os`），无 npm 依赖；不依赖本机 Python 守护进程、不写死 MS 安装路径、不调用 CASTEP 二进制。
- 工作区由 plugin config 的 `workspace` 决定（缺省 `process.cwd()`）；方案落在 `<workspace>/ms_jobs/plans/`。
- 部署到别的电脑：把本包放进 profile 的 `node_modules/@local/ms-workbench`（或继续用 junction），在 `cordis.patch.yml` 里把 `workspace` 改成那台机器的工程目录即可。运行期不需要拷贝 `ms_jobs` 的历史文件。
- 输入结构可以用绝对路径（CIF/XSD 放在任何位置）。

## 隐私边界

- 默认不联网。`online: true` 只发"基体化学式 + 物理量/方法名"，不含掺杂元素、浓度、位点、文件名、路径。
- 方案/脚本只写本地 `ms_jobs/plans/`；不上传结构、不上传结果。
- 联网结果只作核对线索，不自动改方案参数；白名单外来源不作判据。

## 已知限制（写清楚，避免当成"全自动"）

- 位点分类是**几何近邻聚类**，用于选点参考；不是空间群 Wyckoff 指认，也不做对称性约束下的独立位点枚举。
- 浓度按"该元素在超胞中的位点数"作分母；输入已含掺杂时会问口径。
- 净电荷只做形式电价估算；`charge_compensation=background` 是权宜处理，严格做法是共掺/空位补偿 + 有限尺寸修正。
- U 值是文献常用起始值，不是校准值；发表前需线性响应或同体系文献。
- 截断能/k 点是经验起点，方案里明确要求做收敛测试；插件不自动跑收敛扫描。
- 只支持 3D 周期晶体（CIF/XSD）；分子、表面 slab 的真空/偶极修正未建模。
- 不做声子、GW、BSE、TS 搜索等专门任务；能带/DOS 走 CASTEP Energy 的属性开关。

## 文件布局

```
<workspace>/ms_jobs/plans/<plan_id>/
  plan.json      方案（含 hash、意图、construction、castep）
  plan.md        给人看的方案
  run_ms.pl      确认后生成
  run_steps.md   运行说明
index.json       方案索引
```

## 自测

```
node test/harness.mjs [input.cif|input.xsd]
```

覆盖：结构解析 → 出方案 → 错误 hash 拒绝 → 未确认拒绝 → 正确生成 Perl；CIF + 2×1×1 超胞（坐标要除以倍数）、空位 + 电荷告警、改方案 hash 变化。

生成的 Perl 用 MS 自带 perl 做离线语法检查（`MaterialsScript` 用桩模块替代，因为真实模块要 MS 进程）：

```
"<MS安装目录>\bin\perl.exe" -I test/stub -c <plan_dir>/run_ms.pl
```
