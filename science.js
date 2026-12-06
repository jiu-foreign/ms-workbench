/**
 * MS 自适应计算工作台 · 科学性审计（Host 半，纯只读）。
 *
 * 与 index.js 的边界一致（P1-02 / P10）：只读 ms_jobs 内已落盘的 .castep /
 * .param / .cell / .bands / .dos.json / report.json，绝不写文件、绝不触发计算、
 * 绝不改 8 态状态机、绝不参与门禁判定。
 *
 * 这里回答的不是"文件在不在"，而是"这次计算在物理上能不能用"：
 *   1) 收敛性：SCF / 几何 / 力 / 应力 / 能量单调性，是否只是"跑完了"而没收敛；
 *   2) 数值设置：截断能、k 点采样、空带数、赝势族一致性是否够到结论所需的精度；
 *   3) 物理前提：自旋极化、DFT+U、占据/展宽，与体系是否含磁性/开放壳层元素匹配；
 *   4) 结果自洽：带隙符号与量级、DOS 积分 vs 电子数、Mulliken 电荷中性、
 *      键长合理性、初始/弛豫晶胞漂移。
 *
 * 判定标签沿用工程内闭集：PASS / WARN / CERTAIN_ERROR / UNCERTAIN。
 * PASS 代表"该判据下没发现问题"，不等于"结果已被实验证实"。
 */
import fs from 'node:fs'
import path from 'node:path'

const HARTREE_EV = 27.211386245988
const FLOAT = String.raw`[-+]?(?:\d+\.?\d*|\.\d+)(?:[Ee][-+]?\d+)?`
const SKIP_DIRS = new Set(['node_modules', '.git', '__pycache__', '.cache'])

// Cordero 共价半径（Å），用于"原子是否重叠/键长是否离谱"的粗筛
export const COVALENT_RADII = {
  H: 0.31, He: 0.28, Li: 1.28, Be: 0.96, B: 0.84, C: 0.76, N: 0.71, O: 0.66, F: 0.57, Ne: 0.58,
  Na: 1.66, Mg: 1.41, Al: 1.21, Si: 1.11, P: 1.07, S: 1.05, Cl: 1.02, Ar: 1.06,
  K: 2.03, Ca: 1.76, Sc: 1.70, Ti: 1.60, V: 1.53, Cr: 1.39, Mn: 1.39, Fe: 1.32,
  Co: 1.26, Ni: 1.24, Cu: 1.32, Zn: 1.22, Ga: 1.22, Ge: 1.20, As: 1.19, Se: 1.20,
  Br: 1.20, Kr: 1.16, Rb: 2.20, Sr: 1.95, Y: 1.90, Zr: 1.75, Nb: 1.64, Mo: 1.54,
  Tc: 1.47, Ru: 1.46, Rh: 1.42, Pd: 1.39, Ag: 1.45, Cd: 1.44, In: 1.42, Sn: 1.39,
  Sb: 1.39, Te: 1.38, I: 1.39, Xe: 1.40, Cs: 2.44, Ba: 2.15, La: 2.07, Ce: 2.04,
  Pr: 2.03, Nd: 2.01, Pm: 1.99, Sm: 1.98, Eu: 1.98, Gd: 1.96, Tb: 1.94, Dy: 1.92,
  Ho: 1.92, Er: 1.89, Tm: 1.90, Yb: 1.87, Lu: 1.87, Hf: 1.75, Ta: 1.70, W: 1.62,
  Re: 1.51, Os: 1.44, Ir: 1.41, Pt: 1.36, Au: 1.36, Hg: 1.32, Tl: 1.45, Pb: 1.46, Bi: 1.48,
}

// 可能带磁矩（未配对 d/f 电子）的元素：默认应开自旋极化
export const MAGNETIC_ELEMENTS = new Set([
  'V', 'Cr', 'Mn', 'Fe', 'Co', 'Ni',
  'Ce', 'Pr', 'Nd', 'Pm', 'Sm', 'Eu', 'Gd', 'Tb', 'Dy', 'Ho', 'Er', 'Tm', 'Yb',
  'U', 'Np', 'Pu', 'Am', 'Cm',
])

// 强关联/开放壳层：不修 U 时带隙、磁矩、定域态位置通常系统性错误
export const OPEN_SHELL_U = new Set([
  'V', 'Cr', 'Mn', 'Fe', 'Co', 'Ni', 'Cu',
  'Ce', 'Pr', 'Nd', 'Pm', 'Sm', 'Eu', 'Gd', 'Tb', 'Dy', 'Ho', 'Er', 'Tm', 'Yb',
  'U', 'Np', 'Pu',
])

// 经验最小截断能（eV）：只作为"明显不足"的粗筛，真正的判据是收敛测试
function minCutoffFor(element) {
  if (['O', 'N', 'F'].includes(element)) return 500
  if (['Ce', 'Pr', 'Nd', 'Pm', 'Sm', 'Eu', 'Gd', 'Tb', 'Dy', 'Ho', 'Er', 'Tm', 'Yb',
    'U', 'Np', 'Pu', 'Ac', 'Th'].includes(element)) return 520
  if (['Sc', 'Ti', 'V', 'Cr', 'Mn', 'Fe', 'Co', 'Ni', 'Cu', 'Zn'].includes(element)) return 450
  if (['Na', 'K', 'Rb', 'Cs', 'Ba', 'Sr', 'Ca'].includes(element)) return 400
  return 380
}

function readTextSafe(file) {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch {
    return null
  }
}

