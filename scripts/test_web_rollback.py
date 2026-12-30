"""A 3.6.0 rollback must not reactivate the origin-wide cache purge."""
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from zipfile import ZipFile

import prepare_web_rollback as rollback


class WebRollbackTest(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        root = Path(folder.name)
        self.archive, self.target = root / "old.zip", root / "stage"
        with ZipFile(self.archive, "w") as z:
            z.writestr("index.html", b"old-entry")
            z.writestr("assets/chunk.js", b"old-app")
            z.writestr("sw.js", b"old-worker")
        self.digest = sha256(self.archive.read_bytes()).hexdigest()

    def test_only_worker_is_replaced(self):
        with patch.object(rollback, "OFFICIAL_WEB_360", self.digest):
            rollback.prepare(self.archive, self.target)
        self.assertEqual((self.target / "index.html").read_bytes(), b"old-entry")
        self.assertEqual((self.target / "assets/chunk.js").read_bytes(), b"old-app")
        worker = (self.target / "sw.js").read_bytes()
        self.assertEqual(worker, rollback.WORKER.read_bytes())
        self.assertNotIn(b"caches.keys(", worker)
        self.assertIn(b"caches.delete('dicomvision-web-shell-v1')", worker)
        self.assertEqual(sha256(self.archive.read_bytes()).hexdigest(), self.digest)

    def test_refuses_a_different_build_before_writing(self):
        with self.assertRaisesRegex(ValueError, "3.6.0"):
            rollback.prepare(self.archive, self.target)
        self.assertFalse(self.target.exists())

    def test_refuses_existing_directories_even_if_empty(self):
        self.target.mkdir()
        with patch.object(rollback, "OFFICIAL_WEB_360", self.digest), self.assertRaises(FileExistsError):
            rollback.prepare(self.archive, self.target)
        self.assertEqual(list(self.target.iterdir()), [])
