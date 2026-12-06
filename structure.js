/**
 * 结构读取与几何分析（纯 Node 内置模块，无第三方依赖）。
 *
 * 支持两类输入：
 *   - CIF（晶体学信息文件）：晶胞参数 + 对称操作 + 原子分数坐标；
 *   - XSD（Materials Studio 3D 结构文档，XML）：SpaceGroup 晶胞向量/对称操作 + Atom3d。
 *
 * 目标不是做完整的晶体学库，而是为"建模方案"提供可靠的基础量：
 *   晶胞、化学式、Z、密度、最短原子间距、可替位元素的对称不等价位点（按近邻指纹聚类）、
 *   超胞尺寸与可达掺杂浓度。
 *
 * 约定：坐标一律用分数坐标 [x,y,z]；晶格矩阵按行存 a/b/c 向量。
 */

import { COVALENT_RADII } from './science.js'

const ANGSTROM_PER_BOHR = 0.529177210903
const AMU_PER_A3_TO_G_CM3 = 1.66053906660

// 常见元素的相对原子质量（覆盖到 Z=103，够用；未知元素回退 0 并在 warnings 里说明）
const ATOMIC_MASS = {
  H: 1.008, He: 4.0026, Li: 6.94, Be: 9.0122, B: 10.81, C: 12.011, N: 14.007, O: 15.999,
  F: 18.998, Ne: 20.18, Na: 22.99, Mg: 24.305, Al: 26.982, Si: 28.085, P: 30.974,
  S: 32.06, Cl: 35.45, Ar: 39.948, K: 39.098, Ca: 40.078, Sc: 44.956, Ti: 47.867,
  V: 50.942, Cr: 51.996, Mn: 54.938, Fe: 55.845, Co: 58.933, Ni: 58.693, Cu: 63.546,
  Zn: 65.38, Ga: 69.723, Ge: 72.63, As: 74.922, Se: 78.971, Br: 79.904, Kr: 83.798,
  Rb: 85.468, Sr: 87.62, Y: 88.906, Zr: 91.224, Nb: 92.906, Mo: 95.95, Tc: 98, Ru: 101.07,
  Rh: 102.91, Pd: 106.42, Ag: 107.87, Cd: 112.41, In: 114.82, Sn: 118.71, Sb: 121.76,
  Te: 127.6, I: 126.9, Xe: 131.29, Cs: 132.91, Ba: 137.33, La: 138.91, Ce: 140.12,
  Pr: 140.91, Nd: 144.24, Pm: 145, Sm: 150.36, Eu: 151.96, Gd: 157.25, Tb: 158.93,
  Dy: 162.5, Ho: 164.93, Er: 167.26, Tm: 168.93, Yb: 173.05, Lu: 174.97, Hf: 178.49,
  Ta: 180.95, W: 183.84, Re: 186.21, Os: 190.23, Ir: 192.22, Pt: 195.08, Au: 196.97,
  Hg: 200.59, Tl: 204.38, Pb: 207.2, Bi: 208.98, Po: 209, At: 210, Rn: 222, Fr: 223,
  Ra: 226, Ac: 227, Th: 232.04, Pa: 231.04, U: 238.03,
}

const ELEMENT_RE = /^[A-Z][a-z]?$/

export function isElementSymbol(s) {
  return typeof s === 'string' && ELEMENT_RE.test(s)
}

/** "Eu3+" / "EU" / "Si1" -> "Eu" / "Eu" / "Si"（无法识别返回 ''） */
export function cleanElement(token) {
  const letters = String(token || '').replace(/[^A-Za-z]/g, '')
  if (!letters) return ''
  const guess = letters.slice(0, 2)
  const cand = guess[0].toUpperCase() + guess.slice(1).toLowerCase()
  if (isElementSymbol(cand)) return cand
  const one = letters[0].toUpperCase()
  return isElementSymbol(one) ? one : ''
}

