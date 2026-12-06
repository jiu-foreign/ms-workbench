# Changelog

本项目遵循 [Semantic Versioning](https://semver.org/)。

## [2.0.3] - 2026-12-01

### Added

- 新增 `FILE-TREE.md`：完整文件树、每个文件用途、以及"哪些不进发布包"。
- README / docs 索引加入文件树入口。
- 新增 `README.en.md`（英文首页，与中文首页内容对等），README 顶部增加 **DSH 专用 / 仅最新版** 声明与中英切换入口。

## [2.0.2] - 2026-12-01

### Changed

- **隐私/可发布性**：移除真实项目结构、实际方案记录与调试脚本；`examples/` 全部换成
  合成的 SrTiO₃ / Si 结构。
- 文档中的本机工程路径、结构名、分析结论全部改为通用占位。
- 打包脚本改用 Python `zipfile`（zip 内路径统一 `/`），并保留 `package.ps1` 作为
  Windows 备用。

## [2.0.1] - 2026-12-01

### Changed

- **便携性**：`cordis.patch.yml` 不再写死本机 workspace；新增 workspace 解析链
  `MSWB_WORKSPACE` → `config.workspace` → `config.local.json` → 当前工作目录。
- 新增 `config.local.json`（gitignore）作为每台机器的私有配置。
- 补齐 GitHub 格式仓库文档：README、INSTALL、USAGE、TOOLS、ARCHITECTURE、LIMITATIONS、FAQ。
- 新增 `examples/`、`scripts/package.ps1`、GitHub Actions 冒烟测试。

### Fixed

- `config.local.json` 必须是纯 JSON（不支持注释），文档已说明。
- 测试 harness 支持用 `examples/` 里的结构跑，不再依赖本机绝对路径。

## [2.0.0] - 2026-12-01

### Added

- **方案优先工作流**：`ms_structure` / `ms_plan` / `ms_script` / `ms_plan_list`。
- CIF 解析：晶胞、对称操作展开、分数/笛卡尔坐标、占位、元素清洗。
- XSD 解析：SpaceGroup 晶胞向量 + 3×4 对称操作 + Atom3d（含 ImageOf 过滤）。
- 位点分类：按近邻距离谱聚类；离子晶体只数异号离子。
- 超胞/浓度：枚举形状、可达浓度与实际误差、多种候选。
- CASTEP 参数：元素截断能下限、k 网格、自旋、DFT+U 起始值、色散、SOC、收敛阈值。
- Perl 生成：`Documents->Import`、`BuildSuperCell`、替位/空位/间隙、`HubbardU*`/`FormalSpin`、
  逐项 `ChangeSettings`、可选 `RUN_NOW`。
- `plan_hash` 确认门禁：hash 不匹配拒绝生成脚本。
- 可选联网文献核对（只发基体化学式）。
- 方案/脚本落盘到 `ms_jobs/plans/<plan_id>/`。

## [1.2.0] - 2026-11-15

- 科学性审计增加可选联网文献/实验值对照（`online` / `references`）。

## [1.1.0] - 2026-11-01

- 新增 `ms_workbench_science`：收敛、精度、磁性/DFT+U 前提、结果自洽审计。

## [1.0.0] - 2026-10-20

- 初始版本：`ms_workbench_status` / `ms_workbench_read` 只读看板。
