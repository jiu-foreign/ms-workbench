/**
 * MaterialsScript（Perl）生成层。
 *
 * 目标：生成一份可直接在 Materials Studio 2023 的 Tools > Run Script 里跑的脚本。
 * 约定：
 *   - 脚本正文只用 ASCII（英文提示），避免 MS Perl 在中文 Windows 代码页下的源码编码问题；
 *   - 结构路径 / 日志路径若含非 ASCII 字符，用 hex + Encode 解码传入，并保留环境变量覆盖；
 *   - 所有设置逐项 ChangeSettings 并回显 OK/FAILED，坏键不会拖垮整批；
 *   - 默认只建模+设参数，不提交（RUN_NOW=0），提交与否由用户决定；
 *   - 与方案强绑定：脚本头部写入 plan_id / plan_hash，生成前由调用方校验 hash。
 */

const KCAL_TO_EV = 0.043364104

import { DOPANT_DEFAULTS } from './design.js'

function perlString(s) {
  return `'${String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`
}

function isAscii(s) {
  return /^[\x00-\x7F]*$/.test(String(s))
}

function hexOfUtf8(s) {
  return Buffer.from(String(s), 'utf8').toString('hex')
}

function perlNum(n) {
  if (!Number.isFinite(Number(n))) return '0'
  const v = Number(n)
  if (Number.isInteger(v)) return String(v)
  return String(Number(v.toPrecision(12)))
}

function settingsLiteral(key, value) {
  if (typeof value === 'number') return `[${perlString(key)}, ${perlNum(value)}]`
  if (typeof value === 'boolean') return `[${perlString(key)}, ${perlString(value ? 'Yes' : 'No')}]`
  return `[${perlString(key)}, ${perlString(value)}]`
}

/** 方案 -> CASTEP ChangeSettings 列表（顺序有讲究：先泛函/自旋，再精度，最后任务相关） */
export function castepSettings(plan) {
  const p = plan.castep
  const out = []
  out.push(['XCFunctional', p.functional])
  out.push(['SpinTreatment', p.spin ? p.spin_treatment : 'None'])
  if (p.spin) {
    out.push(['UseFormalSpin', 'Yes'])
    out.push(['InitialSpin', p.initial_spin])
  }
  out.push(['UseDFTU', p.u.enabled ? 'Yes' : 'No'])
  out.push(['UseDFTD', p.dispersion ? 'Yes' : 'No'])
  if (p.dispersion) out.push(['DFTDMethod', p.dispersion_method || 'TS'])
  if (p.soc) out.push(['IncludeSpinOrbitCoupling', 'Yes'])
  out.push(['UseCustomEnergyCutoff', 'Yes'])
  out.push(['EnergyCutoff', p.cutoff_ev])
  out.push(['UseBasisCorrection', 'Always'])
  out.push(['SCFConvergence', p.scf_tolerance])
  out.push(['EnergyTolerancesScope', p.scf_scope || 'Atom'])
  out.push(['MaximumSCFCycles', p.max_scf_cycles])
  out.push(['EmptyBands', p.empty_bands])
  out.push(['FixOccupancy', 'No'])
  out.push(['KPointDerivation', 'CustomGrid'])
  out.push(['ParameterA', p.kpoints[0]])
  out.push(['ParameterB', p.kpoints[1]])
  out.push(['ParameterC', p.kpoints[2]])
  out.push(['CalculateStress', p.calculate_stress ? 'Yes' : 'No'])
  if (plan.intent.tasks.includes('geomopt')) {
    out.push(['OptimizationAlgorithm', 'BFGS'])
    out.push(['UseLineSearch', 'Yes'])
    out.push(['MaxIterations', p.max_geom_iterations])
    out.push(['EnergyConvergence', p.energy_tolerance])
    out.push(['ForceConvergence', p.force_tolerance])
    out.push(['DisplacementConvergence', p.displacement_tolerance])
    out.push(['CellOptimization', p.cell_optimization])
    if (p.calculate_stress) out.push(['StressConvergence', p.stress_tolerance])
  }
  if (p.charge && Math.abs(p.charge) > 1e-9) out.push(['Charge', p.charge])
  return out
}

/**
 * @param {object} plan 已确认的方案
 * @param {object} opts { docPath, inputName, logPath, runNow }
 * @returns {{ script: string, runSteps: string }}
 */