// 常见形式电荷（只用于估算电价平衡；不是计算输入）
const FORMAL_VALENCE = {
  H: 1, Li: 1, Na: 1, K: 1, Rb: 1, Cs: 1,
  Be: 2, Mg: 2, Ca: 2, Sr: 2, Ba: 2, Ra: 2,
  Sc: 3, Y: 3, La: 3, Ce: 3, Pr: 3, Nd: 3, Pm: 3, Sm: 3, Eu: 3, Gd: 3, Tb: 3,
  Dy: 3, Ho: 3, Er: 3, Tm: 3, Yb: 3, Lu: 3, Al: 3, Ga: 3, In: 3, Tl: 3, Bi: 3, Cr: 3, Fe: 3,
  Ti: 4, Zr: 4, Hf: 4, Si: 4, Ge: 4, Sn: 4, Pb: 4, C: 4, V: 5, Nb: 5, Ta: 5, P: 5, As: 5,
  Sb: 5, N: -3, O: -2, S: -2, Se: -2, Te: -2, F: -1, Cl: -1, Br: -1, I: -1,
  Zn: 2, Cd: 2, Hg: 2, Cu: 2, Ni: 2, Co: 2, Mn: 2, U: 4, Th: 4,
}

export function formalValence(el) {
  return Object.prototype.hasOwnProperty.call(FORMAL_VALENCE, el) ? FORMAL_VALENCE[el] : null
}

// ---------------------------------------------------------------- 基础数学

export function dot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

export function cross(a, b) {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

export function norm(a) {
  return Math.sqrt(dot(a, a))
}

function sub(a, b) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

export function fracToCart(lattice, f) {
  return [
    f[0] * lattice[0][0] + f[1] * lattice[1][0] + f[2] * lattice[2][0],
    f[0] * lattice[0][1] + f[1] * lattice[1][1] + f[2] * lattice[2][1],
    f[0] * lattice[0][2] + f[1] * lattice[1][2] + f[2] * lattice[2][2],
  ]
}

export function cartToFrac(lattice, p) {
  // 解 [x y z] = f · L，L 行向量；用克拉默法则
  const det = dot(lattice[0], cross(lattice[1], lattice[2]))
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) throw new Error('晶格矩阵奇异，无法换算分数坐标')
  const bc = cross(lattice[1], lattice[2])
  const ca = cross(lattice[2], lattice[0])
  const ab = cross(lattice[0], lattice[1])
  return [dot(p, bc) / det, dot(p, ca) / det, dot(p, ab) / det]
}

export function wrapFrac(f) {
  return f.map((v) => {
    const w = v - Math.floor(v)
    return w > 1 - 1e-9 ? 0 : w
  })
}

export function cellVolume(lattice) {
  return Math.abs(dot(lattice[0], cross(lattice[1], lattice[2])))
}

/** 最小镜像距离（正交/斜晶胞通用，足够近邻判断） */
export function distancePBC(lattice, fa, fb) {
  let best = Infinity
  for (let i = -1; i <= 1; i += 1) {
    for (let j = -1; j <= 1; j += 1) {
      for (let k = -1; k <= 1; k += 1) {
        const d = fracToCart(lattice, [
          fa[0] - fb[0] + i,
          fa[1] - fb[1] + j,
          fa[2] - fb[2] + k,
        ])
        const r = norm(d)
        if (r < best) best = r
      }
    }
  }
  return best
}

export function latticeParams(lattice) {
  const a = norm(lattice[0])
  const b = norm(lattice[1])
  const c = norm(lattice[2])
  const clamp = (x) => Math.max(-1, Math.min(1, x))
  const alpha = (Math.acos(clamp(dot(lattice[1], lattice[2]) / (b * c))) * 180) / Math.PI
  const beta = (Math.acos(clamp(dot(lattice[0], lattice[2]) / (a * c))) * 180) / Math.PI
  const gamma = (Math.acos(clamp(dot(lattice[0], lattice[1]) / (a * b))) * 180) / Math.PI
  return {
    a: round(a, 5), b: round(b, 5), c: round(c, 5),
    alpha: round(alpha, 3), beta: round(beta, 3), gamma: round(gamma, 3),
  }
}

function round(x, n = 4) {
  return Number.isFinite(x) ? Number(x.toFixed(n)) : null
}

// ---------------------------------------------------------------- 数值/符号解析

