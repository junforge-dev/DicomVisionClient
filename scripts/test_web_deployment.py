"""Check the deployment templates without starting containers or reading a site .env."""
from base64 import b64encode
from hashlib import sha256
import gzip
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[1]
DEPLOY = ROOT / "deploy"


class WebDeploymentTest(unittest.TestCase):
    def test_viewer_script_policy_matches_early_theme(self):
        html = (ROOT / "src/renderer/index.html").read_text(encoding="utf-8")
        scripts = re.findall(r"<script>(.*?)</script>", html, flags=re.DOTALL)
        self.assertEqual(len(scripts), 1)
        digest = b64encode(sha256(scripts[0].encode("utf-8")).digest()).decode("ascii")
        meta = re.search(r'http-equiv="Content-Security-Policy"\s+content="([^"]+)"', html)
        self.assertIsNotNone(meta)
        policies = {words[0]: words[1:] for entry in meta.group(1).split(";") if (words := entry.split())}
        self.assertEqual(policies.get("script-src"), ["'self'", f"'sha256-{digest}'"])
        self.assertEqual(policies.get("worker-src"), ["'self'"])
        self.assertEqual(policies.get("object-src"), ["'none'"])
        self.assertEqual(policies.get("base-uri"), ["'none'"])

    def test_static_production_build_uses_no_public_demo_server_by_default(self):
        defaults = dict(line.split("=", 1) for line in (ROOT / ".env.production").read_text().splitlines()
                        if line.strip() and not line.lstrip().startswith("#"))
        self.assertEqual(defaults["VITE_BACKEND_ORIGIN"], "same-origin")
        self.assertEqual(defaults["VITE_WEB_APP_MODE"], "web")
        self.assertEqual(defaults["VITE_WEB_USE_SERVER_SAMPLE"], "false")

    def test_standalone_image_defaults_to_its_own_site(self):
        dockerfile = (ROOT / "Dockerfile.web").read_text()
        self.assertIn("ARG VITE_BACKEND_ORIGIN=same-origin\n", dockerfile)
        self.assertIn("ARG VITE_WEB_APP_MODE=web\n", dockerfile)

        manifest = json.loads((ROOT / 'package.json').read_text())
        default = str(int(manifest['release']['numericSlices']))
        self.assertIn(f"ARG VITE_CLIENT_SLICE_RENDERING={default}\n", dockerfile)
        self.assertIn("ENV VITE_CLIENT_SLICE_RENDERING=${VITE_CLIENT_SLICE_RENDERING}", dockerfile)

    def test_build_ignores_local_settings_and_deploy_leaves_unrelated_images(self):
        excluded = set((ROOT / ".dockerignore").read_text().splitlines())
        self.assertTrue({".env", "*.local", "deploy/.env"}.issubset(excluded))
        self.assertNotIn("docker image prune", (DEPLOY / "deploy.sh").read_text())

    def test_proxy_keeps_browser_authority_and_origin(self):
        nginx = (DEPLOY / "nginx/default.conf").read_text()
        for location in ["/health", "/api/", "/socket.io/"]:
            with self.subTest(location=location):
                block = nginx.split("location " + location + " {")[1].split("}")[0]
                self.assertIn("proxy_set_header Host $http_host;", block)
                self.assertIn("proxy_set_header X-Forwarded-Proto $scheme;", block)
                self.assertNotIn("proxy_set_header Origin ", block)
        self.assertIn("proxy_set_header Upgrade $http_upgrade;", nginx)
        self.assertIn("add_header Referrer-Policy no-referrer always;", nginx)
        log_format = nginx.split("log_format viewer ")[1].split(";")[0]
        for key in ["$request ", "$request_uri", "$http_referer", "$args", "$uri"]:
            self.assertNotIn(key, log_format)
        self.assertIn("try_files $uri $uri/ /index.html;", nginx)

    def test_serve_only_versioned_assets_with_extended_caching(self):
        nginx = (DEPLOY / "nginx/default.conf").read_text()
        rule = re.search(r'"~(\^/assets/[^"]+)"\s+30d;', nginx)
        self.assertIsNotNone(rule)
        for asset in ["app-Qs7c8_mB.js", "theme-B-xhd1UL.css", "mark-FrnmBe1r.png"]:
            self.assertRegex("/assets/" + asset, rule[1])
        for path in ["/", "/m", "/index.html", "/sw.js", "/assets/app.js", "/assets/a.js.map",
                     "/assets/archive-12345678.dcm", "/api/data-Ba123456.js", "/socket.io/"]:
            self.assertNotRegex(path, rule[1])
        static = nginx.split("location /assets/ {")[1].split("}")[0]
        self.assertIn("try_files $uri =404;", static)
        for directive in ["gzip_static on;", "gzip_vary on;", "expires $asset_ttl;"]:
            self.assertIn(directive, static)
            self.assertEqual(nginx.count(directive), 1)
        self.assertNotIn("add_header ", static)  # inherit Referrer-Policy
        self.assertIn("expires -1;", nginx.split("location / {")[1].split("}")[0])
        for prefix in ("/api/", "/socket.io/", "/health"):
            proxy = nginx.split("location " + prefix + " {")[1].split("}")[0]
            self.assertNotRegex(proxy, r"gzip|expires|proxy_cache")

    @unittest.skipUnless(shutil.which("node"), "Node needed to check precompressed Web assets")
    def test_static_compression_is_lossless_and_stays_inside_the_build(self):
        dockerfile = (ROOT / "Dockerfile.web").read_text()
        self.assertIn("npm run build:web && node deploy/compress-assets.mjs", dockerfile)
        with tempfile.TemporaryDirectory() as folder:
            dist = Path(folder) / "dist-web"
            assets = dist / "assets"
            assets.mkdir(parents=True)
            text = b"viewer{display:block}\n" * 100
            for path in [dist / "sw.js", dist / "index.html", assets / "logo.png",
                         assets / "test.dcm", assets / "view.js", assets / "theme.css"]:
                path.write_bytes(text)
            (assets / "tiny.js").write_bytes(b"export {}")
            subprocess.run(["node", str(DEPLOY / "compress-assets.mjs")], cwd=folder, check=True)
            self.assertEqual(sorted(p.name for p in dist.rglob("*.gz")), ["theme.css.gz", "view.js.gz"])
            for name in ("view.js", "theme.css"):
                self.assertEqual((assets / name).read_bytes(), text)
                self.assertEqual(gzip.decompress((assets / (name + ".gz")).read_bytes()), text)

    def test_a_detached_container_start_is_not_a_publishable_deployment(self):
        launch = (DEPLOY / "deploy.sh").read_text()
        self.assertRegex(launch, r" up -d --build --wait --wait-timeout [1-9][0-9]+")
        compose = (DEPLOY / "docker-compose.yml").read_text()
        self.assertIn("condition: service_healthy", compose)
        self.assertIn("http://127.0.0.1:8000/health", compose)
        self.assertIn("http://127.0.0.1/health", compose)
        self.assertIn("http://127.0.0.1/m", compose)
        proxy = (DEPLOY / "nginx/default.conf").read_text()
        for prefix in ("/api/", "/socket.io/"):
            block = proxy.split("location " + prefix + " {")[1].split("}")[0]
            self.assertIn("proxy_max_temp_file_size 0;", block)

    def test_web_and_server_share_an_explicit_pacs_choice(self):
        docker = (ROOT / "Dockerfile.web").read_text()
        self.assertIn("ARG VITE_WEB_PACS_ENABLED=", docker)
        self.assertIn("ENV VITE_WEB_PACS_ENABLED=${VITE_WEB_PACS_ENABLED}", docker)
        compose = (DEPLOY / "docker-compose.yml").read_text()
        self.assertIn('WEB_SERVER_FOLDERS_ENABLED: "${WEB_SERVER_FOLDERS_ENABLED:-false}"', compose)
        self.assertIn('WEB_PACS_ENABLED: "${WEB_PACS_ENABLED:-false}"', compose)
        self.assertIn('VITE_WEB_PACS_ENABLED: "${WEB_PACS_ENABLED:-false}"', compose)

    def test_site_origin_for_scripted_deployments(self):
        for public, browser, expected in [
            ("same-origin", "", ""),
            ("page-host", "http://viewer.test:4180", "http://viewer.test:4180"),
            ("https://demo.test:8443/", "", "https://demo.test:8443"),
            ("https://demo.test:443", "", "https://demo.test"),
            ("http://[::1]:80", "", "http://[::1]"),
            ("https://api.test", "https://viewer.test", "https://viewer.test"),
        ]:
            with self.subTest(public=public, browser=browser):
                result = self.site_origin(public, browser)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(result.stdout.strip(), expected)

    def test_never_accept_an_opaque_origin_or_credentials_as_a_site(self):
        for value in ["null", "*", "https://viewer.test/path", "https://viewer.test:65536",
                      "https://viewer.test?key=test", "https://test:marker@viewer.test"]:
            with self.subTest(value=value):
                for result in [self.site_origin("same-origin", value), self.site_origin(value, "")]:
                    self.assertEqual(result.returncode, 1)
                    self.assertNotIn("marker", result.stdout + result.stderr)

    def site_origin(self, public, browser):
        return subprocess.run(
            ["bash", str(DEPLOY / "browser-origin.sh"), public, browser],
            capture_output=True, text=True,
        )

    @unittest.skipUnless(shutil.which("docker"), "Docker Compose needed to expand the template")
    def test_compose_demo_and_explicit_sites(self):
        if subprocess.run(["docker", "compose", "version"], capture_output=True).returncode:
            self.skipTest("Docker Compose v2 needed to expand the template")
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "docker-compose.yml"
            shutil.copyfile(DEPLOY / path.name, path)
            for backend, browser, mode in [
                ("", "", ""),
                ("same-origin", "https://viewer.test:9443", "demo-web"),
                ("https://api.test", "https://viewer.test", "web"),
                ("page-host", "http://viewer.test:4180", "web"),
            ]:
                with self.subTest(backend=backend, browser=browser, mode=mode):
                    env = {k: os.environ[k] for k in ["PATH", "HOME"] if k in os.environ}
                    env.update(PUBLIC_ORIGIN=backend, WEB_BROWSER_ORIGIN=browser, VITE_WEB_APP_MODE=mode)
                    numeric = "0" if mode == "demo-web" else "1" if mode == "web" else ""
                    env["VITE_CLIENT_SLICE_RENDERING"] = numeric
                    if mode == "web":
                        env.update(WEB_PACS_ENABLED="true", WEB_SERVER_FOLDERS_ENABLED="false")
                    if backend:
                        env["WEB_PORT"] = "127.0.0.1:18085"
                    config = subprocess.check_output(
                        ["docker", "compose", "-p", "viewer-check", "--env-file", os.devnull,
                         "-f", str(path), "config", "--format", "json"],
                        cwd=folder, env=env, text=True,
                    )
                    services = json.loads(config)["services"]
                    backend_env = services["backend"]["environment"]
                    self.assertEqual(backend_env["WEB_SERVER_FOLDERS_ENABLED"], "false")
                    expected_pacs = "true" if mode == "web" else "false"
                    self.assertEqual(backend_env["WEB_PACS_ENABLED"], expected_pacs)
                    self.assertEqual(services["web"]["build"]["args"]["VITE_WEB_PACS_ENABLED"], expected_pacs)
                    for name in ("backend", "web"):
                        self.assertTrue(services[name]["healthcheck"]["test"])
                    self.assertEqual(services["web"]["depends_on"]["backend"]["condition"], "service_healthy")
                    origins = json.loads(services["backend"]["environment"]["CORS_ORIGINS"])
                    self.assertEqual(origins, ["same-origin"] + ([browser] if browser else []))
                    self.assertNotIn("ports", services["backend"])
                    port, = services["web"]["ports"]
                    self.assertEqual(port["target"], 80)
                    self.assertEqual(port.get("host_ip"), "127.0.0.1")
                    self.assertEqual(str(port["published"]), "18085" if backend else "18080")
                    args = services["web"]["build"]["args"]
                    self.assertEqual(args["VITE_BACKEND_ORIGIN"], backend or "same-origin")
                    self.assertEqual(args["VITE_CLIENT_SLICE_RENDERING"], numeric or "1")
                    self.assertEqual(args["VITE_WEB_APP_MODE"], mode or "demo-web")


if __name__ == "__main__":
    unittest.main()
