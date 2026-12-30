"""Exercise deployment on temporary local Git repositories with a recording Docker stub."""
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

DEPLOY = Path(__file__).resolve().parents[1] / "deploy"


@unittest.skipUnless(os.name == "posix" and shutil.which("bash") and shutil.which("git"),
                     "Unix shell and Git required")
class DeploymentCheckoutTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.base = Path(temp.name)
        self.app = self.base / "app"
        self.client = self.app / "DicomVisionClient"
        self.server = self.app / "DicomVisionServer"
        self.env = self.client / "deploy" / ".env"
        self.log = self.base / "calls"
        self.upstream = self.base / "origins"
        self.variables = {
            "PATH": str(self.base) + os.pathsep + os.environ["PATH"],
            "HOME": str(self.base),
            "GIT_CONFIG_NOSYSTEM": "1",
            "GIT_ALLOW_PROTOCOL": "file",
            "APP_DIR": str(self.app),
            "CLIENT_REPO": str(self.upstream / self.client.name),
            "SERVER_REPO": str(self.upstream / self.server.name),
            "CALLS": str(self.log),
        }
        self.executable("docker", 'echo "$*|$PUBLIC_ORIGIN|$WEB_PORT|$WEB_BROWSER_ORIGIN" >> "$CALLS"')
        self.executable("flock", 'exit 0')
        self.executable("timeout", 'shift\nexec "$@"')
        for repo in [self.client, self.server]:
            remote = self.upstream / repo.name
            remote.mkdir(parents=True)
            self.git(remote, "init", "-q", "-b", "main")
            if repo == self.client:
                (remote / "deploy").mkdir()
                (remote / "deploy/docker-compose.yml").write_text("services: {}\n")
                (remote / ".gitignore").write_text("/deploy/.env\n")
            self.commit(remote, "original")
            self.git(remote, "clone", "-q", str(remote), str(repo))
            self.commit(remote, "updated")

    def executable(self, name, body):
        target = self.base / name
        target.write_text("#!/bin/sh\n" + body + "\n")
        target.chmod(0o700)

    def git(self, path, *args):
        return subprocess.check_output(
            ["git", "-C", str(path), "-c", "user.name=Fixture",
             "-c", "user.email=fixture@example.invalid", *args],
            env=self.variables, text=True, timeout=15,
        ).strip()

    def commit(self, path, text):
        (path / "tracked").write_text(text)
        self.git(path, "add", ".")
        self.git(path, "commit", "-qm", text)

    def run_script(self, **overrides):
        return subprocess.run(["bash", str(DEPLOY / "deploy.sh")], capture_output=True,
                              env={**self.variables, **overrides}, text=True, timeout=20)

    def test_clean_pair_fast_forwards_without_replacing_site_settings(self):
        self.env.write_text("WEB_PORT=127.0.0.1:18888\n")
        result = self.run_script(PUBLIC_ORIGIN="https://viewer.example.org", WEB_PORT="127.0.0.1:18888")
        self.assertEqual(result.returncode, 0, result.stderr)
        for repo in [self.client, self.server]:
            self.assertEqual((repo / "tracked").read_text(), "updated")
        self.assertEqual(self.env.read_text(), "WEB_PORT=127.0.0.1:18888\n")
        logs = self.log.read_text().splitlines()
        self.assertEqual(len(logs), 2)
        for line in logs:
            self.assertIn("--env-file /dev/null", line)
            self.assertTrue(line.endswith("|https://viewer.example.org|127.0.0.1:18888|https://viewer.example.org"))

    def test_360_site_settings_must_be_preserved_before_updating(self):
        cases = [
            "COMPOSE_PROJECT_NAME=unit-a",
            "WEB_UPLOAD_MAX_FILES=90",
            "WEB_UPLOAD_MAX_BYTES=1048576",
            "WEB_UPLOAD_MAX_AGE_SECONDS=360",
            "WEB_UPLOAD_CLEANUP_INTERVAL_SECONDS=65",
            "PACS_WADO_CACHE_MAX_AGE_SECONDS=600",
            "WEB_SAMPLE_DICOM_PATH=/app/site-sample",
            "VITE_WEB_APP_MODE=web",
            "EXPOSE_API_DOCS=true",
            "VITE_CLIENT_SLICE_RENDERING=0",
            "PUBLIC_ORIGIN=https://127.0.0.1:8443",
            "WEB_BROWSER_ORIGIN=https://127.0.0.1:8443",
            "WEB_PORT=127.0.0.1:18086",
            'export COMPOSE_PROJECT_NAME = "custom"',
            "COMPOSE_FILE=local.yml",
            "unsupported syntax",
        ]
        for line in cases:
            with self.subTest(key=line.partition("=")[0]):
                data = f"# local site\n{line}\n"
                self.env.write_text(data)
                result = self.run_script()
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("deploy/.env", result.stderr)
                self.assertNotIn(line, result.stderr)
                self.assertFalse(self.log.exists())
                self.assertEqual(self.env.read_text(), data)
                for repo in [self.client, self.server]:
                    self.assertEqual((repo / "tracked").read_text(), "original")

    def test_direct_compose_override_is_not_dropped_by_manual_deploy(self):
        for name in ("docker-compose.override.yaml", "docker-compose.override.yml", "compose.override.yml",
                     "compose.override.yaml", "compose.yaml", "compose.yml", "docker-compose.yaml"):
            with self.subTest(name=name):
                extra = self.env.with_name(name)
                original = "services:\n  backend:\n    volumes: [./site-data:/data]\n"
                extra.write_text(original)
                result = self.run_script(SKIP_GIT_SYNC="1")
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("/data", result.stderr)
                self.assertFalse(self.log.exists())
                self.assertEqual(extra.read_text(), original)
                extra.unlink()

    def test_generated_default_site_upgrades_and_explicit_custom_site_stays_pinned(self):
        defaults = ("PUBLIC_ORIGIN=same-origin\nWEB_PORT=127.0.0.1:18080\nVITE_WEB_APP_MODE=demo-web\n"
                    "EXPOSE_API_DOCS=false\nWEB_SAMPLE_DICOM_PATH=/app/generated-demo\n"
                    "WEB_UPLOAD_MAX_FILES=20000\nWEB_UPLOAD_MAX_BYTES=2147483648\n"
                    "WEB_UPLOAD_MAX_AGE_SECONDS=1800\nWEB_UPLOAD_CLEANUP_INTERVAL_SECONDS=1800\n"
                    "PACS_WADO_CACHE_MAX_AGE_SECONDS=86400\n")
        self.env.write_text(defaults)
        result = self.run_script()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.env.read_text(), defaults)
        self.log.unlink()
        self.env.write_text("COMPOSE_PROJECT_NAME=unit-a\nWEB_UPLOAD_MAX_FILES=90")
        result = self.run_script(SKIP_GIT_SYNC="1", COMPOSE_PROJECT_NAME="unit-b", WEB_UPLOAD_MAX_FILES="90")
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse(self.log.exists())
        result = self.run_script(SKIP_GIT_SYNC="1", COMPOSE_PROJECT_NAME="unit-a", WEB_UPLOAD_MAX_FILES="90")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("--env-file /dev/null", self.log.read_text())

    def test_preflight_both_repos_before_updating_either(self):
        for state in ["modified", "staged", "local-commit"]:
            with self.subTest(state=state):
                if state == "modified":
                    (self.server / "tracked").write_text("local")
                elif state == "staged":
                    self.git(self.server, "add", "tracked")
                else:
                    self.commit(self.server, "local")
                head = self.git(self.server, "rev-parse", "HEAD")
                result = self.run_script()
                self.assertEqual((self.server / "tracked").read_text(), "local")
                self.assertEqual((self.client / "tracked").read_text(), "original")
                self.assertEqual(self.git(self.server, "rev-parse", "HEAD"), head)
                self.assertNotEqual(result.returncode, 0)
                self.assertFalse(self.log.exists())

    def test_only_sync_requested_repos_and_keep_existing_remotes(self):
        self.git(self.server, "remote", "set-url", "origin", "preserve-local-origin")
        result = self.run_script()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.git(self.server, "remote", "get-url", "origin"), "preserve-local-origin")
        self.assertEqual((self.server / "tracked").read_text(), "updated")

    def test_pinned_snapshot_keeps_both_sources_and_site_file(self):
        (self.server / "tracked").write_text("pinned")
        self.env.write_text("SITE_FILE=preserve\n")
        result = self.run_script(SKIP_GIT_SYNC="1", WEB_PORT="127.0.0.1:18776")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((self.client / "tracked").read_text(), "original")
        self.assertEqual((self.server / "tracked").read_text(), "pinned")
        self.assertEqual(self.env.read_text(), "SITE_FILE=preserve\n")
        self.assertIn("127.0.0.1:18776", self.log.read_text())

    def test_first_install_and_subsequent_fast_forward(self):
        empty = self.base / "fresh"
        for label in ["updated", "next"]:
            if label == "next":
                for project in [self.client, self.server]:
                    self.commit(self.upstream / project.name, label)
            result = self.run_script(APP_DIR=str(empty))
            self.assertEqual(result.returncode, 0, result.stderr)
            for project in [self.client, self.server]:
                self.assertEqual((empty / project.name / "tracked").read_text(), label)

    def test_non_git_target_is_not_moved(self):
        prepared = self.base / "manual"
        old = prepared / self.server.name / "local"
        old.parent.mkdir(parents=True)
        old.write_text("keep")
        result = self.run_script(APP_DIR=str(prepared))
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse((prepared / self.client.name).exists())
        self.assertEqual(old.read_text(), "keep")
        self.assertFalse(self.log.exists())

    def test_other_branch_even_when_clean_and_behind(self):
        self.git(self.server, "switch", "-qc", "other")
        self.assertNotEqual(self.run_script().returncode, 0)
        self.assertEqual((self.client / "tracked").read_text(), "original")
        self.assertEqual((self.server / "tracked").read_text(), "original")
        self.assertFalse(self.log.exists())

    def test_incoming_file_wont_replace_ignored_site_file(self):
        self.env.write_text("SITE_FILE=keep\n")
        remote = self.upstream / self.client.name
        (remote / "deploy/.env").write_text("SITE_FILE=remote\n")
        self.git(remote, "add", "-f", "deploy/.env")
        self.git(remote, "commit", "-qm", "track file")
        self.assertNotEqual(self.run_script().returncode, 0)
        self.assertEqual(self.env.read_text(), "SITE_FILE=keep\n")
        self.assertFalse(self.log.exists())

    def test_no_replacing_existing_server_or_firewall_configuration(self):
        # Never run the privileged host installer on a developer's computer.
        installer = (DEPLOY / "install-ubuntu.sh").read_text()
        for command in ["/etc/docker/daemon.json", "systemctl restart docker", "ufw --force", "ufw allow"]:
            self.assertNotIn(command, installer)


if __name__ == "__main__":
    unittest.main()
