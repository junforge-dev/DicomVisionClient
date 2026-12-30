"""Exercise the paired Windows installer only on a disposable GitHub-hosted runner."""

from base64 import b64encode
from contextlib import contextmanager
from hashlib import file_digest
from importlib import metadata
import json
import os
from pathlib import Path
import re
import runpy
import subprocess
import sys
from tempfile import TemporaryDirectory
import time
import tomllib
from uuid import uuid4


CLIENT = Path(__file__).resolve().parents[1]
SERVER = CLIENT.parent / "DicomVisionServer"
DIST = CLIENT / "dist-electron"
BASELINE = "3.6.0"
CANDIDATE = "3.6.1"
OLD_SETUP = f"DicomVision-{BASELINE}-Setup.exe"
OLD_URL = f"https://github.com/junforge-dev/DicomVisionClient/releases/download/v{BASELINE}/{OLD_SETUP}"
OLD_BYTES = 244_872_082
OLD_SHA256 = "d64437e13c6e209a5d8a007149f3dc706efc789a6b849a4354ad1cd372b4a0e0"
ISOTOME = "b88b0eae208755e8f4b7f6fedc0ff0fcd7c9f32a"
SOURCE = "https://github.com/junforge-dev/isotome.git"
PACKAGES = ("isotome-core", "isotome-ai", "isotome-pacs")
EXE = Path("DicomVision.exe")
ASAR = Path("resources/app.asar")
BACKEND = Path("resources/server/DicomVisionServer.exe")


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def report(label, **values):
    line = f"{label} " + json.dumps(values, sort_keys=True)
    print(line, flush=True)
    if "GITHUB_STEP_SUMMARY" in os.environ:
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as output:
            output.write(f"- `{line}`\n")


def verify_head(root, expected):
    require(re.fullmatch("[0-9a-f]{40}", expected), "Expected full commit ID")
    actual = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=root, text=True).strip()
    require(actual == expected, f"{root.name} checkout differs from requested commit")
    subprocess.run(["git", "diff", "--quiet", "HEAD", "--"], cwd=root, check=True)


def verify_isotome(project, lock):
    for name in PACKAGES:
        subdir = f"packages/{name}"
        require(project["tool"]["uv"]["sources"][name] ==
                {"git": SOURCE, "rev": ISOTOME, "subdirectory": subdir}, f"Unexpected {name} source")
        entries = [p["source"] for p in lock["package"] if p["name"] == name]
        expected = f"{SOURCE}?subdirectory=packages%2F{name}&rev={ISOTOME}#{ISOTOME}"
        require(entries == [{"git": expected}], f"Unexpected {name} lock")


def verify_pair(client, server, client_sha, server_sha):
    verify_head(client, client_sha)
    verify_head(server, server_sha)
    check_release = runpy.run_path(str(client / "scripts/check-release.py"))["check_release"]
    channel = check_release(f"v{CANDIDATE}", client, server)
    package = json.loads((client / "package.json").read_text(encoding="utf-8"))
    require(package["build"]["appId"] == "com.dicomvision.app" and
            package["release"]["numericSlices"] is True, "Unexpected desktop configuration")
    verify_isotome(tomllib.loads((server / "pyproject.toml").read_text(encoding="utf-8")),
                   tomllib.loads((server / "uv.lock").read_text(encoding="utf-8")))
    report("Pair", client=client_sha, server=server_sha, isotome=ISOTOME,
           version=CANDIDATE, channel=channel.splitlines()[0])


def verify_environment():
    for name in PACKAGES:
        origin = json.loads(metadata.distribution(name).read_text("direct_url.json"))
        require(origin["url"] == SOURCE and origin["subdirectory"] == f"packages/{name}" and
                origin["vcs_info"]["commit_id"] == ISOTOME, f"Unexpected installed {name} checkout")


def sha256(path):
    with path.open("rb") as src:
        return file_digest(src, "sha256").hexdigest()


def verify_setup(path, digest, size):
    require(path.stat().st_size == size and size > 0 and sha256(path) == digest,
            f"Installer integrity check failed for {path.name}")


