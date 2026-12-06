/**
 * 方案层：把"结构 + 用户意图"变成一份可核对的建模/计算方案。
 *
 * 设计原则（与用户约定一致）：
 *   1. 先列方案，不直接算：所有默认值都标注来源（user / default / derived），
 *      并把有争议的选择集中到"需要确认的问题"里；
 *   2. 方案可复现：同一输入 + 同一意图 -> 同一 plan_hash；用户确认的是这个 hash，
 *      脚本生成时校验 hash，防止"方案看的是 A、跑的是 B"；
 *   3. 结论可追溯：CASTEP 参数、位点、超胞、电荷处理都写清理由与风险；
 *   4. 不夸大：机时只是相对量级，收敛性/带隙/U 值都明确标注"需校准"。
 */

import crypto from 'node:crypto'
import {
  formalValence, describeStructure, siteClasses, selectSites, supercellOptions,
  distancePBC, cleanElement,
} from './structure.js'

export const PLAN_SCHEMA = 'mswb-plan/1'

// ---------------------------------------------------------------- 元素经验表

/**
 * 常见掺杂/磁性元素的起始参数。u 只是"文献常用起始值"，必须按体系校准；
 * valence 用于电价平衡估算；spin 是每个离子的形式自旋（未配对电子数）。
 */
export const DOPANT_DEFAULTS = {
  Eu: { valence: 2, orbital: 'f', u: 6.0, spin: 7, note: 'Eu2+ 4f7 与 Sr2+/Ba2+ 等价替代；若为 Eu3+ 需电荷补偿' },
  Ce: { valence: 3, orbital: 'f', u: 4.5, spin: 1, note: 'Ce3+ 4f1；Ce4+ 则自旋为 0、通常不加 U' },
  Pr: { valence: 3, orbital: 'f', u: 6.0, spin: 2, note: 'Pr3+ 4f2' },
  Nd: { valence: 3, orbital: 'f', u: 6.0, spin: 3, note: 'Nd3+ 4f3' },
  Sm: { valence: 3, orbital: 'f', u: 6.0, spin: 5, note: 'Sm3+ 4f5' },
  Gd: { valence: 3, orbital: 'f', u: 6.0, spin: 7, note: 'Gd3+ 4f7' },
  Tb: { valence: 3, orbital: 'f', u: 6.0, spin: 6, note: 'Tb3+ 4f8' },
  Dy: { valence: 3, orbital: 'f', u: 6.0, spin: 5, note: 'Dy3+ 4f9' },
  Er: { valence: 3, orbital: 'f', u: 6.0, spin: 3, note: 'Er3+ 4f11' },
  Yb: { valence: 3, orbital: 'f', u: 6.0, spin: 1, note: 'Yb3+ 4f13' },
  Mn: { valence: 2, orbital: 'd', u: 3.9, spin: 5, note: 'Mn2+ 高自旋 d5；Mn4+ 需改 valence/spin' },
  Fe: { valence: 3, orbital: 'd', u: 4.0, spin: 5, note: 'Fe3+ 高自旋 d5' },
  Co: { valence: 2, orbital: 'd', u: 3.4, spin: 3, note: 'Co2+ 高自旋 d7' },
  Ni: { valence: 2, orbital: 'd', u: 6.0, spin: 2, note: 'Ni2+ d8' },
  Cr: { valence: 3, orbital: 'd', u: 3.7, spin: 3, note: 'Cr3+ d3' },
  V: { valence: 5, orbital: 'd', u: 3.1, spin: 0, note: 'V5+ d0；若为 V4+ 则 spin=1' },
  Cu: { valence: 2, orbital: 'd', u: 7.0, spin: 1, note: 'Cu2+ d9' },
  Ti: { valence: 4, orbital: 'd', u: 0, spin: 0, note: 'Ti4+ d0，通常不加 U' },
}

/** 元素经验最小截断能（eV），与 science.js 的审计口径一致 */
function minCutoff(els) {
  let cut = 380
  for (const el of els) {
    if (['O', 'N', 'F'].includes(el)) cut = Math.max(cut, 500)
    else if (['Ce', 'Pr', 'Nd', 'Pm', 'Sm', 'Eu', 'Gd', 'Tb', 'Dy', 'Ho', 'Er', 'Tm', 'Yb',
      'U', 'Np', 'Pu', 'Ac', 'Th'].includes(el)) cut = Math.max(cut, 520)
    else if (['Sc', 'Ti', 'V', 'Cr', 'Mn', 'Fe', 'Co', 'Ni', 'Cu', 'Zn'].includes(el)) cut = Math.max(cut, 450)
    else if (['Na', 'K', 'Rb', 'Cs', 'Ba', 'Sr', 'Ca'].includes(el)) cut = Math.max(cut, 400)
  }
  return cut
}

export const QUALITY = {
  coarse: { cutoff_scale: 0.9, k_scale: 0.7, force: 0.05, energy: 2e-5, scf: 1e-5, stress: 0.1, label: 'Coarse（粗筛）' },
  medium: { cutoff_scale: 1.0, k_scale: 1.0, force: 0.03, energy: 1e-5, scf: 5e-6, stress: 0.05, label: 'Medium（常规）' },
  fine: { cutoff_scale: 1.15, k_scale: 1.25, force: 0.01, energy: 5e-6, scf: 5e-7, stress: 0.02, label: 'Fine（发表级起点）' },
  'ultra-fine': { cutoff_scale: 1.3, k_scale: 1.5, force: 0.005, energy: 2e-6, scf: 1e-7, stress: 0.01, label: 'Ultra-fine（很贵）' },
}

const TASK_LABEL = {
  geomopt: '几何优化（含晶胞）',
  energy: '单点能（SCF）',
  bands: '能带结构',
  dos: '态密度 DOS',
}

// ---------------------------------------------------------------- 小工具

