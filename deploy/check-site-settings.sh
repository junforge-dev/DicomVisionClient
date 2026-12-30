#!/usr/bin/env bash
# Never source a site's .env or pass it to Compose implicitly.
set -euo pipefail

stop() {
  echo "Cannot confirm deploy/.env settings ($1). Check the original project, /data volume and limits." >&2
  echo "Keep the verified process variables or use Compose directly with the original -p and --env-file." >&2
  exit 1
}

file="$1"
[[ ! -L "${file%/*}" && ! -L "${file%/*/*}" ]] || stop "linked directory"
# Direct Compose may have used a different base file or an automatic override.
# This script always specifies docker-compose.yml and would ignore those files.
for extra in "${file%/*}"/{compose.yaml,compose.yml,docker-compose.yaml,{compose,docker-compose}.override.{yaml,yml}}; do
  if [[ -e "$extra" || -L "$extra" ]]; then
    echo "Extra Compose file found. Verify the project and /data mount. Keep the site's original -f options." >&2
    exit 1
  fi
done
if [[ ! -e "$file" && ! -L "$file" ]]; then exit 0; fi
[[ -f "$file" && ! -L "$file" && -r "$file" ]] || stop "not a readable regular file"

# Match the 3.6.0 generated file and simple literal settings. Leave complex
# interpolation and overrides to operators using their own Compose command.
assignment='^[[:blank:]]*(export[[:blank:]]+)?([a-zA-Z_][a-zA-Z_0-9]*)[[:blank:]]*=[[:blank:]]*(.*)$'
while IFS= read -r line || [[ -n "$line" ]]; do
  line="${line%$'\r'}"
  if [[ "$line" =~ ^[[:blank:]]*(#|$) ]]; then continue; fi
  [[ "$line" =~ $assignment ]] || stop "unrecognized syntax"
  key="${BASH_REMATCH[2]}"
  value="${BASH_REMATCH[3]}"
  case "$key" in
    COMPOSE_PROJECT_NAME) default=deploy ;;
    WEB_UPLOAD_MAX_FILES) default=20000 ;;
    WEB_UPLOAD_MAX_BYTES) default=2147483648 ;;
    WEB_UPLOAD_MAX_AGE_SECONDS|WEB_UPLOAD_CLEANUP_INTERVAL_SECONDS) default=1800 ;;
    PACS_WADO_CACHE_MAX_AGE_SECONDS) default=86400 ;;
    WEB_PACS_ENABLED|WEB_SERVER_FOLDERS_ENABLED|EXPOSE_API_DOCS) default=false ;;
    WEB_SAMPLE_DICOM_PATH) default=/app/generated-demo ;;
    VITE_WEB_APP_MODE) default=demo-web ;;
    VITE_CLIENT_SLICE_RENDERING) default=1 ;;
    # Explicit endpoints can change. A missing setting must not silently reset one.
    WEB_PORT) default=127.0.0.1:18080; [[ "${WEB_PORT:-$default}" == "$default" ]] || continue ;;
    PUBLIC_ORIGIN) default=same-origin; [[ "${PUBLIC_ORIGIN:-$default}" == "$default" ]] || continue ;;
    WEB_BROWSER_ORIGIN) default=; [[ -z "${WEB_BROWSER_ORIGIN:-}" ]] || continue ;;
    COMPOSE_*|WEB_UPLOAD_*|PACS_WADO_*|CORS_ORIGINS) stop "custom deployment" ;;
    *) continue ;;
  esac
  [[ "$value" == "${!key:-$default}" ]] || stop "$key"
done < "$file"
