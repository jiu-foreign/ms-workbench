# 安装与部署

本文覆盖：全新电脑安装、从旧电脑迁移、用 junction 开发、升级、卸载、排错。

## 0. 前置条件

| 项 | 要求 | 说明 |
|---|---|---|
| DeepSeek Harness | Desktop 版，支持 bundle | 插件是 Host 半 bundle |
| Node.js | ≥ 20 | DSH 自带运行时即可，不需要单独装 |
| Materials Studio | 2023（23.1） | **只有运行生成的 Perl 时才需要**；出方案不需要 |
| 网络 | 可选 | 只有 `online:true` 的文献核对才联网 |
| 依赖 | 无 | 纯 Node 内置模块，不需要 `npm install` |

## 1. 安装（复制目录，推荐给其他电脑）

1. **退出 DSH**（托盘里也退出），避免文件被占用。
2. 把整个 `ms-workbench/` 目录复制到：

   ```text
   C:\Users\<用户名>\.dsh\profiles\desktop\node_modules\@local\ms-workbench
   ```

   > 目标目录不存在就新建 `@local`。最终应能看到
   > `...\node_modules\@local\ms-workbench\package.json`。

3. 编辑 `C:\Users\<用户名>\.dsh\profiles\desktop\package.json`，确认两处：

   ```json
   {
     "dsh": {
       "profile": {
         "bundles": [
           "@deepseek-ai/dsh-base",
           "@deepseek-ai/dsh-web-app",
           "dsh-context",
           "@local/ms-workbench"
         ]
       }
     },
     "dependencies": {
       "@local/ms-workbench": "file:./node_modules/@local/ms-workbench"
     }
   }
   ```

   - `bundles` 里必须有 `@local/ms-workbench`；
   - `dependencies` 只是给包管理器看的，包已经拷进 `node_modules` 时不是必须，
     但建议保留，升级/重装时不容易丢。

4. 启动 DSH。进入任意会话，问一句：

   ```text
   列出所有 ms_ 开头的工具
   ```

   应看到 7 个：`ms_structure`、`ms_plan`、`ms_script`、`ms_plan_list`、
   `ms_workbench_status`、`ms_workbench_read`、`ms_workbench_science`。

5. 让模型调一次 `ms_plan_list`，返回"还没有方案"即表示插件已正常加载。

## 2. 配置工作区

方案/脚本写到 `<workspace>/ms_jobs/plans/`。workspace 解析优先级：

1. 环境变量 `MSWB_WORKSPACE`
2. `cordis.patch.yml` 的 `config.workspace`
3. 插件目录下的 `config.local.json`
4. DSH 的当前工作目录

### 推荐：每台机器一个 `config.local.json`

在插件目录新建（**纯 JSON，不能写注释**）：

```json
{
  "workspace": "D:\\myproject"
}
```

这个文件已加进 `.gitignore`，不会被提交/打包。

### 临时覆盖：环境变量

```powershell
$env:MSWB_WORKSPACE = "D:\myproject"
```

### 部署级配置：cordis.patch.yml

```yaml
- insert:
    - id: ms-workbench
      name: '@local/ms-workbench'
      config:
        workspace: 'D:\myproject'
```

> 结构文件本身可以用绝对路径，所以即使 workspace 没配，也能正常出方案；
> 只是方案文件会落到 DSH 当前目录。

## 3. 从旧电脑迁移

需要搬的只有插件目录。**不要**搬：

- `config.local.json`（每台机器路径不同）
- `ms_jobs/`（历史方案/结果，按需单独拷）
- `test/.tmp/`（测试产物）

到新电脑按第 1 节复制、按第 2 节配置即可。

## 4. 开发模式（junction / symlink）

Windows（管理员 PowerShell）：

```powershell
mklink /J "$env:USERPROFILE\.dsh\profiles\desktop\node_modules\@local\ms-workbench" "D:\myproject\dsh-plugin"
```

macOS / Linux：

```bash
ln -s /path/to/ms-workbench ~/.dsh/profiles/desktop/node_modules/@local/ms-workbench
```

改代码后，用插件管理器把 `include:ms-workbench` 关一次再开一次，或重启 DSH：

```text
plugin_manager action=set_plugin target=include:ms-workbench enabled=false
plugin_manager action=set_plugin target=include:ms-workbench enabled=true
```

## 5. 升级

1. 备份旧的 `config.local.json` 和 `ms_jobs/plans/`；
2. 用新目录整体替换 `node_modules/@local/ms-workbench`；
3. 恢复 `config.local.json`；
4. 重载插件（见上）或重启 DSH；
5. 看 `CHANGELOG.md` 是否有配置/接口变更。

## 6. 卸载

1. 从 profile `package.json` 的 `dsh.profile.bundles` 删掉 `@local/ms-workbench`；
2. 删除 `node_modules/@local/ms-workbench`；
3. 可选：删除 `<workspace>/ms_jobs/plans/`；
4. 重启 DSH。

## 7. 排错

| 现象 | 原因 | 处理 |
|---|---|---|
| 工具列表没有 `ms_plan` | bundle 未加载/加载报错 | 确认 `bundles` 有包名；看 DSH 日志；先 `ms_workbench_status` 是否存在 |
| 插件加载但 `ms_plan` 报 "workspace 不存在" | workspace 指到了不存在的目录 | 建目录，或改 `config.local.json` |
| 方案写到了奇怪的位置 | 没配 workspace，回退到 cwd | 配 `config.local.json` 或 `MSWB_WORKSPACE` |
| MS 里 Import 失败（中文路径） | MS Perl 对非 ASCII 路径敏感 | 把结构拷到 `C:/mswb/`，改脚本 `$DOC_PATH`，或设 `MSWB_INPUT` |
| `plan_hash 不匹配` | 方案改过但用了旧 hash | 重新把最新方案给用户确认，用新 hash |
| `ctx.web 不可用` | DSH 未配置搜索 | 正常；可让模型自己 `web_search` 后传 `model_checks` |
| Perl `Can't locate MaterialsScript.pm` | 在 MS 外直接跑 `perl` | 必须在 MS 内 `Tools > Run Script` 运行；离线只能用 `test/stub` 查语法 |

更多见 [FAQ](FAQ.md)。