export function nowCN() {
  return new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Shanghai' }).replace('T', ' ')
}

export function sha256(text) {
  return crypto.createHash('sha256').update(String(text), 'utf8').digest('hex')
}

function round(x, n = 4) {
  return x == null || !Number.isFinite(Number(x)) ? null : Number(Number(x).toFixed(n))
}

function clamp(x, lo, hi) {
  return Math.max(lo, Math.min(hi, x))
}

/** 接受 0.0625 / "6.25%" / "6.25"（>1 视为百分数） */
export function normalizeConcentration(v) {
  if (v == null || v === '') return null
  if (typeof v === 'number') return v > 1 ? v / 100 : v
  const s = String(v).trim()
  const m = /^([-+]?\d*\.?\d+)\s*(%|％|at\.?%|atomic\s*%?)?$/i.exec(s)
  if (!m) return null
  const n = Number(m[1])
  const pct = Boolean(m[2]) || n > 1
  return pct ? n / 100 : n
}

function pickMainCation(struct) {
  const anions = new Set(['O', 'N', 'F', 'Cl', 'Br', 'I', 'S', 'Se', 'Te'])
  const entries = Object.entries(struct.counts)
    .filter(([el]) => !anions.has(el))
    .sort((a, b) => b[1] - a[1])
  return entries.length ? entries[0][0] : null
}

function kGrid(struct, scale) {
  const p = struct.latticeParams
  const n = [p.a, p.b, p.c].map((L) => clamp(Math.ceil((30 * scale) / Math.max(L, 1)), 1, 12))
  return n
}

function existingDopant(struct, dopant) {
  return dopant ? (struct.counts[dopant] || 0) : 0
}

function magneticInventory(struct, extraDopant, extraCount = 0) {
  const inv = {}
  for (const [el, n] of Object.entries(struct.counts)) {
    const d = DOPANT_DEFAULTS[el]
    if (d && d.spin > 0 && d.u > 0) inv[el] = { count: n, spin: d.spin, orbital: d.orbital, u: d.u }
  }
  if (extraDopant && extraCount > 0) {
    const d = DOPANT_DEFAULTS[extraDopant]
    if (d && d.spin > 0) {
      inv[extraDopant] = {
        count: (inv[extraDopant]?.count || 0) + extraCount,
        spin: d.spin,
        orbital: d.orbital,
        u: d.u,
      }
    }
  }
  return inv
}

// ---------------------------------------------------------------- 意图解析

/**
 * 解析意图 + 填默认值。返回 { intent, assumptions, questions }。
 * 不抛错（除结构性错误），把不确定性变成问题清单。
 */
export function resolveIntent(struct, args = {}) {
  const questions = []
  const assumptions = []

  let operation = args.operation || null
  const dopant = args.dopant ? cleanElement(args.dopant) : null
  if (!operation) {
    if (dopant) operation = 'substitution'
    else if (args.host_element) operation = 'vacancy'
    else operation = 'pristine'
    assumptions.push(`未显式给 operation，按输入推断为 ${operation}${dopant ? '（默认替位；若是间隙请明确 operation=interstitial）' : ''}`)
  }
  if (!['substitution', 'vacancy', 'interstitial', 'pristine'].includes(operation)) {
    throw new Error(`不支持的 operation: ${operation}（只能是 substitution / vacancy / interstitial / pristine）`)
  }

  let host = args.host_element ? cleanElement(args.host_element) : null
  if (!host && (operation === 'substitution' || operation === 'vacancy')) {
    host = pickMainCation(struct)
    if (host) assumptions.push(`未指定被替代元素，按"原子数最多的非阴离子"推断为 ${host}`)
  }
  if ((operation === 'substitution' || operation === 'vacancy') && !host) {
    throw new Error('缺少 host_element：请告诉插件替代哪个元素（例如 Sr）')
  }
  if (host && !struct.counts[host]) throw new Error(`结构里没有元素 ${host}，可选：${Object.keys(struct.counts).join(', ')}`)
  if (operation === 'substitution' && !dopant) throw new Error('substitution 需要 dopant（要掺入的元素）')
  if (operation === 'vacancy' && dopant) throw new Error('vacancy 不需要 dopant；如果要"先空位再填充"请分两步做')
  if (operation === 'interstitial' && (!Array.isArray(args.site_frac) || args.site_frac.length !== 3)) {
    throw new Error('interstitial 需要 site_frac=[x,y,z]（分数坐标）。插件不自动猜间隙位，避免把原子放进过近的位置；可先用 ms_structure 看结构，再指定一个候选间隙坐标。')
  }

  const conc = normalizeConcentration(args.concentration)
  let count = args.count != null ? Math.max(0, Math.round(Number(args.count))) : null
  if (operation === 'pristine') count = 0
  if (operation === 'substitution' || operation === 'vacancy') {
    if (count == null && conc == null) {
      count = 1
      assumptions.push('未给浓度/个数，按"每个超胞 1 个"起步')
    }
    if (count == null && conc != null && conc <= 0) throw new Error('concentration 必须 > 0')
  }

  const tasks = Array.isArray(args.tasks) && args.tasks.length
    ? args.tasks.filter((t) => TASK_LABEL[t])
    : (operation === 'pristine' ? ['energy', 'bands', 'dos'] : ['geomopt', 'energy'])
  if (args.tasks && tasks.length !== args.tasks.length) {
    assumptions.push(`忽略了未知任务：${args.tasks.filter((t) => !TASK_LABEL[t]).join(', ')}`)
  }

  const quality = QUALITY[args.quality] ? args.quality : 'fine'
  if (!QUALITY[args.quality]) assumptions.push(`未指定或未知 quality，按 ${quality} 起步（可改 coarse/medium/fine/ultra-fine）`)

  const spin = args.spin == null ? null : Boolean(args.spin)
  const relaxCell = args.relax_cell == null ? true : Boolean(args.relax_cell)

  const existing = existingDopant(struct, dopant)
  if (existing && operation === 'substitution') {
    questions.push({
      id: 'Q_CONC_SCOPE',
      question: `输入结构里已经有 ${existing} 个 ${dopant}。方案的 ${conc != null ? `${round(conc * 100, 3)}%` : `${count} 个`} 是"新增替代位点数"，要把已有的算进去吗？`,
      why: '两种口径会得到不同的超胞和最终浓度；浓度分母取该元素在超胞中的总位点数。',
      options: ['只算新增（默认）', '按总掺杂量（含已有的）重算'],
    })
  }

  return {
    operation,
    host_element: host,
    dopant,
    concentration: conc,
    count,
    tasks,
    quality,
    functional: args.functional || 'PBE',
    spin,
    relax_cell: relaxCell,
    site_class: args.site_class == null ? null : Number(args.site_class),
    supercell: Array.isArray(args.supercell) && args.supercell.length === 3
      ? args.supercell.map((x) => clamp(Math.round(Number(x)), 1, 6))
      : null,
    charge_compensation: args.charge_compensation || 'none',
    dispersion: args.dispersion == null ? false : Boolean(args.dispersion),
    soc: args.soc == null ? false : Boolean(args.soc),
    u: args.u == null ? null : args.u,
    site_frac: Array.isArray(args.site_frac) && args.site_frac.length === 3
      ? args.site_frac.map(Number) : null,
    assumptions,
    questions,
  }
}

