# 文件树

发布包 / GitHub 仓库的完整文件树。`config.local.json`、`ms_jobs/`、`dist/`、`test/.tmp/`
是本机私有或生成物，**不进入发布包**。

```text
ms-workbench/
├── README.md                     # 项目首页（中文）：DSH 专用声明、定位、快速开始、工具、工作流、限制
├── README.en.md                  # 英文首页（内容对等）
├── LICENSE                       # MIT
├── CHANGELOG.md                  # 版本记录
├── CONTRIBUTING.md               # 开发约定、自测、打包流程
├── .gitignore                    # 忽略本机配置/方案/测试/构建产物
├── package.json                  # @local/ms-workbench，dsh.bundle.patch 入口
├── cordis.patch.yml              # DSH bundle 插入声明（不写死本机路径）
├── icon.svg                      # 插件图标
│
├── index.js                      # 插件入口：注册 7 个工具、参数校验、工作流编排
├── structure.js                  # CIF/XSD 解析、对称展开、晶胞/密度/键长、位点分类、超胞/浓度
├── design.js                     # 意图解析、方案生成、CASTEP 参数规则、Markdown、plan_hash
├── perl.js                       # MaterialsScript（Perl）代码生成 + 运行说明
├── plans.js                      # workspace 解析、输入读取、方案/脚本落盘、索引
├── research.js                   # 可选联网文献/方法核对（只发基体化学式）
├── science.js                    # v1 科学性审计（只读解析 .castep 等）
├── evidence.js                   # v1 文献/实验值对照（只读）
│
├── locale/
│   ├── zh.json                   # 中文工具标题/描述
│   └── en.json                   # 英文工具标题/描述
│
├── docs/
│   ├── README.md                 # 文档索引 + 5 分钟上手
│   ├── INSTALL.md                # 安装、迁移、workspace 配置、升级、卸载、排错
│   ├── USAGE.md                  # 从看结构到生成 Perl 的完整教程 + 例子
│   ├── TOOLS.md                  # 7 个工具的参数/返回/错误语义
│   ├── ARCHITECTURE.md           # 模块职责、数据模型、plan_hash、落盘、扩展点
│   ├── LIMITATIONS.md            # 物理/解析/Perl/部署限制
│   ├── FAQ.md                    # 常见问题
│   ├── DETAIL.md                 # DSH 插件详情页
│   └── FILE-TREE.md              # 本文件
│
├── examples/
│   ├── README.md                 # 示例说明
│   ├── SrTiO3.cif                # 合成 5 原子立方钙钛矿，快速看结构
│   ├── SrTiO3_4x4x1.cif          # 合成 80 原子超胞（16 个 Sr），6.25% 替位示例
│   └── Si_diamond.cif            # 合成 8 原子金刚石 Si
│
├── scripts/
│   ├── package.py                # 跨平台打包（zip 内路径统一 /）
│   └── package.ps1               # Windows 备用打包
│
├── test/
│   ├── harness.mjs               # 端到端冒烟测试（6 个场景）
│   └── stub/
│       └── MaterialsScript.pm    # 离线语法检查用的 MaterialsScript 桩
│
└── .github/
    └── workflows/
        └── ci.yml                # GitHub Actions：语法检查 + 冒烟测试
```

## 每个文件做什么

| 路径 | 作用 | 谁读它 |
|---|---|---|
| `index.js` | 注册 `ms_structure` / `ms_plan` / `ms_script` / `ms_plan_list` + 3 个只读工具 | DSH 运行时 |
| `structure.js` | 解析、对称展开、几何计算、超胞/浓度枚举 | `index.js`、`design.js` |
| `design.js` | 方案对象、CASTEP 参数、风险、`plan_hash`、Markdown | `index.js` |
| `perl.js` | 生成 `run_ms.pl` / `run_steps.md` | `index.js` |
| `plans.js` | 读写 `ms_jobs/plans/`、workspace 解析 | `index.js` |
| `research.js` | `online:true` 时的文献核对 | `index.js` |
| `science.js` / `evidence.js` | v1 只读审计与文献对照 | `index.js` |
| `cordis.patch.yml` | DSH bundle 声明（`id: ms-workbench`） | DSH 启动 |
| `package.json` | 包名、版本、`dsh.bundle.patch` | DSH / 包管理器 |
| `docs/*` | 人读文档 | 你 |
| `examples/*` | 合成的演示结构 | 测试 / 你 |
| `scripts/package.py` | 生成发布 zip | 维护者 |
| `test/harness.mjs` | 无 MS 也能跑的端到端测试 | 维护者 / CI |
| `test/stub/MaterialsScript.pm` | 让 `perl -c` 通过 | 维护者 |

## 不进发布包的东西

| 路径 | 原因 |
|---|---|
| `config.local.json` | 本机 workspace 路径，属于机器私有配置 |
| `ms_jobs/` | 历史方案、脚本、结果，属于项目数据 |
| `dist/` | 打包输出目录 |
| `test/.tmp/` | 测试运行时生成的方案/脚本 |
| `node_modules/` | 无依赖，不需要 |
| `.git/` | 版本库元数据 |

> 发布包用 `scripts/package.py` 生成，它在复制后显式删除上述内容，并用 Python
> `zipfile` 写入 `/` 分隔的路径，保证 macOS/Linux 解压正常。