function readJsonSafe(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

function fnum(x) {
  if (x === null || x === undefined || x === '') return null
  const v = Number(x)
  return Number.isFinite(v) ? v : null
}

function round(x, n = 5) {
  return x == null || !Number.isFinite(x) ? null : Number(x.toFixed(n))
}

// ---------------------------------------------------------------- 解析器

/** .param：`key : value` 行 + %BLOCK 块 */
export function parseParam(text) {
  const kv = {}
  const blocks = {}
  let block = null
  let buf = []
  for (const raw of (text || '').split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#') || line.startsWith('!')) continue
    const bm = /^%BLOCK\s+(\S+)/i.exec(line)
    if (bm) {
      block = bm[1].toUpperCase()
      buf = []
      continue
    }
    if (/^%ENDBLOCK/i.test(line)) {
      if (block) blocks[block] = buf.slice()
      block = null
      continue
    }
    if (block) {
      buf.push(line)
      continue
    }
    const m = /^([A-Za-z_][\w-]*)\s*:\s*(.+)$/.exec(line)
    if (m) kv[m[1].toLowerCase()] = m[2].trim()
  }
  return { kv, blocks }
}

/** .cell：晶格 + 分数坐标 + 赝势 + k 网格 */
export function parseCell(text) {
  const out = { lattice: null, positions: [], speciesPot: [], kpoints: null, raw: text || '' }
  if (!text) return out
  const lines = text.split(/\r?\n/)
  const grabBlock = (name) => {
    const start = lines.findIndex((l) => new RegExp(`^\\s*%BLOCK\\s+${name}\\b`, 'i').test(l))
    if (start < 0) return null
    const end = lines.findIndex((l, i) => i > start && /^\s*%ENDBLOCK/i.test(l))
    if (end < 0) return null
    return lines.slice(start + 1, end)
  }

  const lat = grabBlock('LATTICE_CART') || grabBlock('LATTICE_VECTORS')
  if (lat) {
    const rows = lat.map((l) => l.trim().split(/\s+/).map(Number))
      .filter((r) => r.length >= 3 && r.slice(0, 3).every(Number.isFinite))
    if (rows.length >= 3) out.lattice = rows.slice(0, 3).map((r) => r.slice(0, 3))
  }

  const frac = grabBlock('POSITIONS_FRAC')
  const abs = grabBlock('POSITIONS_ABS')
  const cs = (frac && !abs) ? 'frac' : 'cart'
  const pos = frac || abs
  if (pos) {
    for (const line of pos) {
      const t = line.trim().split(/\s+/)
      if (t.length < 4) continue
      const el = t[0]
      const nums = t.slice(1).map(Number)
      if (nums.length < 3 || !nums.slice(0, 3).every(Number.isFinite)) continue
      out.positions.push({ element: el, coord: nums.slice(0, 3), coordType: cs })
    }
  }

  const sp = grabBlock('SPECIES_POT')
  if (sp) {
    for (const line of sp) {
      const t = line.trim().split(/\s+/)
      if (t.length >= 2) out.speciesPot.push({ element: t[0], file: t[1] })
    }
  }

  const m = /kpoints_mp_grid\s*:\s*(\d+)\s+(\d+)\s+(\d+)/i.exec(text)
  if (m) out.kpoints = [Number(m[1]), Number(m[2]), Number(m[3])]
  return out
}

/** .castep：只抓科学判据需要的量，不猜格式 */
export function parseCastep(text) {
  const t = text || ''
  const out = {
    typeOfCalculation: null,
    cutoffUsed: null,
    cutoffRequested: null,
    nbands: null,
    nbandsPerK: null,
    kpointGrid: null,
    nkpoints: null,
    nions: null,
    nspecies: null,
    nelectrons: null,
    netSpin: null,
    spinPolarised: null,
    scfConverged: null,
    scfCycles: null,
    geomConverged: null,
    geomFailed: false,
    forcesMax: null,
    stressMax: null,
    pressure: null,
    energies: [],
    finalEnergy: null,
    gap: null,
    fermi: null,
    mullikenNet: null,
    pseudos: [],
    lattice: null,
    atoms: [],
    volume: null,
    symmetryDev: null,
    finished: false,
    errors: [],
    hubbard: /hubbard|\bU\s*\(eV\)/i.test(t),
    dispersion: /sedc|dispersion correction|grimme/i.test(t),
    warnings: [...t.matchAll(/^\s*Warning:/gm)].length,
  }

  const take = (re) => {
    const m = re.exec(t)
    return m ? m[1] : null
  }

  out.typeOfCalculation = take(/type of calculation\s*:\s*(.+)/i)
  out.cutoffUsed = fnum(take(new RegExp(`plane wave basis set cut-off\\s*:\\s*(${FLOAT})\\s*eV`, 'i')))
  out.cutoffRequested = fnum(take(new RegExp(`cut_?off_?energy\\s*:\\s*(${FLOAT})`, 'i')))
  out.nbands = fnum(take(/number of bands\s*:\s*(\d+)/i))
  out.nbandsPerK = fnum(take(/number of bands \/ k-point\s*:\s*(\d+)/i))
  out.nkpoints = fnum(take(/Number of kpoints used\s*=\s*(\d+)/i))
  out.nions = fnum(take(/Total number of ions in cell\s*=\s*(\d+)/i))
  out.nspecies = fnum(take(/Total number of species in cell\s*=\s*(\d+)/i))
  out.nelectrons = fnum(take(new RegExp(`Total number of electrons\\s*[:=]?\\s*(${FLOAT})`, 'i')))
  out.netSpin = fnum(take(new RegExp(`net spin\\s+of system\\s*:\\s*(${FLOAT})`, 'i')))
  out.volume = fnum(take(new RegExp(`Current cell volume\\s*=\\s*(${FLOAT})\\s*A\\*\\*3`, 'i')))
  out.symmetryDev = fnum(take(new RegExp(`Maximum deviation from symmetry\\s*=\\s*(${FLOAT})\\s+ANG`, 'i')))
  out.pressure = fnum(take(new RegExp(`Pressure:\\s*(${FLOAT})`, 'i')))

  const kg = /MP grid size for SCF calculation is\s+(\d+)\s+(\d+)\s+(\d+)/i.exec(t)
  if (kg) out.kpointGrid = [Number(kg[1]), Number(kg[2]), Number(kg[3])]

  if (/treating system as non-spin-polarized/i.test(t)) out.spinPolarised = false
  else if (/treating system as spin-polarized/i.test(t)) out.spinPolarised = true

  if (/SCF (?:has )?failed to converge/i.test(t)) out.scfConverged = false
  const cycleMatches = [...t.matchAll(/Converged in (\d+) iterations/gi)]
  if (cycleMatches.length) {
    out.scfCycles = Number(cycleMatches[cycleMatches.length - 1][1])
    if (out.scfConverged !== false) out.scfConverged = true
  }

  if (/Geometry optimization completed successfully/i.test(t)) out.geomConverged = true
  if (/Geometry optimization (?:failed|stopped)/i.test(t)) {
    out.geomConverged = false
    out.geomFailed = true
  }

  out.finished = /Total time\s*=/.test(t) || /Calculation time\s*=/.test(t)

  for (const pat of ['out of memory', 'segmentation fault', 'MPI error', 'CASTEP stopped',
    'Error in routine', 'disk full', 'duplication with keywords']) {
    if (new RegExp(pat, 'i').test(t)) out.errors.push(pat)
  }

  // 力：最后一个 Forces 块
  const fBlocks = [...t.matchAll(/\*{5,}\s*Forces\s*\*{5,}/g)]
  if (fBlocks.length) {
    const rest = t.slice(fBlocks[fBlocks.length - 1].index).split(/\r?\n/)
    const vals = []
    for (const line of rest.slice(1, 400)) {
      if (/^\s*\*{18,}/.test(line)) break
      const tok = line.replace(/\*/g, ' ').trim().split(/\s+/)
      if (tok.length < 5) continue
      const v = tok.slice(-3).map(Number)
      if (v.length === 3 && v.every(Number.isFinite)) vals.push(Math.hypot(v[0], v[1], v[2]))
    }
    if (vals.length) out.forcesMax = round(Math.max(...vals))
  }

  // 应力：最后一个 Stress Tensor 块（只取 x/y/z 三行对角+剪切）
  const sBlocks = [...t.matchAll(/\*{5,}\s*Stress Tensor\s*\*{5,}/g)]
  if (sBlocks.length) {
    const rest = t.slice(sBlocks[sBlocks.length - 1].index).split(/\r?\n/)
    const vals = []
    for (const line of rest.slice(0, 40)) {
      if (/^\s*\*{18,}/.test(line)) break
      const tok = line.replace(/\*/g, ' ').trim().split(/\s+/)
      if (tok.length >= 4 && ['x', 'y', 'z'].includes(tok[0])) {
        const v = tok.slice(1, 4).map(Number)
        if (v.every(Number.isFinite)) vals.push(...v.map(Math.abs))
      }
    }
    if (vals.length) out.stressMax = round(Math.max(...vals), 6)
  }

  out.energies = [...t.matchAll(new RegExp(`NB est\\. 0K energy \\(E-0\\.5TS\\)\\s*=\\s*(${FLOAT})\\s*eV`, 'g'))]
    .map((m) => Number(m[1]))
  const finalE = [...t.matchAll(new RegExp(`Final energy,\\s*E\\s*=\\s*(${FLOAT})\\s*eV`, 'g'))]
  if (finalE.length) out.finalEnergy = Number(finalE[finalE.length - 1][1])
  if (out.finalEnergy == null) {
    const corr = [...t.matchAll(new RegExp(`Total energy corrected for finite basis set\\s*=\\s*(${FLOAT})\\s*eV`, 'g'))]
    if (corr.length) out.finalEnergy = Number(corr[corr.length - 1][1])
  }

  out.gap = fnum(take(new RegExp(`(?:Estimated\\s+)?band gap\\s*[:=]?\\s*(${FLOAT})\\s*eV`, 'i')))

  const fermi = take(new RegExp(`Fermi energy for spin-degenerate system\\s*:\\s*(${FLOAT})\\s*eV`, 'i'))
  if (fermi != null) out.fermi = Number(fermi)

  // 晶胞：Real Lattice + 第一个 Cell Contents 的分数坐标
  // （几何优化每步都会重打印 Cell Contents，只取首块，否则原子数被重复累加）
  const latStart = t.indexOf('Real Lattice(A)')
  if (latStart >= 0) {
    const rows = t.slice(latStart).split(/\r?\n/).slice(1, 4)
    const mat = rows.map((l) => l.trim().split(/\s+/).slice(0, 3).map(Number))
    if (mat.length === 3 && mat.every((r) => r.length === 3 && r.every(Number.isFinite))) out.lattice = mat
  }
  const atomStart = t.indexOf('Fractional coordinates of atoms')
  if (atomStart >= 0) {
    const rowRe = new RegExp(`^\\s*x\\s+([A-Z][a-z]?)\\s+(\\d+)\\s+(${FLOAT})\\s+(${FLOAT})\\s+(${FLOAT})`)
    for (const line of t.slice(atomStart).split(/\r?\n/).slice(1)) {
      if (/^\s*x{10,}/.test(line)) break
      const m = rowRe.exec(line)
      if (m) out.atoms.push({ element: m[1], coord: [Number(m[3]), Number(m[4]), Number(m[5])] })
      if (out.nions != null && out.atoms.length >= out.nions) break
    }
  }

  // Mulliken 电荷：Species Ion s p d f Total Charge
  const mk = t.indexOf('Charge (e)')
  if (mk >= 0) {
    const rows = t.slice(mk).split(/\r?\n/).slice(1)
    let sum = 0
    let n = 0
    for (const line of rows) {
      if (/^\s*={5,}/.test(line)) break
      const tok = line.trim().split(/\s+/)
      if (tok.length >= 8 && Number.isFinite(Number(tok[tok.length - 1]))) {
        sum += Number(tok[tok.length - 1])
        n += 1
      }
    }
    if (n) out.mullikenNet = round(sum, 3)
  }

  // 赝势文件名
  const ppIdx = t.indexOf('Files used for pseudopotentials:')
  if (ppIdx >= 0) {
    for (const line of t.slice(ppIdx).split(/\r?\n/).slice(1, 30)) {
      const tok = line.trim().split(/\s+/)
      // 路径可能含空格（Materials Studio 23.1 x64 Server），只认末段 .usp
      if (tok.length >= 2 && /^[A-Z][a-z]?$/.test(tok[0]) && /\.usp$/i.test(tok[tok.length - 1])) {
        out.pseudos.push({ element: tok[0], file: tok[tok.length - 1] })
      } else if (out.pseudos.length) break
    }
  }

  return out
}

/** .bands：本征值单位 Hartree，按占据数切 VBM/CBM */
export function parseBands(text) {
  const t = text || ''
  const out = {
    exists: !!t, nkpoints: null, nbands: null, nelectrons: null, fermiEv: null,
    gap: null, gapDirect: null, gapType: null, spinComponents: null,
  }
  if (!t) return out
  out.nkpoints = fnum((/Number of k-points\s+(\d+)/.exec(t) || [])[1])
  out.nbands = fnum((/Number of eigenvalues\s+(\d+)/.exec(t) || [])[1])
  out.nelectrons = fnum(new RegExp(`Number of electrons\\s+(${FLOAT})`).exec(t)?.[1])
  out.spinComponents = fnum((/Number of spin components\s+(\d+)/.exec(t) || [])[1])
  const fermiHa = fnum(new RegExp(`Fermi energy \\(in atomic units\\)\\s+(${FLOAT})`).exec(t)?.[1])
  if (fermiHa != null) out.fermiEv = round(fermiHa * HARTREE_EV, 5)

  if (out.spinComponents === 2) return out // 自旋极化两通道时占用需按通道切，交给 report.json

  const eigPerK = []
  for (const block of t.split(/K-point\s+\d+/).slice(1)) {
    const eigs = []
    for (const line of block.split(/\r?\n/)) {
      const s = line.trim()
      if (!s || s.startsWith('Spin component')) continue
      if (new RegExp(`^${FLOAT}$`).test(s)) eigs.push(Number(s))
    }
    if (eigs.length) eigPerK.push(eigs)
  }
  if (!eigPerK.length || !out.nelectrons) return out

  const nOcc = Math.ceil(out.nelectrons / 2)
  let vbm = null
  let cbm = null
  let direct = null
  for (const raw of eigPerK) {
    const eigs = raw.slice().sort((a, b) => a - b)
    const occ = eigs.slice(0, nOcc)
    const unocc = eigs.slice(nOcc)
    if (occ.length) { const v = Math.max(...occ); vbm = vbm == null ? v : Math.max(vbm, v) }
    if (unocc.length) { const v = Math.min(...unocc); cbm = cbm == null ? v : Math.min(cbm, v) }
    if (occ.length && unocc.length) {
      const d = Math.min(...unocc) - Math.max(...occ)
      direct = direct == null ? d : Math.min(direct, d)
    }
  }
  if (vbm != null) out.vbm = round(vbm * HARTREE_EV, 5)
  if (cbm != null) out.cbm = round(cbm * HARTREE_EV, 5)
  if (vbm != null && cbm != null) {
    out.gap = round((cbm - vbm) * HARTREE_EV, 5)
    out.gapDirect = direct != null ? round(direct * HARTREE_EV, 5) : null
    out.gapType = out.gapDirect != null ? (Math.abs(out.gap - out.gapDirect) < 1e-3 ? 'direct' : 'indirect') : null
  }
  return out
}

// ---------------------------------------------------------------- 几何工具

function det3(m) {
  return m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1])
    - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0])
    + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0])
}