// ---------------------------------------------------------------- 方案主体

export function buildPlan(struct, input, args = {}, opts = {}) {
  const intent = resolveIntent(struct, args)
  const questions = [...intent.questions]
  const risks = []
  const q = QUALITY[intent.quality]
  const elements = Object.keys(struct.counts)

  // ---------- 超胞与掺杂数 ----------
  let construction
  const target = intent.concentration
  if (intent.operation === 'pristine') {
    construction = {
      shape: intent.supercell || [1, 1, 1], multiplier: 1,
      n_atoms: struct.atoms.length, n_host_sites: 0, n_dopants: 0,
      achieved_percent: 0, rel_error: 0, sites: [], options: [],
    }
  } else if (intent.operation === 'interstitial') {
    const shape = intent.supercell || [1, 1, 1]
    construction = {
      shape,
      multiplier: shape.reduce((a, b) => a * b, 1),
      n_atoms: struct.atoms.length * shape.reduce((a, b) => a * b, 1),
      n_host_sites: 0,
      n_dopants: 1,
      achieved_percent: null,
      rel_error: 0,
      sites: [{ label: '间隙位', frac: intent.site_frac.map((v) => round(v, 6)), class_id: null }],
      options: [],
    }
    const dmin = Math.min(...struct.atoms.map((a) => distancePBC(struct.lattice, a.frac, intent.site_frac)))
    construction.site_min_distance_A = round(dmin, 3)
    if (dmin < 1.2) {
      risks.push({ level: 'WARN', text: `间隙位与最近原子只有 ${round(dmin, 2)} Å，明显过近；先做预弛豫或换位置，否则 SCF 很难收敛。` })
    }
  } else {
    const opt = supercellOptions(struct, target || 0, {
      hostElement: intent.host_element,
      maxAtoms: opts.maxAtoms ?? 400,
      maxMultiplier: 4,
    })
    let chosen = null
    if (intent.supercell) {
      chosen = opt.options.find((o) => o.shape.join() === intent.supercell.join()) || null
      if (!chosen) {
        const mult = intent.supercell.reduce((a, b) => a * b, 1)
        const nHost = (struct.counts[intent.host_element] || 0) * mult
        const nDop = intent.count != null ? intent.count : Math.max(1, Math.round((target || 0) * nHost))
        chosen = {
          shape: intent.supercell, multiplier: mult,
          n_atoms: struct.atoms.length * mult, n_host_sites: nHost, n_dopants: nDop,
          achieved_fraction: nHost ? nDop / nHost : 0,
          achieved_percent: nHost ? round((nDop / nHost) * 100, 4) : 0,
          rel_error: target ? round(Math.abs(nDop / nHost - target) / target, 4) : 0,
          source: 'user',
        }
      }
    } else {
      chosen = opt.options[0]
    }
    if (!chosen) throw new Error('没有可用的超胞（原子数上限 400）；请手动给 supercell 或减少原子数')

    if (intent.count != null) {
      chosen = {
        ...chosen,
        n_dopants: Math.min(intent.count, chosen.n_host_sites),
        achieved_fraction: Math.min(intent.count, chosen.n_host_sites) / chosen.n_host_sites,
        achieved_percent: round((Math.min(intent.count, chosen.n_host_sites) / chosen.n_host_sites) * 100, 4),
      }
    }
    if (chosen.rel_error > 0.05 && target) {
      risks.push({
        level: 'WARN',
        text: `目标浓度 ${round(target * 100, 3)}% 在该超胞里只能做到 ${chosen.achieved_percent}%（相对误差 ${round(chosen.rel_error * 100, 2)}%）；要么接受近似，要么换超胞。`,
      })
    }

    const siteInfo = selectSites(struct, intent.host_element, chosen.n_dopants, {
      classId: intent.site_class,
    })
    construction = {
      ...chosen,
      sites: siteInfo.selected,
      classes: siteInfo.classes,
      options: opt.options.slice(0, 8),
      host_total_sites_in_cell: siteInfo.total_sites,
    }

    // 掺杂原子之间的最小距离（含输入里已有的同种原子）
    const siteFracs = construction.sites.map((s) => s.frac)
    const existingFracs = struct.atoms
      .filter((a) => intent.dopant && a.element === intent.dopant)
      .map((a) => a.frac)
    let dmin = null
    for (let i = 0; i < siteFracs.length; i += 1) {
      for (let j = i + 1; j < siteFracs.length; j += 1) {
        const d = distancePBC(struct.lattice, siteFracs[i], siteFracs[j])
        if (dmin == null || d < dmin) dmin = d
      }
      for (const f of existingFracs) {
        const d = distancePBC(struct.lattice, siteFracs[i], f)
        if (dmin == null || d < dmin) dmin = d
      }
    }
    construction.dopant_dopant_min_A = round(dmin, 3)
    if (dmin != null && dmin < 5) {
      risks.push({
        level: 'WARN',
        text: `两个掺杂位点最近只有 ${round(dmin, 2)} Å，可能形成缺陷对/团簇，稀释极限近似不成立；建议加大超胞或换位点。`,
      })
    }
    if (construction.n_atoms > 200) {
      risks.push({ level: 'INFO', text: `超胞 ${construction.n_atoms} 原子，CASTEP 内存/机时会明显上升；先粗档跑通再升档更稳。` })
    }
  }

  // ---------- 电荷 ----------
  const netCharge = estimateNetCharge(struct, intent, construction)
  if (netCharge && Math.abs(netCharge.net) > 0.01) {
    risks.push({
      level: 'WARN',
      text: `电价估算：${netCharge.text}，净电荷 ${netCharge.net > 0 ? '+' : ''}${netCharge.net}。CASTEP 默认中性胞；带净电荷的胞需要背景电荷或共掺补偿，结果解释要谨慎。`,
    })
    questions.push({
      id: 'Q_CHARGE',
      question: `替代后净电荷约 ${netCharge.net > 0 ? '+' : ''}${netCharge.net}，怎么处理？`,
      why: '带电缺陷的周期性计算需要背景电荷/有限尺寸修正；直接算中性胞在物理上不等于"掺入该价态离子"。',
      options: ['先按背景电荷跑（CASTEP Charge = 补偿值）', '先按中性跑，结果只作趋势', '共掺/空位补偿（需再给一个操作）'],
    })
  }

  // ---------- CASTEP 参数 ----------
  const castep = buildCastepParams(struct, intent, construction, elements, q)

  // ---------- 步骤 ----------
  const steps = buildSteps(struct, intent, construction, castep, netCharge)
  steps.forEach((st, i) => { st.id = `S${i + 1}` })

  // ---------- 证据 ----------
  const evidence = opts.evidence || null

  // ---------- 风险补充 ----------
  if (castep.spin) {
    risks.push({ level: 'INFO', text: '已开自旋极化：只给了初始自旋，未指定铁磁/反铁磁排序；多磁中心体系需要分别试 FM/AFM。' })
  }
  if (castep.u.enabled) {
    risks.push({ level: 'WARN', text: `DFT+U 的 U 值是"起始值"（${Object.entries(castep.u.values).map(([e, v]) => `${e}=${v}`).join(', ')} eV），不是校准值；发表前需做线性响应或引用同体系文献。` })
  }
  if (castep.functional === 'PBE') {
    risks.push({ level: 'INFO', text: 'PBE 带隙通常低估 30–50%；能带/DOS 的绝对值不要直接当实验带隙，趋势和轨道归属更可靠。' })
  }
  if (struct.format === 'cif' && struct.symmetry.nOps <= 1 && !/p\s*1/i.test(struct.symmetry.name)) {
    risks.push({ level: 'WARN', text: 'CIF 只有 P1 操作、但空间群名不是 P1：若原文件是不对称单元，当前原子数可能偏少，请核对。' })
  }

  const plan = {
    schema: PLAN_SCHEMA,
    plan_id: args.plan_id || newPlanId(input, struct, intent, args.goal),
    created_at: opts.created_at || nowCN(),
    updated_at: nowCN(),
    status: 'draft',
    goal: args.goal || '',
    input,
    structure: {
      ...describeStructure(struct),
      site_classes: (['pristine', 'interstitial'].includes(intent.operation)
        ? []
        : siteClasses(struct, intent.host_element).classes.map((c) => ({
          class_id: c.class_id, multiplicity: c.multiplicity, coordination: c.coordination,
          neighbor_elements: c.neighbor_elements, mean_neighbor_distance: c.mean_neighbor_distance,
          example_label: c.example_label, example_frac: c.example_frac,
        }))),
    },
    intent,
    construction,
    charge: netCharge,
    castep,
    steps,
    questions,
    risks,
    evidence,
    notes: args.notes || '',
  }
  plan.hash = planHash(plan)
  return plan
}

