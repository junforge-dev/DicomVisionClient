"""Adversarial checks for the non-publishing installer verification."""

from base64 import b64encode
from hashlib import sha512
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest import mock

import verify_windows_desktop as windows


class VerificationTest(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)

    def test_disposable_host_required(self):
        env = dict(GITHUB_ACTIONS="true", RUNNER_OS="Windows", RUNNER_ENVIRONMENT="github-hosted",
                   GITHUB_REPOSITORY="junforge-dev/DicomVisionClient", GITHUB_REF_TYPE="branch",
                   GITHUB_REF_NAME="codex/check")
        windows.require_disposable_host(env)
        for key in env:
            with self.subTest(key=key), self.assertRaises(RuntimeError):
                windows.require_disposable_host({**env, key: ""})
        for key, value in (("RUNNER_ENVIRONMENT", "self-hosted"), ("GITHUB_REF_TYPE", "tag"),
                           ("GITHUB_REF_NAME", "main")):
            with self.subTest(value=value), self.assertRaises(RuntimeError):
                windows.require_disposable_host({**env, key: value})

    def test_pins_reject_mutable_refs_and_disagreeing_checkouts(self):
        for ref in ("main", "v3.6.1", "abcd1234", "a" * 40 + "\n"):
            with self.subTest(ref=ref), self.assertRaises(RuntimeError):
                windows.verify_head(self.root, ref)
        with mock.patch.object(windows.subprocess, "check_output", return_value="a" * 40):
            with self.assertRaisesRegex(RuntimeError, "differs"):
                windows.verify_head(self.root, "b" * 40)

    def test_kernel_lock_must_match_all_three_packages(self):
        source = {name: dict(git=windows.SOURCE, rev=windows.ISOTOME, subdirectory=f"packages/{name}")
                  for name in windows.PACKAGES}
        project = {"tool": {"uv": {"sources": source}}}
        lock = {"package": [{"name": name, "source": {"git":
                f"{windows.SOURCE}?subdirectory=packages%2F{name}&rev={windows.ISOTOME}#{windows.ISOTOME}"}}
                            for name in source]}
        windows.verify_isotome(project, lock)
        for item in lock["package"]:
            with self.subTest(name=item["name"]), mock.patch.dict(item["source"], git=windows.SOURCE):
                with self.assertRaisesRegex(RuntimeError, "lock"):
                    windows.verify_isotome(project, lock)

    def test_installer_digest_size_and_metadata(self):
        file = self.root / "DicomVision-3.6.1-Setup.exe"
        file.write_bytes(b"original")
        size = file.stat().st_size
        digest = windows.sha256(file)
        windows.verify_setup(file, digest, size)
        with self.assertRaises(RuntimeError):
            windows.verify_setup(file, digest, size + 1)
        checksum = b64encode(sha512(file.read_bytes()).digest()).decode()
        info = dict(version=windows.CANDIDATE, path=file.name, sha512=checksum,
                    files=[dict(url=file.name, sha512=checksum, size=size)])
        (self.root / "latest.yml").write_text(json.dumps(info))
        file.with_suffix(".exe.blockmap").write_bytes(b"fixture")
        windows.verify_update_metadata(file)
        file.write_bytes(b"tampered")
        with self.assertRaises(RuntimeError):
            windows.verify_setup(file, digest, size)
        with self.assertRaises(RuntimeError):
            windows.verify_update_metadata(file)

    def test_embedded_files_are_verified_beyond_the_launcher(self):
        module = windows.BACKEND.parent / "_internal/core.dll"
        for path in (windows.EXE, windows.ASAR, windows.BACKEND, module):
            (self.root / path).parent.mkdir(parents=True, exist_ok=True)
            (self.root / path).write_bytes(b"old")
        old = windows.fingerprint(self.root)
        (self.root / windows.ASAR).write_bytes(b"new")
        mixed = windows.fingerprint(self.root)
        with self.assertRaisesRegex(RuntimeError, "service did not upgrade"):
            windows.verify_upgrade(old, mixed, mixed)
        (self.root / module).write_bytes(b"new")
        new = windows.fingerprint(self.root)
        windows.verify_upgrade(old, new, new)
        with self.assertRaisesRegex(RuntimeError, "differs"):
            windows.verify_upgrade(old, new, mixed)
        with self.assertRaisesRegex(RuntimeError, "Client did not upgrade"):
            windows.verify_upgrade(new, new, new)

    def test_existing_user_profile_is_never_modified(self):
        path = self.root / "DicomVision"
        with windows.default_profile_guard(self.root):
            self.assertTrue((path / "upgrade-sentinel").is_file())
        self.assertFalse(path.exists())
        with self.assertRaises(RuntimeError):
            with windows.default_profile_guard(self.root):
                (path / "upgrade-sentinel").write_bytes(b"replaced")
        path.mkdir()
        with self.assertRaises(FileExistsError), windows.default_profile_guard(self.root):
            self.fail("Reached an existing profile")
        self.assertEqual(list(path.iterdir()), [])

    def test_chromium_preferences_file_uses_fallback(self):
        self.assertEqual(windows.settings_path(self.root), self.root / "preferences/ui-preferences.json")
        (self.root / "preferences").write_text("browser")
        self.assertEqual(windows.settings_path(self.root), self.root / "preferences-store/ui-preferences.json")

    def test_only_legacy_phases_may_report_a_separate_worker(self):
        for phase in ("baseline", "upgrade", "restart", "rollback"):
            self.assertEqual(windows.reader_mode(phase, f"default {phase} passed\n"), "default")
        for phase in ("baseline", "rollback"):
            self.assertEqual(windows.reader_mode(phase, f"isolated {phase} passed"), "legacy-vtk-isolated")
        for phase in ("upgrade", "restart"):
            for output in ("", f"isolated {phase} passed", "default baseline passed", f"{phase} passed"):
                with self.subTest(phase=phase, output=output), self.assertRaises(RuntimeError):
                    windows.reader_mode(phase, output)

    def test_firewall_cleanup_on_reader_failure(self):
        with mock.patch.object(windows, "powershell") as invoke:
            with self.assertRaisesRegex(RuntimeError, "reader"), windows.offline_apps([self.root / windows.EXE]):
                raise RuntimeError("reader")
        create, delete = invoke.call_args_list
        self.assertEqual(create.kwargs["DV_GROUP"], delete.kwargs["DV_GROUP"])
        self.assertIn("Remove-NetFirewallRule", delete.args[0])


if __name__ == "__main__":
    unittest.main()
