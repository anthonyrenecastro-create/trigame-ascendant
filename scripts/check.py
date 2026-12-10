#!/usr/bin/env python3
"""Clean-clone verification: run both test suites and validate packages.

Usage: python3 scripts/check.py   (from anywhere; locates repo root)
Exit code 0 only if every check passes. No dependencies beyond Python 3.10+
and Node (for the JS suite; skipped with a warning if node is absent).
"""
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def run(label, cmd):
    print(f"\n== {label}: {' '.join(cmd)}")
    result = subprocess.run(cmd, cwd=ROOT)
    print(f"== {label}: {'PASS' if result.returncode == 0 else 'FAIL'}")
    return result.returncode == 0


def main():
    ok = run("Python tests", [sys.executable, "-m", "unittest", "discover", "-s", "tests"])
    if shutil.which("node"):
        ok = run("Node tests", ["node", "--test", "web/tests/*.test.mjs"]) and ok
    else:
        print("\n== Node tests: SKIPPED (node not found) — JS suite unverified")
    sys.path.insert(0, str(ROOT))
    from trigame_ascendant.worldkit import load_bundled_packages, validate_package_set
    manifests = load_bundled_packages(ROOT)
    result = validate_package_set(manifests)
    print(f"\n== WorldKit packages: {len(manifests)} bundled, "
          f"{'PASS order=' + ','.join(result['order']) if result['ok'] else 'FAIL ' + str(result['errors'])}")
    ok = result["ok"] and ok
    print("\nALL CHECKS PASSED" if ok else "\nCHECKS FAILED")
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