function newPlanId(input, struct, intent, goal) {
  const stamp = new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Shanghai' })
    .replace(/[-: ]/g, '').slice(0, 14)
  const seed = sha256(`${input?.sha256 || ''}|${struct.formula.text}|${intent.operation}|${intent.dopant || ''}|${goal || ''}`).slice(0, 4)
  return `p${stamp}-${seed}`
}

function estimateNetCharge(struct, intent, construction) {
  const hostVal = formalValence(intent.host_element)
  const dopVal = intent.dopant
    ? (DOPANT_DEFAULTS[intent.dopant]?.valence ?? formalValence(intent.dopant))
    : null
  const n = construction.n_dopants || 0
  const parts = []
  let net = 0
  if (intent.operation === 'substitution') {
    if (hostVal == null || dopVal == null) return { net: 0, text: '价态未知，未做电荷估算', unknown: true }
    net = (dopVal - hostVal) * n
    parts.push(`${n}×(${intent.dopant}${dopVal >= 0 ? '+' : ''}${dopVal} 替 ${intent.host_element}${hostVal >= 0 ? '+' : ''}${hostVal})`)
  } else if (intent.operation === 'vacancy') {
    if (hostVal == null) return { net: 0, text: '价态未知，未做电荷估算', unknown: true }
    net = -hostVal * n
    parts.push(`${n}×空位(${intent.host_element}${hostVal >= 0 ? '+' : ''}${hostVal})`)
  } else if (intent.operation === 'interstitial') {
    if (dopVal == null) return { net: 0, text: '价态未知，未做电荷估算', unknown: true }
    net = dopVal * n
    parts.push(`${n}×间隙(${intent.dopant}${dopVal >= 0 ? '+' : ''}${dopVal})`)
  }
  return { net: round(net, 3), text: parts.join('；') || '无取代/空位', unknown: false }
}