function toCart(lattice, coord, type) {
  if (type === 'cart') return coord
  return [
    coord[0] * lattice[0][0] + coord[1] * lattice[1][0] + coord[2] * lattice[2][0],
    coord[0] * lattice[0][1] + coord[1] * lattice[1][1] + coord[2] * lattice[2][1],
    coord[0] * lattice[0][2] + coord[1] * lattice[1][2] + coord[2] * lattice[2][2],
  ]
}

/** 最小原子间距（含周期镜像） */
export function minPairDistance(lattice, atoms) {
  if (!lattice || atoms.length < 2) return null
  const cart = atoms.map((a) => toCart(lattice, a.coord, a.coordType || 'frac'))
  let best = Infinity
  let pair = null
  const shifts = []
  for (let i = -1; i <= 1; i += 1) {
    for (let j = -1; j <= 1; j += 1) {
      for (let k = -1; k <= 1; k += 1) shifts.push([i, j, k])
    }
  }
  for (let i = 0; i < cart.length; i += 1) {
    for (let j = i + 1; j < cart.length; j += 1) {
      for (const s of shifts) {
        const dx = cart[j][0] + s[0] * lattice[0][0] + s[1] * lattice[1][0] + s[2] * lattice[2][0] - cart[i][0]
        const dy = cart[j][1] + s[0] * lattice[0][1] + s[1] * lattice[1][1] + s[2] * lattice[2][1] - cart[i][1]
        const dz = cart[j][2] + s[0] * lattice[0][2] + s[1] * lattice[1][2] + s[2] * lattice[2][2] - cart[i][2]
        const d = Math.hypot(dx, dy, dz)
        if (d < best) { best = d; pair = [atoms[i].element, atoms[j].element] }
      }
    }
  }
  return best === Infinity ? null : { minDist: round(best, 4), pair }
}

