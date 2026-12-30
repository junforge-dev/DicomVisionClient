"""Run the production viewer against a temporary, loopback-only synthetic CT service."""
import argparse
from contextlib import ExitStack, contextmanager
from hashlib import file_digest, sha256
import json
import multiprocessing
import os
from pathlib import Path
import site as python_site
import socket
import subprocess
import sys
import tempfile
import threading
import time

CLIENT = Path(__file__).resolve().parents[2]
SERVER = Path(os.environ.get("DICOM_VISION_E2E_SERVER_ROOT", CLIENT.parent / "DicomVisionServer")).resolve()


def build_identity(root):
    """Identify the actual files served, independent of the temporary build directory."""
    files = []
    for path in root.rglob("*"):
        if path.is_file():
            with path.open("rb") as stream:
                files.append((path.relative_to(root).as_posix(), file_digest(stream, "sha256").hexdigest()))
    manifest = json.dumps(sorted(files), separators=(",", ":")).encode("utf-8")
    return {"files": len(files), "sha256": sha256(manifest).hexdigest()}


def fixture(root):
    import numpy as np
    from tests.support.dicom_phantoms import write_ct_series

    k, y, x = np.ogrid[:65, -256:256, -256:256]
    inside = (x-3)**2 / 170**2 + y**2 / 210**2 + (k-32)**2 / 50**2 < 1
    noise = np.random.default_rng(42).integers(-35, 36, (65, 512, 512), dtype=np.int16)
    hu = np.where(inside, 50 + noise, -1000)
    hu[(x+72-k)**2 + (y+25)**2 < 38**2] = 710
    hu[:, 224:288, 224:288] = np.arange(65)[:, None, None] * 24 - 768
    write_ct_series(root, hu, spacing_zyx_mm=(1, 1, 1), series_description="CT-512-Synthetic")


def run(tmp, output, options, reference, reference_server):
    static = tmp / "site"
    subprocess.run(["npm", "run", "build:web", "--", "--outDir", str(static)], cwd=CLIENT,
                   env=dict(os.environ, VITE_WEB_APP_MODE="demo-web", VITE_BACKEND_ORIGIN="same-origin",
                            VITE_WEB_USE_SERVER_SAMPLE="true", VITE_MOBILE_SAMPLE_MODE="server-sample"), check=True)
    options["build"] = build_identity(static)
    if reference:
        options["referenceBuild"] = build_identity(reference)
    os.chdir(tmp)
    sys.path.insert(0, str(SERVER))
    sample = tmp / "ct"
    os.environ.update(WEB_SAMPLE_DICOM_PATH=str(sample), VTK_RENDER_PROCESS_ENABLED="false",
                      WEB_UPLOAD_DICOM_ROOT=str(tmp / "uploads"), LOG_LEVEL="WARNING")
    fixture(sample)

    directories = [static]
    if reference and not reference_server:
        directories.append(reference)
    with ExitStack() as stack:
        origins = stack.enter_context(serve(directories, SERVER))
        if reference_server:
            origins.append(stack.enter_context(reference_site(
                tmp, reference_server, reference, options.get("referenceVenv", False))))
        subprocess.run(["node", "scripts/web-viewer/measure.mjs", str(output),
                        json.dumps(options), *origins], cwd=CLIENT, check=True)


def reference_paths(paths, venv):
    """A spawned worker inherits the candidate's sys.path, even with a different executable."""
    packages = [Path(p) for p in python_site.getsitepackages([str(venv)])
                if Path(p).name == "site-packages" and Path(p).is_dir()]
    if not (venv / "pyvenv.cfg").is_file() or not packages:
        raise RuntimeError("No compatible reference virtual environment. Sync the old Server with this Python version.")
    # Drop editable source roots and paths added by the candidate's .pth files.
    base = Path(sys.base_prefix).resolve()
    standard = [p for p in paths if Path(p).resolve().is_relative_to(base)
                and not {"site-packages", "dist-packages"}.intersection(Path(p).parts)]
    return standard + [str(p) for p in packages]


def serve_reference(folder, root, site, channel, use_venv):
    # Only the reference child changes its imports. Both servers read the
    # same CT on separate sockets, with independent uploads and caches.
    os.chdir(folder)
    paths = [p for p in sys.path if p != str(SERVER)]
    sys.path[:] = [str(root)] + (reference_paths(paths, root / ".venv") if use_venv else paths)
    os.environ["WEB_UPLOAD_DICOM_ROOT"] = str(folder / "uploads")
    with channel, serve([site], root) as origins:
        if use_venv:
            for name in ("isotome_core", "isotome_ai", "isotome_pacs"):
                module = sys.modules.get(name)
                if module and not Path(module.__file__).resolve().is_relative_to((root / ".venv").resolve()):
                    raise RuntimeError(f"Reference imported {name} from outside its virtual environment")
        channel.send(origins[0])
        channel.recv()


