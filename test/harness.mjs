/**
 * 端到端冒烟测试：用 mock ctx 加载插件，走一遍
 *   结构速览 -> 出方案 -> 错误 hash 拒绝 -> 正确 hash 生成 Perl
 *
 * 用法（Node 20+）：
 *   node test/harness.mjs [input.cif|input.xsd]
 * 默认用本机 my_structure.cif（存在时）；workspace 指向 test/.tmp，避免污染真实 ms_jobs。
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const pluginDir = path.resolve(here, '..')
const tmp = path.join(here, '.tmp')
fs.mkdirSync(tmp, { recursive: true })

const plugin = await import(pathToFileURL(path.join(pluginDir, 'index.js')).href)

const tools = new Map()
const ctx = {
  get(name) {
    if (name === 'tools') {
      return {
        register(def) {
          tools.set(def.name, def)
          return () => tools.delete(def.name)
        },
      }
    }
    if (name === 'web') return null
    return null
  },
  logger: { warn() {}, info() {} },
  effect(fn) {
    fn()
  },
}

plugin.apply(ctx, { workspace: tmp })

function must(cond, msg) {
  if (!cond) throw new Error(`ASSERT: ${msg}`)
}

const input = process.argv[2] || path.join(here, '..', 'examples', 'SrTiO3_4x4x1.cif')
must(fs.existsSync(input), `input exists: ${input}`)

const names = [...tools.keys()].sort()
console.log('registered tools:', names.join(', '))
must(names.includes('ms_plan') && names.includes('ms_script') && names.includes('ms_structure'), 'new tools registered')

// 1) 结构速览
const s1 = await tools.get('ms_structure').execute({ file: input })
must(String(s1.text).includes('结构核对'), 'structure output')
console.log('\n--- ms_structure (head) ---')
console.log(String(s1.text).split('\n').slice(0, 12).join('\n'))

// 2) 出方案
const planRes = await tools.get('ms_plan').execute({
  file: input,
  goal: 'Eu 替代 Sr，目标 6.25%，几何优化 + 能带 + DOS',
  operation: 'substitution',
  host_element: 'Sr',
  dopant: 'Eu',
  concentration: '6.25%',
  tasks: ['geomopt', 'bands', 'dos'],
  quality: 'medium',
})
const planText = String(planRes.text)
must(planText.includes('计算方案'), 'plan markdown')
const hash = /plan_hash：`([0-9a-f]{64})`/.exec(planText)?.[1]
const planId = /计算方案 (p\d{14}-[0-9a-f]{4})/.exec(planText)?.[1]
must(hash && planId, 'plan id/hash present')
console.log('\n--- plan meta ---')
console.log({ planId, hash: hash.slice(0, 16) + '…' })
console.log(planText.split('\n').filter((l) => /超胞|实际|DFT\+U|需要你回答|目标浓度|掺杂位点/.test(l)).slice(0, 12).join('\n'))

// 3) 错误 hash 必须拒绝
let rejected = false
try {
  await tools.get('ms_script').execute({ plan_id: planId, plan_hash: 'deadbeef', approved: true })
} catch (err) {
  rejected = /plan_hash 不匹配/.test(String(err.message))
}
must(rejected, 'wrong hash rejected')

// 4) approved=false 必须拒绝
let rejected2 = false
try {
  await tools.get('ms_script').execute({ plan_id: planId, plan_hash: hash, approved: false })
} catch (err) {
  rejected2 = /未确认/.test(String(err.message))
}
must(rejected2, 'approved=false rejected')

// 5) 正确 hash 生成 Perl
const scriptRes = await tools.get('ms_script').execute({ plan_id: planId, plan_hash: hash, approved: true })
const scriptText = String(scriptRes.text)
const plPath = path.join(tmp, 'ms_jobs', 'plans', planId, 'run_ms.pl')
must(fs.existsSync(plPath), 'run_ms.pl written')
const pl = fs.readFileSync(plPath, 'utf8')
must(pl.startsWith('#!perl'), 'perl shebang')
must(pl.includes('plan_hash'), 'hash embedded')
must(pl.includes('BuildSuperCell'), 'supercell call')
must(pl.includes('HubbardUf') || pl.includes('HubbardUd'), 'U setter')
must(pl.includes('Modules->CASTEP->ChangeSettings'), 'settings call')

console.log('\n--- generated perl (head) ---')
console.log(pl.split('\n').slice(0, 22).join('\n'))
console.log('\n--- generated perl (tail) ---')
console.log(pl.split('\n').slice(-18).join('\n'))
console.log('\nOK: artifacts at', path.dirname(plPath))

// ---------------------------------------------------------------- 场景 2：CIF + 2×1×1 超胞 + 阴离子替位
const cif = path.join(here, '..', 'examples', 'Si_diamond.cif')
if (fs.existsSync(cif)) {
  const r2 = await tools.get('ms_plan').execute({
    file: cif,
    goal: 'Si 位掺 P，每个超胞 1 个，2x1x1 超胞，只做单点',
    operation: 'substitution',
    host_element: 'Si',
    dopant: 'P',
    count: 1,
    supercell: [2, 1, 1],
    tasks: ['energy'],
    quality: 'coarse',
  })
  const t2 = String(r2.text)
  must(t2.includes('2 × 1 × 1'), 'scenario2 supercell shape')
  must(t2.includes('P'), 'scenario2 dopant')
  const h2 = /plan_hash：`([0-9a-f]{64})`/.exec(t2)?.[1]
  const id2 = /计算方案 (p\d{14}-[0-9a-f]{4})/.exec(t2)?.[1]
  must(h2 && id2, 'scenario2 id/hash')
  const r2s = await tools.get('ms_script').execute({ plan_id: id2, plan_hash: h2, approved: true })
  must(String(r2s.text).includes('```perl'), 'scenario2 script')
  const pl2 = fs.readFileSync(path.join(tmp, 'ms_jobs', 'plans', id2, 'run_ms.pl'), 'utf8')
  // 原胞分数坐标必须除以超胞倍数：与 plan.json 里的 sites 对照
  const pj = JSON.parse(fs.readFileSync(path.join(tmp, 'ms_jobs', 'plans', id2, 'plan.json'), 'utf8'))
  const shape2 = pj.construction.shape
  const expected = pj.construction.sites
    .map((s) => `[${s.frac.map((v, i) => Number(Number(v / shape2[i]).toPrecision(12))).join(', ')}]`)
  must(expected.some((e) => pl2.includes(e)), `scenario2 site coords divided by supercell (${expected[0]})`)
  must(!/my \$SUPERCELL = \[1, 1, 1\]/.test(pl2), 'scenario2 supercell literal')
  console.log('\nscenario2 OK', { planId: id2, hash: h2.slice(0, 12) + '…' })
} else {
  console.log('skip scenario2: CIF not found')
}

// ---------------------------------------------------------------- 场景 3：空位 + 电荷告警
let r3
try {
  r3 = await tools.get('ms_plan').execute({
    file: input,
    goal: '去掉一个 Sr 做空位',
    operation: 'vacancy',
    host_element: 'Sr',
    count: 1,
    tasks: ['energy'],
    quality: 'coarse',
  })
} catch (err) {
  if (/没有元素 Sr/.test(String(err.message))) {
    console.log('skip scenario3: input has no Sr')
  } else throw err
}
if (r3) {
  const t3 = String(r3.text)
  must(t3.includes('Q_CHARGE'), 'scenario3 charge question')
  must(t3.includes('Delete'), 'scenario3 steps mention delete')
  const h3 = /plan_hash：`([0-9a-f]{64})`/.exec(t3)?.[1]
  const id3 = /计算方案 (p\d{14}-[0-9a-f]{4})/.exec(t3)?.[1]
  await tools.get('ms_script').execute({ plan_id: id3, plan_hash: h3, approved: true, run_now: true })
  const pl3 = fs.readFileSync(path.join(tmp, 'ms_jobs', 'plans', id3, 'run_ms.pl'), 'utf8')
  must(pl3.includes('$RUN_NOW   = 1;'), 'scenario3 run_now')
  must(pl3.includes('->Delete'), 'scenario3 delete call')
  console.log('scenario3 OK', { planId: id3 })
}

// ---------------------------------------------------------------- 场景 4：改方案 -> hash 变化
const r4 = await tools.get('ms_plan').execute({
  file: input,
  plan_id: planId,
  quality: 'coarse',
})
const t4 = String(r4.text)
const h4 = /plan_hash：`([0-9a-f]{64})`/.exec(t4)?.[1]
must(h4 && h4 !== hash, 'revision changes hash')
must(t4.includes('计算方案 ' + planId), 'revision keeps plan_id')
console.log('scenario4 OK: hash changed')

// ---------------------------------------------------------------- 场景 5：interstitial 缺坐标要明确报错
let rejected3 = false
try {
  await tools.get('ms_plan').execute({ file: input, operation: 'interstitial', dopant: 'F' })
} catch (err) {
  rejected3 = /site_frac/.test(String(err.message))
}
must(rejected3, 'scenario5 interstitial requires site_frac')

// ---------------------------------------------------------------- 场景 6：pristine
const r6 = await tools.get('ms_plan').execute({
  file: input,
  operation: 'pristine',
  tasks: ['energy', 'bands', 'dos'],
  quality: 'coarse',
})
must(String(r6.text).includes('原胞'), 'scenario6 pristine plan')
console.log('scenario5/6 OK')

console.log('\nALL SCENARIOS PASSED')