// ---------------------------------------------------------------- 发现与审计

function walkCastep(dir, acc, depth) {
  if (depth > 8) return acc
  let entries
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return acc
  }
  for (const e of entries) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name)) walkCastep(p, acc, depth + 1)
    } else if (e.isFile() && e.name.toLowerCase().endsWith('.castep')) {
      acc.push(p)
    }
  }
  return acc
}

/** 列出 ms_jobs 下所有 .castep，按修改时间倒序 */
export function listCastepFiles(root, { job = null } = {}) {
  const files = walkCastep(root, [], 0)
  const filtered = job
    ? files.filter((f) => path.relative(root, f).toLowerCase().replace(/\\/g, '/')
      .includes(String(job).toLowerCase().replace(/\\/g, '/')))
    : files
  const withTime = filtered.map((f) => {
    let mtime = 0
    try { mtime = fs.statSync(f).mtimeMs } catch { /* 忽略 */ }
    return { file: f, mtime }
  })
  withTime.sort((a, b) => b.mtime - a.mtime)
  return withTime
}

function elementCounts(atoms) {
  const counts = {}
  for (const a of atoms) counts[a.element] = (counts[a.element] || 0) + 1
  return counts
}

function formulaOf(counts) {
  return Object.entries(counts).map(([el, n]) => `${el}${n > 1 ? n : ''}`).join('')
}

/**
 * 审计单个 .castep 及其同名伴随文件。纯只读。
 */
