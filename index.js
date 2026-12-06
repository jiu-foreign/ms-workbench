/**
 * MS 自适应计算工作台 · DSH 侧（Host 半）。
 *
 * 两代能力并存：
 *   A. 只读看板（v1.x）：status / read / science —— 读 ./ms_jobs 的运行期快照，
 *      绝不写文件、绝不触发计算；
 *   B. 方案优先（v2.0）：structure / plan / script ——
 *      用户给 CIF/XSD + 一句话意图 → 插件先出"可核对的方案"（步骤、超胞、位点、
 *      CASTEP 参数、风险、要确认的问题）→ 用户确认 plan_hash 后 → 生成可在
 *      Materials Studio 2023 直接运行的 Perl（默认只建模+设参数，不提交）。
 *
 * 便携性：只用 Node 内置模块；不依赖本机 Python 守护进程、不依赖 MS 安装路径。
 * 方案/脚本落在 <workspace>/ms_jobs/plans/，workspace 可由 plugin config 指定。
 */

import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { auditJob, compactSummary, listCastepFiles, renderReport, summarize } from './science.js'
import { applyReferences, crossCheckWeb, renderEvidence } from './evidence.js'
import { parseCif, parseXsd, describeStructure, siteClasses } from './structure.js'
import { buildPlan, renderPlan, PLAN_SCHEMA } from './design.js'
import { generatePerl } from './perl.js'
import { runMethodChecks } from './research.js'
import {
  workspaceOf, msRoot, readInputFile, savePlan, loadPlan, writeArtifacts,
  listPlans, plansDirectory, planDir,
} from './plans.js'

export const name = 'ms-workbench'

const READ_LIMIT = 256 * 1024

function resolveRoot(config) {
  return msRoot(workspaceOf(config))
}

function safeReadJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

function tailLines(file, limit) {
  try {
    const text = fs.readFileSync(file, 'utf8').split(/\r?\n/)
    return text.slice(-limit).filter((line) => line.trim().length > 0)
  } catch {
    return []
  }
}

function parseStructureText(input) {
  const struct = input.format === 'cif'
    ? parseCif(input.text, input.name)
    : parseXsd(input.text, input.name)
  return struct
}

function structureMarkdown(struct) {
  const d = describeStructure(struct)
  const anions = new Set(['O', 'N', 'F', 'Cl', 'Br', 'I', 'S', 'Se', 'Te'])
  const hostCandidates = Object.entries(struct.counts)
    .filter(([el]) => !anions.has(el))
    .sort((a, b) => b[1] - a[1])
  const L = []
  L.push(`# 结构核对：${d.filename}`)
  L.push('')
  L.push('| 项 | 值 |')
  L.push('| --- | --- |')
  L.push(`| 格式 | ${d.format.toUpperCase()} |`)
  L.push(`| 化学式（晶胞内） | ${d.formula} |`)
  L.push(`| 原子数 | 晶胞 ${d.atoms_in_cell} / 输入 ${d.atoms_in_input} |`)
  L.push(`| 晶胞 a / b / c | ${d.cell.a} / ${d.cell.b} / ${d.cell.c} Å |`)
  L.push(`| 角度 | ${d.cell.alpha} / ${d.cell.beta} / ${d.cell.gamma} ° |`)
  L.push(`| 体积 / 密度 | ${d.volume_A3} Å³ / ${d.density_g_cm3} g·cm⁻³ |`)
  L.push(`| 空间群 | ${d.symmetry.name}${d.symmetry.itNumber ? ` (No. ${d.symmetry.itNumber})` : ''}，展开操作 ${d.symmetry.nOps} |`)
  L.push(`| 最短原子间距 | ${d.min_distance_A?.value ?? '—'} Å（${d.min_distance_A?.pair?.join(' – ') || '—'}） |`)
  L.push('')
  L.push('## 可选被替代元素')
  L.push('')
  L.push('| 元素 | 晶胞内个数 | 电价（估算） | 说明 |')
  L.push('| --- | --- | --- | --- |')
  for (const [el, n] of hostCandidates) {
    L.push(`| ${el} | ${n} | ${formalValenceText(el)} | ${n > 12 ? '位点多、适合做掺杂矩阵' : ''} |`)
  }
  L.push('')
  for (const [el] of hostCandidates.slice(0, 2)) {
    const info = siteClasses(struct, el)
    if (!info.classes.length) continue
    L.push(`### ${el} 位点分类（几何近邻指纹，仅供参考）`)
    L.push('')
    L.push('| 类 | 位点数 | 异号近邻数 | 近邻组成 | 平均近邻距离 (Å) | 示例 |')
    L.push('| --- | --- | --- | --- | --- | --- |')
    for (const c of info.classes) {
      L.push(`| ${c.class_id} | ${c.multiplicity} | ${c.coordination} | ${c.neighbor_elements || '—'} | ${c.mean_neighbor_distance} | ${c.example_label} |`)
    }
    L.push('')
  }
  if (d.warnings?.length) {
    L.push('> 读取告警：')
    for (const w of d.warnings) L.push(`> - ${w}`)
    L.push('')
  }
  L.push('下一步：把"要掺什么、替代谁、浓度/个数、算什么"告诉插件，调用 `ms_plan` 出方案。')
  return L.join('\n')
}