/** 处理 CIF 的 "5.4307(2)"、"0.25"、".5"、"-" */
export function parseCifNumber(raw) {
  if (raw == null) return null
  const s = String(raw).trim()
  if (!s || s === '.' || s === '?') return null
  const m = /^([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)(?:\(\d+\))?$/.exec(s)
  if (m) return Number(m[1])
  const f = /^([-+]?\d+)\/(\d+)$/.exec(s)
  if (f) return Number(f[1]) / Number(f[2])
  return null
}

function parseCifLine(line) {
  const out = []
  let cur = ''
  let quote = null
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]
    if (quote) {
      if (ch === quote) {
        if (line[i + 1] === quote) { cur += quote; i += 1 } else { quote = null }
      } else cur += ch
    } else if (ch === '"' || ch === "'") {
      quote = ch
    } else if (/\s/.test(ch)) {
      if (cur) { out.push(cur); cur = '' }
    } else cur += ch
  }
  if (cur) out.push(cur)
  return out
}

/** CIF 对称操作字符串 -> {r:[9], t:[3]}：支持 "-x+1/2,y,-z"、"1/2+x"、"x-y" */
export function parseSymOp(text) {
  const parts = String(text).trim().split(',')
  if (parts.length !== 3) return null
  const r = [0, 0, 0, 0, 0, 0, 0, 0, 0]
  const t = [0, 0, 0]
  for (let row = 0; row < 3; row += 1) {
    const expr = parts[row].replace(/\s+/g, '').toLowerCase()
    const terms = expr.match(/[+-]?[^+-]+/g) || []
    for (const termRaw of terms) {
      let term = termRaw
      let sign = 1
      if (term.startsWith('+')) term = term.slice(1)
      else if (term.startsWith('-')) { sign = -1; term = term.slice(1) }
      if (!term) continue
      if (/[xyz]/.test(term)) {
        const m = /^([0-9.]*)([xyz])$/.exec(term)
        if (!m) return null
        let coef = sign
        if (m[1] !== '') coef *= Number(m[1])
        const col = 'xyz'.indexOf(m[2])
        r[row * 3 + col] += coef
      } else {
        const v = parseCifNumber(term)
        if (v == null) return null
        t[row] += sign * v
      }
    }
  }
  return { r, t }
}

// ---------------------------------------------------------------- CIF 解析

