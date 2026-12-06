/**
 * 可选的联网"方法/文献核对"（只在用户或模型显式要求时触发）。
 *
 * 隐私口径与 evidence.js 一致：只发"基体化学式 + 物理量/方法名"，
 * 不含掺杂元素、浓度、位点、文件名、路径。
 *
 * 这里不替代模型自己的检索：模型可以用 DSH 的 web_search 做更细的核对，
 * 再把结论通过 ms_plan 的 model_checks 传进来；插件只负责把可追溯的来源
 * 与数值摘录写进方案，避免"方案里出现无法复核的断言"。
 */

import { isLiteratureDomain } from './evidence.js'

const QUERY_TIMEOUT_MS = 20000

function withTimeout(promise, ms, label) {
  let timer
  const guard = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} 超时（${ms}ms）`)), ms)
  })
  return Promise.race([promise, guard]).finally(() => clearTimeout(timer))
}

/** 基体化学式：原子分数 >= 10% 的主元素（与 evidence.js 的 baseFormulaOf 同口径） */
export function baseFormula(struct) {
  const total = Object.values(struct.counts).reduce((a, b) => a + b, 0) || 1
  const majors = Object.entries(struct.counts)
    .filter(([, n]) => n / total >= 0.1)
    .map(([el]) => el)
    .sort()
  return majors.length ? majors.join('-') : Object.keys(struct.counts).sort().join('-')
}

/**
 * @param {object} ctx cordis 上下文（ctx.get('web')）
 * @param {object} struct
 * @param {object} opts { maxQueries=4 }
 */
export async function runMethodChecks(ctx, struct, opts = {}) {
  const web = typeof ctx?.get === 'function' ? ctx.get('web') : null
  const evidence = {
    enabled: false,
    provider: null,
    privacy: '查询只含基体元素与物理量/方法名；不含掺杂元素、浓度、位点、文件名',
    queries: [],
    note: '',
  }
  if (!web || typeof web.search !== 'function') {
    evidence.note = '本机未挂载 web 能力（ctx.web 不可用），跳过联网核对；可由模型自行检索后通过 model_checks 传入。'
    return evidence
  }
  try {
    if (typeof web.searchReady === 'function') {
      const ready = await withTimeout(web.searchReady(), 5000, 'searchReady')
      if (ready === false) {
        evidence.note = '搜索提供方未就绪（多半未配置密钥），跳过联网核对。'
        return evidence
      }
    }
  } catch (err) {
    evidence.note = `searchReady 失败：${String(err?.message || err)}`
  }

  const formula = baseFormula(struct)
  const maxQueries = Math.max(1, Math.min(Number(opts.maxQueries) || 4, 5))
  const specs = [
    { kind: 'gap', query: `${formula} experimental band gap` },
    { kind: 'lattice', query: `${formula} experimental lattice constant` },
    { kind: 'u', query: `${formula} DFT+U Hubbard U value` },
    { kind: 'convergence', query: `${formula} CASTEP plane wave cutoff k-point convergence` },
  ].slice(0, maxQueries)

  evidence.enabled = true
  for (const spec of specs) {
    const entry = { kind: spec.kind, query: spec.query, status: 'pending', sources: [], summary: '' }
    try {
      const res = await withTimeout(web.search({ query: spec.query, maxResults: 5 }), QUERY_TIMEOUT_MS, 'web.search')
      const sources = (res?.sources || []).slice(0, 5).map((s) => ({
        url: s.url,
        title: s.title || '',
        snippet: String(s.snippet || s.summary || '').slice(0, 240),
        trusted: isLiteratureDomain(s.url),
      }))
      entry.sources = sources
      const trusted = sources.filter((s) => s.trusted)
      const text = String(res?.content || '').slice(0, 1200)
      const nums = extractNumbers(text, spec.kind)
      entry.numbers = nums.slice(0, 6)
      entry.summary = trusted.length
        ? `${trusted.length} 条白名单来源${nums.length ? `，摘录数值 ${nums.slice(0, 3).join(' / ')}` : ''}`
        : (sources.length ? `${sources.length} 条来源（均不在期刊/数据库白名单，仅作线索）` : '无结果')
      entry.status = sources.length ? 'ok' : 'no_result'
    } catch (err) {
      entry.status = 'error'
      entry.summary = String(err?.message || err)
    }
    evidence.queries.push(entry)
  }
  evidence.note = '联网结果只作核对线索，不改变本地方案参数；白名单外来源不作判据。'
  return evidence
}

function extractNumbers(text, kind) {
  const out = []
  const patterns = kind === 'gap'
    ? [/([0-9]+(?:\.[0-9]+)?)\s*(?:eV)/gi]
    : kind === 'lattice'
      ? [/([0-9]+(?:\.[0-9]+)?)\s*(?:Å|angstrom)/gi]
      : kind === 'u'
        ? [/(?:U|Ueff)\s*[=:≈]?\s*([0-9]+(?:\.[0-9]+)?)\s*(?:eV)/gi]
        : [/([0-9]+(?:\.[0-9]+)?)\s*(?:eV)/gi]
  for (const re of patterns) {
    for (const m of String(text).matchAll(re)) {
      const v = Number(m[1])
      if (Number.isFinite(v) && v > 0 && v < 2000) out.push(v)
    }
  }
  return out
}
