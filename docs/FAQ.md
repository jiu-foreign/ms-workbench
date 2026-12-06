# FAQ

## 插件装好了，但对话里没有 `ms_plan`

1. 确认 profile 的 `package.json` 里 `dsh.profile.bundles` 有 `@local/ms-workbench`；
2. 确认 `node_modules/@local/ms-workbench/package.json` 存在且 `name` 正确；
3. 用插件管理器把 `include:ms-workbench` 关一次再开一次，或重启 DSH；
4. 先调 `ms_workbench_status`：它能返回，说明插件至少加载到了第一个工具。

## 方案写到别的地方去了

没配 workspace，回退到了 DSH 的当前目录。在插件目录建 `config.local.json`：

```json
{ "workspace": "D:\\myproject" }
```

或设环境变量 `MSWB_WORKSPACE`。结构文件本身可以用绝对路径，不受 workspace 影响。

## 为什么不能直接生成脚本 / 为什么总要我确认

这是插件的核心设计：掺杂浓度、位点、U、电荷补偿都会改变物理结论，必须由人核对；
`plan_hash` 用来保证"你确认的方案"就是"生成脚本的方案"。
如果你明确说"方案没问题，直接生成"，模型才会带 `approved=true` 调用 `ms_script`。

## `plan_hash 不匹配` 怎么办

说明方案在你确认之后又改过（哪怕只改了 quality）。让模型把**最新**方案重新给你看，
再用新 hash 生成；不要复用旧 hash。

## 结构文件放在中文路径，Perl 导入失败

生成的脚本会用 UTF-8 hex 解码中文路径，但 MS 的 gateway 对非 ASCII 路径仍可能不友好。
最稳的做法：

1. 把 CIF/XSD 复制到 `C:/mswb/`；
2. 改脚本顶部 `$DOC_PATH`；
3. 或设环境变量 `MSWB_INPUT=C:/mswb/xxx.xsd` 再运行。

## 能直接用 CIF 算吗，还是必须先转 XSD

生成的 Perl 用 `Documents->Import(绝对路径)`，CIF/XSD 都可以直接导入并转成 MS 文档。
不需要你手工先转。

## 方案里的浓度和我要的不一样

整数原子数限制。比如 16 个位点做 6.25% 正好 1 个；15 个位点做 6.25% 只能取 1 个（6.67%）。
方案会给出多个超胞候选和相对误差；要更接近就换超胞，或直接给 `count`。

## 输入里已经有一个掺杂原子，浓度怎么算

插件会检测到并问 `Q_CONC_SCOPE`：

- 只算新增（默认）：`n_dopants` 是新增个数；
- 按总量：把已有的算进去，重新选超胞/个数。

## 出现 `Q_CHARGE`，选哪个

- 只想看趋势：先按中性跑，结论里注明"带电胞、未补偿"；
- 要做缺陷热力学：共掺/空位补偿 + 有限尺寸修正，或至少背景电荷并做能级对齐；
- `charge_compensation: "background"` 只是让 SCF 不至于因净电荷而异常，不是严格解。

## U 值应该取多少

插件给的是文献常用起始值，不是标准答案。优先用同体系文献的 U；其次做线性响应；
再次做 U 扫描看带隙/磁矩是否稳定。方案里会明确标"需校准"。

## 能带/DOS 的带隙和实验差很多

PBE 低估带隙是常态（30–50%）。要看趋势/轨道归属，或用 HSE06（更贵）；
不要直接把 PBE 带隙写进论文当实验值。

## 支持缩小晶胞吗

暂不支持。`PrimitiveCell` 只对带心晶格有效，对 2×2 超胞无效。
需要的话可以给插件加 `reduce` 操作（生成 reduced CIF + 导入脚本），
但要先决定超胞里轻微不一致的原子（平均/取一份）怎么处理。

## 联网核对会泄露我的结构吗

默认不联网。`online:true` 只发"基体化学式 + 物理量/方法名"，不含掺杂元素、浓度、位点、
文件名、路径。白名单外来源只作线索，不作判据。

## 能在 macOS/Linux 上用吗

插件本身是纯 Node，可加载；但 Materials Studio 2023 只有 Windows 版，
生成的 Perl 最终仍在 Windows 的 MS 里运行。

## 升级后旧方案还能用吗

`plan.json` 里有 `schema` 与 `hash`。跨大版本若字段变了，旧方案可能无法直接生成脚本；
用 `ms_plan` 带 `plan_id` 重算一次即可。升级前建议备份 `ms_jobs/plans/`。