export function auditJob(castepPath) {
  const dir = path.dirname(castepPath)
  const base = path.basename(castepPath).replace(/\.castep$/i, '')
  const castepText = readTextSafe(castepPath)
  const c = parseCastep(castepText || '')
  const paramText = readTextSafe(path.join(dir, `${base}.param`)) || ''
  const param = parseParam(paramText)
  const cellText = readTextSafe(path.join(dir, `${base}.cell`)) || ''
  const cell = parseCell(cellText)
  const bands = parseBands(readTextSafe(path.join(dir, `${base}.bands`)) || '')
  const dos = readJsonSafe(path.join(dir, `${base}.dos.json`))
  const report = readJsonSafe(path.join(dir, 'report.json'))

  // .castep 才是"这次实际算了什么"的权威记录；.cell 可能是旧输入/别的超胞
  const cAtoms = c.atoms.map((a) => ({ ...a, coordType: 'frac' }))
  const atoms = cAtoms.length ? cAtoms : cell.positions
  const lattice = c.lattice || cell.lattice
  const counts = elementCounts(atoms.length ? atoms : cell.positions)
  const elements = Object.keys(counts)
  const nAtoms = atoms.length || c.nions || null

  const checks = []
  const add = (id, title, verdict, detail, extra = {}) => {
    checks.push({ id, title, verdict, detail: detail == null ? '' : String(detail), ...extra })
  }

  const task = (c.typeOfCalculation || param.kv.task || 'unknown').trim()
  const taskLower = task.toLowerCase()
  const isGeom = /geometry/.test(taskLower) || /geometry/.test(String(param.kv.task || '').toLowerCase())
  const forceTol = 0.01 // eV/Å，与 params.yaml tolerances.geom_force_tol_ev_a 一致
  const stressTol = 0.1 // GPa

  // ---------- 1. 完整性/收敛 ----------
  if (!castepText) {
    add('output_present', '输出文件可读', 'CERTAIN_ERROR', `${castepPath} 读不到`)
  } else {
    add('output_present', '输出文件可读', 'PASS', `${round(castepText.length / 1024, 1)} KB`)
    if (c.errors.length) {
      add('run_errors', '运行期硬错误', 'CERTAIN_ERROR', c.errors.join('; '), {
        why: 'CASTEP 输出里出现 OOM / MPI / 段错误等硬错误，结果一般不可用，哪怕文件看起来完整。',
        fix: '看 console.txt 与同目录日志定位失败点；这类运行不能拿来做结论。',
      })
    } else {
      add('run_errors', '运行期硬错误', 'PASS', '未匹配到 OOM / MPI / 段错误')
    }
    add('finished', '计算正常结束', c.finished ? 'PASS' : 'CERTAIN_ERROR',
      c.finished ? '有 Total time / Calculation time 收尾' : '缺收尾标记，进程可能被杀或崩溃',
      c.finished ? {} : {
        why: '没有正常收尾的 .castep 通常截断在某个 SCF 步，能量/力不能代表收敛态。',
        fix: '确认进程退出码与 console.txt；必要时用最后 .check 续算。',
      })
  }

  if (c.scfConverged === false) {
    add('scf_converged', 'SCF 收敛', 'CERTAIN_ERROR', '输出含 "SCF failed to converge"', {
      why: '电子步没收敛时，总能与力都不是变分极小点，后续几何/能带全部失真。',
      fix: '加大 max_scf_cycles、调 mixing、或改截断能/k 点后重跑。',
    })
  } else if (c.scfConverged === true) {
    const maxCycles = fnum(param.kv.max_scf_cycles) || 100
    const ratio = c.scfCycles != null ? c.scfCycles / maxCycles : null
    if (ratio != null && ratio > 0.8) {
      add('scf_converged', 'SCF 收敛', 'WARN',
        `${c.scfCycles}/${maxCycles} 轮收敛（占上限 ${Math.round(ratio * 100)}%，裕度不足）`, {
          why: '贴近轮数上限说明电子步收敛困难，往往是混合不稳或 k 点/展宽设置不当；换构型后可能直接失败。',
          fix: '提高 max_scf_cycles 并检查 mixing scheme / smearing，确认收敛有裕度。',
        })
    } else {
      add('scf_converged', 'SCF 收敛', 'PASS',
        c.scfCycles != null ? `${c.scfCycles} 轮（上限 ${maxCycles}）` : '已收敛')
    }
  } else {
    add('scf_converged', 'SCF 收敛', 'UNCERTAIN', '输出里没找到 SCF 收敛记录')
  }

  // ---------- 2. 几何收敛 ----------
  if (isGeom) {
    if (c.geomConverged === true) {
      add('geom_converged', '几何优化收敛', 'PASS', 'Geometry optimization completed successfully')
    } else if (c.geomFailed) {
      add('geom_converged', '几何优化收敛', 'CERTAIN_ERROR', '输出显示几何优化失败/中止', {
        why: '未收敛的几何结构不能当作平衡构型，后续单点能/能带都建立在错误结构上。',
        fix: '从 .geom 取最后一帧续算，或放宽/加密几何判据后重跑。',
      })
    } else {
      add('geom_converged', '几何优化收敛', 'CERTAIN_ERROR', '没找到几何收敛完成标记', {
        why: '几何步没有收敛标记，说明步数/时间用完或提前退出。',
        fix: '检查 .geom 帧数与运行时间上限；必要时续算。',
      })
    }
    if (c.forcesMax != null) {
      const ok = c.forcesMax < forceTol
      add('forces', '残余最大力', ok ? 'PASS' : 'CERTAIN_ERROR',
        `max|F| = ${c.forcesMax} eV/Å（阈值 ${forceTol}）`, ok ? {} : {
          why: '力未降到阈值以下，结构仍在势能面上滑动，能量与带隙都还没定。',
          fix: '继续优化或用更严的几何判据。',
        })
    } else {
      add('forces', '残余最大力', 'UNCERTAIN', '未解析到 Forces 块')
    }
    if (c.stressMax != null) {
      const cellRelax = /cell[_-]?(opt|relax|constraint)/i.test(paramText)
      if (!cellRelax) {
        add('stress', '残余应力', 'PASS', `max|σ| = ${c.stressMax} GPa（固定晶胞，不作收敛判据）`)
      } else {
        const ok = c.stressMax < stressTol
        add('stress', '残余应力', ok ? 'PASS' : 'WARN',
          `max|σ| = ${c.stressMax} GPa（晶胞优化阈值 ${stressTol}）`, ok ? {} : {
            why: '晶胞自由度未弛豫到阈值，晶格常数仍有系统偏差，会影响带隙与形成能。',
            fix: '继续做晶胞优化，或明确声明采用固定实验晶格。',
          })
      }
    }
  } else if (c.forcesMax != null && c.forcesMax > 0.1) {
    add('forces', '残余最大力', 'WARN', `max|F| = ${c.forcesMax} eV/Å（非几何任务但力偏大）`, {
      why: '单点/能带步若结构不是平衡态，本征值只能代表该构型，不能当平衡带隙。',
      fix: '确认是否刻意用非平衡构型；否则先做几何优化。',
    })
  }

  // 能量演化（几何步单调性）
  if (c.energies.length >= 2) {
    let worstRise = 0
    let worstAt = null
    for (let i = 1; i < c.energies.length; i += 1) {
      const d = c.energies[i] - c.energies[i - 1]
      const perAtom = nAtoms ? (d * 1000) / nAtoms : d * 1000
      if (perAtom > worstRise) { worstRise = perAtom; worstAt = i }
    }
    const ok = worstRise <= 10
    add('energy_monotonic', '总能演化', ok ? 'PASS' : 'WARN',
      `${c.energies.length} 个几何步，最大单步上升 ${round(worstRise, 2)} meV/atom${worstAt ? `（第 ${worstAt} 步）` : ''}`, ok ? {} : {
        why: '几何优化中总能应单调下降（允许小幅数值噪声）。持续上升通常意味着 SCF 没跟住、磁矩跳变（掉进低自旋/亚稳解），或结构被推离势阱。',
        fix: '检查该步的 SCF 收敛与磁矩；必要时减小步长（BFGS 参数）重跑。',
      })
  }

  // ---------- 3. 数值精度 ----------
  const cutoff = c.cutoffUsed
  if (cutoff != null) {
    const reqMin = elements.length ? Math.max(...elements.map(minCutoffFor)) : 380
    if (cutoff < reqMin - 40) {
      add('cutoff', '截断能', 'WARN', `实际 ${cutoff} eV，低于该元素经验下限 ${reqMin} eV`, {
        why: '平面波基组截断不足会让总能、晶格常数与带隙都有系统误差（Pulay 应力）；对含 O/N/F 或 4f 体系尤其明显。',
        fix: `做 ±30% 截断能收敛测试；至少提到 ${reqMin} eV 以上。`,
      })
    } else {
      add('cutoff', '截断能', 'PASS',
        `实际 ${cutoff} eV${c.cutoffRequested != null && Math.abs(c.cutoffRequested - cutoff) > 1 ? `（请求 ${c.cutoffRequested}，被赝势硬下限抬高）` : ''}`)
    }
  } else {
    add('cutoff', '截断能', 'UNCERTAIN', '输出里没找到 plane wave basis set cut-off')
  }

  // k 点采样：Δk = |b_i| / n_i，经验阈值 0.12 1/Å
  if (c.kpointGrid && lattice) {
    const b = [
      [lattice[1][1] * lattice[2][2] - lattice[1][2] * lattice[2][1],
        lattice[1][2] * lattice[2][0] - lattice[1][0] * lattice[2][2],
        lattice[1][0] * lattice[2][1] - lattice[1][1] * lattice[2][0]],
      [lattice[2][1] * lattice[0][2] - lattice[2][2] * lattice[0][1],
        lattice[2][2] * lattice[0][0] - lattice[2][0] * lattice[0][2],
        lattice[2][0] * lattice[0][1] - lattice[2][1] * lattice[0][0]],
      [lattice[0][1] * lattice[1][2] - lattice[0][2] * lattice[1][1],
        lattice[0][2] * lattice[1][0] - lattice[0][0] * lattice[1][2],
        lattice[0][0] * lattice[1][1] - lattice[0][1] * lattice[1][0]],
    ]
    const vol = Math.abs(det3(lattice)) || 1
    // |b_i| 取含 2π 的倒格矢（与 CASTEP 输出的 Reciprocal Lattice 同口径）
    const bLen = b.map((v) => (2 * Math.PI * Math.hypot(...v)) / vol)
    const dk = bLen.map((x, i) => x / c.kpointGrid[i])
    const dkMax = Math.max(...dk)
    const detail = `MP ${c.kpointGrid.join('×')} → Δk_max = ${round(dkMax, 3)} 1/Å（${c.nkpoints != null ? `${c.nkpoints} 个不可约 k 点` : 'k 点数未知'}）`
    const minLen = Math.min(...[0, 1, 2].map((i) => Math.hypot(...lattice[i])))
    if (dkMax > 0.3 && minLen < 10) {
      add('kpoints', 'k 点采样', 'WARN', detail, {
        why: 'k 网格间隔偏大时，费米面附近占据数插值粗糙，总能可差几十 meV、带隙/有效质量误差更大；金属与窄带隙体系最敏感。',
        fix: '做 2× 加密的 k 点收敛测试；金属建议配合展宽（smearing 0.05–0.1 eV）。',
      })
    } else if (dkMax > 0.3) {
      add('kpoints', 'k 点采样', 'PASS', `${detail}（超胞 ≥10 Å，Gamma 点足够；金属建议加密）`)
    } else if (dkMax > 0.15) {
      add('kpoints', 'k 点采样', 'PASS', `${detail}（常规密度）`)
    } else {
      add('kpoints', 'k 点采样', 'PASS', `${detail}（较密）`)
    }
  } else if (c.kpointGrid) {
    add('kpoints', 'k 点采样', 'UNCERTAIN', `MP ${c.kpointGrid.join('×')}（缺晶格，无法换算 Δk）`)
  }

  // 空带数
  const nOcc = c.nelectrons != null ? Math.ceil(c.nelectrons / 2) : (bands.nelectrons != null ? Math.ceil(bands.nelectrons / 2) : null)
  const nbands = c.nbandsPerK || c.nbands || bands.nbands
  if (nOcc != null && nbands != null) {
    if (nbands < nOcc) {
      add('bands_count', '能带数', 'CERTAIN_ERROR', `${nbands} 条 < 占据带 ${nOcc}`, {
        why: '能带数少于占据带数，电子占据不完整，输出无物理意义。',
        fix: '提高 nbands/bs_nbands 至少到占据带 + 20%。',
      })
    } else if (nbands < nOcc + 4) {
      add('bands_count', '能带数', 'WARN', `${nbands} 条，占据带 ${nOcc}（空带仅 ${nbands - nOcc} 条）`, {
        why: '空带太少会导致导带底/带隙与 DOS 高能区不可靠。',
        fix: '把空带加到占据带的 20–50%。',
      })
    } else {
      add('bands_count', '能带数', 'PASS', `${nbands} 条（占据 ${nOcc}，空带 ${nbands - nOcc}）`)
    }
  }

  // ---------- 4. 物理前提：自旋 / U / 泛函 / 赝势 ----------
  const magnetic = elements.filter((e) => MAGNETIC_ELEMENTS.has(e))
  if (elements.length) {
    if (magnetic.length && c.spinPolarised === false) {
      add('spin', '自旋极化', 'WARN', `含 ${magnetic.join('/')} 但按非自旋极化计算`, {
        why: '含未配对 d/f 电子的体系按非磁处理会强行抹平自旋劈裂，带隙、磁矩与能量都可能错，且常常收敛到错误的非磁解。',
        fix: '开 spin_polarization，给合理初始磁矩（每磁离子 1–5 μB），并比较 FM/AFM 能量。',
      })
    } else if (magnetic.length && c.spinPolarised === true) {
      const collapsed = c.netSpin != null && Math.abs(c.netSpin) < 0.05
      add('spin', '自旋极化', collapsed ? 'WARN' : 'PASS',
        `spin-polarized，net spin = ${c.netSpin ?? '未知'} μB${collapsed ? '（磁矩塌缩到 0，可能落入非磁解）' : ''}`, collapsed ? {
          why: '自旋极化开着但总磁矩收敛到 0，常见于初始磁矩太小或体系实际是非磁基态；需要分辨是物理结果还是收敛陷阱。',
          fix: '用不同初始磁矩（如 2 / 4 μB）重算，比较总能，确认基态。',
        } : {})
    } else if (c.spinPolarised === true) {
      add('spin', '自旋极化', 'PASS', `spin-polarized，net spin = ${c.netSpin ?? '未知'} μB`)
    } else {
      add('spin', '自旋极化', 'PASS', '非自旋极化（体系未含常见磁性元素）')
    }
  }

  const openShell = elements.filter((e) => OPEN_SHELL_U.has(e))
  if (openShell.length) {
    if (!c.hubbard && !/hubbard/i.test(paramText)) {
      add('hubbard_u', 'DFT+U', 'WARN', `含 ${openShell.join('/')}，未施加 Hubbard U`, {
        why: '3d/4f 定域电子在纯 GGA 下自相互作用误差大：带隙偏小、d/f 态位置错、磁矩与形成能系统性偏移。若结论涉及带隙/缺陷能级，U 值需要标定。',
        fix: '按元素设定 U（如 Eu 4f 5–7 eV、Ni 3d 4–6 eV），并做 U 敏感性扫描；至少在结论里声明未加 U 的局限。',
      })
    } else {
      add('hubbard_u', 'DFT+U', 'PASS', `已施加 Hubbard U（${openShell.join('/')}）`)
    }
  }

  const xc = param.kv.xc_functional
  if (xc) {
    if (/^(pbe|pbesol|rpbe)$/i.test(xc)) {
      add('xc', '交换关联泛函', 'PASS', `${xc}（GGA）`)
    } else if (/hse|b3lyp|sx/i.test(xc)) {
      add('xc', '交换关联泛函', 'PASS', `${xc}（杂化/屏蔽交换）`)
    } else {
      add('xc', '交换关联泛函', 'WARN', `${xc} 非默认 GGA-PBE，需在结论里声明`)
    }
  } else {
    add('xc', '交换关联泛函', 'UNCERTAIN', '未从 .param 读到 xc_functional')
  }

  // 赝势族一致性
  if (c.pseudos.length) {
    const fams = c.pseudos.map((p) => {
      const m = /_([A-Za-z0-9]+)\.usp$/i.exec(p.file)
      return m ? m[1] : 'unknown'
    })
    const unique = [...new Set(fams.map((x) => x.toLowerCase()))]
    if (unique.length > 1) {
      add('pseudopotentials', '赝势一致性', 'WARN',
        `混用赝势族：${[...new Set(fams)].join(' / ')}`, {
          why: '不同泛函/族（如 PBE 与 PBEsol）的赝势混用会引入不可控的能量偏移，跨元素比较与形成能都不可靠。',
          fix: '统一同一赝势族与同一泛函档（本工程约定 *_00PBE.usp）。',
        })
    } else {
      add('pseudopotentials', '赝势一致性', 'PASS', `${c.pseudos.length} 个物种同族：${fams[0]}`)
    }
  } else {
    add('pseudopotentials', '赝势一致性', 'UNCERTAIN', '输出未列出赝势文件')
  }

  // ---------- 5. 结果自洽 ----------
  // 带隙只在能带步才做定量判定：SCF 网格 / 几何步的 .bands 本征值采样不足，
  // 拿来算 VBM/CBM 会把带隙系统性放大，不能当结论。
  const bandsTask = /band/i.test(taskLower)
  const gap = bandsTask
    ? (bands.gap != null ? bands.gap : (c.gap != null ? c.gap : report?.steps?.bands?.gap ?? null))
    : null
  const gapType = bands.gapType || report?.steps?.bands?.gap_type || null
  if (gap != null) {
    if (gap < 0) {
      add('band_gap', '带隙', 'CERTAIN_ERROR', `gap = ${gap} eV（负值）`, {
        why: '负带隙意味着占据带顶高于空带底，只能是占据数切错或能带文件/电子数不自洽。',
        fix: '核对 .bands 的电子数与自旋通道；确认读取的是同一 seed 的能带文件。',
      })
    } else if (gap < 0.05) {
      const smearing = /smearing|fix_occupancy\s*:\s*false|occupation/i.test(paramText)
      add('band_gap', '带隙', smearing ? 'PASS' : 'WARN',
        `gap = ${round(gap, 4)} eV（近金属${gapType ? `，${gapType}` : ''}）`, smearing ? {} : {
          why: 'PBE 下 0.0–0.05 eV 通常意味着金属或近简并半导体；未开宽时占据数在费米面附近易跳变，SCF 与力会不稳。',
          fix: '确认金属性；若确为金属，用 smearing（0.05–0.1 eV）并检查费米面。',
        })
    } else if (gap < 0.6) {
      add('band_gap', '带隙', 'WARN', `gap = ${round(gap, 4)} eV（PBE）${gapType ? `，${gapType}` : ''}`, {
        why: 'GGA-PBE 系统性低估带隙（常见 30–50%）。这个量级既可能是真窄隙，也可能是被低估的宽隙材料。',
        fix: '若结论依赖带隙绝对值，补 HSE06（或至少与实验/GW 对照），并声明所用泛函。',
      })
    } else {
      add('band_gap', '带隙', 'PASS', `gap = ${round(gap, 4)} eV${gapType ? `（${gapType}）` : ''}`)
    }
  } else if (bandsTask) {
    add('band_gap', '带隙', 'UNCERTAIN', '能带步未解析出带隙（自旋极化双通道或缺 .bands）', {
      why: '没有可用的 VBM/CBM，就无法判断带隙符号与量级，也就无法判断这是金属还是绝缘体。',
      fix: '确认 .bands 与本 seed 同名、自旋通道处理正确；必要时由后处理显式给出 gap。',
    })
  }

  if (dos) {
    const rel = dos.n_electrons ? Math.abs(dos.occupied_integral - dos.n_electrons) / dos.n_electrons : null
    if (rel != null) {
      const ok = rel <= 0.005
      add('dos_integral', 'DOS 积分 vs 电子数', ok ? 'PASS' : 'WARN',
        `占据态积分 ${dos.occupied_integral} e，电子数 ${dos.n_electrons} e（相对偏差 ${(rel * 100).toFixed(2)}%）`, ok ? {} : {
          why: 'DOS 积分应精确等于价电子数（误差仅来自展宽与积分窗）。偏差过大说明能量窗太窄、σ 太大或 k 点/权重不对，DOS 图不能定量用。',
          fix: '加宽能量窗、减小 σ、加密 k 点后重算 DOS。',
        })
    }
    if (gap != null && gap > 0.3 && dos.dos_at_fermi != null && dos.dos_at_fermi > 0.05) {
      add('dos_gap_consistency', '带隙内态密度', 'WARN',
        `gap = ${gap} eV 但 DOS(EF) = ${dos.dos_at_fermi} states/eV`, {
          why: '半导体带隙内不应有可观态密度。出现非零 DOS(EF) 通常是展宽过大、k 点不足或自旋/占据设置不一致。',
          fix: '减小展宽、加密 k 点，核对费米能位置。',
        })
    }
  }

  if (c.mullikenNet != null) {
    const ok = Math.abs(c.mullikenNet) <= 0.05
    add('charge_neutrality', 'Mulliken 电荷中性', ok ? 'PASS' : 'WARN',
      `Σq = ${c.mullikenNet} e`, ok ? {} : {
        why: '中性晶胞的总 Mulliken 电荷应接近 0。明显偏离说明背底电荷/占据异常，或体系本带电（需声明）。',
        fix: '确认是否故意设置 charge；否则检查占据与赝势价电子数。',
      })
  }

  // 几何合理性：最短原子间距
  if (lattice && atoms.length >= 2) {
    const md = minPairDistance(lattice, atoms)
    if (md) {
      const rA = COVALENT_RADII[md.pair[0]]
      const rB = COVALENT_RADII[md.pair[1]]
      const sumR = (rA != null && rB != null) ? rA + rB : null
      if (md.minDist < 0.6) {
        add('geometry_sanity', '结构合理性', 'CERTAIN_ERROR', `最短原子间距 ${md.minDist} Å（${md.pair.join('-')}）`, {
          why: '小于 0.6 Å 的原子间距在化学上不可能，通常是坐标单位错（Å 当分数坐标）、超胞重复或原子重叠。',
          fix: '核对 .cell 坐标块与单位，重新建模。',
        })
      } else if (sumR != null && md.minDist < 0.7 * sumR) {
        add('geometry_sanity', '结构合理性', 'CERTAIN_ERROR',
          `最短 ${md.pair.join('-')} = ${md.minDist} Å，< 0.7×(r_i+r_j)=${round(0.7 * sumR, 2)} Å`, {
            why: '键长显著短于共价半径和，意味着原子被强行压在一起，能量与力都不可信。',
            fix: '核对坐标/晶格；若来自掺杂替换，确认没有把两个原子放到同一格点。',
          })
      } else if (sumR != null && md.minDist < 0.85 * sumR) {
        add('geometry_sanity', '结构合理性', 'WARN',
          `最短 ${md.pair.join('-')} = ${md.minDist} Å，偏短（0.85×(r_i+r_j)=${round(0.85 * sumR, 2)} Å）`, {
            why: '明显短于典型共价键，可能源于初始结构不合理或过小的超胞导致周期性自相互作用。',
            fix: '检查初始构型/超胞尺寸；必要时先做一次宽松预优化。',
          })
      } else {
        add('geometry_sanity', '结构合理性', 'PASS', `最短原子间距 ${md.minDist} Å（${md.pair.join('-')}）`)
      }
    }
  }

  // 晶胞漂移（初始 .cell vs 输出）；只有"同一结构"才有比较意义
  if (cell.lattice && c.lattice && cell.positions.length) {
    const vCell = Math.abs(det3(cell.lattice))
    const vOut = c.volume != null ? c.volume : (c.lattice ? Math.abs(det3(c.lattice)) : null)
    const sameAtoms = cell.positions.length === c.atoms.length
    const sameVolume = vCell && vOut ? Math.abs(vCell - vOut) / vOut < 0.1 : false
    if (!sameAtoms || !sameVolume) {
      add('lattice_drift', '晶胞漂移', 'PASS',
        `输入 .cell 与本次运行不是同一结构（${cell.positions.length} 原子/${round(vCell, 1)} Å³ vs `
        + `${c.atoms.length} 原子/${round(vOut, 1)} Å³），跳过该项`)
    } else {
      const drift = [0, 1, 2].map((i) => {
        const a = Math.hypot(...cell.lattice[i])
        const b = Math.hypot(...c.lattice[i])
        return a > 0 ? Math.abs(b - a) / a : 0
      })
      const maxDrift = Math.max(...drift)
      if (maxDrift > 0.05) {
        add('lattice_drift', '晶胞漂移', 'WARN', `弛豫后晶格变化 ${(maxDrift * 100).toFixed(2)}%`, {
          why: '初始结构相对平衡态偏差 >5%：若做过晶胞优化属正常，若固定晶胞计算则说明输入结构与实际态不符。',
          fix: '确认是否开启晶胞优化；固定晶胞时用实验/文献晶格。',
        })
      } else {
        add('lattice_drift', '晶胞漂移', 'PASS', `晶格变化 ${(maxDrift * 100).toFixed(2)}%`)
      }
    }
  }

  return recomputeJob({
    seed: base,
    dir,
    relative: path.relative(process.cwd(), castepPath),
    task,
    formula: formulaOf(counts),
    atoms: nAtoms,
    elements,
    countsByElement: counts,
    files: {
      castep: `${base}.castep`,
      param: fs.existsSync(path.join(dir, `${base}.param`)) ? `${base}.param` : null,
      cell: fs.existsSync(path.join(dir, `${base}.cell`)) ? `${base}.cell` : null,
      bands: fs.existsSync(path.join(dir, `${base}.bands`)) ? `${base}.bands` : null,
      dos: dos ? `${base}.dos.json` : null,
      report: report ? 'report.json' : null,
    },
    metrics: {
      cutoff_ev: cutoff,
      cutoff_requested_ev: c.cutoffRequested,
      kpoint_grid: c.kpointGrid,
      nkpoints: c.nkpoints,
      nbands,
      occupied_bands: nOcc,
      nelectrons: c.nelectrons ?? bands.nelectrons ?? null,
      spin_polarised: c.spinPolarised,
      net_spin: c.netSpin,
      hubbard: c.hubbard,
      scf_cycles: c.scfCycles,
      geom_steps: c.energies.length,
      forces_max: c.forcesMax,
      stress_max: c.stressMax,
      gap_ev: gap,
      gap_type: gapType,
      lattice_a: lattice ? round(Math.hypot(...lattice[0]), 4) : null,
      final_energy_ev: c.finalEnergy,
      mulliken_net: c.mullikenNet,
    },
    counts: {},
    checks,
    read_only: true,
  })
}

