"""Exercise runner guards and Compose lifecycle without contacting a daemon."""

import json
import os
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import verify_web_linux as linux


PROJECT = "dv361-" + "f" * 32


def plan():
    backend = {
        "build": {"context": str(linux.SERVER)}, "healthcheck": {"test": ["CMD"]},
        "volumes": [{"type": "volume", "source": "dicomvision-data", "target": "/data"}],
        "environment": {
            "WEB_SAMPLE_DICOM_PATH": "/app/generated-demo", "CORS_ORIGINS": '["same-origin"]',
            "WEB_PACS_ENABLED": "false", "WEB_SERVER_FOLDERS_ENABLED": "false",
        },
    }
    web = {
        "build": {"context": str(linux.CLIENT), "args": {
            "VITE_WEB_APP_MODE": "demo-web", "VITE_WEB_PACS_ENABLED": "false",
            "VITE_BACKEND_ORIGIN": "same-origin",
        }},
        "healthcheck": {"test": ["CMD"]},
        "ports": [{"host_ip": "127.0.0.1", "target": 80, "published": str(linux.PORT)}],
    }
    return {
        "name": PROJECT, "services": {"backend": backend, "web": web},
        "volumes": {"dicomvision-data": {"name": PROJECT + "_dicomvision-data"}},
        "networks": {"default": {"name": PROJECT + "_default"}},
    }


class LinuxVerificationTest(unittest.TestCase):
    def test_only_expected_host_branch_and_events(self):
        env = dict(GITHUB_ACTIONS="true", RUNNER_OS="Linux", RUNNER_ENVIRONMENT="github-hosted",
                   GITHUB_REPOSITORY="junforge-dev/DicomVisionClient", GITHUB_REF=linux.REF,
                   GITHUB_EVENT_NAME="push")
        linux.require_runner(env)
        linux.require_runner(dict(env, GITHUB_EVENT_NAME="workflow_dispatch"))
        for key, value in (("GITHUB_ACTIONS", ""), ("RUNNER_OS", "macOS"),
                           ("RUNNER_ENVIRONMENT", "self-hosted"), ("GITHUB_REPOSITORY", "fork/client"),
                           ("GITHUB_REF", "refs/heads/main"), ("GITHUB_REF", "refs/tags/v3.6.1"),
                           ("GITHUB_EVENT_NAME", "pull_request")):
            with self.subTest(key=key, value=value), self.assertRaises(RuntimeError):
                linux.require_runner({**env, key: value})

    def test_cannot_inherit_a_remote_daemon_or_site_configuration(self):
        with TemporaryDirectory() as folder, patch.dict(os.environ, {
            "RUNNER_TEMP": folder, "GITHUB_SHA": "1" * 40, "SERVER_SHA": "2" * 40,
            "DOCKER_HOST": "tcp://other.invalid", "COMPOSE_FILE": "other.yml", "WEB_PACS_ENABLED": "true",
        }), patch.object(linux, "verify_pair"), patch.object(linux, "require_runner"), \
                patch.object(linux, "exercise") as exercise, patch.object(linux.subprocess, "run") as run:
            linux.main()
            compose, project = exercise.call_args.args
            compose("config")
            command, = run.call_args.args
            env = run.call_args.kwargs["env"]
            self.assertRegex(project, r"^dv361-[0-9a-f]{32}$")
            self.assertEqual(command[:6], ["docker", "compose", "-p", project, "--env-file", os.devnull])
            self.assertEqual(env["DOCKER_HOST"], "unix:///var/run/docker.sock")
            self.assertEqual(set(env), {"DOCKER_HOST", "PATH", "HOME", "WEB_PORT"})

    def test_unsafe_plans_never_reach_build_or_teardown(self):
        for mutate in (
            lambda p: p["services"]["backend"].update(ports=[{"target": 8000}]),
            lambda p: p["services"]["web"]["ports"][0].update(host_ip="0.0.0.0"),
            lambda p: p["services"]["backend"]["volumes"][0].update(type="bind"),
            lambda p: p["services"]["backend"]["environment"].update(WEB_PACS_ENABLED="true"),
            lambda p: p["volumes"]["dicomvision-data"].update(name="someone-elses-data"),
            lambda p: p["volumes"]["dicomvision-data"].update(external=True),
            lambda p: p["networks"]["default"].update(external=True),
        ):
            config = plan()
            mutate(config)
            calls = []

            def compose(*args, **kwargs):
                calls.append(args)
                return json.dumps(config)

            with self.assertRaises(RuntimeError):
                linux.exercise(compose, PROJECT)
            self.assertEqual(calls, [("config", "--format", "json")])

    def simulate(self, failure=None, reused=False):
        self.calls = []
        containers = iter(("web1\nserver1", "web2\nserver1" if reused else "web2\nserver2"))

        def compose(*args, **options):
            self.calls.append(args)
            if args[0] == failure:
                raise RuntimeError("synthetic failure")
            if args[0] == "config":
                return json.dumps(plan())
            if args[:2] == ("ps", "-q"):
                return next(containers)
            if args[0] == "exec":
                self.assertIn("def probe(", options["stdin"])
                return "{}"

        with patch.object(linux, "check_loopback"), patch.object(linux, "report"):
            linux.exercise(compose, PROJECT)

    def test_boot_twice_with_same_volume_then_destroy(self):
        self.simulate()
        self.assertEqual([cmd[0] for cmd in self.calls],
                         ["config", "build", "build", "up", "ps", "exec", "down", "up", "ps", "exec", "down"])
        for command in [cmd for cmd in self.calls if cmd[0] == "up"]:
            self.assertIn("--wait", command)
            self.assertIn("--no-build", command)
        self.assertNotIn("--volumes", self.calls[6])
        self.assertIn("--volumes", self.calls[-1])

    def test_reusing_a_container_is_not_a_recreation(self):
        with self.assertRaisesRegex(RuntimeError, "fresh containers"):
            self.simulate(reused=True)
        self.assertIn("--volumes", self.calls[-1])

    def test_failed_build_boot_or_probe_tears_down_only_this_project(self):
        for phase in ("build", "up", "exec"):
            with self.subTest(phase=phase), self.assertRaisesRegex(RuntimeError, "synthetic failure"):
                self.simulate(failure=phase)
            self.assertEqual(self.calls[-1], ("down", "--timeout", "15", "--volumes", "--rmi", "local"))


if __name__ == "__main__":
    unittest.main()
