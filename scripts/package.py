#!/usr/bin/env python3
"""Build a portable, GitHub-friendly zip of the plugin.

Why Python: Windows `Compress-Archive` writes zip entries with backslashes,
which breaks extraction on macOS/Linux/GitHub. `zipfile` always writes `/`.

Usage:
    python scripts/package.py            # version from package.json
    python scripts/package.py 2.0.1
"""

from __future__ import annotations

import json
import shutil
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SKIP_TOP = {".git", "node_modules", "dist", "config.local.json"}


def version() -> str:
    if len(sys.argv) > 1:
        return sys.argv[1]
    return json.loads((ROOT / "package.json").read_text(encoding="utf-8"))["version"]


def copy_tree(src: Path, dst: Path) -> None:
    shutil.copytree(
        src,
        dst,
        ignore=shutil.ignore_patterns("__pycache__", "*.pyc", ".DS_Store", "Thumbs.db"),
    )


def main() -> int:
    ver = version()
    name = f"ms-workbench-{ver}"
    dist = ROOT / "dist"
    stage = dist / name
    if stage.exists():
        shutil.rmtree(stage)
    stage.mkdir(parents=True)

    for item in ROOT.iterdir():
        if item.name in SKIP_TOP:
            continue
        target = stage / item.name
        if item.is_dir():
            copy_tree(item, target)
        else:
            shutil.copy2(item, target)

    # drop local-only / test artifacts that may live under test/
    for rel in ("test/.tmp", "test/.tmp2"):
        p = stage / rel
        if p.exists():
            shutil.rmtree(p)
    for pattern in ("*.log",):
        for p in stage.rglob(pattern):
            p.unlink()

    zip_path = dist / f"{name}.zip"
    if zip_path.exists():
        zip_path.unlink()
    with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
        for path in sorted(stage.rglob("*")):
            if path.is_dir():
                continue
            arc = Path(name) / path.relative_to(stage)
            zf.write(path, arc.as_posix())

    print(f"packaged: {zip_path}")
    print(f"files: {sum(1 for _ in stage.rglob('*') if _.is_file())}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