/** 依据 checks 重算 counts / verdict / score（联网对照追加判据后调用） */
export function recomputeJob(job) {
  const counts = { PASS: 0, WARN: 0, CERTAIN_ERROR: 0, UNCERTAIN: 0 }
  for (const ch of job.checks || []) counts[ch.verdict] = (counts[ch.verdict] || 0) + 1
  let verdict = 'PASS'
  for (const v of ['CERTAIN_ERROR', 'WARN', 'UNCERTAIN']) {
    if (counts[v] > 0) { verdict = v; break }
  }
  job.counts = counts
  job.verdict = verdict
  job.score = Math.max(0, 100 - counts.CERTAIN_ERROR * 40 - counts.WARN * 10 - counts.UNCERTAIN * 3)
  return job
}


/** 汇总多份审计：整体判定 + 优先级问题清单 */
export function summarize(reports) {
  const counts = { PASS: 0, WARN: 0, CERTAIN_ERROR: 0, UNCERTAIN: 0 }
  const issues = []
  for (const r of reports) {
    counts[r.verdict] += 1
    for (const ch of r.checks) {
      if (ch.verdict !== 'PASS') {
        issues.push({ seed: r.seed, id: ch.id, title: ch.title, verdict: ch.verdict, detail: ch.detail })
      }
    }
  }
  const order = { CERTAIN_ERROR: 0, WARN: 1, UNCERTAIN: 2 }
  issues.sort((a, b) => (order[a.verdict] - order[b.verdict]) || a.seed.localeCompare(b.seed))
  let worst = 'PASS'
  for (const v of ['CERTAIN_ERROR', 'WARN', 'UNCERTAIN']) {
    if (counts[v] > 0) { worst = v; break }
  }
  return { worst, counts, issues: issues.slice(0, 20), total_jobs: reports.length }
}

