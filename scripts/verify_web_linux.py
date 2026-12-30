"""Build and exercise the Web pair in one disposable GitHub-hosted Compose project."""

from http.client import HTTPConnection
import json
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
from uuid import uuid4

from verify_windows_desktop import CLIENT, SERVER, report, require, verify_pair


REF = "refs/heads/codex/verify-dv361-standard-20261230"
PORT = 18080


def require_runner(env):
    require(env.get("GITHUB_ACTIONS") == "true" and env.get("RUNNER_OS") == "Linux" and
            env.get("RUNNER_ENVIRONMENT") == "github-hosted" and
            env.get("GITHUB_REPOSITORY") == "junforge-dev/DicomVisionClient" and
            env.get("GITHUB_REF") == REF and env.get("GITHUB_EVENT_NAME") in {"push", "workflow_dispatch"},
            "Use only the isolated Linux verification branch on a hosted runner")


def check_plan(plan, project):
    require(plan["name"] == project and set(plan["services"]) == {"web", "backend"},
            "Unexpected Compose project")
    web = plan["services"]["web"]
    backend = plan["services"]["backend"]
    ports = web["ports"]
    require(len(ports) == 1 and ports[0].get("host_ip") == "127.0.0.1" and
            str(ports[0]["published"]) == str(PORT) and ports[0]["target"] == 80 and
            not backend.get("ports"), "Only the loopback gateway may publish a port")
    for service, root in ((web, CLIENT), (backend, SERVER)):
        require(Path(service["build"]["context"]).resolve() == root.resolve() and
                not any(service.get(key) for key in ("network_mode", "image", "container_name", "privileged")) and
                service["healthcheck"]["test"], "Unexpected build context or service settings")
    volume = plan["volumes"]["dicomvision-data"]
    mount, = backend["volumes"]
    require(not web.get("volumes") and set(plan["volumes"]) == {"dicomvision-data"} and
            volume["name"] == project + "_dicomvision-data" and not volume.get("external") and
            not volume.get("driver_opts") and mount["type"] == "volume" and
            mount["source"] == "dicomvision-data" and mount["target"] == "/data",
            "Expected a fresh project-owned data volume")
    network = plan["networks"]["default"]
    require(set(plan["networks"]) == {"default"} and not network.get("external") and
            network["name"] == project + "_default", "Expected an isolated project network")
    env = backend["environment"]
    args = web["build"]["args"]
    require(json.loads(env["CORS_ORIGINS"]) == ["same-origin"] and
            env["WEB_SAMPLE_DICOM_PATH"] == "/app/generated-demo" and
            env["WEB_SERVER_FOLDERS_ENABLED"] == env["WEB_PACS_ENABLED"] == args["VITE_WEB_PACS_ENABLED"] == "false"
            and args["VITE_WEB_APP_MODE"] == "demo-web" and args["VITE_BACKEND_ORIGIN"] == "same-origin",
            "Unexpected Web access policy")


def check_loopback():
    connection = HTTPConnection("127.0.0.1", PORT, timeout=10)
    try:
        connection.request("GET", "/health")
        response = connection.getresponse()
        require(response.status == 200 and json.load(response) == {"status": "ok"},
                "Published gateway health check failed")
    finally:
        connection.close()


def exercise(compose, project):
    check_plan(json.loads(compose("config", "--format", "json", capture=True)), project)
    try:
        compose("build", "--build-arg", "DEBIAN_MIRROR=https://deb.debian.org/debian",
                "--build-arg", "DEBIAN_SECURITY_MIRROR=https://deb.debian.org/debian-security",
                "--build-arg", "PYPI_INDEX_URL=https://pypi.org/simple", "backend")
        compose("build", "--build-arg", "NPM_CONFIG_REGISTRY=https://registry.npmjs.org",
                "--build-arg", "npm_config_replace_registry_host=always", "web")
        probe = (CLIENT / "scripts/probe_web_linux.py").read_text()
        previous = set()
        for phase in ("initial", "recreated"):
            compose("up", "-d", "--no-build", "--wait", "--wait-timeout", "180")
            current = set(compose("ps", "-q", capture=True).splitlines())
            require(len(current) == 2 and previous.isdisjoint(current), "Expected two fresh containers")
            check_loopback()
            result = compose("exec", "-T", "backend", "python", "-", phase, project, stdin=probe, capture=True)
            report("Compose " + phase, **json.loads(result))
            if phase == "initial":
                previous = current
                compose("down", "--timeout", "15")  # Keep the named data volume.
    except Exception:
        compose("ps", "--all", check=False)
        compose("logs", "--no-color", "--tail", "40", check=False)
        raise
    finally:
        compose("down", "--timeout", "15", "--volumes", "--rmi", "local")


def main():
    require_runner(os.environ)
    verify_pair(CLIENT, SERVER, os.environ["GITHUB_SHA"], os.environ["SERVER_SHA"])
    project = "dv361-" + uuid4().hex
    with TemporaryDirectory(dir=os.environ["RUNNER_TEMP"]) as temp:
        command = ["docker", "compose", "-p", project, "--env-file", os.devnull,
                   "-f", str(CLIENT / "deploy/docker-compose.yml")]
        # Ignore machine/user Docker contexts, proxy credentials, .env and site settings.
        env = {"PATH": os.environ["PATH"], "HOME": temp, "DOCKER_HOST": "unix:///var/run/docker.sock",
               "WEB_PORT": f"127.0.0.1:{PORT}"}

        def compose(*args, capture=False, stdin=None, check=True):
            return subprocess.run([*command, *args], cwd=CLIENT, env=env, input=stdin, check=check,
                                  text=True, stdout=subprocess.PIPE if capture else None).stdout

        exercise(compose, project)


if __name__ == "__main__":
    main()