@contextmanager
def reference_site(tmp, root, site, use_venv=False):
    folder = tmp / "reference"
    folder.mkdir()
    context = multiprocessing.get_context("spawn")
    channel, child = context.Pipe()
    worker = context.Process(target=serve_reference, args=(folder, root, site, child, use_venv))
    worker.start()
    child.close()
    try:
        if not channel.poll(60):
            raise RuntimeError("Reference server did not start")
        origin = channel.recv()
        try:
            yield origin
        finally:
            if worker.is_alive():
                channel.send("stop")
    finally:
        channel.close()
        worker.join(12)
        if worker.is_alive():
            worker.terminate()
            worker.join()
    if worker.exitcode:
        raise RuntimeError(f"Reference server exited with code {worker.exitcode}")


@contextmanager
def serve(directories, root):
    import uvicorn
    from fastapi.staticfiles import StaticFiles
    from app import main
    if Path(main.__file__).resolve() != (root / "app/main.py").resolve():
        raise RuntimeError("Wrong Server checkout imported")

    # Mount static files after the APIs on a separate loopback port per build.
    with ExitStack() as stack:
        sockets, sites, origins = [], {}, []
        for directory in directories:
            sock = stack.enter_context(socket.socket())
            sock.bind(("127.0.0.1", 0))
            sockets.append(sock)
            port = sock.getsockname()[1]
            sites[port] = StaticFiles(directory=directory, html=True)
            origins.append(f"http://127.0.0.1:{port}")

        async def files(scope, receive, send):
            if scope["path"] == "/m":
                scope = dict(scope, path="/index.html")
            await sites[scope["server"][1]](scope, receive, send)

        main.fastapi_app.mount("/", files)
        server = uvicorn.Server(uvicorn.Config(main.app, lifespan="off", log_level="warning", ws_ping_timeout=65))
        thread = threading.Thread(target=server.run, kwargs={"sockets": sockets}, daemon=True)
        thread.start()
        try:
            deadline = time.monotonic() + 30
            while not server.started:
                if not thread.is_alive() or time.monotonic() > deadline:
                    raise RuntimeError("Temporary server did not start")
                time.sleep(.05)
            yield origins
        finally:
            server.should_exit = True
            thread.join(timeout=10)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, help="A new output directory")
    parser.add_argument("--rounds", default=30, type=int, help="Burst rounds per network and mobile opens")
    parser.add_argument("--steps", default=5, type=int, help="Rounds of 24 forward/backward steps per network")
    parser.add_argument("--mobile-only", action="store_true", help="Measure only phone openings, skipping all steps and bursts")
    parser.add_argument("--baseline", action="store_true", help="Expect duplicate opening payloads")
    parser.add_argument("--reference", type=Path, help="Alternate with a 025b8d2 production build directory")
    parser.add_argument("--reference-server", type=Path, help="Use this Server source checkout for --reference with the same Python dependencies")
    parser.add_argument("--reference-venv", action="store_true",
                        help="Use the reference Server's .venv packages in its child process (same Python version)")
    parser.add_argument("--checks", action="store_true", help="Run failure and recovery checks after timing")
    args = parser.parse_args()
    if args.mobile_only:
        args.steps = 0
    if args.rounds < 0 or args.steps < 0 or not (args.rounds or args.steps or args.checks):
        parser.error("Specify at least one round")
    output = args.output.resolve()
    reference = args.reference.resolve() if args.reference else None
    if reference and (args.baseline or not (reference / "index.html").is_file()):
        parser.error("Expected a separate reference site with index.html")
    reference_server = args.reference_server.resolve() if args.reference_server else None
    if reference_server and (not reference or not (reference_server / "app/main.py").is_file()):
        parser.error("--reference-server needs a Server checkout and --reference")
    options = dict(rounds=args.rounds, steps=args.steps, baseline=args.baseline, checks=args.checks)
    if args.reference_venv:
        if not reference_server:
            parser.error("--reference-venv needs --reference-server")
        reference_paths([], reference_server / ".venv")
        options["referenceVenv"] = True
    if args.mobile_only:
        options["mobileOnly"] = True
    sources = [("client", CLIENT), ("server", SERVER)]
    if reference_server:
        sources.append(("referenceServer", reference_server))
    for name, path in sources:
        options[name] = subprocess.check_output(["git", "rev-parse", "--short", "HEAD"], cwd=path, text=True).strip()
    output.mkdir(parents=True)
    with tempfile.TemporaryDirectory(prefix="viewer-") as folder:
        run(Path(folder), output, options, reference, reference_server)