export function generatePerl(plan, opts = {}) {
  const c = plan.construction
  const p = plan.castep
  const intent = plan.intent
  const docPath = String(opts.docPath || plan.input?.abs_path || plan.input?.path || '')
  const docName = String(opts.inputName || plan.input?.name || 'input.xsd')
  const logPath = String(opts.logPath || 'mswb_run.log')
  const shape = c.shape || [1, 1, 1]
  // 超胞后，原胞里分数坐标 f 的原子位于 f/shape（取 (0,0,0) 子胞的那一份）
  const sites = (c.sites || []).map((s) => s.frac.map((v, i) => v / shape[i]))
  const uValues = p.u?.values || {}
  const orbitals = {}
  const spins = {}
  for (const el of Object.keys(uValues)) {
    orbitals[el] = DOPANT_DEFAULTS[el]?.orbital || defaultOrbital(el)
    spins[el] = DOPANT_DEFAULTS[el]?.spin ?? defaultSpin(el)
  }

  const settings = castepSettings(plan)
  const doGeom = intent.tasks.includes('geomopt')
  const doProps = intent.tasks.includes('bands') || intent.tasks.includes('dos')

  const lines = []
  const log = (s = '') => lines.push(s)

  log('#!perl')
  log('# =====================================================================')
  log('#  ms-workbench generated MaterialsScript')
  log(`#  plan_id   : ${plan.plan_id}`)
  log(`#  plan_hash : ${plan.hash}`)
  log(`#  generated : ${new Date().toISOString()}`)
  log(`#  structure : ${docName}  (${plan.structure.formula}, ${plan.structure.atoms_in_cell} atoms/cell)`)
  log(`#  operation : ${intent.operation}${intent.dopant ? ` ${intent.host_element}->${intent.dopant}` : ''}`)
  log('#')
  log('#  HOW TO RUN: Materials Studio > Tools > Run Script... > pick this file.')
  log('#  RUN_NOW = 0 : build + set CASTEP only (recommended; you press Run yourself)')
  log('#  RUN_NOW = 1 : also submit the CASTEP job at the end')
  log('#')
  log('#  NOTE: all console messages are ASCII on purpose (Chinese Windows codepage).')
  log('# =====================================================================')
  log('')
  log('use strict;')
  log('use warnings;')
  log('use IO::Handle;')
  log('use Encode qw(decode);')
  log('use MaterialsScript qw(:all);')
  log('')
  log(`my $PLAN_ID   = ${perlString(plan.plan_id)};`)
  log(`my $PLAN_HASH = ${perlString(plan.hash)};`)
  log(`my $RUN_NOW   = ${opts.runNow ? 1 : 0};`)
  log(`my $KCAL_TO_EV = ${KCAL_TO_EV};`)
  log(`my $DOC_NAME  = ${perlString(docName)};`)
  if (isAscii(docPath)) {
    log(`my $DOC_PATH  = ${perlString(docPath)};`)
  } else {
    log(`# non-ASCII path: decoded from UTF-8 bytes at runtime; override with $ENV{MSWB_INPUT} if needed`)
    log(`my $DOC_PATH  = eval { decode('UTF-8', pack('H*', ${perlString(hexOfUtf8(docPath))})) };`)
  }
  log('$DOC_PATH = $ENV{MSWB_INPUT} if (defined $ENV{MSWB_INPUT} && length $ENV{MSWB_INPUT});')
  log(`my $LOG_FILE  = ${perlString(logPath)};`)
  log(`my $SUPERCELL = [${shape.join(', ')}];`)
  log(`my $HOST      = ${perlString(intent.host_element || '')};`)
  log(`my $DOPANT    = ${perlString(intent.dopant || '')};`)
  log(`my $OP        = ${perlString(intent.operation)};`)
  log(`my @SITES     = (${sites.map((f) => `[${f.map(perlNum).join(', ')}]`).join(', ')});`)
  log(`my %U_VALUES  = (${Object.entries(uValues).map(([el, v]) => `${perlString(el)} => ${perlNum(v)}`).join(', ')});`)
  log(`my %U_ORBITAL = (${Object.entries(orbitals).map(([el, v]) => `${perlString(el)} => ${perlString(v)}`).join(', ')});`)
  log(`my %SPIN_VALUES = (${Object.entries(spins).map(([el, v]) => `${perlString(el)} => ${perlNum(v)}`).join(', ')});`)
  log('')
  log('my $LOG;')
  log("if (open($LOG, '>', $LOG_FILE)) { $LOG->autoflush(1); } else { undef $LOG; }")
  log('sub msg { my $s = join("", @_); print $s; print $LOG $s if $LOG; }')
  log('sub fail { my $s = join("", @_); msg("ERROR: $s\\n"); die $s; }')
  log('')
  log('sub dist {')
  log('    my ($a, $b) = @_;')
  log('    my $dx = $a->X - $b->X; my $dy = $a->Y - $b->Y; my $dz = $a->Z - $b->Z;')
  log('    return sqrt($dx*$dx + $dy*$dy + $dz*$dz);')
  log('}')
  log('')
  log('msg("=============================================================\\n");')
  log('msg(" ms-workbench build+CASTEP setup\\n");')
  log('msg(" plan_id  : $PLAN_ID\\n");')
  log('msg(" plan_hash: $PLAN_HASH\\n");')
  log('msg("=============================================================\\n");')
  log('')
  log('# ---------- 1. load structure ---------------------------------------')
  log('my $doc;')
  log('$doc = $Documents{$DOC_NAME} if $DOC_NAME;')
  log('if (!$doc && $DOC_PATH) {')
  log('    msg("importing: $DOC_PATH\\n");')
  log('    $doc = eval { Documents->Import($DOC_PATH) };')
  log('    if (!$doc) {')
  log('        my $err = $@; $err =~ s/\\s+/ /g;')
  log('        fail("cannot import $DOC_PATH ($err). Copy the structure to an ASCII path such as C:/mswb/ and edit \\$DOC_PATH in this script, or set env MSWB_INPUT.");')
  log('    }')
  log('}')
  log('fail("document not found: $DOC_NAME") unless $doc;')
  log('msg("document : " . $doc->Name . "\\n");')
  log('my $formula = eval { $doc->SymmetrySystem->CellFormula };')
  log('msg("formula  : " . (defined $formula ? $formula : "?") . "\\n");')
  log('my $n0 = eval { $doc->UnitCell->Atoms->Count } || 0;')
  log('msg("atoms    : $n0\\n");')
  log('')
  log('# ---------- 2. P1 + supercell --------------------------------------')
  log('eval { $doc->MakeP1 };')
  log(`if ($SUPERCELL->[0] > 1 || $SUPERCELL->[1] > 1 || $SUPERCELL->[2] > 1) {`)
  log('    my $ok = eval { $doc->BuildSuperCell($SUPERCELL->[0], $SUPERCELL->[1], $SUPERCELL->[2]); 1 };')
  log('    fail("BuildSuperCell failed: $@") unless $ok;')
  log('    msg("supercell: " . join("x", @$SUPERCELL) . "\\n");')
  log('}')
  log('my $n1 = eval { $doc->UnitCell->Atoms->Count } || 0;')
  log(`msg("atoms after supercell: $n1 (expected ${c.n_atoms})\\n");`)
  log('')
  log('# ---------- 3. build defect / substitution -------------------------')
  log('my @atoms = @{ $doc->UnitCell->Atoms };')
  log('my %used;')
  log('if ($OP eq "substitution" || $OP eq "vacancy") {')
  log('    foreach my $f (@SITES) {')
  log('        my $target = $doc->FromFractionalPosition(Point(X => $f->[0], Y => $f->[1], Z => $f->[2]));')
  log('        my ($best, $bestd, $besti);')
  log('        for (my $i = 0; $i <= $#atoms; $i++) {')
  log('            next if $used{$i};')
  log('            next unless $atoms[$i]->ElementSymbol eq $HOST;')
  log('            my $d = dist($atoms[$i]->XYZ, $target);')
  log('            if (!defined $bestd || $d < $bestd) { $best = $atoms[$i]; $bestd = $d; $besti = $i; }')
  log('        }')
  log('        if (!defined $best || $bestd > 0.5) {')
  log('            fail("no $HOST atom within 0.5 A of target site (" . join(",", @$f) . "); check supercell/site list");')
  log('        }')
  log('        $used{$besti} = 1;')
  log('        if ($OP eq "vacancy") {')
  log('            msg(sprintf("delete %-6s at %s  (d=%.3f)\\n", $HOST, join(",", @$f), $bestd));')
  log('            $best->Delete;')
  log('        } else {')
  log('            msg(sprintf("replace %-6s by %-4s at %s  (d=%.3f)\\n", $HOST, $DOPANT, join(",", @$f), $bestd));')
  log('            $best->ElementSymbol = $DOPANT;')
  log('        }')
  log('    }')
  log('} elsif ($OP eq "interstitial") {')
  log('    foreach my $f (@SITES) {')
  log('        my $p = $doc->FromFractionalPosition(Point(X => $f->[0], Y => $f->[1], Z => $f->[2]));')
  log('        my $a = $doc->CreateAtom($DOPANT, $p);')
  log('        msg(sprintf("insert %-4s at %s\\n", $DOPANT, join(",", @$f)));')
  log('    }')
  log('} else {')
  log('    msg("no defect operation (pristine cell)\\n");')
  log('}')
  log('')
  log('# ---------- 4. formal spin / DFT+U --------------------------------')
  log('foreach my $atom (@{ $doc->UnitCell->Atoms }) {')
  log('    my $el = $atom->ElementSymbol;')
  log('    if (exists $SPIN_VALUES{$el}) { eval { $atom->FormalSpin = $SPIN_VALUES{$el}; }; }')
  log('    if (exists $U_VALUES{$el}) {')
  log('        my $u = $U_VALUES{$el};')
  log('        my $orb = $U_ORBITAL{$el} || "d";')
  log('        my $ok = eval {')
  log('            if ($orb eq "f") { $atom->HubbardUf = $u; }')
  log('            elsif ($orb eq "p") { $atom->HubbardUp = $u; }')
  log('            else { $atom->HubbardUd = $u; }')
  log('            1;')
  log('        };')
  log('        msg("DFT+U: $el $orb = $u eV" . ($ok ? "\\n" : "  [FAILED]\\n"));')
  log('    }')
  log('}')
  log('')
  log('# ---------- 5. CASTEP settings -------------------------------------')
  log('my @SETTINGS = (')
  for (const [k, v] of settings) log(`    ${settingsLiteral(k, v)},`)
  log(');')
  log('my @FAILED;')
  log('foreach my $s (@SETTINGS) {')
  log('    my ($k, $v) = @$s;')
  log('    my $ok = eval { Modules->CASTEP->ChangeSettings(Settings($k => $v)); 1 };')
  log('    if ($ok) { msg(sprintf("  [OK]   %-24s = %s\\n", $k, $v)); }')
  log('    else { my $e = $@; $e =~ s/\\s+/ /g; push @FAILED, "$k=$v"; msg(sprintf("  [FAIL] %-24s = %s  (%s)\\n", $k, $v, $e)); }')
  log('}')
  log('msg("settings applied: " . scalar(@SETTINGS) . ", failed: " . scalar(@FAILED) . "\\n");')
  log('if (@FAILED) { msg("set these manually in Modules > CASTEP > Calculation:\\n"); msg("  - $_\\n") for @FAILED; }')
  log('')
  log('# ---------- 6. optional run ----------------------------------------')
  log('my $opt = $doc;')
  log('if ($RUN_NOW) {')
  if (doGeom) {
    log('    msg("submitting Geometry Optimization ...\\n");')
    log('    my $res = eval { Modules->CASTEP->GeometryOptimization->Run($doc) };')
    log('    if ($@) { msg("geometry optimization failed: $@\\n"); }')
    log('    elsif ($res) {')
    log('        my $e = eval { $res->TotalEnergy };')
    log('        my $conv = eval { $res->Converged };')
    log('        msg("Converged = " . (defined $conv ? $conv : "?") . "\\n");')
    log('        if (defined $e) { printf("TotalEnergy = %.6f kcal/mol = %.6f eV\\n", $e, $e * $KCAL_TO_EV); }')
    log('        $opt = eval { $res->Structure } || $doc;')
    log('    }')
  }
  if (doProps) {
    const props = []
    if (intent.tasks.includes('bands')) props.push('CalculateBandStructure => "Dispersion"')
    if (intent.tasks.includes('dos')) props.push('CalculateDOS => "Full"')
    log('    msg("submitting Energy + properties (bands/DOS) ...\\n");')
    log(`    my $props = Settings(${props.join(', ')});`)
    log('    my $r2 = eval { Modules->CASTEP->Energy->Run($opt, $props) };')
    log('    if ($@) { msg("property run failed: $@\\n"); }')
    log('    elsif ($r2) {')
    log('        my $eg = eval { $r2->BandGap };')
    log('        msg("BandGap = " . (defined $eg ? $eg : "?") . " eV\\n");')
    log('    }')
  }
  log('}')
  log('')
  log('eval { $doc->Save };')
  log('eval { $opt->Save } if (defined $opt && ref($opt));')
  log('msg("done. log: $LOG_FILE\\n");')
  log('close($LOG) if $LOG;')
  log('')

  const script = lines.join('\n')

  const runSteps = renderRunSteps(plan, { docPath, docName, runNow: opts.runNow, logPath, scriptName: opts.scriptName })
  return { script, runSteps }
}