export function parseCif(text, filename = 'input.cif') {
  const lines = String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/)
  const items = new Map()
  const loops = []
  const warnings = []
  let i = 0
  while (i < lines.length) {
    let line = lines[i].trim()
    if (!line || line.startsWith('#')) { i += 1; continue }
    if (/^data_/i.test(line)) { i += 1; continue }
    if (/^save_/i.test(line) || /^stop_?$/i.test(line)) { i += 1; continue }
    if (/^loop_/i.test(line)) {
      i += 1
      const headers = []
      while (i < lines.length && lines[i].trim().startsWith('_')) {
        headers.push(lines[i].trim().split(/\s+/)[0].toLowerCase())
        i += 1
      }
      const rows = []
      while (i < lines.length) {
        const row = lines[i].trim()
        if (!row || row.startsWith('#')) { i += 1; continue }
        if (row.startsWith('_') || /^loop_/i.test(row) || /^data_/i.test(row) || /^save_/i.test(row)) break
        if (row.startsWith(';')) { // 多行文本字段：跳过到分号结束
          i += 1
          while (i < lines.length && !lines[i].startsWith(';')) i += 1
          i += 1
          continue
        }
        const vals = parseCifLine(row)
        if (vals.length) rows.push(vals)
        i += 1
      }
      loops.push({ headers, rows })
      continue
    }
    if (line.startsWith('_')) {
      const sp = line.search(/\s/)
      const key = (sp === -1 ? line : line.slice(0, sp)).toLowerCase()
      let value = sp === -1 ? '' : line.slice(sp + 1).trim()
      if (value.startsWith(';')) {
        i += 1
        const buf = []
        while (i < lines.length && !lines[i].startsWith(';')) { buf.push(lines[i]); i += 1 }
        value = buf.join('\n')
      } else if (/^['"]/.test(value)) {
        value = parseCifLine(value)[0] ?? ''
      }
      items.set(key, value)
      i += 1
      continue
    }
    i += 1
  }

  const get = (...keys) => {
    for (const k of keys) if (items.has(k)) return items.get(k)
    return null
  }
  const cellA = parseCifNumber(get('_cell_length_a'))
  const cellB = parseCifNumber(get('_cell_length_b'))
  const cellC = parseCifNumber(get('_cell_length_c'))
  const alpha = parseCifNumber(get('_cell_angle_alpha')) ?? 90
  const beta = parseCifNumber(get('_cell_angle_beta')) ?? 90
  const gamma = parseCifNumber(get('_cell_angle_gamma')) ?? 90
  if (!cellA || !cellB || !cellC) throw new Error('CIF 缺少晶胞参数（_cell_length_a/b/c）')

  const lattice = latticeFromParams(cellA, cellB, cellC, alpha, beta, gamma)
  const symName = get('_symmetry_space_group_name_h-m', '_space_group_name_h-m_alt', '_space_group_name_h-m') || 'P 1'
  const itNumber = parseCifNumber(get('_symmetry_int_tables_number', '_space_group_it_number'))

  let ops = []
  for (const lp of loops) {
    const idx = lp.headers.findIndex((h) => h === '_symmetry_equiv_pos_as_xyz' || h === '_space_group_symop_operation_xyz' || h === '_symmetry_equiv_pos_as_xyz_')
    if (idx >= 0) {
      for (const row of lp.rows) {
        const parsed = parseSymOp(row[idx])
        if (parsed) ops.push(parsed)
      }
    }
  }
  if (!ops.length) ops = [{ r: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, 0] }]
  if (ops.length === 1 && !/p\s*1/i.test(symName)) {
    warnings.push(`CIF 声明空间群 ${symName}，但没有 _symmetry_equiv_pos_as_xyz；按 P1 处理（原子数可能只是不对称单元）。`)
  }

  const atomLoop = loops.find((lp) => lp.headers.includes('_atom_site_fract_x') || lp.headers.includes('_atom_site_cartn_x'))
  if (!atomLoop) throw new Error('CIF 里没有 _atom_site 原子坐标循环')
  const col = (name) => atomLoop.headers.indexOf(name)
  const cx = col('_atom_site_fract_x')
  const cy = col('_atom_site_fract_y')
  const cz = col('_atom_site_fract_z')
  const ccx = col('_atom_site_cartn_x')
  const ccy = col('_atom_site_cartn_y')
  const ccz = col('_atom_site_cartn_z')
  const cType = col('_atom_site_type_symbol')
  const cLabel = col('_atom_site_label')
  const cOcc = col('_atom_site_occupancy')
  const isCart = cx < 0 && ccx >= 0

  const asym = []
  for (const row of atomLoop.rows) {
    const label = (cLabel >= 0 ? row[cLabel] : '') || ''
    let element = cType >= 0 ? cleanElement(row[cType]) : ''
    if (!element) element = cleanElement(label)
    if (!isElementSymbol(element)) {
      warnings.push(`跳过无法识别元素的原子行：${row.join(' ')}`)
      continue
    }
    const occ = cOcc >= 0 ? parseCifNumber(row[cOcc]) : 1
    if (occ != null && occ <= 0.0001) continue
    let frac
    if (isCart) {
      const p = [parseCifNumber(row[ccx]), parseCifNumber(row[ccy]), parseCifNumber(row[ccz])]
      if (p.some((v) => v == null)) { warnings.push(`原子 ${label || element} 的笛卡尔坐标不完整，已跳过`); continue }
      frac = cartToFrac(lattice, p)
    } else {
      const p = [parseCifNumber(row[cx]), parseCifNumber(row[cy]), parseCifNumber(row[cz])]
      if (p.some((v) => v == null)) { warnings.push(`原子 ${label || element} 的分数坐标不完整，已跳过`); continue }
      frac = p
    }
    if (occ != null && occ < 0.999) {
      warnings.push(`原子 ${label || element} 占位 ${occ}（无序/部分占位）；方案里按满占位处理，需人工确认。`)
    }
    asym.push({ label: label || `${element}${asym.length + 1}`, element, frac: wrapFrac(frac), occupancy: occ ?? 1 })
  }
  if (!asym.length) throw new Error('CIF 里没有解析出任何原子')

  return finalize({ format: 'cif', filename, lattice, symmetry: { name: symName, itNumber, ops }, asym, warnings })
}

export function latticeFromParams(a, b, c, alpha, beta, gamma) {
  const ar = (alpha * Math.PI) / 180
  const br = (beta * Math.PI) / 180
  const gr = (gamma * Math.PI) / 180
  const ca = Math.cos(ar)
  const cb = Math.cos(br)
  const cg = Math.cos(gr)
  const sg = Math.sin(gr)
  const va = [a, 0, 0]
  const vb = [b * cg, b * sg, 0]
  const cx = c * cb
  const cy = (c * (ca - cb * cg)) / (sg || 1e-12)
  const cz2 = c * c - cx * cx - cy * cy
  const cz = Math.sqrt(Math.max(0, cz2))
  return [va, vb, [cx, cy, cz]]
}