function buildCastepParams(struct, intent, construction, elements, q) {
  const allEls = new Set([...elements, intent.dopant].filter(Boolean))
  const cutoff = Math.min(1000, Math.max(400, Math.ceil((minCutoff(allEls) * q.cutoff_scale) / 10) * 10))
  const shape = construction.shape || [1, 1, 1]
  const base = kGrid(struct, q.k_scale)
  const kg = base.map((n, i) => clamp(Math.ceil(n / shape[i]), 1, 12))

  const extra = intent.operation === 'substitution' ? (construction.n_dopants || 0)
    : intent.operation === 'interstitial' ? 1 : 0
  const inv = magneticInventory(struct, intent.dopant, extra)
  const wantSpin = intent.spin == null ? Object.keys(inv).length > 0 : intent.spin
  const uValues = {}
  const uEnabled = intent.u != null ? true : wantSpin && Object.keys(inv).length > 0
  if (uEnabled) {
    if (intent.u != null && typeof intent.u === 'object') {
      for (const [el, v] of Object.entries(intent.u)) if (Number(v) > 0) uValues[cleanElement(el) || el] = Number(v)
    } else if (typeof intent.u === 'number' && intent.u > 0 && intent.dopant) {
      uValues[intent.dopant] = intent.u
    } else {
      for (const [el, d] of Object.entries(inv)) if (d.u > 0) uValues[el] = d.u
    }
  }
  const spinTotal = wantSpin
    ? Object.values(inv).reduce((a, d) => a + d.count * d.spin, 0)
    : 0

  const cellOpt = intent.relax_cell ? 'Full' : 'None'
  return {
    functional: intent.functional,
    cutoff_ev: cutoff,
    cutoff_reason: `元素经验下限 ${minCutoff(allEls)} eV × 档位系数 ${q.cutoff_scale}，向上取整到 10 eV`,
    kpoints: kg,
    kpoints_reason: `按超胞形状 ${shape.join('×')}（${struct.latticeParams.a}×${struct.latticeParams.b}×${struct.latticeParams.c} Å）除 ${shape.join('/')}，目标 ~30 Å 密度取整；必须做 k 点收敛测试`,
    quality: intent.quality,
    quality_label: q.label,
    spin: wantSpin,
    spin_treatment: wantSpin ? 'Collinear' : 'None',
    initial_spin: wantSpin ? spinTotal : 0,
    use_formal_spin: wantSpin,
    u: { enabled: uEnabled && Object.keys(uValues).length > 0, values: uValues },
    dispersion: intent.dispersion,
    dispersion_method: 'TS',
    soc: intent.soc,
    cell_optimization: cellOpt,
    calculate_stress: intent.relax_cell,
    scf_tolerance: q.scf,
    scf_scope: 'Atom',
    max_scf_cycles: 100,
    energy_tolerance: q.energy,
    force_tolerance: q.force,
    stress_tolerance: q.stress,
    displacement_tolerance: 5e-4,
    max_geom_iterations: 200,
    empty_bands: intent.tasks.includes('bands') || intent.tasks.includes('dos') ? 30 : 0,
    charge: intent.charge_compensation === 'background' ? -round(estimateNetCharge(struct, intent, construction).net || 0, 6) : 0,
    charge_note: intent.charge_compensation === 'background'
      ? '按背景电荷补偿（CASTEP Charge = -净电荷）；这是权宜处理，严格做法是共掺/空位补偿 + 有限尺寸修正。'
      : '按中性胞计算；若净电荷不为 0，结果解释需谨慎。',
  }
}

