/**
 * MS 工作台 · 计算结果的"文献/实验对照"（可选联网）。
 *
 * 只在用户显式要求（工具参数 online: true / references: [...]）时才联网，
 * 且遵守工程的隐私约定（P10 A2）：
 *   - 查询只含"基体元素 + 通用物理量 + 方法名"，绝不含掺杂元素、浓度、位点、文件名；
 *   - 基体 = 原子分数 ≥ 10% 的元素（其余视为掺杂/微量，不进查询）。
 *
 * 联网结果只用来给审计补一条 `literature` 判据 + 引用来源，不改任何计算结果，
 * 也不写文件。DSH 侧通过 `ctx.web.search()` 走用户已配置的搜索提供方。
 */
import { recomputeJob } from './science.js'

const BASE_FRACTION = 0.1

/**
 * 文献白名单：与工作台 `evidence_allowlist` 的默认值同源（期刊 / 数据库 / 摘要库）。
 * 只有白名单域名的片段才被采信为"参考值"；其余来源照列，但不当判据。
 */
export const LITERATURE_ALLOWLIST = [
  'doi.org', 'crossref.org', 'aps.org', 'nature.com', 'science.org',
  'sciencedirect.com', 'aip.org', 'rsc.org', 'pubs.acs.org', 'springer.com',
  'wiley.com', 'arxiv.org', 'materialsproject.org', 'aflow.org', 'oqmd.org',
  'iopscience.iop.org',
]