// ---------------------------------------------------------------- XSD 解析

function attrsOf(tag) {
  const out = {}
  const re = /([A-Za-z_][\w:.-]*)\s*=\s*"([^"]*)"/g
  let m
  while ((m = re.exec(tag))) out[m[1]] = m[2]
  return out
}

function parseVec3(s) {
  const v = String(s || '').split(',').map((x) => Number(x.trim()))
  return v.length === 3 && v.every((x) => Number.isFinite(x)) ? v : null
}

/**
 * XSD 的 Operators 属性：每组 12 个数，按 **3 行 × 4 列** 存：
 *   [r11,r12,r13,t1,  r21,r22,r23,t2,  r31,r32,r33,t3]
 * 即每行 3 个旋转分量 + 该行的平移分量。已用 4 个空间群对照验证：
 *   Si（Fd-3m, 192 ops）-> 8 原子 / 2.352 Å；Al2O3（R-3c, 36 ops）-> 30 原子 / 1.856 Å；
 *   FAU（Fd-3, 96 ops）-> 576 原子 / 1.611 Å；Fe（Im-3m）-> 2 原子 / 2.482 Å。
 */
function parseXsdOperators(text) {
  if (!text) return []
  const ops = []
  for (const chunk of String(text).split(':')) {
    const n = chunk.split(',').map((x) => Number(x.trim()))
    if (n.length !== 12 || !n.every((x) => Number.isFinite(x))) continue
    ops.push({
      r: [n[0], n[1], n[2], n[4], n[5], n[6], n[8], n[9], n[10]],
      t: [n[3], n[7], n[11]],
    })
  }
  return ops
}

export function parseXsd(text, filename = 'input.xsd') {
  const src = String(text || '').replace(/^\uFEFF/, '')
  if (!/<XSD\b/i.test(src)) throw new Error('不是 Materials Studio XSD（根元素应为 <XSD>）')
  const warnings = []

  const sgMatch = /<SpaceGroup\b[^>]*>|<SpaceGroup\b[^>]*\/>/i.exec(src)
  if (!sgMatch) throw new Error('XSD 里没有 <SpaceGroup>：可能是分子（非周期）结构，本插件只处理 3D 周期晶体')
  const sg = attrsOf(sgMatch[0])
  const va = parseVec3(sg.AVector)
  const vb = parseVec3(sg.BVector)
  const vc = parseVec3(sg.CVector)
  if (!va || !vb || !vc) throw new Error('XSD 的 SpaceGroup 缺少 AVector/BVector/CVector，无法确定晶胞')
  const lattice = [va, vb, vc]
  const symmetry = {
    name: sg.GroupName || sg.Name || 'P1',
    itNumber: sg.ITNumber ? Number(sg.ITNumber) : null,
    ops: parseXsdOperators(sg.Operators),
    centering: sg.Centering || null,
    latticeType: sg.Lattice || null,
  }
  if (!symmetry.ops.length) symmetry.ops = [{ r: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, 0] }]

  const atoms = []
  const seenIds = new Set()
  const re = /<Atom3d\b([^>]*?)(\/?)>/g
  let m
  while ((m = re.exec(src))) {
    const a = attrsOf(m[1])
    if (a.ImageOf) continue // 对称生成的镜像，展开时再生成
    if (a.ID && seenIds.has(a.ID)) continue
    if (a.ID) seenIds.add(a.ID)
    const comp = (a.Components || a.Component || '').split(/[,\s]+/).filter(Boolean)[0] || ''
    const element = cleanElement(comp)
    if (!isElementSymbol(element)) continue
    const xyz = a.XYZ ? a.XYZ.split(',').map((x) => Number(x)) : [0, 0, 0]
    if (xyz.length !== 3 || xyz.some((x) => !Number.isFinite(x))) {
      warnings.push(`Atom3d ${a.Name || a.ID || ''} 的 XYZ 无法解析，按 (0,0,0) 处理`)
      xyz[0] = 0; xyz[1] = 0; xyz[2] = 0
    }
    atoms.push({
      label: a.Name || `${element}${atoms.length + 1}`,
      element,
      frac: wrapFrac(xyz),
      occupancy: 1,
      id: a.ID || null,
    })
  }
  if (!atoms.length) throw new Error('XSD 里没有解析出任何 Atom3d 原子')
  if (/<GrowthFace\b/i.test(src) || /<BuildSurface\b/i.test(src)) {
    warnings.push('XSD 含表面/生长面信息；超胞与 k 点按 3D 周期处理，若实际是 slab 请人工确认真空层与偶极修正。')
  }
  return finalize({ format: 'xsd', filename, lattice, symmetry, asym: atoms, warnings })
}

