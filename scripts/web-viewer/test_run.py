"""Keep reproducible build identities without storing machine paths or source names."""
import csv
from pathlib import Path
import runpy
import site
import sys
import tempfile
import unittest

build_identity = runpy.run_path(str(Path(__file__).with_name("run.py")))["build_identity"]
export = runpy.run_path(str(Path(__file__).with_name("report.py")))["export"]


class ReferenceImportsTest(unittest.TestCase):
    def test_only_the_selected_environment_can_supply_reference_packages(self):
        resolve = runpy.run_path(str(Path(__file__).with_name('run.py')))['reference_paths']
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            venv = root / '.venv'
            stdlib = Path(sys.base_prefix) / 'lib'
            paths = [str(stdlib), str(stdlib/'site-packages'), str(stdlib/'site-packages/app'),
                     str(stdlib/'dist-packages'), str(root/'new-server-source')]
            with self.assertRaisesRegex(RuntimeError, 'virtual environment'):
                resolve(paths, venv)
            packages = next(Path(p) for p in site.getsitepackages([str(venv)]) if Path(p).name == 'site-packages')
            packages.mkdir(parents=True)
            (venv / 'pyvenv.cfg').touch()
            self.assertEqual(resolve(paths, venv), [str(stdlib), str(packages)])
            self.assertEqual(len(paths), 5)


class BodySizeTest(unittest.TestCase):
    def draw(self, *requests):
        row = {"baseline": False, "pixels": [], "round": 1, "kind": "burst", "mbps": 1, "binds": [],
               "requests": requests, "burst": {"target": 3, "gray": 97, "span": 75, "ms": 35, "painted": [3]}}
        with tempfile.TemporaryDirectory() as temp:
            export(Path(temp), [row])
            with (Path(temp) / "draw.csv").open() as f:
                return next(csv.DictReader(f))

    def test_reports_compressed_and_canceled_bytes_separately_from_pixels(self):
        draw = self.draw({"state": "canceled", "encoded": 650, "received": 0},
                         {"state": "complete", "encoded": 1234, "received": 1048576, "coding": "gzip"})
        self.assertEqual(draw["body_bytes"], "0 1048576")
        self.assertEqual(draw["encoded_body_bytes"], "650 1234")
        self.assertEqual(draw["content_coding"], "- gzip")

    def test_keeps_earlier_uncompressed_archives_reproducible(self):
        draw = self.draw({"state": "complete", "received": 1048576})
        self.assertEqual(draw["body_bytes"], "1048576")
        self.assertNotIn("encoded_body_bytes", draw)


class BuildIdentityTest(unittest.TestCase):
    def test_order_and_checkout_path_do_not_affect_the_digest(self):
        with tempfile.TemporaryDirectory() as temp:
            a, b = Path(temp) / "A", Path(temp) / "B"
            for root in (a, b):
                (root / "assets").mkdir(parents=True)
            (a / "index.html").write_bytes(b"app")
            (a / "assets" / "logo").write_bytes(b"\x00\xff")
            (b / "assets" / "logo").write_bytes(b"\x00\xff")
            (b / "index.html").write_bytes(b"app")
            first = build_identity(a)
            self.assertEqual(first, build_identity(b))
            self.assertEqual(set(first), {"files", "sha256"})
            self.assertEqual(first["files"], 2)
            self.assertRegex(first["sha256"], "^[a-f0-9]{64}$")
            (b / "assets" / "logo").rename(b / "logo")
            self.assertNotEqual(first, build_identity(b))
            (a / "assets" / "logo").write_bytes(b"\x01\xff")
            self.assertNotEqual(first, build_identity(a))


if __name__ == "__main__":
    unittest.main()