def verify_update_metadata(installer):
    import yaml

    info = yaml.safe_load((installer.parent / "latest.yml").read_text(encoding="utf-8"))
    with installer.open("rb") as src:
        checksum = b64encode(file_digest(src, "sha512").digest()).decode("ascii")
    files = info["files"]
    require(info["version"] == CANDIDATE and info["path"] == installer.name and
            info["sha512"] == checksum and len(files) == 1 and files[0]["url"] == installer.name and
            files[0]["sha512"] == checksum and files[0]["size"] == installer.stat().st_size,
            "Update metadata does not match the local installer")
    require(installer.with_suffix(".exe.blockmap").stat().st_size > 0, "Empty installer blockmap")


def settings_path(profile):
    # Chromium can create a file named Preferences on a case-insensitive drive.
    folder = "preferences-store" if (profile / "preferences").is_file() else "preferences"
    return profile / folder / "ui-preferences.json"


def fingerprint(root):
    """Include onedir DLLs and Python modules, not only the PyInstaller launcher."""
    files = [EXE, ASAR, BACKEND]
    files.extend(path.relative_to(root) for path in (root / BACKEND.parent).rglob("*")
                 if path.is_file() and path != root / BACKEND)
    return {path: sha256(root / path) for path in files}


def verify_upgrade(old, built, installed):
    require(installed == built, "Installed client or embedded service differs from this build")
    require(old[ASAR] != installed[ASAR], "Client did not upgrade")
    require(any(old.get(path) != digest for path, digest in installed.items()
                if path.is_relative_to(BACKEND.parent)), "Embedded service did not upgrade")


def write_fixture(server, folder):
    import numpy as np
    import pydicom

    sys.path.insert(0, str(server))
    try:
        from tests.support.dicom_phantoms import write_ct_series
    finally:
        sys.path.pop(0)

    # Left, middle and right bars make a stale frame visible independently
    # of the slider, the corner labels or the selected series.
    hu = np.full((3, 64, 80), -1000, dtype=np.int16)
    for plane, column in enumerate((20, 40, 60)):
        hu[plane, 16:48, column-6:column+6] = 1000
    series = write_ct_series(folder, hu, spacing_zyx_mm=(1, 1, 1), series_description="Upgrade phantom")
    for index, path in enumerate(series.paths, 1):
        image = pydicom.dcmread(path)
        image.InstanceNumber = index
        image.save_as(path, enforce_file_format=True)


def require_disposable_host(env):
    require(env.get("GITHUB_ACTIONS") == "true" and env.get("RUNNER_OS") == "Windows" and
            env.get("RUNNER_ENVIRONMENT") == "github-hosted" and
            env.get("GITHUB_REPOSITORY") == "junforge-dev/DicomVisionClient" and
            env.get("GITHUB_REF_TYPE") == "branch" and env.get("GITHUB_REF_NAME") not in ("main", "", None),
            "Installer execution requires a review branch and a GitHub-hosted Windows runner")


def powershell(code, **extra):
    subprocess.run(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command",
                    "$ErrorActionPreference = 'Stop'\n" + code],
                   env={**os.environ, **extra}, timeout=60, check=True)


@contextmanager
def offline_apps(programs):
    # Do not alter global firewall policy. Rules only cover these temporary
    # executables and leave the embedded service's loopback connection intact.
    group = "DicomVision-Check-" + uuid4().hex
    try:
        powershell("""
        if (Get-NetFirewallProfile -PolicyStore ActiveStore | Where-Object { $_.Enabled -ne 'True' }) {
          throw 'This test requires the Windows firewall'
        }
        $paths = ConvertFrom-Json $env:DV_PROGRAMS
        $remote = '0.0.0.1-126.255.255.255','128.0.0.0-255.255.255.254','::2-ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff'
        foreach ($path in $paths) {
          New-NetFirewallRule -Group $env:DV_GROUP -DisplayName $env:DV_GROUP -Program $path `
            -Action Block -Direction Outbound -Profile Any -RemoteAddress $remote | Out-Null
        }
        $rules = @(Get-NetFirewallRule -PolicyStore ActiveStore -Group $env:DV_GROUP)
        if ($rules.Count -ne $paths.Count) { throw 'Missing isolation rule' }
        """, DV_GROUP=group, DV_PROGRAMS=json.dumps([str(p) for p in programs]))
        yield
    finally:
        powershell("""
        Get-NetFirewallRule -Group $env:DV_GROUP -ErrorAction SilentlyContinue | Remove-NetFirewallRule
        """, DV_GROUP=group)


