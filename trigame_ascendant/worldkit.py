"""WorldKit package validation — Python parity for the canonical JS
implementation in ``web/engine/worldkit.js``.

The manifest schema is shared: both validators accept/reject the same
manifests (schema ``trigame-ascendant-package``, version 1). The JS module
is canonical for instantiation/parsing; this module exists so Python
tooling and CI can validate package sets without Node. Package scripts are
never executed — manifests carrying code are rejected outright.
"""
from __future__ import annotations

import json
import re
from pathlib import Path

PACKAGE_SCHEMA = "trigame-ascendant-package"
PACKAGE_VERSION = 1

PACKAGE_KINDS = {
    "character", "creature", "robot", "spacecraft", "planet", "city",
    "building", "interior", "equipment", "technology", "civilization",
    "faction", "dialogue", "mission", "audio", "material", "shader",
    "animation", "mechanic",
}

_ID_RE = re.compile(r"^[a-z0-9]+(?:[-/][a-z0-9]+)*$")
_SEMVER_RE = re.compile(r"^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$")
_UNSAFE_KEYS = {"script", "scripts", "code", "eval", "function"}


def _scan_unsafe(value, path, errors):
    if isinstance(value, dict):
        for key, item in value.items():
            if str(key).lower() in _UNSAFE_KEYS:
                errors.append(f"{path}.{key}: package code is not allowed")
            _scan_unsafe(item, f"{path}.{key}", errors)
    elif isinstance(value, list):
        for i, item in enumerate(value):
            _scan_unsafe(item, f"{path}[{i}]", errors)
    elif isinstance(value, str):
        lowered = value.strip().lower()
        if lowered.startswith("javascript:") or "<script" in lowered:
            errors.append(f"{path}: unsafe script content is not allowed")


def validate_manifest(manifest):
    """Return {'ok': bool, 'errors': [str]} for one package manifest."""
    errors = []
    if not isinstance(manifest, dict):
        return {"ok": False, "errors": ["manifest must be an object"]}
    if manifest.get("schema") != PACKAGE_SCHEMA:
        errors.append(f"schema must be {PACKAGE_SCHEMA!r}")
    if manifest.get("version") != PACKAGE_VERSION:
        errors.append(f"version must be {PACKAGE_VERSION}")
    pkg_id = manifest.get("id")
    if not isinstance(pkg_id, str) or not _ID_RE.match(pkg_id):
        errors.append("id must be kebab-case (segments may use '-')")
    if not isinstance(manifest.get("name"), str) or not manifest["name"].strip():
        errors.append("name is required")
    if manifest.get("kind") not in PACKAGE_KINDS:
        errors.append(f"kind must be one of {sorted(PACKAGE_KINDS)}")
    pkg_version = manifest.get("packageVersion")
    if not isinstance(pkg_version, str) or not _SEMVER_RE.match(pkg_version):
        errors.append("packageVersion must be semver (x.y.z)")
    deps = manifest.get("dependencies", [])
    if not isinstance(deps, list):
        errors.append("dependencies must be a list")
    else:
        for i, dep in enumerate(deps):
            if not isinstance(dep, dict) or not _ID_RE.match(str(dep.get("id", ""))):
                errors.append(f"dependencies[{i}].id is invalid")
            dep_version = dep.get("version") if isinstance(dep, dict) else None
            if dep_version is not None and not re.match(
                    r"^(?:\^|~|>=|<=|>|<|=)?\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$",
                    str(dep_version)):
                errors.append(f"dependencies[{i}].version must be semver or range")
    if not isinstance(manifest.get("metadata", {}), dict):
        errors.append("metadata must be an object")
    if not isinstance(manifest.get("contents", {}), dict):
        errors.append("contents must be an object")
    licensing = manifest.get("licensing")
    if not isinstance(licensing, dict) or not licensing.get("license") \
            or not licensing.get("provenance"):
        errors.append("licensing.license and licensing.provenance are required")
    _scan_unsafe(manifest, "manifest", errors)
    return {"ok": not errors, "errors": errors}


def resolve_dependencies(manifests):
    """Topological order (dependencies first); detects missing/cycle/dupes."""
    errors = []
    by_id = {}
    for manifest in manifests:
        result = validate_manifest(manifest)
        if not result["ok"]:
            errors.extend(f"{manifest.get('id', '?')}: {e}" for e in result["errors"])
            continue
        if manifest["id"] in by_id:
            errors.append(f"duplicate package id: {manifest['id']}")
        by_id[manifest["id"]] = manifest
    order, state, stack = [], {}, []

    def visit(pkg_id):
        if state.get(pkg_id) == "done":
            return
        if state.get(pkg_id) == "visiting":
            cycle = stack[stack.index(pkg_id):] + [pkg_id]
            errors.append("dependency cycle: " + " -> ".join(cycle))
            return
        state[pkg_id] = "visiting"
        stack.append(pkg_id)
        for dep in by_id[pkg_id].get("dependencies", []):
            dep_id = dep["id"]
            if dep_id not in by_id:
                errors.append(f"{pkg_id}: missing dependency {dep_id}")
            else:
                visit(dep_id)
        stack.pop()
        state[pkg_id] = "done"
        order.append(pkg_id)

    for pkg_id in by_id:
        visit(pkg_id)
    return {"ok": not errors, "order": order if not errors else [], "errors": errors}


def validate_package_set(manifests):
    result = resolve_dependencies(manifests)
    return {"ok": result["ok"], "errors": result["errors"], "order": result["order"]}


def load_bundled_packages(root=None):
    """Load packages/*/manifest.json under the repo root (or given root)."""
    base = Path(root) if root else Path(__file__).resolve().parent.parent
    manifests = []
    for path in sorted((base / "packages").glob("*/manifest.json")):
        manifests.append(json.loads(path.read_text(encoding="utf-8")))
    return manifests
