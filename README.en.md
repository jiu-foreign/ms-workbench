# MS Workbench · Materials Studio calculation-plan assistant

> A Materials Studio 2023 plugin for **DeepSeek Harness (DSH)**: **CIF/XSD + one sentence → a reviewable plan → you confirm → Perl is generated**.
> It never launches calculations behind your back, never hard-codes local paths, never ships your structure data.

> [!IMPORTANT]
> **DSH-only.** This plugin is a [DeepSeek Harness](https://github.com/jiu-foreign) bundle. It relies on
> DSH's `cordis.patch.yml` bundle mechanism and tool-registration API. It **does not** work inside
> Claude Code, Cursor, VS Code extensions, or any other agent framework; outside DSH it is just a set of
> Node modules you can read.
>
> **Latest release only.** The repository and its Release carry the current version **2.0.3** only.
> Older versions (2.0.2 and earlier) are not shipped; see git history or [CHANGELOG.md](CHANGELOG.md).
>
> **Bilingual.** English on this page, 中文 → [README.md](README.md).

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![DSH only](https://img.shields.io/badge/DSH-only-5B6CFF)](#)
[![DSH bundle](https://img.shields.io/badge/DSH-bundle-5B6CFF)](docs/INSTALL.md)
[![Node](https://img.shields.io/badge/node-%E2%89%A520-3C873A)](package.json)
[![Version](https://img.shields.io/badge/version-2.0.3-blue)](CHANGELOG.md)

---

## What it is

MS Workbench splits "run a first-principles calculation with Materials Studio" into three steps and
forces a stop in the middle so you can review the plan:

1. **Read the structure** — parse CIF / XSD, report cell, formula, Z, density, shortest interatomic
   distance, substitutable elements, and site classes;
2. **Produce a plan** — from "dope what, replace whom, which concentration, compute what", generate
   supercell / substitution sites / CASTEP parameters / steps / risks / open questions;
3. **Generate the script** — only after you confirm the `plan_hash` does it emit a MaterialsScript
   Perl file that runs directly in MS 2023 via `Tools > Run Script` (modelling + settings only by
   default, no auto-submit).

It keeps the v1 read-only dashboard as well: inspect `ms_jobs` run snapshots and audit the physical
usability of `.castep` results.

## Why it is not "one-click compute"

- Doping concentration, substitution site, U value, charge compensation, magnetic ordering — these
  change the physical conclusion and must be decided by a human;
- every default in the plan is tagged with its provenance (user / default / derived); ambiguous ones
  are collected into "questions for you";
- `plan_hash` binds "the plan you saw" to "the generated script"; any change to the plan forces a new
  confirmation.

## Features

| Capability | Detail |
|---|---|
| Structure parsing | CIF (with symmetry-operation expansion), XSD (SpaceGroup cell/operations + Atom3d) |
| Modelling plan | supercell and reachable concentrations, symmetry-inequivalent sites (geometric clustering), substitution / vacancy / interstitial / primitive cell |
| CASTEP parameters | functional, cutoff, k-grid, spin, DFT+U, DFT-D, SOC, convergence thresholds, empty bands, total charge |
| Steps | S1–S8: import → supercell → substitution → spin/U → parameters → submit → band/DOS → result check |
| Risks and questions | net charge, uncalibrated U, sites too close, PBE band-gap underestimation, partial occupancy, CIF missing symmetry operations |
| Literature check | optional `online:true`; only the host formula + physical quantity are sent; results can also be fed back by the model |
| Perl generation | import structure, `BuildSuperCell`, substitution by fractional coordinates, `HubbardU*` / `FormalSpin`, item-by-item `ChangeSettings` |
| Read-only audit | convergence, precision, magnetism/DFT+U prerequisites, DOS integration, Mulliken charges, bond lengths, cell drift |

## Quick start

### 1. Install

Copy this directory to `node_modules/@local/ms-workbench` in your DSH profile and add
`@local/ms-workbench` to `dsh.profile.bundles` in the profile's `package.json`.
Full steps (Windows paths, junctions, upgrade, uninstall) are in **[docs/INSTALL.md](docs/INSTALL.md)**.

### 2. Configure the workspace (optional)

Without configuration, plans are written to `ms_jobs/plans/` under the **DSH current working
directory**. Recommended: create a `config.local.json` in the plugin directory (not committed):

```json
{ "workspace": "D:\\your\\project\\dir" }
```

Priority: `MSWB_WORKSPACE` env var → `cordis.patch.yml` `config.workspace` →
`config.local.json` → current working directory.

### 3. Use it in a conversation

```text
You:  @D:\structures\my_structure.cif  Eu on Sr, 6.25%, geometry optimization + band + DOS

DSH:  calls ms_plan, returns the plan (structure check / supercell / sites / steps / parameters / risks / questions)
You:  confirm (or: set quality to medium, use U = 5.5)

DSH:  calls ms_script, writes run_ms.pl + run_steps.md
You:  run run_ms.pl in MS 2023 under Tools > Run Script
```

More dialogue examples and parameter syntax: **[docs/USAGE.md](docs/USAGE.md)**.

## Tools

| Tool | Purpose | Writes files |
|---|---|---|
| `ms_structure` | parse CIF/XSD, emit structure check and site classes | no |
| `ms_plan` | create / revise a plan (same `plan_id` recomputes) | `plan.json`, `plan.md` |
| `ms_script` | generate Perl after user confirmation; verifies `plan_hash` | `run_ms.pl`, `run_steps.md` |
| `ms_plan_list` | list saved plans | no |
| `ms_workbench_status` | legacy dashboard: environment / 8 states / queue / terminal states / undecided items | no |
| `ms_workbench_read` | read text files inside `ms_jobs` | no |
| `ms_workbench_science` | audit whether `.castep` results are physically usable | no |

Parameters, return shapes, and error semantics: **[docs/TOOLS.md](docs/TOOLS.md)**.

## Workflow

```text
CIF/XSD ──► ms_structure ──► ms_plan ──► user review ──► ms_script ──► run_ms.pl
                                  │                        │
                                  ├─ plan.md / plan.json   └─ run_steps.md
                                  └─ plan_hash (confirmation token)
```

- Plans land in `<workspace>/ms_jobs/plans/<plan_id>/`;
- `RUN_NOW = 0` by default: the script only builds the model and sets parameters, it does not submit;
- to submit automatically, change `RUN_NOW = 0` to `1`, or pass `run_now: true` to `ms_script`.

## Directory layout

```text
ms-workbench/
├── index.js / structure.js / design.js / perl.js / plans.js   # core
├── research.js / science.js / evidence.js                     # optional / read-only
├── docs/  examples/  scripts/  test/  locale/
├── README.md  README.en.md  LICENSE  CHANGELOG.md  CONTRIBUTING.md  FILE-TREE.md
└── package.json  cordis.patch.yml  icon.svg  .gitignore  .github/
```

The complete file tree (purpose of every file, what is excluded from releases) is in **[FILE-TREE.md](FILE-TREE.md)**.

## Portability

- **Node built-ins only**: `fs`/`path`/`crypto`/`os`/`url`, no npm dependencies;
- **does not** depend on a local Python daemon, the MS install path, or the CASTEP binary;
- structure files may use absolute paths; generated Perl imports via `Documents->Import(absolute path)`,
  Chinese paths are passed as UTF-8 hex and can be overridden with the `MSWB_INPUT` env var;
- moving machines only means copying the directory and editing one line of `config.local.json`;
  runtime credentials and historical `ms_jobs` need not be migrated.

## Security and privacy

- **offline by default**; `online:true` sends only "host formula + physical quantity / method name",
  never dopant, concentration, site, file name, or path;
- structures, plans, and scripts are written locally only; nothing is uploaded;
- online results are hints for cross-checking only; sources outside the whitelist are not used as evidence;
- `ms_script` refuses to generate a script without the user-confirmed `plan_hash`.

## Known limitations

- site classification is **geometric nearest-neighbour clustering**, not space-group Wyckoff assignment;
- net charge is only a formal-valence estimate; `background` is a workaround;
- U values are common **starting points** from the literature, not calibrated values;
- cutoff / k-points are empirical starting points and require convergence tests;
- only 3D periodic crystals are supported; vacuum and dipole correction for molecules/slabs are not modelled;
- cell reduction ("supercell shrinking") is not supported (`PrimitiveCell` only works for centred cells);
- no phonons, GW, BSE, or transition-state search.

Full list: **[docs/LIMITATIONS.md](docs/LIMITATIONS.md)**.

## Documentation

- [Installation and deployment](docs/INSTALL.md)
- [Usage tutorial](docs/USAGE.md)
- [Tool parameter reference](docs/TOOLS.md)
- [Architecture and data flow](docs/ARCHITECTURE.md)
- [Known limitations and physics caveats](docs/LIMITATIONS.md)
- [FAQ](docs/FAQ.md)
- [Plugin detail page (DSH)](docs/DETAIL.md)
- [File tree](FILE-TREE.md)
- [Changelog](CHANGELOG.md)

## Development

```bash
node test/harness.mjs examples/SrTiO3_4x4x1.cif     # six end-to-end scenarios
node --check index.js                               # syntax check (same for other modules)
```

Generated Perl can be syntax-checked offline with the MS-bundled perl (`MaterialsScript` replaced by a stub):

```powershell
& "<MS install dir>\bin\perl.exe" -Itest/stub -c <plan_dir>\run_ms.pl
```

## License

[MIT](LICENSE). Materials Studio / CASTEP are trademarks of BIOVIA; this project is not affiliated with BIOVIA.