// ---------------------------------------------------------------- 对称展开与汇总

function applyOp(op, f) {
  const r = op.r
  const t = op.t
  return [
    r[0] * f[0] + r[1] * f[1] + r[2] * f[2] + t[0],
    r[3] * f[0] + r[4] * f[1] + r[5] * f[2] + t[1],
    r[6] * f[0] + r[7] * f[1] + r[8] * f[2] + t[2],
  ]
}

export function expandSymmetry(lattice, asym, ops) {
  const out = []
  const seen = []
  for (const a of asym) {
    for (const op of ops) {
      const frac = wrapFrac(applyOp(op, a.frac))
      const cart = fracToCart(lattice, frac)
      let dup = false
      for (const s of seen) {
        if (Math.abs(s[0] - cart[0]) < 0.02 && Math.abs(s[1] - cart[1]) < 0.02 && Math.abs(s[2] - cart[2]) < 0.02) {
          dup = true
          break
        }
      }
      if (dup) continue
      seen.push(cart)
      out.push({ label: a.label, element: a.element, frac, cart, occupancy: a.occupancy ?? 1 })
    }
  }
  return out
}

function hillFormula(counts) {
  const els = Object.keys(counts).filter((e) => counts[e] > 0)
  const order = []
  if (counts.C) order.push('C')
  if (counts.H) order.push('H')
  for (const e of els.sort()) if (!order.includes(e)) order.push(e)
  return order.map((e) => (counts[e] === 1 ? e : `${e}${counts[e]}`)).join('')
}

function finalize({ format, filename, lattice, symmetry, asym, warnings }) {
  const atoms = expandSymmetry(lattice, asym, symmetry.ops)
  const counts = {}
  let mass = 0
  for (const a of atoms) {
    counts[a.element] = (counts[a.element] || 0) + 1
    mass += ATOMIC_MASS[a.element] || 0
  }
  for (const a of atoms) if (!ATOMIC_MASS[a.element]) warnings.push(`缺少元素 ${a.element} 的原子质量，密度估算不含它`)
  const volume = cellVolume(lattice)
  const z = asym.length ? atoms.length / asym.length : 1
  const min = minPairDistance(lattice, atoms)
  const formulaText = hillFormula(counts)
  const anions = new Set(['O', 'N', 'F', 'Cl', 'Br', 'I', 'S', 'Se', 'Te'])
  const display = Object.keys(counts)
    .sort((x, y) => {
      const ax = anions.has(x) ? 1 : 0
      const ay = anions.has(y) ? 1 : 0
      return (ax - ay) || (counts[y] - counts[x]) || x.localeCompare(y)
    })
    .map((e) => `${e}${counts[e] > 1 ? counts[e] : ''}`).join('')
  return {
    format,
    filename,
    lattice,
    latticeParams: latticeParams(lattice),
    symmetry: {
      name: symmetry.name,
      itNumber: symmetry.itNumber,
      nOps: symmetry.ops.length,
      centering: symmetry.centering || null,
      latticeType: symmetry.latticeType || null,
    },
    asym,
    atoms,
    counts,
    formula: {
      text: formulaText,
      display,
      counts,
      mass,
      z: round(z, 3),
    },
    volume: round(volume, 4),
    density: volume > 0 ? round((mass / volume) * AMU_PER_A3_TO_G_CM3, 4) : null,
    minDistance: min,
    warnings: [...new Set(warnings)],
  }
}

function minPairDistance(lattice, atoms) {
  let best = { value: null, pair: null }
  const n = atoms.length
  for (let i = 0; i < n; i += 1) {
    for (let j = i + 1; j < n; j += 1) {
      const d = distancePBC(lattice, atoms[i].frac, atoms[j].frac)
      if (d > 0.05 && (best.value == null || d < best.value)) {
        best = { value: round(d, 4), pair: [atoms[i].label, atoms[j].label] }
      }
    }
  }
  return best
}