@contextmanager
def default_profile_guard(parent):
    # The private profile exercises Electron's settings API. A separate
    # sentinel also catches a destructive uninstall at the normal location.
    profile = parent / "DicomVision"
    profile.mkdir(exist_ok=False)
    marker = profile / "upgrade-sentinel"
    value = uuid4().bytes
    try:
        marker.write_bytes(value)
        yield
        require(marker.read_bytes() == value, "Installer changed the default user data directory")
    finally:
        marker.unlink(missing_ok=True)
        if profile.exists() and not any(profile.iterdir()):
            profile.rmdir()


def registered_versions():
    import winreg

    versions = []
    uninstall = r"Software\Microsoft\Windows\CurrentVersion\Uninstall"
    for hive in (winreg.HKEY_LOCAL_MACHINE, winreg.HKEY_CURRENT_USER):
        for view in (winreg.KEY_WOW64_32KEY, winreg.KEY_WOW64_64KEY):
            try:
                listings = winreg.OpenKey(hive, uninstall, 0, winreg.KEY_READ | view)
            except FileNotFoundError:
                continue
            with listings:
                for i in range(winreg.QueryInfoKey(listings)[0]):
                    try:
                        with winreg.OpenKey(listings, winreg.EnumKey(listings, i), 0, winreg.KEY_READ | view) as key:
                            if winreg.QueryValueEx(key, "DisplayName")[0] == "DicomVision":
                                versions.append((winreg.QueryValueEx(key, "DisplayVersion")[0],
                                                 winreg.QueryValueEx(key, "QuietUninstallString")[0]))
                    except FileNotFoundError:
                        continue
    return versions


def verify_registration(target, version):
    import winreg

    command = f'"{target / "Uninstall DicomVision.exe"}" /allusers /S'
    require(registered_versions() == [(version, command)], "Missing, duplicate or stale installed version")
    for suffix in (".dcm", ".dicom"):
        progid = winreg.QueryValue(winreg.HKEY_CURRENT_USER, "Software\\Classes\\" + suffix)
        require(progid == "DicomVision.DICOM", f"Incorrect {suffix} association")
    opener = winreg.QueryValue(winreg.HKEY_CURRENT_USER,
                               r"Software\Classes\DicomVision.DICOM\shell\open\command")
    require(opener == f'"{target / EXE}" "%1"', "DICOM association points to another installation")


def check_decoders(executable):
    raw = subprocess.check_output([executable, "--self-test"], cwd=executable.parent, timeout=180)
    result = json.loads(raw.strip().splitlines()[-1])
    require(result["ok"] is True and result["decoders"] and result["jpegLsRoundtripSamples"] == 1024 and
            result["segRoundtripVoxels"] == 16, "Frozen codec or SEG round trip failed")


def reader_mode(phase, output):
    if output.strip() == f"default {phase} passed":
        return "default"
    if phase in ("baseline", "rollback") and output.strip() == f"isolated {phase} passed":
        return "legacy-vtk-isolated"
    raise RuntimeError("Missing installed reader acknowledgement")