function buildSteps(struct, intent, construction, castep, netCharge) {
  const steps = []
  const shape = construction.shape
  const opLabel = intent.operation === 'substitution' ? '替位掺杂'
    : intent.operation === 'vacancy' ? '空位' : intent.operation === 'interstitial' ? '间隙' : '原胞'

  steps.push({
    id: 'S1',
    title: '导入结构并核对晶胞/原子数',
    gui: [
      struct.format === 'cif'
        ? 'File > Import… 选 CIF；导入对话框里核对空间群、晶胞参数与原子数，确认后保存为 .xsd'
        : 'File > Open… 打开 XSD；确认是 3D 周期结构（不是分子/表面）',
      `核对：化学式 ${struct.formula.display}，晶胞内 ${struct.atoms.length} 原子，晶胞 ${struct.latticeParams.a}×${struct.latticeParams.b}×${struct.latticeParams.c} Å，空间群 ${struct.symmetry.name}`,
    ],
    script: 'Documents->Import(绝对路径) 或 $Documents{名称}；读回晶胞与原子数并打印',
    check: '晶胞体积/密度与文献或原始 CIF 一致；原子数 = 输入不对称单元 × 对称操作数',
  })

  if (shape.some((x) => x > 1)) {
    steps.push({
      id: 'S2',
      title: `建超胞 ${shape.join(' × ')}`,
      gui: ['Build > Symmetry > Supercell…，a/b/c 分别填 ' + shape.join(' / '), '建完后确认晶胞体积放大 ' + shape.reduce((a, b) => a * b, 1) + ' 倍、原子数变为 ' + construction.n_atoms],
      script: `$doc->BuildSuperCell(${shape.join(', ')})（自动转 P1）`,
      check: `原子数 = ${construction.n_atoms}；超胞后 3 个方向长度都 ≥ 10 Å 更稳妥`,
    })
  }

  if (intent.operation === 'substitution') {
    steps.push({
      id: 'S3',
      title: `把 ${construction.n_dopants} 个 ${intent.host_element} 替换为 ${intent.dopant}`,
      gui: [
        `在 3D 窗口选中 ${construction.sites.map((s) => s.label).join('、')}（脚本按分数坐标定位，不依赖手选）`,
        `右键 > Modify > Element…（或 Properties 面板）把元素改成 ${intent.dopant}`,
        '若是变价替代，同时在 Properties 里核对 Formal charge / Formal spin',
      ],
      script: `按目标分数坐标匹配最近邻 ${intent.host_element} 原子，逐个 $atom->ElementSymbol = "${intent.dopant}"，距离 > 0.5 Å 即报错停止`,
      check: `替换后 ${intent.dopant} 数 = ${construction.n_dopants}（若输入已含则加上已有数）；没有误改其它元素`,
    })
  } else if (intent.operation === 'vacancy') {
    steps.push({
      id: 'S3',
      title: `删除 ${construction.n_dopants} 个 ${intent.host_element}（空位）`,
      gui: [`选中 ${construction.sites.map((s) => s.label).join('、')}`, '右键 > Delete（或 Edit > Delete）'],
      script: '按分数坐标定位后 $atom->Delete',
      check: '剩余原子数 = 超胞原子数 − 空位数；没有删错元素',
    })
  } else if (intent.operation === 'interstitial') {
    steps.push({
      id: 'S3',
      title: `插入 ${intent.dopant} 间隙原子`,
      gui: ['Build > Add Atoms…，在目标分数坐标处放 1 个 ' + intent.dopant, '必要时先做一次短程几何预弛豫，避免原子重叠'],
      script: '$doc->CreateAtom("' + intent.dopant + '", Point(...))',
      check: '新原子与最近原子的距离 > 1.2 Å；没有落在对称等价位置上重复',
    })
  }

  if (castep.u.enabled || castep.spin) {
    steps.push({
      id: 'S4',
      title: '设置自旋与 DFT+U',
      gui: [
        castep.spin ? `CASTEP Calculation > Setup：Spin polarized = ${castep.spin_treatment}，Initial spin = ${castep.initial_spin}` : 'Spin polarized = None',
        castep.u.enabled ? `DFT+U = On；U 值：${Object.entries(castep.u.values).map(([e, v]) => `${e} ${v} eV`).join('，')}` : 'DFT+U = Off',
      ],
      script: '逐个原子写 HubbardUf/Ud/Up 与 FormalSpin，再 ChangeSettings(UseFormalSpin/InitialSpin)',
      check: 'U 值只落在目标元素上；总初始自旋与离子数×形式自旋一致',
    })
  }

  steps.push({
    id: 'S5',
    title: 'CASTEP 参数',
    gui: [
      `Task = ${intent.tasks.includes('geomopt') ? 'Geometry Optimization' : 'Energy'}`,
      `Functional = ${castep.functional}；Energy cutoff = ${castep.cutoff_ev} eV（勾 Use custom）`,
      `k-points = Custom grid ${castep.kpoints.join(' × ')}`,
      `SCF tolerance = ${castep.scf_tolerance} eV/atom；Max SCF = ${castep.max_scf_cycles}`,
      intent.tasks.includes('geomopt')
        ? `几何优化：Cell optimization = ${castep.cell_optimization}，Force = ${castep.force_tolerance} eV/Å，Energy = ${castep.energy_tolerance} eV/atom，Stress = ${castep.stress_tolerance} GPa，Max iterations = ${castep.max_geom_iterations}`
        : '不做几何优化（单点）',
      castep.dispersion ? 'DFT-D = TS' : 'DFT-D = Off',
      castep.charge !== 0 ? `Charge = ${castep.charge}（背景电荷补偿）` : 'Charge = 0（中性胞）',
    ],
    script: '逐项 Modules->CASTEP->ChangeSettings(...)，每项回显 OK/FAILED，失败项列出来让你在界面补',
    check: 'All settings 与方案表逐项一致；Quality 显示 Customized',
  })

  steps.push({
    id: 'S6',
    title: intent.tasks.includes('geomopt') ? '提交几何优化' : '提交单点能',
    gui: ['Job Control：Run in parallel on 选核数（建议先 8 核），勾 Run in background', 'Run 后看 Job 状态与 .castep 的 SCF/离子步收敛'],
    script: 'RUN_NOW=1 时直接 ->Run($doc)；默认只建好参数不提交，留给你在界面按 Run',
    check: 'SCF 每步能量下降、几何步残力下降；没有 out of memory / 不收敛',
  })

  if (intent.tasks.includes('bands') || intent.tasks.includes('dos')) {
    steps.push({
      id: 'S7',
      title: '能带/DOS 性质计算',
      gui: [
        'CASTEP Calculation > Properties：勾 Band structure' + (intent.tasks.includes('dos') ? ' 和 Density of states' : ''),
        'k 点路径用默认高对称路径即可（如需指定路径，在 Band structure 页编辑）',
        '基于上一步优化后的结构做 Energy 单点，不要再优化晶胞',
      ],
      script: 'Energy->Run 时带 CalculateBandStructure/CalculateDOS；空带数按 30% 设置',
      check: '带隙为正且量级合理；DOS 积分 ≈ 价电子数；Fermi 能级位置合理',
    })
  }

  steps.push({
    id: 'S8',
    title: '结果核对（先看这 5 个数）',
    gui: [
      'SCF 收敛轮数与最终能量变化；几何是否 Converged、最大残余力/应力',
      '带隙（若有）与文献/实验对照，注明泛函',
      '晶胞体积变化 < 2–3%（若优化晶胞）',
      'Mulliken 电荷/磁矩是否与预期价态、自旋一致',
      '总能量只能同参数档内比较，不能跨档比较',
    ],
    script: '脚本打印 TotalEnergy / Converged / BandGap / 最大力，并提示去哪看 .castep',
    check: '五项都过再谈结论；不过就回到参数或模型，不要直接改结论',
  })

  return steps
}