// ---------------------------------------------------------------- 位点分析

function covalentRadius(el) {
  return COVALENT_RADII[el] || 1.5
}

/** 近邻：距离 < (r_i + r_j) * 1.2，最多取 16 个 */
export function neighborsOf(struct, index, scale = 1.2) {
  const atom = struct.atoms[index]
  const out = []
  for (let j = 0; j < struct.atoms.length; j += 1) {
    if (j === index) continue
    const b = struct.atoms[j]
    const cutoff = (covalentRadius(atom.element) + covalentRadius(b.element)) * scale
    const d = distancePBC(struct.lattice, atom.frac, b.frac)
    if (d > 0.2 && d <= cutoff) out.push({ index: j, element: b.element, distance: d })
  }
  out.sort((x, y) => x.distance - y.distance)
  return out.slice(0, 16)
}

const ANIONS = new Set(['O', 'N', 'F', 'Cl', 'Br', 'I', 'S', 'Se', 'Te'])

/**
 * 把某元素的所有位点按"近邻距离谱"聚成对称不等价类。
 * 离子晶体里只数异号离子（阳离子数阴离子、阴离子数阳离子），
 * 这样"配位数"才是化学上常说的那个数；金属体系没有阴离子，退回全部近邻。
 */
export function siteClasses(struct, element, opts = {}) {
  const indices = []
  for (let i = 0; i < struct.atoms.length; i += 1) if (struct.atoms[i].element === element) indices.push(i)
  if (!indices.length) return { element, total: 0, classes: [], sites: [] }

  const hasAnions = Object.keys(struct.counts).some((el) => ANIONS.has(el))
  const selfIsAnion = ANIONS.has(element)

  const sites = indices.map((i) => {
    let nb = neighborsOf(struct, i, opts.neighborScale ?? 1.2)
    if (hasAnions) {
      const opposite = nb.filter((x) => ANIONS.has(x.element) !== selfIsAnion)
      if (opposite.length) nb = opposite
    }
    const histogram = {}
    for (const x of nb) histogram[x.element] = (histogram[x.element] || 0) + 1
    return {
      index: i,
      label: struct.atoms[i].label,
      frac: struct.atoms[i].frac.map((v) => round(v, 6)),
      coordination: nb.length,
      neighbors: nb.slice(0, 12).map((x) => ({ element: x.element, distance: round(x.distance, 3) })),
      histogram,
      distances: nb.slice(0, 12).map((x) => x.distance).sort((a, b) => a - b),
    }
  })

  const classes = []
  for (const site of sites) {
    let cls = classes.find((c) => sameSiteClass(c.sites[0], site, opts.tolerance ?? 0.08))
    if (!cls) {
      cls = { id: classes.length, sites: [] }
      classes.push(cls)
    }
    cls.sites.push(site)
  }
  return {
    element,
    total: indices.length,
    classes: classes.map((c) => {
      const s = c.sites[0]
      return {
        class_id: c.id,
        multiplicity: c.sites.length,
        coordination: s.coordination,
        neighbor_elements: Object.keys(s.histogram).sort()
          .map((e) => `${e}${s.histogram[e]}`).join(' '),
        mean_neighbor_distance: round(
          s.distances.reduce((a, b) => a + b, 0) / Math.max(1, s.distances.length), 3,
        ),
        example_label: s.label,
        example_frac: s.frac,
        site_indices: c.sites.map((x) => x.index),
        site_labels: c.sites.map((x) => x.label),
      }
    }),
    sites,
  }
}

/**
 * 只用"近邻距离谱"判定同类：输入结构可能已经含掺杂原子，
 * 若把近邻元素组成也纳入判据，会把"离杂质近的同类位点"拆成假类。
 * 元素组成只作为类描述信息展示，不参与聚类。
 */
function sameSiteClass(a, b, tol) {
  if (a.distances.length !== b.distances.length) return false
  for (let i = 0; i < a.distances.length; i += 1) {
    if (Math.abs(a.distances[i] - b.distances[i]) > tol) return false
  }
  return true
}

// ---------------------------------------------------------------- 超胞与浓度

/**
 * 枚举超胞形状，给出可达掺杂浓度。
 * @param {object} struct
 * @param {number} target 目标原子分数（0–1，按 host 位点数计）
 * @param {object} opts {maxMultiplier=4, maxAtoms=400, hostElement}
 */
