/**
 * 方案持久化层。
 *
 * 目录约定（全部相对 workspace，默认 process.cwd()）：
 *   <workspace>/ms_jobs/plans/<plan_id>/plan.json      方案（机器可读，含 hash）
 *   <workspace>/ms_jobs/plans/<plan_id>/plan.md        方案（人可读，给用户检查）
 *   <workspace>/ms_jobs/plans/<plan_id>/run_ms.pl      生成的 MaterialsScript
 *   <workspace>/ms_jobs/plans/<plan_id>/run_steps.md   运行说明
 *   <workspace>/ms_jobs/plans/index.json               方案索引
 *
 * 只有用户确认后（ms_script + 正确 plan_hash）才会写 .pl / run_steps.md；
 * plan.json 在草稿阶段就会落盘，便于改方案时复用 plan_id。
 */

import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

export const MAX_INPUT_BYTES = 24 * 1024 * 1024

const PLUGIN_DIR = path.dirname(fileURLToPath(import.meta.url))

/** 每台机器自己的 workspace（不进 git、不进发布包）；不存在就返回 null */
function localConfigWorkspace() {
  try {
    const raw = fs.readFileSync(path.join(PLUGIN_DIR, 'config.local.json'), 'utf8')
    const json = JSON.parse(raw)
    return json && typeof json.workspace === 'string' ? json.workspace : null
  } catch {
    return null
  }
}

/**
 * workspace 解析顺序：
 *   1. 环境变量 MSWB_WORKSPACE（临时覆盖，CI/多工程最方便）
 *   2. cordis.patch.yml 里的 config.workspace（显式部署配置）
 *   3. 插件目录下的 config.local.json（本机私有配置，gitignore）
 *   4. 当前工作目录
 */
export function workspaceOf(config) {
  const w = process.env.MSWB_WORKSPACE
    || (config && config.workspace)
    || localConfigWorkspace()
    || process.cwd()
  return path.resolve(String(w))
}

export function msRoot(workspace) {
  return path.join(workspace, 'ms_jobs')
}

export function plansRoot(workspace) {
  return path.join(msRoot(workspace), 'plans')
}

export function planDir(workspace, planId) {
  if (!/^[A-Za-z0-9._-]+$/.test(String(planId))) throw new Error(`非法 plan_id: ${planId}`)
  return path.join(plansRoot(workspace), planId)
}

function ensureDir(p) {
  fs.mkdirSync(p, { recursive: true })
}

function sha256File(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex')
}

/**
 * 读取用户给的结构文件。允许绝对路径与相对 workspace/cwd 的路径，
 * 但必须是 .cif / .xsd（或内容能识别），并限制大小。
 */
export function readInputFile(file, workspace) {
  const raw = String(file || '').trim()
  if (!raw) throw new Error('缺少 file：请给 CIF 或 XSD 的路径')
  let abs = raw
  if (!path.isAbsolute(abs)) {
    const candidates = [path.resolve(workspace, raw), path.resolve(process.cwd(), raw)]
    abs = candidates.find((p) => fs.existsSync(p)) || candidates[0]
  }
  abs = path.resolve(abs)
  if (!fs.existsSync(abs)) throw new Error(`文件不存在: ${abs}`)
  const stat = fs.statSync(abs)
  if (!stat.isFile()) throw new Error(`不是普通文件: ${abs}`)
  if (stat.size > MAX_INPUT_BYTES) throw new Error(`文件过大（${stat.size} B > ${MAX_INPUT_BYTES} B）`)
  const buf = fs.readFileSync(abs)
  const text = buf.toString('utf8')
  const ext = path.extname(abs).toLowerCase()
  let format = ext === '.cif' ? 'cif' : ext === '.xsd' ? 'xsd' : null
  if (!format) {
    if (/^\s*data_/i.test(text)) format = 'cif'
    else if (/<XSD\b/i.test(text)) format = 'xsd'
  }
  if (!format) throw new Error(`只支持 .cif / .xsd（收到 ${path.basename(abs)}）`)
  return {
    path: abs,
    abs_path: abs,
    name: path.basename(abs),
    dir: path.dirname(abs),
    format,
    text: text.replace(/^\uFEFF/, ''),
    bytes: stat.size,
    sha256: sha256File(buf),
    mtime: stat.mtime.toISOString(),
  }
}

