"""Only temporary directories, synthetic sources and a Docker command recorder."""
from pathlib import Path
import os
import shutil
import subprocess
import sys
import tarfile
import tempfile
import time
import unittest

DEPLOY = Path(__file__).resolve().parents[1] / "deploy"
NAMES = ("DicomVisionClient", "DicomVisionServer")
ENV_FILES = ("DicomVisionClient/deploy/.env", "DicomVisionClient/.env", "DicomVisionServer/.env")


@unittest.skipUnless(os.name == "posix", "Deployment requires a POSIX host")
class UploadTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.site = self.root / "test site"
        self.site.mkdir()
        self.state = self.site / ".dicomvision-upload"
        self.previous = self.state / "previous"
        self.bin = self.root / "bin"
        self.bin.mkdir()
        self.job = 0
        self.env = {
            "APP_DIR": str(self.site),
            "DEPLOY_LOG_DIR": str(self.root / "logs"),
            "DEPLOY_LOCK_FILE": str(self.root / "deploy.lock"),
            "DEPLOY_UPLOAD_LOCK_FILE": str(self.root / "upload.lock"),
            "HOME": str(self.root),
            "TMPDIR": str(self.root),
            "PATH": str(self.bin),
            "WEB_PORT": "127.0.0.1:18777",
            "PUBLIC_ORIGIN": "same-origin",
            "WEB_BROWSER_ORIGIN": "https://127.0.0.1:8443",
        }
        for name in "awk bash cat chmod cp date dirname env grep gzip mkdir mktemp nohup rm sleep tar tr".split():
            (self.bin / name).symlink_to(shutil.which(name, path="/bin:/usr/bin"))
        (self.bin / "python3").symlink_to(sys.executable)
        # Exercise the kernel's advisory locks on hosts without util-linux.
        self.program("flock", """#!/usr/bin/env python3
import fcntl, os, sys, time
fd = int(sys.argv[-1])
if os.getenv('BAD_LOCK') == str(fd): sys.exit(81)
end = time.monotonic() + (6 if '-w' in sys.argv else 0)
while True:
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        break
    except BlockingIOError:
        if time.monotonic() >= end: sys.exit(1)
        time.sleep(.02)
""")
        self.program("docker", """#!/bin/bash
set -eu
[[ "$1" == compose && "$PWD" == "$APP_DIR/DicomVisionClient/deploy" ]] || exit 99
echo "$*|$WEB_PORT|$PUBLIC_ORIGIN|$WEB_BROWSER_ORIGIN" >> "$JOB_DIR/calls"
if [[ " $* " == *" up "* && -n "${BLOCK:-}" ]]; then
    for _ in {1..150}; do
        if [[ -f "$JOB_DIR/go" ]]; then break; fi
        sleep .04
    done
fi
if [[ -n "${FAIL_COMMAND:-}" && " $* " == *" $FAIL_COMMAND "* ]]; then exit 74; fi
""")
        self.program("mv", """#!/bin/bash
set -eu
count=0
if [[ -f "$JOB_DIR/moves" ]]; then read -r count < "$JOB_DIR/moves"; fi
echo $((++count)) > "$JOB_DIR/moves"
if [[ ",${FAIL_RENAMES:-}," == *",$count,"* ]]; then exit 73; fi
if [[ "${TAKE_DEST:-}" == "$count" ]]; then
    mkdir "${!#}"
    echo kept > "${!#}/station.txt"
fi
# CI deployment targets GNU mv on Ubuntu. Simulate its no-clobber
# success-without-move behavior when testing on the macOS host.
if [[ "$OSTYPE" == darwin* && "$1" == -nT && "$2" == -- ]]; then
    [[ ! -e "$4" && ! -L "$4" ]] || exit 0
    shift 2
fi
exec /bin/mv "$@"
""")

    def program(self, name, text):
        path = self.bin / name
        path.unlink(missing_ok=True)  # Replace a fixture link without writing through it.
        with path.open("x") as stream:
            stream.write(text)
        path.chmod(0o700)

    def sources(self, root, label):
        client, server = (root / name for name in NAMES)
        (client / "deploy").mkdir(parents=True)
        (server / "app").mkdir(parents=True)
        for name in ("browser-origin.sh", "check-site-settings.sh", "deploy.sh", "docker-compose.yml"):
            shutil.copy2(DEPLOY / name, client / "deploy" / name)
        for path in (client / "Dockerfile.web", server / "Dockerfile", server / "app/main.py"):
            path.write_text(label)
        (client / "package.json").write_text('{"name":"dicom-vision"}')
        (server / "pyproject.toml").write_text('name = "dicomvision-server"\n')

    def pair(self, root, expected):
        for name, file in zip(NAMES, ("Dockerfile.web", "Dockerfile")):
            path = root / name
            if expected is None:
                self.assertFalse(path.exists(), path)
            else:
                self.assertEqual((path / file).read_text(), expected)

    def start(self, label, corrupt=False, **overrides):
        self.job += 1
        job = f"19-{self.job}-1"
        folder = self.root / job
        folder.mkdir()
        self.sources(folder, label)
        for name in NAMES:
            archive = folder / f"{name}-{job}.tar.gz"
            with tarfile.open(archive, "w:gz") as bundle:
                bundle.add(folder / name, arcname=".")
            if corrupt and name == NAMES[1]:
                archive.write_bytes(b"broken")
        runner = folder / f"dicomvision-deploy-{job}.sh"
        shutil.copy2(DEPLOY / "apply-upload.sh", runner)
        proc = subprocess.Popen(["/bin/bash", str(runner)], cwd=folder, stdout=subprocess.PIPE,
                                stderr=subprocess.STDOUT, env={**self.env, "JOB_DIR": str(folder), **overrides})
        return folder, proc

    def finish(self, task, expected=0):
        folder, proc = task
        stdout = proc.communicate(timeout=15)[0]
        logs = [p.read_text() for p in (self.root / "logs").glob(f"deploy-{folder.name}.*")]
        if expected is None:
            self.assertNotEqual(proc.returncode, 0)
        else:
            self.assertEqual(proc.returncode, expected, (stdout, logs))
        return folder

    def upload(self, label, expected=0, **opts):
        return self.finish(self.start(label, **opts), expected)

    def test_archive_and_lock_failures_preserve_current_and_unowned_files(self):
        self.upload("A")
        for name in NAMES:
            for suffix in (".next", ".previous"):
                path = self.site / (name + suffix)
                path.mkdir()
                (path / "site.ini").write_text("preserve")
        for opts, code in [({"corrupt": True}, None), *[({"BAD_LOCK": fd}, 81) for fd in "897"]]:
            folder = self.upload("B", code, **opts)
            self.assertFalse((folder / "calls").exists())
            self.pair(self.site, "A")
            self.pair(self.previous, None)
        self.upload("C")
        self.pair(self.previous, "A")
        self.assertEqual([p.read_text() for p in self.site.glob("DicomVision*.*/*ini")], ["preserve"] * 4)

    def test_legacy_pair_environment_survives_success_failure_and_rotation(self):
        self.sources(self.site, "A")
        self.upload("B", None)  # An unmarked checkout cannot be adopted.
        self.assertFalse(self.state.exists())
        legacy = self.site / ".dicomvision-deploy-runner.sh"
        legacy.write_text('bash "$APP_DIR/DicomVisionClient/deploy/deploy.sh"\n')
        self.upload("B", None)  # A local wrapper alone does not identify a legacy deployment.
        self.assertFalse(self.state.exists())
        legacy.write_text('exec 9>"${DEPLOY_LOCK_FILE:-/var/lock/dicomvision-deploy.lock}"\n' + legacy.read_text())
        for item in ENV_FILES:
            (self.site / item).write_text("WEB_PORT=127.0.0.1:11111\n")
        for version, rc, kw, current, previous in [
            ("B", 0, {}, "B", "A"), ("C", 74, {"FAIL_COMMAND": "up"}, "B", "A"),
            ("H", 74, {"FAIL_COMMAND": "--wait"}, "B", "A"),
            ("D", 74, {"FAIL_COMMAND": "ps"}, "B", "A"), ("E", 0, {}, "E", "B"),
        ]:
            job = self.upload(version, rc, **kw)
            self.assertIn("|127.0.0.1:18777|same-origin|https://127.0.0.1:8443", (job / "calls").read_text())
            self.pair(self.site, current)
            self.pair(self.previous, previous)
            self.assertEqual({p.name for p in self.state.iterdir()}, {"previous", "owner"})
            for directory in (self.site, self.previous):
                for item in ENV_FILES:
                    self.assertEqual((directory / item).read_text(), "WEB_PORT=127.0.0.1:11111\n")
        self.assertTrue(legacy.is_file())

    def test_custom_manual_settings_cannot_silently_switch_to_the_default_upload_site(self):
        self.upload("A")
        self.upload("B")
        settings = self.site / ENV_FILES[0]
        for field in ["COMPOSE_PROJECT_NAME=unit-a", "WEB_UPLOAD_MAX_FILES=90"]:
            with self.subTest(key=field.partition("=")[0]):
                settings.write_text(field + "\n")
                job = self.upload("C", None)
                self.assertFalse((job / "moves").exists())
                self.assertFalse((job / "calls").exists())
                self.assertFalse((self.state / "pending").exists())
                self.assertEqual(settings.read_text(), field + "\n")
                self.pair(self.site, "B")
                self.pair(self.previous, "A")

        settings.unlink()
        extra = settings.with_name("compose.override.yml")
        extra.write_text("services: {}\n")
        job = self.upload("C", None)
        self.assertFalse((job / "moves").exists())
        self.assertTrue(extra.is_file())
        self.pair(self.site, "B")
        self.pair(self.previous, "A")

    def test_automatic_update_preserves_custom_project_and_data_mounts(self):
        self.upload("A")
        self.upload("B")
        template = self.site / "DicomVisionClient/deploy/docker-compose.yml"
        standard = template.read_text()
        for scenario, custom in {
            "bind": standard.replace("dicomvision-data:/data", "./images:/data"),
            "named": standard + "    name: other-store\n",
            "data subdirectory": standard.replace(":/data\n", ":/data\n      - ./studies:/data/uploads\n"),
            "project": "name: custom-project\n" + standard,
        }.items():
            with self.subTest(scenario=scenario):
                self.assertNotEqual(standard, custom)
                template.write_text(custom)
                job = self.upload("C", None)
                self.assertFalse((job / "moves").exists())
                self.assertFalse((job / "calls").exists())
                self.assertFalse((self.state / "pending").exists())
                self.assertEqual(template.read_text(), custom)
                self.pair(self.site, "B")
                self.pair(self.previous, "A")

    def test_bootstrap_git_clone_is_separate_from_an_empty_upload_site(self):
        checkout = self.site / "DicomVisionClient/.git"
        checkout.mkdir(parents=True)
        job = self.upload("A", None)
        self.assertTrue(checkout.is_dir())
        self.assertFalse((job / "calls").exists())
        self.assertFalse(self.state.exists())
        self.site = self.root / "empty upload site"
        self.env["APP_DIR"] = str(self.site)
        self.upload("A")
        self.pair(self.site, "A")

    def test_directory_appearing_at_switch_is_never_merged_or_deleted(self):
        self.upload("A")
        self.upload("B", 70, TAKE_DEST="3")
        occupied = self.site / NAMES[0]
        self.assertEqual(sorted(p.name for p in occupied.iterdir()), ["station.txt"])
        self.assertEqual((occupied / "station.txt").read_text(), "kept\n")
        pending = self.state / "pending"
        self.assertEqual((pending / "saved" / NAMES[0] / "Dockerfile.web").read_text(), "A")
        self.assertEqual((pending / "incoming" / NAMES[0] / "Dockerfile.web").read_text(), "B")
        self.assertEqual((self.site / NAMES[1] / "Dockerfile").read_text(), "A")

    def test_all_switch_failures_restore_both_pairs_before_retry(self):
        self.upload("A")
        self.upload("B")
        for number in range(1, 7):
            self.upload("C", 73, FAIL_RENAMES=str(number))
            self.pair(self.site, "B")
            self.pair(self.previous, "A")
            self.assertFalse((self.state / "pending").exists())
        self.upload("C")
        self.pair(self.site, "C")
        self.pair(self.previous, "B")

    def test_failed_restore_stops_retries_and_keeps_the_unrestored_source(self):
        self.upload("A")
        self.upload("B", 70, FAIL_RENAMES="4,5")
        self.assertTrue((self.state / "pending/saved/DicomVisionClient/Dockerfile.web").exists())
        self.upload("C", None)
        self.assertTrue((self.state / "pending/saved/DicomVisionClient/Dockerfile.web").exists())
        manual = subprocess.run(["/bin/bash", str(DEPLOY / "deploy.sh")], cwd=self.site,
                                env={**self.env, "SKIP_GIT_SYNC": "1", "JOB_DIR": str(self.root)},
                                capture_output=True, timeout=3)
        self.assertNotEqual(manual.returncode, 0)
        self.assertFalse((self.root / "calls").exists())

    def test_refuse_unowned_backup_or_symlink(self):
        self.upload("A")
        self.previous.mkdir()
        note = self.previous / "site.ini"
        note.write_text("preserve")
        self.upload("B", None)
        self.assertEqual(note.read_text(), "preserve")
        note.unlink()
        self.previous.rmdir()
        link = self.site / ENV_FILES[0]
        link.symlink_to(self.root / "unrelated")
        self.upload("B", None)
        self.assertTrue(link.is_symlink())
        self.assertFalse((self.root / "unrelated").exists())
        self.pair(self.site, "A")

    def test_concurrent_uploads_and_manual_update_use_the_same_site_lock(self):
        self.upload("A", 74, FAIL_COMMAND="up")
        self.pair(self.site, None)
        first = self.start("B", BLOCK="1")
        end = time.monotonic() + 4
        while not (first[0] / "calls").exists() and time.monotonic() < end:
            time.sleep(.02)
        self.assertTrue((first[0] / "calls").exists())
        second = self.start("C")
        try:
            manual = subprocess.run(["/bin/bash", str(DEPLOY / "deploy.sh")], cwd=self.site,
                                    env={**self.env, "SKIP_GIT_SYNC": "1", "JOB_DIR": str(self.root)},
                                    capture_output=True, timeout=3)
            self.assertNotEqual(manual.returncode, 0)
            self.assertFalse((self.root / "calls").exists())
            self.assertFalse((second[0] / "calls").exists())
        finally:
            (first[0] / "go").touch()
            self.finish(first)
            self.finish(second)
        self.pair(self.site, "C")
        self.pair(self.previous, "B")

    def test_manual_background_launch_preserves_local_runner_and_colliding_logs(self):
        self.sources(self.site, "A")
        runner = self.site / ".dicomvision-deploy-runner.sh"
        runner.write_text("user-owned\n")
        runner.chmod(0o600)
        self.program("date", "#!/bin/bash\necho 20260101000000\n")
        self.program("nohup", """#!/bin/bash
set +e
echo "test-job-$RUN"
"$@"
echo "$?" > "$JOB_DIR/result-$RUN"
/bin/mv "$JOB_DIR/result-$RUN" "$JOB_DIR/completed-$RUN"
""")
        for number in ("1", "2"):
            proc = subprocess.run(["/bin/bash", str(DEPLOY / "start-deploy.sh")], cwd=self.site,
                                  env={**self.env, "SKIP_GIT_SYNC": "1", "JOB_DIR": str(self.root), "RUN": number},
                                  text=True, capture_output=True, timeout=4)
            self.assertEqual(proc.returncode, 0, proc.stderr)
            done = self.root / f"completed-{number}"
            end = time.monotonic() + 4
            while not done.exists() and time.monotonic() < end:
                time.sleep(.02)
            self.assertEqual(done.read_text().strip(), "0")
        logs = [f.read_text() for f in (self.root / "logs").glob("deploy-*")]
        self.assertEqual((runner.read_text(), runner.stat().st_mode & 0o777, len(logs)),
                         ("user-owned\n", 0o600, 2))
        self.assertEqual(sorted(log.splitlines()[0] for log in logs), ["test-job-1", "test-job-2"])


if __name__ == "__main__":
    unittest.main()