export function domainOf(url) {
  const m = /^https?:\/\/([^/?#]+)/i.exec(String(url || ''))
  return m ? m[1].split(':')[0].toLowerCase().replace(/^www\./, '') : ''
}

export function isLiteratureDomain(url) {
  const host = domainOf(url)
  return !!host && LITERATURE_ALLOWLIST.some((d) => host === d || host.endsWith(`.${d}`))
}

/** 由元素计数得到"可外发"的基体化学式（不含数量、不含微量掺杂） */
export function baseFormulaOf(elements, counts) {
  const total = Object.values(counts).reduce((a, b) => a + b, 0) || 1
  const majors = elements
    .filter((el) => (counts[el] || 0) / total >= BASE_FRACTION)
    .sort()
  return majors.length ? majors.join('-') : elements.slice().sort().join('-')
}

function median(nums) {
  if (!nums.length) return null
  const a = nums.slice().sort((x, y) => x - y)
  const mid = Math.floor(a.length / 2)
  return a.length % 2 ? a[mid] : (a[mid - 1] + a[mid]) / 2
}

/**
 * 最密聚类：检索片段里常混入其他相/其他材料/其他物理量的数字。
 * 找出"邻域内数值最多"的中心，再用该邻域做参考值（带隙 ±25%，晶格 ±3%）。
 * 比"中位数 ± 容差"稳：离群值少于一半时不会把锚点带偏。
 */
function robustCluster(nums, kind) {
  if (!nums.length) return { value: null, used: [], dropped: [], spread: null }
  const tol = kind === 'gap' ? 0.25 : 0.03
  let best = null
  for (const center of nums) {
    const inlier = nums.filter((v) => Math.abs(v - center) / center <= tol)
    if (!best || inlier.length > best.inlier.length) best = { center, inlier }
  }
  const used = best ? best.inlier : []
  const value = used.length ? median(used) : null
  return {
    value,
    used,
    dropped: nums.length - used.length,
    spread: used.length ? Math.max(...used) / Math.min(...used) : null,
  }
}

function collectText(result) {
  const parts = []
  if (result?.content) parts.push(String(result.content))
  for (const s of result?.sources || []) {
    if (s?.title) parts.push(String(s.title))
    if (s?.snippet) parts.push(String(s.snippet))
    if (s?.summary) parts.push(String(s.summary))
  }
  return parts.join('\n')
}

function extractNumbers(text, kind) {
  const out = []
  const strict = kind === 'gap'
    ? [/(?:band\s*gap|energy\s*gap|\bE\s*g\b|\bgap\b)[^0-9\n]{0,24}([0-9]+(?:\.[0-9]+)?)\s*(?:eV|electron[- ]?volts?)/gi]
    : [/(?:lattice\s*(?:constant|parameter)|a\s*=|a0\s*=)[^0-9\n]{0,24}([0-9]+(?:\.[0-9]+)?)\s*(?:Å|angstrom|A\b)/gi]
  for (const re of strict) {
    for (const m of text.matchAll(re)) {
      const v = Number(m[1])
      if (kind === 'gap' ? v > 0.03 && v < 12 : v > 2 && v < 30) out.push(v)
    }
  }
  if (out.length) return out
  const loose = kind === 'gap'
    ? /([0-9]+(?:\.[0-9]+)?)\s*(?:eV|electron[- ]?volts?)/gi
    : /([0-9]+(?:\.[0-9]+)?)\s*(?:Å|angstrom)/gi
  for (const m of text.matchAll(loose)) {
    const v = Number(m[1])
    if (kind === 'gap' ? v > 0.03 && v < 12 : v > 2 && v < 30) out.push(v)
  }
  return out
}

function withTimeout(promise, ms, label) {
  let timer
  const guard = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} 超时（${ms}ms）`)), ms)
  })
  return Promise.race([promise, guard]).finally(() => clearTimeout(timer))
}

/**
 * 联网对照：给每个样本补一条 literature 判据。
 * @param {object} ctx cordis 上下文（用 ctx.get('web')）
 * @param {Array} jobs auditJob 结果数组（会被就地补充判据并重算判定）
 * @param {object} opts { maxQueries, timeoutMs, signal }
 */
export async function crossCheckWeb(ctx, jobs, opts = {}) {
  const maxQueries = Math.max(1, Math.min(Number(opts.maxQueries) || 3, 6))
  const timeoutMs = Math.max(3000, Math.min(Number(opts.timeoutMs) || 20000, 60000))
  const web = typeof ctx?.get === 'function' ? ctx.get('web') : null

  const evidence = {
    enabled: false,
    provider: null,
    queries: [],
    privacy: '查询只含基体元素 + 物理量 + 方法名；不含掺杂元素/浓度/位点/文件名',
    read_only: true,
  }

  if (!web || typeof web.search !== 'function') {
    evidence.enabled = false
    evidence.note = '本机未挂载 web 能力（ctx.web 不可用），跳过联网对照；可用 references 传入文献值'
    return evidence
  }

  try {
    if (typeof web.searchReady === 'function') {
      const ready = await withTimeout(web.searchReady(), 5000, 'searchReady')
      evidence.providerReady = ready !== false
      if (ready === false) {
        evidence.note = '搜索提供方未就绪（多半是未配置搜索密钥），跳过联网对照'
        return evidence
      }
    }
  } catch (err) {
    evidence.providerReady = null
    evidence.note = `searchReady 失败：${String(err?.message || err)}`
  }

  evidence.enabled = true
  let used = 0
  for (const job of jobs) {
    if (used >= maxQueries) break
    const kinds = []
    if (job.metrics?.gap_ev != null) kinds.push({ kind: 'gap', prop: 'band gap' })
    if (job.metrics?.lattice_a != null) kinds.push({ kind: 'lattice', prop: 'lattice constant' })
    if (!kinds.length) continue

    const formula = baseFormulaOf(job.elements || [], job.countsByElement || {})
    for (const k of kinds) {
      if (used >= maxQueries) break
      const query = `${formula} experimental ${k.prop}`
      used += 1
      const entry = { query, kind: k.kind, seed: job.seed, status: 'pending', sources: [], reference: null }
      try {
        const res = await withTimeout(web.search({ query, maxResults: 5 }), timeoutMs, 'web.search')
        const sources = (res?.sources || []).slice(0, 5).map((s) => ({
          url: s.url,
          title: s.title || '',
          snippet: (s.snippet || s.summary || '').slice(0, 300),
          trusted: isLiteratureDomain(s.url),
        }))
        const text = collectText(res)
        const perSource = sources
          .filter((s) => s.trusted)
          .map((s) => ({ url: s.url, nums: extractNumbers(`${s.title}\n${s.snippet}`, k.kind) }))
        const allNums = perSource.flatMap((x) => x.nums)
        let cluster = robustCluster(allNums, k.kind)
        entry.trust = allNums.length ? 'allowlist' : 'none'
        if (!allNums.length) {
          const loose = extractNumbers(text, k.kind)
          if (loose.length) {
            entry.trust = 'open_web'
            cluster = robustCluster(loose, k.kind)
          }
        }
        entry.sources = sources
        entry.trusted_sources = sources.filter((s) => s.trusted).length
        entry.numericSources = allNums.length
          ? perSource.filter((x) => x.nums.some((v) => cluster.used.includes(v))).length
          : 0
        entry.samples = allNums.length
        entry.dropped = cluster.dropped.length
        entry.used = cluster.used
        entry.spread = cluster.spread
        entry.min = cluster.used.length ? Math.min(...cluster.used) : null
        entry.max = cluster.used.length ? Math.max(...cluster.used) : null
        entry.reference = cluster.value
        entry.status = entry.reference == null ? 'no_numeric' : 'ok'
      } catch (err) {
        entry.status = 'error'
        entry.error = String(err?.message || err)
      }
      evidence.queries.push(entry)

      const verdictCheck = compareWithJob(job, k.kind, entry)
      job.checks.push(verdictCheck)
      recomputeJob(job)
    }
  }
  evidence.total = evidence.queries.length
  return evidence
}

/** 把"计算结果 vs 文献值"变成一条判据 */
function compareWithJob(job, kind, entry) {
  const unit = kind === 'gap' ? 'eV' : 'Å'
  const calc = kind === 'gap' ? job.metrics.gap_ev : job.metrics.lattice_a
  const src = entry.sources?.[0]?.url || ''
  const nSrc = entry.sources?.length || 0

  if (entry.status === 'error') {
    return {
      id: 'literature', title: '文献对照', verdict: 'UNCERTAIN',
      detail: `检索失败（${entry.error}），未完成外部对照`,
      evidence: entry.sources,
    }
  }
  if (entry.reference == null) {
    return {
      id: 'literature', title: '文献对照', verdict: 'UNCERTAIN',
      detail: `检索到 ${nSrc} 条来源，但未解析出可用${kind === 'gap' ? '带隙' : '晶格常数'}数值；不能据此判定`,
      evidence: entry.sources,
    }
  }

  const ref = entry.reference
  const rel = Math.abs(calc - ref) / ref
  const dir = calc < ref ? '低' : '高'
  const trustNote = entry.trust === 'allowlist'
    ? `（来自 ${entry.trusted_sources} 条白名单来源）`
    : ''
  const dropNote = entry.dropped ? `，剔除 ${entry.dropped} 个离群值` : ''
  const base = `计算 ${round(calc)} ${unit} vs 文献/检索中位 ${round(ref)} ${unit}（偏${dir} ${(rel * 100).toFixed(0)}%）${trustNote}${dropNote}`

  if (entry.trust === 'open_web') {
    return {
      id: 'literature', title: '文献对照', verdict: 'UNCERTAIN',
      detail: `检索到 ${nSrc} 条来源但都不在白名单，参考值 ${round(ref)} ${unit} 未采信`,
      why: '论坛/专利/厂商页面的数值口径不可控，不能作为科学判据；只作线索。',
      fix: '换用期刊/数据库来源，或用 references 参数直接给定权威值。',
      evidence: entry.sources,
      sources: entry.sources.slice(0, 3).map((s) => s.url).filter(Boolean),
    }
  }

  // 来源太少或数值太散都不下结论（宁可 UNCERTAIN，也不制造假精确）
  if ((entry.numericSources || 0) < 2 || (entry.used || []).length < 3) {
    return {
      id: 'literature', title: '文献对照', verdict: 'UNCERTAIN',
      detail: `仅 ${entry.numericSources || 0} 条白名单来源、${(entry.used || []).length} 个一致数值，`
        + '未形成可用参考值；样本不足以下结论',
      why: '单条检索值可能对应不同相/温度/应变（例如亚稳相），拿它当基准会把结论带偏。',
      fix: '再检索或直接用 references 传入权威值（含出处）。',
      evidence: entry.sources,
      sources: entry.sources.slice(0, 3).map((s) => s.url).filter(Boolean),
    }
  }
  if (entry.spread != null && entry.spread > 1.5) {
    return {
      id: 'literature', title: '文献对照', verdict: 'UNCERTAIN',
      detail: `白名单来源数值分散（${round(entry.min)}–${round(entry.max)} ${unit}），口径不一致，不作判定`,
      why: '同一材料出现两倍以上的取值，说明来源之间相/温度/尺寸/泛函不同，中位数没有物理意义。',
      fix: '人工确认取哪一个口径，再用 references 指定。',
      evidence: entry.sources,
      sources: entry.sources.slice(0, 3).map((s) => s.url).filter(Boolean),
    }
  }

  if (kind === 'gap') {
    if (rel <= 0.25) {
      return {
        id: 'literature', title: '文献对照', verdict: 'PASS',
        detail: `${base}，与检索值量级一致`,
        evidence: entry.sources, sources: entry.sources.slice(0, 3).map((s) => s.url).filter(Boolean),
      }
    }
    if (calc < ref) {
      return {
        id: 'literature', title: '文献对照', verdict: 'WARN',
        detail: `${base}；GGA-PBE 对带隙的系统性低估方向与此一致`,
        why: '检索值（多为实验或 HSE/GW）高于 PBE 结果并不代表算错，而是泛函本身的带隙问题；若结论依赖带隙绝对值，必须用一致泛函对照。',
        fix: '补 HSE06（或 GW/实验对照）后再下带隙结论；引用来源见 evidence。',
        evidence: entry.sources, sources: entry.sources.slice(0, 3).map((s) => s.url).filter(Boolean),
      }
    }
    return {
      id: 'literature', title: '文献对照', verdict: 'WARN',
      detail: `${base}；计算结果明显高于检索值`,
      why: '高于文献值不是 PBE 的典型行为，常见原因是 k 点/空带不足、用了 SCF 网格而非能带路径、或体系其实是金属。',
      fix: '检查带隙来源（能带路径 vs SCF 网格）、k 点与空带数；必要时重算。',
      evidence: entry.sources, sources: entry.sources.slice(0, 3).map((s) => s.url).filter(Boolean),
    }
  }

  if (rel <= 0.03) {
    return {
      id: 'literature', title: '文献对照', verdict: 'PASS',
      detail: `${base}，在 3% 内一致`,
      evidence: entry.sources, sources: entry.sources.slice(0, 3).map((s) => s.url).filter(Boolean),
    }
  }
  return {
    id: 'literature', title: '文献对照', verdict: 'WARN',
    detail: `${base}，晶格常数偏差 >3%`,
    why: '晶格常数偏差 >3% 通常意味着赝势/泛函档不一致、截断能或 k 点不足、或体系本身含缺陷/应变。',
    fix: '核对赝势族与截断能，确认是否做了晶胞优化；引用来源见 evidence。',
    evidence: entry.sources, sources: entry.sources.slice(0, 3).map((s) => s.url).filter(Boolean),
  }
}

/** 用户/上游直接给的结构化文献值（不联网） */
export function applyReferences(jobs, references) {
  const applied = []
  for (const ref of references || []) {
    const kind = ref?.kind === 'lattice' ? 'lattice' : 'gap'
    const value = Number(ref?.value)
    if (!Number.isFinite(value) || value <= 0) continue
    const targets = jobs.filter((j) => !ref?.seed || j.seed === ref.seed)
    for (const job of targets) {
      const calc = kind === 'gap' ? job.metrics.gap_ev : job.metrics.lattice_a
      if (calc == null) continue
      const unit = kind === 'gap' ? 'eV' : 'Å'
      const rel = Math.abs(calc - value) / value
      const tol = kind === 'gap' ? 0.25 : 0.03
      job.checks.push({
        id: 'literature', title: '文献对照', verdict: rel <= tol ? 'PASS' : 'WARN',
        detail: `计算 ${round(calc)} ${unit} vs 给定参考 ${round(value)} ${unit}（偏差 ${(rel * 100).toFixed(0)}%）`
          + (ref?.source ? ` · ${ref.source}` : ''),
        why: rel <= tol ? undefined : '与给定参考值偏差超过容差，需确认参考值口径（实验/理论、温度、应变）与泛函一致性。',
        fix: rel <= tol ? undefined : '核对参考值来源与计算设置；必要时补同泛函的对照计算。',
      })
      recomputeJob(job)
      applied.push({ seed: job.seed, kind, value })
    }
  }
  return applied
}

function round(x, n = 3) {
  return x == null || !Number.isFinite(x) ? null : Number(x.toFixed(n))
}

/** 联网对照的 Markdown 段 */
export function renderEvidence(evidence) {
  if (!evidence) return ''
  const lines = ['', '---', '', '## 联网文献对照（可选）', '']
  lines.push(`- ${evidence.privacy}`)
  if (evidence.note) lines.push(`- 状态：${evidence.note}`)
  if (!evidence.enabled || !evidence.queries?.length) {
    lines.push('', '_本次未执行检索，判据仅基于本地输出。_')
    return lines.join('\n')
  }
  for (const q of evidence.queries) {
    lines.push('', `### \`${q.query}\` · ${q.seed}`, '')
    if (q.status === 'ok') {
      const tag = q.trust === 'allowlist' ? `白名单 ${q.trusted_sources} 条` : '白名单外，未采信'
      const range = q.min != null && q.max != null ? `，取值 ${round(q.min)}–${round(q.max)}` : ''
      const drop = q.dropped ? `，剔除 ${q.dropped} 个离群值` : ''
      const label = (q.numericSources || 0) >= 2 && (q.used || []).length >= 3
        ? '参考值（白名单来源中位）'
        : '候选值（样本不足，未采信）'
      lines.push(`- ${label}：**${round(q.reference, 3)}** · ${tag}${range}${drop}`)
    } else if (q.status === 'no_numeric') {
      lines.push('- 检索到来源，但没解析到可用数值')
    } else {
      lines.push(`- 检索失败：${q.error}`)
    }
    for (const s of q.sources || []) {
      lines.push(`- ${s.trusted ? '✅' : '⚠️'} [${s.title || s.url}](${s.url})${s.snippet ? ` — ${s.snippet}` : ''}`)
    }
  }
  lines.push('', '> ✅ = 期刊/数据库白名单来源，⚠️ = 仅作线索（论坛/专利/厂商页面等不采信为判据）。')
  lines.push('> 检索值可能是实验、HSE/GW 或不同温度/应变下的数据，口径未必与本次计算一致。')
  return lines.join('\n')
}
