# Contributing

欢迎提 issue / PR。这个项目的目标是"**方案可核对、脚本可复现、部署可携带**"，改动请尽量遵守：

## 开发环境

- Node.js ≥ 20（DSH 自带即可）
- 可选：Materials Studio 2023（只用于真实运行生成的 Perl）
- 无 npm 运行时依赖；请勿给插件加第三方包

## 提交前检查

```bash
node --check index.js
node --check structure.js
node --check design.js
node --check perl.js
node --check plans.js
node test/harness.mjs examples/SrTiO3_4x4x1.cif
```

如果改了 Perl 生成逻辑，再加一次离线语法检查：

```powershell
& "<MS安装目录>\bin\perl.exe" -Itest/stub -c <plan_dir>\run_ms.pl
```

## 设计约定

1. **先方案、后脚本**：`ms_plan` 不得直接计算；`ms_script` 必须校验 `plan_hash` + `approved`。
2. **默认值要有来源**：新增参数时写清 `user` / `default` / `derived`，并把真正影响物理的选择放进问题清单。
3. **纯 Node**：不要引入 `fs` 之外的运行时依赖；不要写死本机路径。
4. **脚本 ASCII**：生成的 Perl 正文只用 ASCII，中文只出现在 `plan.md` / `run_steps.md`。
5. **可复现**：影响结果的字段必须进 `plan_hash`；时间戳、证据、备注不进。

## 打包发布

```bash
python scripts/package.py            # 推荐：跨平台，zip 内路径统一用 /
powershell -ExecutionPolicy Bypass -File scripts/package.ps1   # Windows 备用
```

输出在 `dist/ms-workbench-<version>.zip`，不含 `config.local.json`、`test/.tmp`、`dist/`。
发布前请先在解压目录跑一遍 `node test/harness.mjs examples/SrTiO3_4x4x1.cif`。

## 文档

- 面向用户的改动：更新 `README.md` / `docs/USAGE.md`；
- 工具参数变化：更新 `docs/TOOLS.md`；
- 行为/限制变化：更新 `docs/LIMITATIONS.md` 与 `CHANGELOG.md`。
