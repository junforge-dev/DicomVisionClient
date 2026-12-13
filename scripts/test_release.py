"""Run with Python 3.11+ from either checkout or CI."""
import json
from pathlib import Path
import runpy
import tempfile
import unittest

check_release = runpy.run_path(str(Path(__file__).with_name("check-release.py")))["check_release"]


class ReleaseTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        (self.root / "release-notes").mkdir()
        (self.root / "release-notes/v3.6.0.md").write_text("candidate")
        (self.root / "pyproject.toml").write_text('[project]\nversion="3.6.0"')
        self.package = dict(version="3.6.0", release=dict(prerelease=True))
        self.lock = dict(version="3.6.0", packages={"": dict(version="3.6.0")})

    def check(self, tag="v3.6.0"):
        for name, data in (("package", self.package), ("package-lock", self.lock)):
            (self.root / f"{name}.json").write_text(json.dumps(data))
        return check_release(tag, self.root, self.root)

    def test_channels(self):
        self.assertEqual(self.check(), "prerelease=true\nlatest=false\n")
        self.package["release"]["prerelease"] = False
        self.assertEqual(self.check(), "prerelease=false\nlatest=true\n")
        self.package["release"]["prerelease"] = "false"
        self.assertRaises(ValueError, self.check)

    def test_mismatch(self):
        for tag in ["3.6.0", "v3.5.0"]:
            self.assertRaises(ValueError, self.check, tag)
        self.lock["packages"][""]["version"] = "3.5.0"
        self.assertRaises(ValueError, self.check)
        self.lock["packages"][""]["version"] = "3.6.0"
        (self.root / "pyproject.toml").write_text('[project]\nversion="3.5.0"')
        self.assertRaises(ValueError, self.check)

    def test_notes_required(self):
        (self.root / "release-notes/v3.6.0.md").unlink()
        self.assertRaises(ValueError, self.check)


if __name__ == "__main__":
    unittest.main()