// ---------------------------------------------------------------- hash 与渲染

/** 只把"会影响计算结果"的字段纳入 hash，时间戳/证据/备注不算 */
export function planHash(plan) {
  const core = {
    schema: plan.schema,
    input_sha256: plan.input?.sha256 || null,
    structure_formula: plan.structure?.formula || null,
    intent: plan.intent,
    construction: {
      shape: plan.construction?.shape,
      n_atoms: plan.construction?.n_atoms,
      n_dopants: plan.construction?.n_dopants,
      sites: (plan.construction?.sites || []).map((s) => ({ label: s.label, frac: s.frac, class_id: s.class_id })),
    },
    castep: plan.castep,
    steps: (plan.steps || []).map((s) => ({ id: s.id, title: s.title })),
  }
  return sha256(JSON.stringify(core))
}

function fmtPct(x) {
  return x == null ? '—' : `${Number(x).toFixed(3)}%`
}

function fmtNum(x, n = 4) {
  return x == null ? '—' : Number(x).toFixed(n)
}

export function renderPlan(plan) {
  const s = plan.structure
  const c = plan.construction
  const p = plan.castep
  const L = []
  L.push(`# 计算方案 ${plan.plan_id}`)
  L.push('')
  L.push(`- 状态：**${plan.status === 'approved' ? '已确认' : '待你确认（草稿）'}**`)
  L.push(`- plan_hash：\`${plan.hash}\``)
  L.push(`- 输入：\`${plan.input.name}\`（${s.format.toUpperCase()}，${plan.input.bytes} B，sha256 ${String(plan.input.sha256).slice(0, 12)}…）`)
  if (plan.goal) L.push(`- 你的要求：${plan.goal}`)
  L.push('')
  L.push('## 1. 结构核对')
  L.push('')
  L.push('| 项 | 值 |')
  L.push('| --- | --- |')
  L.push(`| 化学式（晶胞内） | ${s.formula} |`)
  L.push(`| 晶胞内原子数 | ${s.atoms_in_cell}（输入不对称单元 ${s.atoms_in_input}） |`)
  L.push(`| 晶胞 a / b / c | ${s.cell.a} / ${s.cell.b} / ${s.cell.c} Å |`)
  L.push(`| 角度 α / β / γ | ${s.cell.alpha} / ${s.cell.beta} / ${s.cell.gamma} ° |`)
  L.push(`| 体积 / 密度 | ${fmtNum(s.volume_A3, 3)} Å³ / ${fmtNum(s.density_g_cm3, 3)} g·cm⁻³ |`)
  L.push(`| 空间群 | ${s.symmetry.name}${s.symmetry.itNumber ? ` (No. ${s.symmetry.itNumber})` : ''}，展开操作 ${s.symmetry.nOps} |`)
  L.push(`| 最短原子间距 | ${s.min_distance_A?.value ?? '—'} Å（${s.min_distance_A?.pair?.join(' – ') || '—'}） |`)
  L.push('')
  if (s.warnings?.length) {
    L.push('> 读取告警：')
    for (const w of s.warnings) L.push(`> - ${w}`)
    L.push('')
  }

  L.push('## 2. 方案摘要')
  L.push('')
  const opText = plan.intent.operation === 'substitution'
    ? `${c.n_dopants} 个 ${plan.intent.host_element} → ${plan.intent.dopant}（${plan.intent.concentration == null ? '按个数' : `名义 ${fmtPct(plan.intent.concentration * 100)}`}，实际 ${fmtPct(c.achieved_percent)}）`
    : plan.intent.operation === 'vacancy'
      ? `${c.n_dopants} 个 ${plan.intent.host_element} 空位`
      : plan.intent.operation === 'interstitial'
        ? `${c.n_dopants} 个 ${plan.intent.dopant} 间隙`
        : '原胞，不做取代'
  L.push(`- 操作：${opText}`)
  L.push(`- 超胞：${c.shape.join(' × ')}，${c.n_atoms} 原子${c.n_host_sites ? `，${plan.intent.host_element} 位点 ${c.n_host_sites}` : ''}`)
  L.push(`- 任务链：${plan.intent.tasks.map((t) => TASK_LABEL[t]).join(' → ')}`)
  if (c.dopant_dopant_min_A != null) L.push(`- 掺杂位点最近距离：${c.dopant_dopant_min_A} Å`)
  L.push('')
  if (c.sites?.length) {
    L.push('| 选中位点 | 元素 | 分数坐标 | 对称类 |')
    L.push('| --- | --- | --- | --- |')
    for (const site of c.sites) {
      L.push(`| ${site.label} | ${plan.intent.host_element} | (${site.frac.map((x) => fmtNum(x, 4)).join(', ')}) | ${site.class_id ?? '—'} |`)
    }
    L.push('')
  }

  if (c.options?.length > 1 && plan.intent.operation !== 'pristine') {
    L.push('### 其他超胞/浓度选项')
    L.push('')
    L.push('| 超胞 | 原子数 | 位点数 | 掺杂数 | 实际浓度 | 相对误差 |')
    L.push('| --- | --- | --- | --- | --- | --- |')
    for (const o of c.options) {
      L.push(`| ${o.shape.join('×')} | ${o.n_atoms} | ${o.n_host_sites} | ${o.n_dopants} | ${fmtPct(o.achieved_percent)} | ${(o.rel_error * 100).toFixed(2)}% |`)
    }
    L.push('')
    L.push('> 默认取相对误差最小、原子数最少的那个；要换就明确说超胞形状。')
    L.push('')
  }

  if (s.site_classes?.length) {
    L.push('### 可替位点分类（几何近邻指纹）')
    L.push('')
    L.push('| 类 | 位点数 | 异号近邻数 | 近邻组成 | 平均近邻距离 (Å) | 示例 |')
    L.push('| --- | --- | --- | --- | --- | --- |')
    for (const cls of s.site_classes) {
      L.push(`| ${cls.class_id} | ${cls.multiplicity} | ${cls.coordination} | ${cls.neighbor_elements || '—'} | ${cls.mean_neighbor_distance} | ${cls.example_label} |`)
    }
    L.push('')
    L.push('> 几何聚类（近邻距离谱），不是空间群 Wyckoff 指认；"异号近邻数"按共价半径 ×1.2 截断，只作参考。')
    L.push('')
  }

  L.push('## 3. 操作步骤')
  L.push('')
  for (const st of plan.steps) {
    L.push(`### ${st.id} · ${st.title}`)
    for (const g of st.gui) L.push(`- ${g}`)
    if (st.script) L.push(`- 脚本对应：${st.script}`)
    if (st.check) L.push(`- 检查点：${st.check}`)
    L.push('')
  }

  L.push('## 4. CASTEP 参数')
  L.push('')
  L.push('| 参数 | 值 | 依据 |')
  L.push('| --- | --- | --- |')
  L.push(`| 泛函 | ${p.functional} | 用户/默认 |`)
  L.push(`| 截断能 | ${p.cutoff_ev} eV | ${p.cutoff_reason} |`)
  L.push(`| k 点 | ${p.kpoints.join(' × ')} | ${p.kpoints_reason} |`)
  L.push(`| 档位 | ${p.quality_label} | 用户选择 |`)
  L.push(`| 自旋 | ${p.spin ? `开（${p.spin_treatment}，初始总自旋 ${p.initial_spin}）` : '关'} | ${p.spin ? '含磁性/开放壳层元素' : '无磁性元素'} |`)
  L.push(`| DFT+U | ${p.u.enabled ? Object.entries(p.u.values).map(([e, v]) => `${e} ${v} eV`).join('，') : '关'} | 起始值，需校准 |`)
  L.push(`| 色散修正 | ${p.dispersion ? `开（${p.dispersion_method}）` : '关'} | 用户选择 |`)
  L.push(`| 晶胞优化 | ${p.cell_optimization} | ${p.cell_optimization === 'Full' ? '体相默认放开' : '固定晶胞'} |`)
  L.push(`| SCF 收敛 | ${p.scf_tolerance} eV/atom，最多 ${p.max_scf_cycles} 步 | 档位 |`)
  L.push(`| 几何收敛 | 力 ${p.force_tolerance} eV/Å，能量 ${p.energy_tolerance} eV/atom，应力 ${p.stress_tolerance} GPa | 档位 |`)
  L.push(`| 空带 | ${p.empty_bands}% | ${p.empty_bands ? '能带/DOS 需要' : '单点不需要'} |`)
  L.push(`| 电荷 | ${p.charge} | ${p.charge_note} |`)
  L.push('')
  if (p.soc) L.push('> SOC 已打开：相对论处理会显著增加成本，且需要一致的自旋轨道设置。')
  L.push('')

  L.push('## 5. 风险与需要你确认的问题')
  L.push('')
  if (plan.risks.length) {
    L.push('**风险**')
    for (const r of plan.risks) L.push(`- [${r.level}] ${r.text}`)
    L.push('')
  }
  if (plan.questions.length) {
    L.push('**需要你回答（回答后我改方案，不会直接开算）**')
    for (const qq of plan.questions) {
      L.push(`- **${qq.id}**：${qq.question}`)
      L.push(`  - 为什么重要：${qq.why}`)
      L.push(`  - 可选：${qq.options.join(' / ')}`)
    }
    L.push('')
  } else {
    L.push('- 没有阻塞性问题；你可以直接确认，或改任何参数。')
    L.push('')
  }

  if (plan.evidence) {
    L.push('## 6. 联网/文献核对')
    L.push('')
    L.push(renderEvidence(plan.evidence))
    L.push('')
  } else {
    L.push('## 6. 联网/文献核对')
    L.push('')
    L.push('本次未启用联网核对。可以让模型先用 web_search 查"该体系的带隙/晶格/U 值/收敛测试"，')
    L.push('再把结论通过 `ms_plan` 的 `model_checks` 传入，或直接 `online: true` 让插件查基体文献。')
    L.push('')
  }

  L.push('## 7. 下一步')
  L.push('')
  L.push('你核对后回复"确认"（或指出要改的项）。我再用 `ms_script` + 上面的 plan_hash 生成 Perl：')
  L.push('')
  L.push('- 脚本会导入/打开结构、建超胞、做替位/空位、写 U/自旋、逐项设置 CASTEP，并在 RUN_NOW=1 时提交；')
  L.push('- 默认 **不自动提交**，留给你在 Materials Studio 里按 Run；')
  L.push('- 方案或 hash 变了会拒绝生成脚本，避免跑到旧方案上。')
  L.push('')
  return L.join('\n')
}

export function renderEvidence(evidence) {
  const L = []
  if (!evidence) return ''
  if (evidence.note) L.push(`> ${evidence.note}`)
  if (evidence.queries?.length) {
    L.push('')
    L.push('| 核对项 | 查询 | 结果 | 来源 |')
    L.push('| --- | --- | --- | --- |')
    for (const q of evidence.queries) {
      const src = (q.sources || []).slice(0, 3).map((s) => s.url ? `[${s.trusted ? '可信' : '参考'}](${s.url})` : '').filter(Boolean).join(' ') || '—'
      L.push(`| ${q.kind || '—'} | ${q.query} | ${q.summary || q.status || '—'} | ${src} |`)
    }
  }
  if (evidence.byModel?.length) {
    L.push('')
    L.push('**模型提供的核对结论**')
    for (const e of evidence.byModel) L.push(`- ${e}`)
  }
  return L.join('\n')
}