def exercise(work):
    require_disposable_host(os.environ)
    require(sys.platform == "win32" and work.parent.samefile(os.environ["RUNNER_TEMP"]), "Hosted temp path required")
    verify_environment()
    old = work / OLD_SETUP
    new = DIST / f"DicomVision-{CANDIDATE}-Setup.exe"
    target = work / "DicomVision"
    profile = work / "profile"
    phantom = work / "synthetic CT"
    require(not registered_versions(), "Refusing to touch a pre-existing installation")
    write_fixture(SERVER, phantom)
    built = fingerprint(DIST / "win-unpacked")
    bundle = SERVER / "dist/DicomVisionServer"
    service = {BACKEND.parent / path.relative_to(bundle): sha256(path)
               for path in bundle.rglob("*") if path.is_file()}
    require(service == {p: digest for p, digest in built.items() if p.is_relative_to(BACKEND.parent)},
            "Embedded service differs from the server build")
    verify_update_metadata(new)
    new_hash, new_size = sha256(new), new.stat().st_size
    subprocess.run(["curl.exe", "--fail", "--silent", "--show-error", "--location", "--proto", "=https",
                    "--retry", "3", "--max-time", "240", "--output", old, OLD_URL], timeout=600, check=True)
    verify_setup(old, OLD_SHA256, OLD_BYTES)
    report("Installers", baseline=OLD_SHA256, candidate=new_hash, bytes=new_size)

    def install(artifact, version, *, first=False):
        if artifact == old:
            verify_setup(old, OLD_SHA256, OLD_BYTES)
        else:
            verify_setup(new, new_hash, new_size)
        # NSIS requires /D to be last and unquoted, even when the path contains spaces.
        # Only the first install specifies a directory. Upgrades must find the same one.
        command = f'"{artifact}" /S /allusers' + (f" /D={target}" if first else "")
        subprocess.run(command, executable=str(artifact), check=True, timeout=300)
        verify_registration(target, version)
        files = fingerprint(target)
        report("Installation", version=version, asar=files[ASAR], server=files[BACKEND],
               files_hashed=len(files))
        return files

    def reader(phase):
        output = subprocess.check_output(["node", CLIENT / "e2e/check-installed-windows.mjs", phase,
                                          target / EXE, profile, phantom], timeout=300, text=True)
        mode = reader_mode(phase, output)
        report("Installed reader", phase=phase, markers=["left", "right", "left"], owned_service=True,
               checked_profile=True, shutdown=True, startup=mode, default_startup_passed=mode == "default")

    with (
        offline_apps([old, new, target / EXE, target / BACKEND]),
        default_profile_guard(Path(os.environ["APPDATA"])),
    ):
        baseline = install(old, BASELINE, first=True)
        check_decoders(target / BACKEND)
        reader("baseline")
        settings = settings_path(profile)
        original = sha256(settings)
        upgraded = install(new, CANDIDATE)
        verify_upgrade(baseline, built, upgraded)
        require(sha256(settings) == original, "Upgrade modified user settings before launch")
        check_decoders(target / BACKEND)
        reader("upgrade")
        reader("restart")
        require(settings_path(profile) == settings, "Upgrade switched settings stores")
        updated = sha256(settings)
        restored = install(old, BASELINE)
        require(restored == baseline, "Rollback did not restore the original desktop and complete backend")
        require(sha256(settings) == updated, "Rollback changed the migrated profile before launch")
        check_decoders(target / BACKEND)
        reader("rollback")
        require(settings_path(profile) == settings, "Rollback switched settings stores")
        final_settings = sha256(settings)
        subprocess.run([target / "Uninstall DicomVision.exe", "/allusers", "/S"], check=True, timeout=180)
        deadline = time.monotonic() + 90
        while registered_versions() or (target / EXE).exists() or (target / BACKEND).exists():
            require(time.monotonic() < deadline, "Uninstall did not remove the application")
            time.sleep(0.5)
        require(sha256(settings) == final_settings, "Uninstall removed or changed the user profile")
    report("Uninstall", preserved_settings=True, preserved_default_profile=True)


if __name__ == "__main__":
    if sys.argv[1:] == ["check"]:
        verify_pair(CLIENT, SERVER, os.environ["GITHUB_SHA"], os.environ["SERVER_SHA"])
    elif sys.argv[1:] == ["exercise"]:
        require_disposable_host(os.environ)
        with TemporaryDirectory(prefix="dv-install-", dir=os.environ["RUNNER_TEMP"]) as folder:
            exercise(Path(folder))
    else:
        raise SystemExit("Use check or exercise")