const ICON = { PASS: '✅', WARN: '⚠️', CERTAIN_ERROR: '❌', UNCERTAIN: '❔' }
const LABEL = { PASS: '通过', WARN: '保留', CERTAIN_ERROR: '不可用', UNCERTAIN: '待定' }

/** Markdown 渲染 */
export function renderReport(report) {
  const lines = []
  lines.push('# MS 计算科学性审计', '')
  lines.push(`- 范围：\`${report.root}\``)
  lines.push(`- 时间：${report.generated_at}`)
  lines.push(`- 样本：${report.jobs.length} 个 .castep（最近修改优先）`)
  lines.push(`- 总体：${ICON[report.summary.worst]} **${LABEL[report.summary.worst]}**`
    + `（不可用 ${report.summary.counts.CERTAIN_ERROR} · 保留 ${report.summary.counts.WARN}`
    + ` · 待定 ${report.summary.counts.UNCERTAIN} · 通过 ${report.summary.counts.PASS}）`, '')
  lines.push('> 只读审计：不写文件、不触发计算、不改状态机。`通过` 仅表示该判据下未发现问题，'
    + '不等于结果已被实验证实。', '')

  report.jobs.forEach((job, idx) => {
    lines.push('---', '', `## ${idx + 1}. \`${job.seed}\` · ${job.task} · ${job.formula || '?'}（${job.atoms ?? '?'} 原子）`)
    lines.push('', `判定：${ICON[job.verdict]} **${LABEL[job.verdict]}**（综合分 ${job.score}/100）`, '')
    for (const ch of job.checks) {
      lines.push(`- ${ICON[ch.verdict]} **${ch.title}**：${ch.detail}`)
      if (ch.why && ch.verdict !== 'PASS') lines.push(`  - 为什么重要：${ch.why}`)
      if (ch.fix && ch.verdict !== 'PASS') lines.push(`  - 建议：${ch.fix}`)
    }
    lines.push('')
  })

  if (report.summary.issues.length) {
    lines.push('---', '', '## 跨样本问题清单（按严重度）', '')
    for (const it of report.summary.issues) {
      lines.push(`- ${ICON[it.verdict]} \`${it.seed}\` · ${it.title}：${it.detail}`)
    }
    lines.push('')
  }

  lines.push('---', '', '## 审计覆盖的判据', '')
  lines.push('- 收敛：SCF 轮数与失败、几何完成标记、残余力/应力、几何步能量单调性')
  lines.push('- 精度：截断能（元素经验下限 + 赝势硬下限）、k 网格 Δk、空带数')
  lines.push('- 前提：自旋极化与磁矩塌缩、DFT+U、交换关联泛函、赝势族一致性')
  lines.push('- 自洽：带隙符号/量级/类型、DOS 积分 vs 电子数、带隙内态密度、Mulliken 电荷中性')
  lines.push('- 结构：最短原子间距（共价半径比）、初始 vs 弛豫晶胞漂移')
  return lines.join('\n')
}

/** 供 status 用的紧凑摘要 */
export function compactSummary(root, limit = 4) {
  const files = listCastepFiles(root).slice(0, limit)
  const reports = []
  for (const f of files) {
    try {
      reports.push(auditJob(f.file))
    } catch {
      // 单个样本失败不影响整体
    }
  }
  const s = summarize(reports)
  return {
    checked: reports.length,
    worst: s.worst,
    counts: s.counts,
    jobs: reports.map((r) => ({
      seed: r.seed,
      verdict: r.verdict,
      score: r.score,
      issues: r.checks.filter((c) => c.verdict !== 'PASS').map((c) => `${c.verdict}:${c.title}`),
    })),
    top_issues: s.issues.slice(0, 5),
    read_only: true,
  }
}
