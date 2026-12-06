# 文档索引

| 文档 | 内容 |
|---|---|
| [INSTALL.md](INSTALL.md) | 安装、迁移、配置、升级、卸载、排错 |
| [USAGE.md](USAGE.md) | 从看结构到生成 Perl 的完整教程 + 三个例子 |
| [TOOLS.md](TOOLS.md) | 7 个工具的参数、返回、错误语义 |
| [ARCHITECTURE.md](ARCHITECTURE.md) | 模块职责、数据模型、plan_hash、落盘、扩展点 |
| [LIMITATIONS.md](LIMITATIONS.md) | 物理/解析/Perl/部署的已知限制 |
| [FAQ.md](FAQ.md) | 常见问题 |
| [DETAIL.md](DETAIL.md) | 插件详情页（DSH 插件市场/详情用） |
| [FILE-TREE.md](../FILE-TREE.md) | 完整文件树与每个文件的用途 |
| [README.en.md](../README.en.md) | English README（英文首页，内容对等） |

## 5 分钟上手

1. 安装 + 重载（[INSTALL](INSTALL.md)）；
2. `@你的结构.cif` → `ms_structure` 看结构；
3. 说"掺什么/替谁/浓度/算什么" → `ms_plan` 出方案；
4. 核对后说"确认" → `ms_script` 生成 `run_ms.pl`；
5. MS 2023 → Tools > Run Script。

## 设计三原则

1. **先方案，后脚本**：任何会改变物理结论的选择都先给你看；
2. **hash 门禁**：你确认的方案 = 生成脚本的方案；
3. **纯 Node、可携带**：不依赖本机 Python/MS 路径，复制目录即可部署。
