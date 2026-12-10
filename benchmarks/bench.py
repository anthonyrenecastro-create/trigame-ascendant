#!/usr/bin/env python3
"""Standardized benchmark entry point (see docs/BENCHMARKS.md)."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from trigame_ascendant.__main__ import main

if __name__ == "__main__":
    raise SystemExit(main(["benchmark"] + sys.argv[1:]))
