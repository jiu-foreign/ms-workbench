# 工具参考

所有工具通过 DSH 的 `tools` 服务注册，返回 `{ text }`；`format: "json"` 时返回 JSON 字符串。
路径：绝对路径，或相对 `<workspace>` / 当前目录。

---

## `ms_structure`（只读）

解析 CIF/XSD，回答"这个文件里有什么"。

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `file` | string | 是 | CIF/XSD 路径 |
| `format` | `md` \| `json` | 否 | 默认 `md` |

**返回**：晶胞、角度、体积、密度、化学式、Z、空间群、展开操作数、最短原子间距、
读取告警、可替代元素、各元素位点分类。

**不写文件、不出方案。**

```json
{ "file": "D:\\structures\\my_structure.cif" }
```

---

## `ms_plan`（写方案）

把"结构 + 意图"变成可核对方案。

| 参数 | 类型 | 说明 |
|---|---|---|
| `file` | string | 结构路径；带 `plan_id` 改方案时可省略 |
| `plan_id` | string | 改已有方案 |
| `goal` | string | 用户原话，写进方案 |
| `operation` | `substitution` \| `vacancy` \| `interstitial` \| `pristine` | 操作类型 |
| `host_element` | string | 被替代/移除元素 |
| `dopant` | string | 掺入元素 |
| `concentration` | string | `0.0625` 或 `"6.25%"`；分母是该元素位点数 |
| `count` | number | 每个超胞的个数，优先于浓度 |
| `tasks` | string[] | `geomopt` / `energy` / `bands` / `dos` |
| `quality` | `coarse` \| `medium` \| `fine` \| `ultra-fine` | 默认 `fine` |
| `functional` | string | 默认 `PBE` |
| `supercell` | number[3] | `[na,nb,nc]`；不给则自动选 |
| `site_class` | number | 只用某一类位点 |
| `site_frac` | number[3] | interstitial 必填 |
| `relax_cell` | boolean | 默认 true |
| `spin` | boolean | 默认按元素判断 |
| `u` | object | 例如 `{"Eu":6.0}` |
| `dispersion` | boolean | 默认 false（TS） |
| `soc` | boolean | 默认 false |
| `charge_compensation` | `none` \| `background` | 默认 none（只告警） |
| `online` | boolean | 联网核对（只发基体化学式） |
| `max_queries` | number | 默认 4，最多 5 |
| `model_checks` | string[] | 模型检索结论，写进方案 |
| `notes` | string | 额外约束 |
| `format` | `md` \| `json` | 默认 md |

**返回**：完整方案 Markdown（含 `plan_id`、`plan_hash`、状态 `draft`、落盘路径），
或 JSON 包含 `plan` 对象。

**重要**：本工具**必须**先把方案给用户看，用户确认后再调 `ms_script`。

---

## `ms_script`（写脚本）

用户确认后生成 MaterialsScript Perl。

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `plan_id` | string | 是 | 方案 id |
| `plan_hash` | string | 是 | 用户确认的那份方案的 hash |
| `approved` | boolean | 是 | 必须 true |
| `run_now` | boolean | 否 | true 则脚本末尾提交；默认 false |
| `doc_name` | string | 否 | 工程内文档名 |
| `format` | `md` \| `json` | 否 | 默认 md |

**校验**：

1. `approved !== true` → 报"未确认"；
2. `plan_hash` 与 `plan.json` 不一致 → 报"plan_hash 不匹配"；
3. 输入结构文件不存在 → 报错。

**返回**：脚本正文（Markdown 代码块）、保存路径、MS 运行步骤。
落盘：`run_ms.pl`、`run_steps.md`，并把 `plan.status` 改为 `approved`。

---

## `ms_plan_list`（只读）

| 参数 | 类型 | 说明 |
|---|---|---|
| `limit` | number | 默认 20 |

**返回**：`plan_id | 状态 | 体系 | 操作 | 是否有脚本 | 更新时间`。

---

## `ms_workbench_status`（只读，v1 兼容）

无参数。返回 `env_ready.lock` 摘要、8 态、队列、`batch_done`、`selftest`、
`findings` 尾部、`needs_human`、`progress`、最近科学性摘要、最近方案列表。

---

## `ms_workbench_read`（只读）

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `file` | string | 是 | `ms_jobs` 内相对路径 |
| `maxBytes` | number | 否 | 默认 256 KB |

越界路径、非普通文件、超过 256 KB 都会拒绝。

---

## `ms_workbench_science`（只读）

审计 `.castep` 计算结果。

| 参数 | 类型 | 说明 |
|---|---|---|
| `job` | string | 路径片段过滤 |
| `limit` | number | 默认 3，上限 20 |
| `all` | boolean | 审计全部 |
| `format` | `md` \| `json` | 默认 md |
| `online` | boolean | 联网对照文献/实验值 |
| `maxQueries` | number | 默认 3，上限 6 |
| `references` | array | `{kind:"gap"|"lattice", value, seed?, source?}` |

**判据**：SCF/几何收敛、残余力/应力、截断能元素下限、k 网格 Δk、空带数、
自旋/DFT+U 前提、带隙符号与量级、DOS 积分 vs 电子数、Mulliken 中性、键长、晶胞漂移。

---

## 错误语义

| 错误 | 触发 |
|---|---|
| `缺少 file` | 未给路径 |
| `文件不存在` | 路径错 |
| `只支持 .cif / .xsd` | 扩展名/内容不符 |
| `CIF 缺少晶胞参数` | 解析失败 |
| `XSD 里没有 <SpaceGroup>` | 分子/非周期结构 |
| `结构里没有元素 X` | host/dopant 不存在 |
| `interstitial 需要 site_frac` | 间隙位缺坐标 |
| `没有可用的超胞` | 原子数 > 400 且未指定超胞 |
| `plan_hash 不匹配` | 方案已变 |
| `未确认` | approved 非 true |
| `路径越界` | `ms_workbench_read` 访问 `ms_jobs` 外 |
