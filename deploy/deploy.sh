#!/usr/bin/env bash
set -euo pipefail

APP_DIR="${APP_DIR:-/opt/dicomvision}"
PUBLIC_ORIGIN="${PUBLIC_ORIGIN:-same-origin}"
WEB_PORT="${WEB_PORT:-127.0.0.1:18080}"
WEB_BROWSER_ORIGIN="$(bash "$(dirname "$0")/browser-origin.sh" "$PUBLIC_ORIGIN" "${WEB_BROWSER_ORIGIN:-}")"

CLIENT_REPO="${CLIENT_REPO:-https://github.com/junforge-dev/DicomVisionClient.git}"
SERVER_REPO="${SERVER_REPO:-https://github.com/junforge-dev/DicomVisionServer.git}"
DEPLOY_BRANCH="${DEPLOY_BRANCH:-main}"
GIT_TIMEOUT_SECONDS="${GIT_TIMEOUT_SECONDS:-300}"

mkdir -p "$APP_DIR"

# Share the site lock with the upload worker, which passes its open descriptor.
if [[ "${1:-}" != --upload-lock ]]; then exec 7<"$APP_DIR"; fi
flock -n 7 || { echo "Could not lock deployment directory." >&2; exit 1; }
if [[ "${1:-}" != --upload-lock ]]; then
  pending="$APP_DIR/.dicomvision-upload/pending"
  if [[ -e "$pending" || -L "$pending" ]]; then
    echo "Inspect the unfinished source deployment in $pending before continuing." >&2
    exit 1
  fi
fi

bash "$(dirname "$0")/check-site-settings.sh" "$APP_DIR/DicomVisionClient/deploy/.env"

git_with_timeout() {
  timeout "$GIT_TIMEOUT_SECONDS" git \
    -c http.lowSpeedLimit=1000 \
    -c http.lowSpeedTime=30 \
    "$@"
}

retry_git() {
  local attempt

  for attempt in 1 2 3; do
    if git_with_timeout "$@"; then
      return 0
    fi
    echo "Git command failed on attempt $attempt." >&2
    sleep $((attempt * 5))
  done

  return 1
}

check_repo() {
  local repo_url="$1" target_dir="$2"
  if [[ ! -e "$target_dir" && ! -L "$target_dir" ]]; then return; fi

  # Check both existing checkouts before moving either to a new revision.
  if [[ ! -e "$target_dir/.git" || -L "$target_dir" ]]; then
    echo "Use a dedicated Git checkout or set SKIP_GIT_SYNC=1 for prepared sources: $target_dir" >&2
    return 1
  fi
  if [[ "$(git -C "$target_dir" branch --show-current)" != "$DEPLOY_BRANCH" ]] ||
     ! git -C "$target_dir" diff --quiet HEAD -- ||
     ! git -C "$target_dir" diff --cached --quiet HEAD --; then
    echo "Not updating $target_dir. Check the branch and local changes." >&2
    return 1
  fi
  retry_git -C "$target_dir" fetch --no-tags -- "$repo_url" "refs/heads/$DEPLOY_BRANCH"
  if ! git -C "$target_dir" merge-base --is-ancestor HEAD FETCH_HEAD; then
    echo "Not updating $target_dir. Deployment requires a fast-forward." >&2
    return 1
  fi
}

sync_repo() {
  local repo_url="$1" target_dir="$2"
  if [[ -e "$target_dir" ]]; then
    git -C "$target_dir" merge --ff-only --no-overwrite-ignore FETCH_HEAD
  else
    retry_git clone --branch "$DEPLOY_BRANCH" --depth 1 -- "$repo_url" "$target_dir"
  fi
}

client="$APP_DIR/DicomVisionClient"
server="$APP_DIR/DicomVisionServer"
if [[ "${SKIP_GIT_SYNC:-0}" != "1" ]]; then
  check_repo "$CLIENT_REPO" "$client"
  check_repo "$SERVER_REPO" "$server"
  sync_repo "$CLIENT_REPO" "$client"
  sync_repo "$SERVER_REPO" "$server"
fi

# All other defaults are in docker-compose.yml. Keep site-managed files intact.
cd "$client/deploy"
export PUBLIC_ORIGIN WEB_BROWSER_ORIGIN WEB_PORT
docker compose --env-file /dev/null -f docker-compose.yml up -d --build --wait --wait-timeout 180
docker compose --env-file /dev/null -f docker-compose.yml ps