export function supercellOptions(struct, target, opts = {}) {
  const hostElement = opts.hostElement
  const maxMul = opts.maxMultiplier ?? 4
  const maxAtoms = opts.maxAtoms ?? 400
  const cellHost = hostElement ? (struct.counts[hostElement] || 0) : struct.atoms.length
  if (!cellHost) return { hostElement, options: [], note: `结构里没有 ${hostElement}` }
  const options = []
  for (let na = 1; na <= maxMul; na += 1) {
    for (let nb = 1; nb <= maxMul; nb += 1) {
      for (let nc = 1; nc <= maxMul; nc += 1) {
        const mult = na * nb * nc
        const nAtoms = struct.atoms.length * mult
        if (nAtoms > maxAtoms) continue
        const nHost = cellHost * mult
        let nDop = Math.round((target || 0) * nHost)
        nDop = Math.max(1, Math.min(nHost, nDop))
        const achieved = nDop / nHost
        const err = target > 0 ? Math.abs(achieved - target) / target : 0
        options.push({
          shape: [na, nb, nc],
          multiplier: mult,
          n_atoms: nAtoms,
          n_host_sites: nHost,
          n_dopants: nDop,
          achieved_fraction: achieved,
          achieved_percent: round(achieved * 100, 4),
          rel_error: round(err, 4),
        })
      }
    }
  }
  options.sort((x, y) => (x.rel_error - y.rel_error) || (x.n_atoms - y.n_atoms))
  return { hostElement, cell_host_sites: cellHost, options }
}

/**
 * 贪心选位点：把 n 个替位尽量分散（最大化与已选位点的最小距离），
 * 同时优先覆盖不同的不等价类，避免所有掺杂挤在一个类里。
 */
export function selectSites(struct, hostElement, n, opts = {}) {
  const info = siteClasses(struct, hostElement, opts)
  if (!info.total) throw new Error(`结构里没有 ${hostElement} 位点可选`)
  const count = Math.max(1, Math.min(n, info.total))
  const classes = info.classes.slice().sort((a, b) => b.multiplicity - a.multiplicity)
  const chosen = []
  const used = new Set()

  const addSite = (idx) => {
    used.add(idx)
    chosen.push({ index: idx, class_id: classes.find((c) => c.site_indices.includes(idx))?.class_id ?? null })
  }

  // 1) 每个类先取一个（用户指定 class 时只从该类取）
  const pool = opts.classId != null ? classes.filter((c) => c.class_id === opts.classId) : classes
  for (const cls of pool) {
    if (chosen.length >= count) break
    addSite(cls.site_indices[0])
  }
  // 2) 剩余名额：全局最远点贪心（同类的其余位点参与）
  const candidates = opts.classId != null
    ? pool.flatMap((c) => c.site_indices)
    : info.sites.map((s) => s.index)
  while (chosen.length < count) {
    let best = null
    for (const idx of candidates) {
      if (used.has(idx)) continue
      let dmin = Infinity
      for (const c of chosen) dmin = Math.min(dmin, distancePBC(struct.lattice, struct.atoms[idx].frac, struct.atoms[c.index].frac))
      if (!best || dmin > best.dmin) best = { idx, dmin }
    }
    if (!best) break
    addSite(best.idx)
  }

  return {
    element: hostElement,
    requested: count,
    selected: chosen.map((c) => ({
      index: c.index,
      label: struct.atoms[c.index].label,
      frac: struct.atoms[c.index].frac.map((v) => round(v, 6)),
      class_id: c.class_id,
    })),
    classes: info.classes,
    total_sites: info.total,
  }
}

// ---------------------------------------------------------------- 杂项

export function describeStructure(struct) {
  return {
    format: struct.format,
    filename: struct.filename,
    formula: struct.formula.display,
    counts: struct.counts,
    cell: struct.latticeParams,
    volume_A3: struct.volume,
    density_g_cm3: struct.density,
    symmetry: struct.symmetry,
    atoms_in_cell: struct.atoms.length,
    atoms_in_input: struct.asym.length,
    min_distance_A: struct.minDistance,
    warnings: struct.warnings,
  }
}

export { ATOMIC_MASS, FORMAL_VALENCE, ANGSTROM_PER_BOHR }