export function savePlan(workspace, plan, markdown) {
  const dir = planDir(workspace, plan.plan_id)
  ensureDir(dir)
  const json = JSON.stringify(plan, null, 2)
  fs.writeFileSync(path.join(dir, 'plan.json'), json, 'utf8')
  if (markdown) fs.writeFileSync(path.join(dir, 'plan.md'), markdown, 'utf8')
  updateIndex(workspace, plan)
  return dir
}

export function loadPlan(workspace, planId) {
  const dir = planDir(workspace, planId)
  const file = path.join(dir, 'plan.json')
  if (!fs.existsSync(file)) throw new Error(`找不到方案 ${planId}（${file}）`)
  const plan = JSON.parse(fs.readFileSync(file, 'utf8'))
  if (!plan.schema || !plan.hash) throw new Error(`方案文件不完整: ${file}`)
  return plan
}

export function writeArtifacts(workspace, plan, { script, runSteps }) {
  const dir = planDir(workspace, plan.plan_id)
  ensureDir(dir)
  fs.writeFileSync(path.join(dir, 'run_ms.pl'), script, 'utf8')
  fs.writeFileSync(path.join(dir, 'run_steps.md'), runSteps, 'utf8')
  plan.saved = {
    dir,
    script: path.join(dir, 'run_ms.pl'),
    run_steps: path.join(dir, 'run_steps.md'),
    plan_md: path.join(dir, 'plan.md'),
    plan_json: path.join(dir, 'plan.json'),
  }
  fs.writeFileSync(path.join(dir, 'plan.json'), JSON.stringify(plan, null, 2), 'utf8')
  updateIndex(workspace, plan)
  return plan.saved
}

function updateIndex(workspace, plan) {
  const root = plansRoot(workspace)
  ensureDir(root)
  const file = path.join(root, 'index.json')
  let items = []
  try {
    if (fs.existsSync(file)) items = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (!Array.isArray(items)) items = []
  } catch {
    items = []
  }
  const entry = {
    plan_id: plan.plan_id,
    status: plan.status,
    hash: plan.hash,
    updated_at: plan.updated_at,
    goal: plan.goal,
    formula: plan.structure?.formula,
    operation: plan.intent?.operation,
    dopant: plan.intent?.dopant,
    dir: planDir(workspace, plan.plan_id),
  }
  const idx = items.findIndex((x) => x.plan_id === plan.plan_id)
  if (idx >= 0) items[idx] = entry
  else items.push(entry)
  const json = JSON.stringify(items.slice(-200), null, 2)
  fs.writeFileSync(`${file}.tmp`, json, 'utf8')
  fs.renameSync(`${file}.tmp`, file)
}

export function listPlans(workspace, limit = 20) {
  const root = plansRoot(workspace)
  const out = []
  if (!fs.existsSync(root)) return out
  for (const name of fs.readdirSync(root)) {
    if (name === 'index.json' || name.startsWith('.')) continue
    const f = path.join(root, name, 'plan.json')
    if (!fs.existsSync(f)) continue
    try {
      const p = JSON.parse(fs.readFileSync(f, 'utf8'))
      out.push({
        plan_id: p.plan_id,
        status: p.status,
        hash: p.hash,
        updated_at: p.updated_at,
        goal: p.goal,
        formula: p.structure?.formula,
        operation: p.intent?.operation,
        dopant: p.intent?.dopant,
        has_script: fs.existsSync(path.join(root, name, 'run_ms.pl')),
      })
    } catch {
      // 单个坏文件不影响列表
    }
  }
  out.sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)))
  return out.slice(0, Math.max(1, Math.min(Number(limit) || 20, 100)))
}

export function plansDirectory(workspace) {
  return plansRoot(workspace)
}