function defaultOrbital(el) {
  const f = ['Ce', 'Pr', 'Nd', 'Pm', 'Sm', 'Eu', 'Gd', 'Tb', 'Dy', 'Ho', 'Er', 'Tm', 'Yb', 'Lu', 'U', 'Np', 'Pu']
  if (f.includes(el)) return 'f'
  const p = ['O', 'N', 'F', 'S', 'P']
  if (p.includes(el)) return 'p'
  return 'd'
}

function defaultSpin(el) {
  const t = {
    Eu: 7, Ce: 1, Pr: 2, Nd: 3, Sm: 5, Gd: 7, Tb: 6, Dy: 5, Er: 3, Yb: 1,
    Mn: 5, Fe: 5, Co: 3, Ni: 2, Cr: 3, Cu: 1, V: 0, Ti: 0,
  }
  return t[el] || 0
}

export function renderRunSteps(plan, opts = {}) {
  const p = plan.castep
  const c = plan.construction
  const doGeom = plan.intent.tasks.includes('geomopt')
  const L = []
  L.push(`# ${plan.plan_id} 运行说明`)
  L.push('')
  L.push(`- 方案 hash：\`${plan.hash}\``)
  L.push(`- 结构：\`${opts.docPath || plan.input?.path || ''}\``)
  L.push(`- 脚本：\`${opts.scriptName || 'run_ms.pl'}\``)
  L.push(`- 模式：${opts.runNow ? '**RUN_NOW=1（建好即提交）**' : 'RUN_NOW=0（只建模+设参数，不提交）'}`)
  L.push('')
  L.push('## 在 Materials Studio 里怎么跑')
  L.push('')
  L.push('1. 打开 Materials Studio 2023，新建/打开一个工程（脚本会把结构导入当前工程）。')
  L.push(`2. 菜单 **Tools > Run Script...**，选中 \`${opts.scriptName || 'run_ms.pl'}\`。`)
  L.push('3. 看弹出的输出窗口：逐项 `[OK]/[FAIL]`；FAIL 的项按提示到 **Modules > CASTEP > Calculation** 手动补。')
  L.push('4. 脚本默认只建好模型和参数，不提交：到 CASTEP Calculation 对话框，Job Control 选核数（建议先 8 核），按 **Run**。')
  L.push('5. 若想脚本直接提交：把脚本第 3 行的 `$RUN_NOW = 0;` 改成 `1` 再运行。')
  L.push('')
  L.push('## 运行前请确认')
  L.push('')
  L.push(`- 输入结构路径可被本机 gateway 读到；若路径含中文且导入失败，把文件复制到 \`C:/mswb/\`，改脚本里的 \`$DOC_PATH\`（或设环境变量 \`MSWB_INPUT\`）。`)
  L.push(`- 脚本会先 \`MakeP1\` 再建 ${c.shape.join('×')} 超胞（共 ${c.n_atoms} 原子），输入里的对称性会被展开。`)
  L.push(`- 目标：${plan.intent.operation === 'substitution' ? `${c.n_dopants} 个 ${plan.intent.host_element} → ${plan.intent.dopant}（${c.achieved_percent}%）` : plan.intent.operation}。`)
  L.push(`- CASTEP：${p.functional}，${p.cutoff_ev} eV，k 点 ${p.kpoints.join('×')}${p.spin ? `，自旋开（初始总自旋 ${p.initial_spin}）` : ''}${p.u.enabled ? `，DFT+U ${Object.keys(p.u.values).join('/')}` : ''}。`)
  L.push('')
  L.push('## 跑完先看这 5 个数')
  L.push('')
  L.push('1. SCF 是否收敛、用了几步（.castep 里 `Converged in N iterations`）。')
  if (doGeom) L.push('2. 几何是否 `Converged`，最大残余力/应力是否到阈值。')
  L.push('3. 总能量是否随离子步单调下降（几何优化时）。')
  L.push('4. 若算了能带/DOS：带隙为正、量级合理；DOS 积分 ≈ 价电子数。')
  L.push('5. 晶胞体积变化 < 2–3%（若放开晶胞）。')
  L.push('')
  L.push('> 总能量只能在同一参数档内比较；跨档位、跨泛函、跨 U 值的总能量不可直接相减。')
  L.push('')
  return L.join('\n')
}

export { KCAL_TO_EV }
