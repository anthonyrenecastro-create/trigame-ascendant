"""Python WorldKit validator parity tests (canonical JS: web/engine/worldkit.js)."""
import copy
import unittest

from trigame_ascendant.worldkit import (
    load_bundled_packages, resolve_dependencies, validate_manifest,
    validate_package_set,
)


def manifest(pkg_id="test-thing", kind="material", deps=None):
    return {
        "schema": "trigame-ascendant-package", "version": 1,
        "id": pkg_id, "name": "Test Thing", "kind": kind,
        "packageVersion": "1.0.0",
        "dependencies": deps or [], "metadata": {}, "contents": {},
        "licensing": {"license": "Proprietary",
                      "provenance": "Axiom Zeta Innovations LLC"},
    }


class TestValidateManifest(unittest.TestCase):
    def test_valid(self):
        self.assertTrue(validate_manifest(manifest())["ok"])

    def test_rejects_bad_schema_kind_version(self):
        bad = manifest(kind="spaceship")
        bad["schema"] = "other"
        bad["packageVersion"] = "v1"
        result = validate_manifest(bad)
        self.assertFalse(result["ok"])
        self.assertGreaterEqual(len(result["errors"]), 3)

    def test_rejects_scripts_anywhere(self):
        bad = manifest()
        bad["contents"] = {"behavior": {"script": "doThing()"}}
        self.assertFalse(validate_manifest(bad)["ok"])
        bad2 = manifest()
        bad2["metadata"] = {"url": "javascript:alert(1)"}
        self.assertFalse(validate_manifest(bad2)["ok"])


class TestResolve(unittest.TestCase):
    def test_order_deps_first(self):
        a = manifest("a-mat")
        b = manifest("b-ship", "spacecraft", [{"id": "a-mat"}])
        result = resolve_dependencies([b, a])
        self.assertTrue(result["ok"], result["errors"])
        self.assertEqual(result["order"], ["a-mat", "b-ship"])

    def test_missing_cycle_duplicate(self):
        missing = resolve_dependencies([manifest("x", deps=[{"id": "ghost"}])])
        self.assertFalse(missing["ok"])
        self.assertTrue(any("missing" in e for e in missing["errors"]))
        cycle = resolve_dependencies([
            manifest("a", deps=[{"id": "b"}]),
            manifest("b", deps=[{"id": "a"}])])
        self.assertFalse(cycle["ok"])
        self.assertTrue(any("cycle" in e for e in cycle["errors"]))
        dupe = resolve_dependencies([manifest("a"), manifest("a")])
        self.assertFalse(dupe["ok"])


class TestBundled(unittest.TestCase):
    def test_bundled_packages_validate_and_resolve(self):
        manifests = load_bundled_packages()
        self.assertGreaterEqual(len(manifests), 7)
        result = validate_package_set(manifests)
        self.assertTrue(result["ok"], result["errors"])
        self.assertEqual(len(result["order"]), len(manifests))
        kinds = {m["kind"] for m in manifests}
        self.assertTrue({"character", "spacecraft", "faction"} <= kinds)


if __name__ == "__main__":
    unittest.main()
