#!/bin/bash
# Build an unpublished, native arm64 verifier bundle without touching existing build outputs.
set -euo pipefail
umask 077
[[ "$(uname -sm)" == 'Darwin arm64' ]] || { echo 'Apple Silicon macOS required' >&2; exit 1; }
client=$(cd "$(dirname "$0")/.." && pwd -P)
server=$(cd "$client/../DicomVisionServer" && pwd -P)
root=$(mktemp -d /private/tmp/dv-managed-build.XXXXXX)
echo "Verifier build directory: $root"
df -h "$root"
mkdir "$root/client" "$root/server"
cp -cR "$server"/{app,scripts,desktop_entry.py,pyproject.toml,uv.lock} "$root/server/"
cp -cR "$(cd "$server/.venv" && pwd -P)" "$root/server/.venv"
cp -cR "$client"/{src,build,scripts,package.json,package-lock.json,electron.vite.config.ts,vite.renderer.shared.ts,renderer-release.ts,tsconfig*.json,.env.production} "$root/client/"
cp -cR "$(cd "$client/node_modules" && pwd -P)" "$root/client/node_modules"
(
  cd "$root/server"
  UV_FROZEN=1 PYTHONDONTWRITEBYTECODE=1 .venv/bin/python scripts/build_desktop_bundle.py \
    --target-arch arm64 --output-root "$root/client/dist-server"
) >"$root/freeze.log" 2>&1 || { tail -60 "$root/freeze.log" >&2; exit 1; }
(
  cd "$root/client"
  npm run build
  CSC_IDENTITY_AUTO_DISCOVERY=false node_modules/.bin/electron-builder \
    --mac --dir --arm64 --publish never -c.mac.identity=null \
    -c.electronDist="$root/client/node_modules/electron/dist" -c.directories.output="$root/package"
) >"$root/electron.log" 2>&1 || { tail -60 "$root/electron.log" >&2; exit 1; }
app="$root/package/mac-arm64/DicomVision.app"
for executable in "$app/Contents/MacOS/DicomVision" "$app/Contents/Resources/server/DicomVisionServer"; do
  test -x "$executable"
  lipo -verify_arch arm64 "$executable"
done
echo "$app/Contents/MacOS/DicomVision"