function formalValenceText(el) {
  const map = {
    Li: '+1', Na: '+1', K: '+1', Rb: '+1', Cs: '+1', Be: '+2', Mg: '+2', Ca: '+2', Sr: '+2', Ba: '+2',
    Sc: '+3', Y: '+3', La: '+3', Al: '+3', Ga: '+3', In: '+3', Ti: '+4', Zr: '+4', Hf: '+4',
    Si: '+4', Ge: '+4', Sn: '+4', Pb: '+4', V: '+5', Nb: '+5', Ta: '+5', P: '+5', As: '+5',
    Cr: '+3', Mn: '+2', Fe: '+3', Co: '+2', Ni: '+2', Cu: '+2', Zn: '+2', Eu: '+2（也可 +3）',
    O: '−2', S: '−2', Se: '−2', Te: '−2', N: '−3', F: '−1', Cl: '−1', Br: '−1', I: '−1',
  }
  return map[el] || '—'
}

export function apply(ctx, config) {
  const workspace = workspaceOf(config)
  const root = resolveRoot(config)
  const guard = (p) => {
    const resolved = path.resolve(root, p || '.')
    if (!resolved.startsWith(path.resolve(root))) {
      throw new Error(`只读视图只能访问 ms_jobs 内路径: ${p}`)
    }
    return resolved
  }

  const tools = ctx.get('tools')
  if (!tools || typeof tools.register !== 'function') {
    ctx.logger?.warn?.('ms-workbench: tools 服务不可用，只读工具未注册')
    return
  }

  // 结构化结果 + render 返回 content 数组（与内置工具 same shape）
  const textOutput = () => ({
    schema: {
      type: 'object',
      properties: { text: { type: 'string' } },
      required: ['text'],
      additionalProperties: false,
    },
    render: (_args, value) => [{ type: 'text', text: String(value?.text ?? '') }],
  })

  const disposers = []

  // 科学性审计：单样本失败不影响整体（插件永远不能因为一个坏文件而抛错）
  const scienceSummary = (limit = 4) => {
    try {
      return compactSummary(root, limit)
    } catch (err) {
      return { error: `审计失败：${err?.message || err}`, checked: 0, read_only: true }
    }
  }

  // ================================================================
  // A) 只读看板（v1.x，保留兼容）
  // ================================================================

  // 1) 只读状态看板：status / batch_done / queue / selftest / findings 摘要
  disposers.push(tools.register({
    name: 'ms_workbench_status',
    description:
      '只读查看 MS 自适应计算工作台当前快照：env_ready.lock 摘要、status.json 8 态、' +
      'queue 队列、batch_done 终态、未定项（findings）与 _runtime 脚本集。不写任何文件。',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output: textOutput(),
    async execute() {
      const status = safeReadJson(path.join(root, 'status.json'))
      const batch = safeReadJson(path.join(root, 'batch_done.json'))
      const queue = safeReadJson(path.join(root, 'queue.json'))
      const lock = safeReadJson(path.join(root, 'env_ready.lock'))
      const selftest = safeReadJson(path.join(root, 'selftest.json'))
      const findings = tailLines(path.join(root, 'findings.md'), 40)
      const needsHuman = safeReadJson(path.join(root, 'needs_human.json'))
      const openItems = (needsHuman?.items || []).filter((i) => i.status === 'open')
      const board = safeReadJson(path.join(root, 'progress.json'))
      const runtimeManifest = safeReadJson(path.join(root, '_runtime', '_runtime_manifest.json'))
      const summary = {
        workspace: root,
        exists: fs.existsSync(root),
        env_ready: lock
          ? {
              checked_at: lock.checked_at,
              ms_version_build: lock.ms_version_build,
              castep_version: lock.castep_version,
              potentials_root: lock.potentials_root,
              bitness: lock.bitness,
              alignment: lock.alignment,
              launch: lock.launch,
            }
          : null,
        status: status
          ? { cycle_seq: status.cycle_seq, updated_at: status.updated_at,
              jobs: status.jobs, env_recheck_pending: status.env_recheck_pending }
          : null,
        queue: (queue || []).map((j) => ({
          job_id: j.job_id, kind: j.kind, state: j.state, priority: j.priority,
        })),
        batch_done: batch || null,
        selftest: selftest
          ? {
              step4_retries: selftest.step4_retries,
              step5_retries: selftest.step5_retries,
              step6_retries: selftest.step6_retries,
              step4_ok: selftest.step4?.ok,
              step5_ok: selftest.step5?.ok,
            }
          : null,
        runtime_scripts: runtimeManifest ? Object.keys(runtimeManifest.files || {}) : [],
        progress: board
          ? {
              generated_at: board.ts,
              summary: (board.jobs || []).length
                ? `${(board.jobs || []).filter((j) => j.alive).length} 个作业在跑`
                : '无活跃作业',
              stages: (board.stages || []).map((s) => `${s.mark} ${s.label}`),
              live_jobs: (board.jobs || []).slice(0, 5).map((j) => ({
                job: j.job_id, state: j.state, task: j.task,
                scf: j.scf_iterations, geom_steps: j.geom_steps,
                last_energy: j.last_energy, age_s: j.age_s,
              })),
              board_md: path.join(root, 'progress.md'),
              board_html: path.join(root, 'progress.html'),
            }
          : null,
        needs_human: openItems.map((i) => ({
          code: i.code, summary: i.summary, ask: i.ask,
          options: i.options, ts: i.ts, job: i.job,
        })),
        needs_human_open: openItems.length,
        findings_tail: findings,
        science: scienceSummary(),
        plans: listPlans(workspace, 5),
        read_only: true,
      }
      return { text: JSON.stringify(summary, null, 2) }
    },
  }))

  // 2) 只读文件查看器：ms_jobs 内任意文本片段（大小与路径双重限制）
  disposers.push(tools.register({
    name: 'ms_workbench_read',
    description:
      '只读查看 ./ms_jobs 内单个文本文件（≤256KB），用于看 plan.md / plan.json / run_ms.pl / ' +
      'findings.md / report.md / acceptance_report.md 等。路径越界或超限会被拒绝。',
    parameters: {
      type: 'object',
      properties: {
        file: { type: 'string', description: 'ms_jobs 内的相对路径，例如 plans/<plan_id>/plan.md' },
        maxBytes: { type: 'number', description: '最多读取字节数，默认 256KB' },
      },
      required: ['file'],
      additionalProperties: false,
    },
    output: textOutput(),
    async execute(args) {
      const target = guard(args?.file)
      const stat = await fsp.stat(target)
      if (!stat.isFile()) throw new Error(`不是普通文件: ${args.file}`)
      if (stat.size > READ_LIMIT) {
        throw new Error(`文件过大（${stat.size} B > ${READ_LIMIT} B），请指定更小的文件`)
      }
      const text = await fsp.readFile(target, 'utf8')
      return { text: `# ${args.file}（${stat.size} B，只读）\n\n${text}` }
    },
  }))

  // 3) 科学性审计：这个结果在物理上能不能用（纯只读，不参与门禁）
  disposers.push(tools.register({
    name: 'ms_workbench_science',
    description:
      '只读审计 MS 计算结果的科学性：收敛性（SCF/几何/力/应力/能量单调性）、数值精度（截断能、' +
      'k 点 Δk、空带数）、物理前提（自旋极化 / DFT+U / 泛函 / 赝势族）、结果自洽（带隙符号与量级、' +
      'DOS 积分 vs 电子数、Mulliken 中性、键长、晶胞漂移）。可选 online=true 检索文献/实验值做对照' +
      '（只发基体化学式，不采信白名单外来源）。不写文件、不触发计算。',
    parameters: {
      type: 'object',
      properties: {
        job: { type: 'string', description: '按相对路径片段过滤样本，例如 band / _x64accept' },
        limit: { type: 'number', description: '最多审计多少个 .castep（默认 3，上限 20）' },
        all: { type: 'boolean', description: '审计全部 .castep（忽略 limit）' },
        format: { type: 'string', enum: ['md', 'json'], description: '输出格式，默认 md' },
        online: { type: 'boolean', description: '联网检索文献/实验值做对照（走 ctx.web；查询只含基体化学式 + 物理量 + 方法）' },
        maxQueries: { type: 'number', description: '联网检索最多几次（默认 3，上限 6）' },
        references: {
          type: 'array',
          description: '不联网时直接给文献参考值，例如 [{"kind":"gap","value":1.17,"source":"实验值"}]',
          items: {
            type: 'object',
            properties: {
              kind: { type: 'string', enum: ['gap', 'lattice'] },
              value: { type: 'number' },
              seed: { type: 'string', description: '只对某个样本生效，省略表示全部' },
              source: { type: 'string' },
            },
            required: ['kind', 'value'],
          },
        },
      },
      additionalProperties: false,
    },
    output: textOutput(),
    async execute(args) {
      const limit = Math.max(1, Math.min(Number(args?.limit) || 3, 20))
      const files = listCastepFiles(root, { job: args?.job || null })
      if (!files.length) {
        return { text: `在 ${root} 下没找到任何 .castep（job=${args?.job || '全部'}）。` }
      }
      const picked = args?.all === true ? files : files.slice(0, limit)
      const jobs = []
      const failed = []
      for (const f of picked) {
        try {
          jobs.push(auditJob(f.file))
        } catch (err) {
          failed.push({ file: f.file, error: String(err?.message || err) })
        }
      }
      if (Array.isArray(args?.references) && args.references.length) {
        applyReferences(jobs, args.references)
      }
      const evidence = args?.online === true
        ? await crossCheckWeb(ctx, jobs, { maxQueries: args?.maxQueries })
        : null
      const finalSummary = summarize(jobs)
      if (args?.format === 'json') {
        return { text: JSON.stringify({
          root,
          generated_at: new Date().toISOString(),
          scope: { job: args?.job || null, picked: picked.length, total: files.length },
          jobs,
          summary: finalSummary,
          evidence,
          failed,
          read_only: true,
        }, null, 2) }
      }
      const body = renderReport({
        root,
        generated_at: new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Shanghai' }),
        jobs,
        summary: finalSummary,
      })
      return {
        text: [
          body,
          renderEvidence(evidence),
          failed.length
            ? `\n---\n\n## 读取失败的样本\n${failed.map((x) => `- \`${x.file}\`：${x.error}`).join('\n')}`
            : '',
        ].filter(Boolean).join('\n'),
      }
    },
  }))

  // ================================================================
  // B) 方案优先：structure / plan / script（v2.0）
  // ================================================================

  // 4) 结构速览：给模型看"这个文件里有什么"，为出方案做准备
  disposers.push(tools.register({
    name: 'ms_structure',
    description:
      '只读解析 CIF 或 XSD 3D 周期结构：晶胞、化学式、Z、密度、最短原子间距、' +
      '可被替代的元素及各元素的对称不等价位点（几何聚类）。不写文件、不出方案、不计算。' +
      '这是 ms_plan 之前的"看一眼"工具；只给 file 即可。',
    parameters: {
      type: 'object',
      properties: {
        file: { type: 'string', description: 'CIF/XSD 路径（绝对路径，或相对 workspace/cwd）' },
        format: { type: 'string', enum: ['md', 'json'], description: '输出格式，默认 md' },
      },
      required: ['file'],
      additionalProperties: false,
    },
    output: textOutput(),
    async execute(args) {
      const input = readInputFile(args?.file, workspace)
      const struct = parseStructureText(input)
      if (args?.format === 'json') {
        const anions = new Set(['O', 'N', 'F', 'Cl', 'Br', 'I', 'S', 'Se', 'Te'])
        const hosts = Object.keys(struct.counts).filter((el) => !anions.has(el))
        return { text: JSON.stringify({
          input: { path: input.path, name: input.name, format: input.format, bytes: input.bytes, sha256: input.sha256 },
          structure: describeStructure(struct),
          host_candidates: hosts.map((el) => ({
            element: el,
            count: struct.counts[el],
            site_classes: siteClasses(struct, el).classes.map((c) => ({
              class_id: c.class_id, multiplicity: c.multiplicity, coordination: c.coordination,
              neighbor_elements: c.neighbor_elements, mean_neighbor_distance: c.mean_neighbor_distance,
            })),
          })),
          read_only: true,
        }, null, 2) }
      }
      return { text: structureMarkdown(struct) }
    },
  }))

  // 5) 出方案：先列步骤/参数/风险，等用户确认
  disposers.push(tools.register({
    name: 'ms_plan',
    description:
      '把 CIF/XSD + 用户意图变成一份可核对的建模+CASTEP 方案：结构核对、超胞与可达掺杂浓度、' +
      '替位点（对称不等价类）、逐步 GUI 操作、CASTEP 参数表、风险、需要用户确认的问题、' +
      '可选的联网文献核对。**必须先把方案原样呈现给用户并等待确认，禁止跳过用户直接调用 ms_script。** ' +
      '用户改参数时用同一 plan_id 再次调用本工具，方案会重算并换新 hash。' +
      '参数：operation=substitution/vacancy/interstitial/pristine；dopant；host_element；' +
      'concentration（0.0625 或 "6.25%"）或 count；tasks=[geomopt,energy,bands,dos]；' +
      'quality=coarse/medium/fine/ultra-fine；supercell=[na,nb,nc]；site_class；' +
      'relax_cell；spin；u；dispersion；soc；charge_compensation=background/none；online=true 做联网核对。' +
      'interstitial 需要额外给 site_frac=[x,y,z]（分数坐标），插件不自动猜间隙位。' +
      '出方案后建议模型再用 web_search 核对带隙/晶格常数/U 值/收敛测试，把结论通过 model_checks 回传（或 online=true），' +
      '让用户看到"参数从哪来"。',
    parameters: {
      type: 'object',
      properties: {
        file: { type: 'string', description: 'CIF/XSD 路径；改方案时可省略（用 plan_id 里的输入）' },
        plan_id: { type: 'string', description: '改已有方案时给 plan_id，保留 id 与创建时间' },
        goal: { type: 'string', description: '用户原话/目标，写进方案备查' },
        operation: { type: 'string', enum: ['substitution', 'vacancy', 'interstitial', 'pristine'] },
        host_element: { type: 'string', description: '被替代/被移除的元素，例如 Sr' },
        dopant: { type: 'string', description: '掺入元素，例如 Eu' },
        concentration: { type: 'string', description: '目标浓度：0.0625 或 "6.25%"（分母是该元素位点数）' },
        count: { type: 'number', description: '直接给每个超胞的替代/空位个数（优先于 concentration）' },
        tasks: {
          type: 'array',
          items: { type: 'string', enum: ['geomopt', 'energy', 'bands', 'dos'] },
          description: '任务链，默认 [geomopt, energy]',
        },
        quality: { type: 'string', enum: ['coarse', 'medium', 'fine', 'ultra-fine'] },
        functional: { type: 'string', description: '默认 PBE；可给 HSE06/PBEsol 等（需本机 CASTEP 支持）' },
        supercell: { type: 'array', items: { type: 'number' }, description: '[na,nb,nc]，不给则由浓度自动选' },
        site_class: { type: 'number', description: '只用某一类位点（ms_structure 里的 class_id）' },
        site_frac: {
          type: 'array', items: { type: 'number' },
          description: 'interstitial 必填：间隙位分数坐标 [x,y,z]',
        },
        relax_cell: { type: 'boolean', description: '是否放开晶胞，默认 true' },
        spin: { type: 'boolean', description: '是否自旋极化，默认按元素自动判断' },
        u: { type: 'object', additionalProperties: { type: 'number' }, description: 'DFT+U 覆盖，例如 {"Eu":6.0}' },
        dispersion: { type: 'boolean', description: '是否加 DFT-D（TS），默认 false' },
        soc: { type: 'boolean', description: '是否开自旋轨道耦合，默认 false' },
        charge_compensation: { type: 'string', enum: ['none', 'background'], description: '净电荷处理，默认 none（只告警）' },
        online: { type: 'boolean', description: '联网核对带隙/晶格/U/收敛（只发基体化学式）' },
        max_queries: { type: 'number', description: '联网查询上限，默认 4，最多 5' },
        model_checks: {
          type: 'array', items: { type: 'string' },
          description: '模型自己检索后得到的结论/文献值，逐条写进方案（便于复核）',
        },
        notes: { type: 'string', description: '额外约束（例如"必须 AFM"）' },
        format: { type: 'string', enum: ['md', 'json'], description: '输出格式，默认 md' },
      },
      additionalProperties: false,
    },
    output: textOutput(),
    async execute(args) {
      let basePlan = null
      if (args?.plan_id) {
        basePlan = loadPlan(workspace, args.plan_id)
      }
      const file = args?.file || basePlan?.input?.abs_path
      if (!file) throw new Error('缺少 file：请给 CIF/XSD 路径（或带 plan_id 改已有方案）')
      const input = readInputFile(file, workspace)
      const struct = parseStructureText(input)

      const mergedArgs = basePlan
        ? { ...(basePlan.args || {}), ...(args || {}), plan_id: basePlan.plan_id }
        : { ...(args || {}) }
      delete mergedArgs.file
      delete mergedArgs.format
      delete mergedArgs.online
      delete mergedArgs.max_queries
      delete mergedArgs.model_checks

      let evidence = null
      if (args?.online === true) {
        try {
          evidence = await runMethodChecks(ctx, struct, { maxQueries: args?.max_queries })
        } catch (err) {
          evidence = { enabled: false, note: `联网核对失败：${String(err?.message || err)}`, queries: [] }
        }
      }
      const modelChecks = Array.isArray(args?.model_checks) ? args.model_checks.filter(Boolean) : []
      if (modelChecks.length) {
        evidence = evidence || { enabled: false, queries: [], note: '以下为模型检索结论，未走插件联网。' }
        evidence.byModel = modelChecks
      }

      const plan = buildPlan(struct, {
        abs_path: input.path,
        name: input.name,
        format: input.format,
        bytes: input.bytes,
        sha256: input.sha256,
        mtime: input.mtime,
      }, mergedArgs, {
        evidence,
        created_at: basePlan?.created_at,
      })
      plan.args = mergedArgs
      plan.status = 'draft'
      plan.input.abs_path = input.path
      plan.plans_dir = plansDirectory(workspace)

      const markdown = renderPlan(plan)
      savePlan(workspace, plan, markdown)

      if (args?.format === 'json') {
        return { text: JSON.stringify({
          plan,
          paths: {
            plan_json: path.join(planDir(workspace, plan.plan_id), 'plan.json'),
            plan_md: path.join(planDir(workspace, plan.plan_id), 'plan.md'),
          },
        }, null, 2) }
      }
      const footer = [
        '',
        '---',
        `方案已落盘：\`${path.join(planDir(workspace, plan.plan_id), 'plan.md')}\``,
        `确认方式：用户核对后回复"确认"；随后用 \`ms_script\` + plan_id \`${plan.plan_id}\` + plan_hash \`${plan.hash}\` 生成 Perl。`,
        '改参数：用同一 plan_id 再调 `ms_plan`，hash 会随之变化（旧确认作废）。',
      ].join('\n')
      return { text: markdown + footer }
    },
  }))

  // 6) 生成 Perl：必须带正确 hash + 明确 approved
  disposers.push(tools.register({
    name: 'ms_script',
    description:
      '在用户**明确确认方案后**，生成可直接放进 Materials Studio 2023（Tools > Run Script）的 ' +
      'MaterialsScript Perl：导入结构、建超胞、替位/空位、写 U/自旋、逐项设置 CASTEP；' +
      '默认只建模+设参数、不自动提交（run_now=false）。会校验 plan_id + plan_hash，' +
      'hash 不匹配则拒绝生成，防止跑到旧方案。返回脚本正文、保存路径和运行说明。',
    parameters: {
      type: 'object',
      properties: {
        plan_id: { type: 'string', description: 'ms_plan 返回的 plan_id' },
        plan_hash: { type: 'string', description: '用户在对话里确认的那份方案的 hash' },
        approved: { type: 'boolean', description: '必须为 true：表示用户已核对并确认该方案' },
        run_now: { type: 'boolean', description: 'true 则脚本末尾直接提交 CASTEP；默认 false' },
        doc_name: { type: 'string', description: '可选：工程内文档名（默认用输入文件名）' },
        format: { type: 'string', enum: ['md', 'json'], description: '输出格式，默认 md' },
      },
      required: ['plan_id', 'plan_hash', 'approved'],
      additionalProperties: false,
    },
    output: textOutput(),
    async execute(args) {
      if (args?.approved !== true) {
        throw new Error('未确认：先把 ms_plan 的方案给用户看，用户明确同意后再用 approved=true 调用 ms_script。')
      }
      const plan = loadPlan(workspace, args?.plan_id)
      if (!plan.hash) throw new Error('方案缺少 hash，无法校验')
      if (String(args?.plan_hash) !== String(plan.hash)) {
        throw new Error(`plan_hash 不匹配：当前方案是 ${plan.hash}（可能已改过）。请把最新方案重新给用户确认。`)
      }
      if (!plan.input?.abs_path || !fs.existsSync(plan.input.abs_path)) {
        throw new Error(`输入结构文件不在了：${plan.input?.abs_path || '(空)'}`)
      }

      const logPath = path.join(os.tmpdir(), `mswb_${plan.plan_id}.log`).replace(/\\/g, '/')
      const docName = args?.doc_name || plan.input.name
      const { script, runSteps } = generatePerl(plan, {
        docPath: plan.input.abs_path,
        inputName: docName,
        logPath,
        runNow: args?.run_now === true,
        scriptName: 'run_ms.pl',
      })

      plan.status = 'approved'
      plan.updated_at = new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Shanghai' }).replace('T', ' ')
      plan.approved = { at: plan.updated_at, plan_id: args?.plan_id, hash: plan.hash }
      const markdown = renderPlan(plan)
      const saved = writeArtifacts(workspace, plan, { script, runSteps })
      fs.writeFileSync(path.join(saved.dir, 'plan.md'), markdown, 'utf8')

      if (args?.format === 'json') {
        return { text: JSON.stringify({ plan_id: plan.plan_id, hash: plan.hash, saved, script, run_steps: runSteps }, null, 2) }
      }
      return {
        text: [
          `# 已生成 MaterialsScript：${plan.plan_id}`,
          '',
          `- plan_hash：\`${plan.hash}\``,
          `- 脚本：\`${saved.script}\``,
          `- 运行说明：\`${saved.run_steps}\``,
          `- 方案：\`${saved.plan_md}\``,
          `- 模式：${args?.run_now === true ? '**RUN_NOW=1（会直接提交）**' : 'RUN_NOW=0（只建模+设参数，不提交）'}`,
          '',
          '## 在 Materials Studio 2023 里运行',
          '',
          `1. 打开 MS 2023，新建/打开工程（脚本会导入结构）。`,
          `2. **Tools > Run Script...** 选 \`${saved.script}\`。`,
          '3. 看输出：逐项 `[OK]/[FAIL]`；FAIL 的项按提示到 CASTEP Calculation 里补。',
          '4. 默认不提交：在 CASTEP 对话框 Job Control 选核数，按 **Run**。',
          '',
          '## 脚本正文',
          '',
          '```perl',
          script,
          '```',
        ].join('\n'),
      }
    },
  }))

  // 7) 方案列表（只读）
  disposers.push(tools.register({
    name: 'ms_plan_list',
    description: '只读列出已保存的计算方案（plan_id / hash / 状态 / 是否有 Perl 脚本），用于接着改或找回确认过的方案。',
    parameters: {
      type: 'object',
      properties: { limit: { type: 'number', description: '最多返回几条，默认 20' } },
      additionalProperties: false,
    },
    output: textOutput(),
    async execute(args) {
      const items = listPlans(workspace, args?.limit || 20)
      if (!items.length) return { text: `还没有方案。用 ms_plan 从一个 CIF/XSD 开始。\n目录：${plansDirectory(workspace)}` }
      const L = [`# 已保存方案（${items.length}）`, '']
      L.push('| plan_id | 状态 | 体系 | 操作 | 脚本 | 更新时间 |')
      L.push('| --- | --- | --- | --- | --- | --- |')
      for (const p of items) {
        L.push(`| ${p.plan_id} | ${p.status} | ${p.formula || '—'} | ${p.operation || '—'}${p.dopant ? `:${p.dopant}` : ''} | ${p.has_script ? '有' : '—'} | ${p.updated_at || '—'} |`)
      }
      L.push('')
      L.push(`目录：${plansDirectory(workspace)}`)
      return { text: L.join('\n') }
    },
  }))

  ctx.effect(() => () => {
    for (const dispose of disposers) {
      try {
        dispose()
      } catch {
        // 关闭顺序无关紧要
      }
    }
  }, 'ms-workbench tools')
}

export { PLAN_SCHEMA }
