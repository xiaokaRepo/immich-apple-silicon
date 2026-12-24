"""Tests for the macOS @immich/walkrs walkOrdered ESM shim."""

from __future__ import annotations

import os
import subprocess
from pathlib import Path

from immich_accelerator import __main__ as m

REPO_ROOT = Path(__file__).resolve().parent.parent
SHIM_PATH = REPO_ROOT / "immich_accelerator" / "hooks" / "walkrs_macos_shim.js"
BRIDGE_PATH = REPO_ROOT / "immich_accelerator" / "hooks" / "walkrs_esm_bridge.mjs"


class TestWalkrsMacosShim:
    def test_shim_and_bridge_syntax_valid(self):
        for p in (SHIM_PATH, BRIDGE_PATH):
            r = subprocess.run(
                ["node", "--check", str(p)],
                capture_output=True,
                text=True,
                timeout=15,
            )
            assert r.returncode == 0, f"syntax error in {p}: {r.stderr}"

    def test_preload_worker_shims_includes_walkrs(self):
        env: dict[str, str] = {}
        m._preload_worker_shims(env)
        assert "walkrs_macos_shim.js" in env.get("NODE_OPTIONS", "")

    def test_shim_disabled_via_env(self):
        env = {**os.environ, "IMMICH_ACCEL_WALKRS_SHIM": "0"}
        r = subprocess.run(
            ["node", "--require", str(SHIM_PATH), "-e", "process.stdout.write('ok')"],
            env=env,
            capture_output=True,
            text=True,
            timeout=15,
        )
        assert r.returncode == 0
        assert r.stdout == "ok"
        assert "walkrs macOS walkOrdered shim active" not in r.stderr

    def test_bridge_walks_nested_unicode_and_sorts_utf8(self, tmp_path: Path):
        # Create a minimal fake @immich/walkrs ESM package whose walkOrdered()
        # mimics the broken macOS ENOTDIR behavior while walk() works.
        pkg_dir = tmp_path / "node_modules" / "@immich" / "walkrs"
        pkg_dir.mkdir(parents=True)
        (pkg_dir / "package.json").write_text(
            '{"name":"@immich/walkrs","type":"module","exports":{".":"./index.js"}}'
        )
        (pkg_dir / "index.js").write_text(
            """
import fs from 'node:fs/promises';
import path from 'node:path';
export class Matcher {}
export async function* walk({ paths }) {
  const files = [];
  async function rec(dir) {
    for (const ent of await fs.readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) await rec(full);
      else files.push(full);
    }
  }
  for (const p of paths) await rec(p);
  // Deliberately yield unsorted + duplicate entries to verify dedupe & sort.
  yield { files: [...files.reverse(), files[0]], errors: [] };
}
export async function* walkOrdered() {
  yield { files: [], modified: [], errors: [{ path: 'sub', message: 'Not a directory (os error 20)' }] };
}
"""
        )

        # Populate nested folders with ASCII + Chinese names.
        nested_a = tmp_path / "lib" / "2026" / "a"
        nested_zh = tmp_path / "lib" / "中文目录"
        nested_a.mkdir(parents=True)
        nested_zh.mkdir(parents=True)
        f1 = nested_a / "b.jpg"
        f2 = nested_a / "a.jpg"
        f3 = nested_zh / "照片.jpg"
        for f in (f1, f2, f3):
            f.write_bytes(b"x")

        script = tmp_path / "run.mjs"
        script.write_text(
            """
import { walkOrdered } from '@immich/walkrs';
const out = [];
for await (const { files, modified, errors } of walkOrdered({ paths: [process.argv[2]] })) {
  if (errors.length) throw new Error('unexpected error: ' + JSON.stringify(errors));
  for (let i = 0; i < files.length; i++) {
    if (!Number.isFinite(modified[i]) || modified[i] <= 0) throw new Error('bad mtime');
    out.push(files[i]);
  }
}
console.log(JSON.stringify(out));
"""
        )
        env = {**os.environ, "NODE_OPTIONS": f'--require "{SHIM_PATH}"'}
        r = subprocess.run(
            ["node", str(script), str(tmp_path / "lib")],
            cwd=str(tmp_path),
            env=env,
            capture_output=True,
            text=True,
            timeout=15,
        )
        assert r.returncode == 0, f"stderr={r.stderr}\nstdout={r.stdout}"
        assert r.stdout.strip() == (
            f'["{f2}","{f1}","{f3}"]'
        ), f"unexpected order/dedupe: {r.stdout}"
