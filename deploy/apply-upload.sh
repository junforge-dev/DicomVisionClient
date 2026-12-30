#!/usr/bin/env bash
# GitHub Actions uploads this file beside two trusted source archives.
set -euo pipefail

APP_DIR="${APP_DIR:-/opt/dicomvision}"
log_dir="${DEPLOY_LOG_DIR:-/var/log/dicomvision}"
die() { echo "Deployment stopped: $*" >&2; exit 1; }
exists() { [[ -e "$1" || -L "$1" ]]; }
# Ubuntu's GNU mv must not treat a late occupant as a parent directory.
# Some versions return success on a skipped -n move. Check the source too.
move() { ! exists "$2" && mv -nT -- "$1" "$2" && ! exists "$1"; }

# Only discard this run's upload files. Never take cleanup paths from the site.
[[ "$0" == /* && "${0##*/}" =~ ^dicomvision-deploy-([0-9]+-[0-9]+-[0-9]+)\.sh$ ]] ||
  die "expected the workflow upload filename"
job="${BASH_REMATCH[1]}"
client_archive="${0%/*}/DicomVisionClient-$job.tar.gz"
server_archive="${0%/*}/DicomVisionServer-$job.tar.gz"

if [[ "${1:-}" != --worker ]]; then
  mkdir -p "$log_dir"
  log="$log_dir/deploy-$job.$$.log"
  (umask 077; set -C; : > "$log")
  # Leave the job running if SSH drops. A connected runner gets the real status.
  nohup bash "$0" --worker < /dev/null >> "$log" 2>&1 &
  pid=$!
  echo "Deployment PID $pid. Log: $log"
  wait "$pid"
  exit 0
fi

names=(DicomVisionClient DicomVisionServer)
state="$APP_DIR/.dicomvision-upload"
pending="$state/pending"
incoming="$pending/incoming"
saved="$pending/saved"
previous="$state/previous"
owned=0
swapping=0

finish() {
  local rc=$? failed=0 name
  trap - EXIT
  trap '' HUP INT TERM
  set +e
  # Presence of each directory also covers interruptions between two renames.
  # Moving the complete saved pair to previous is the commit point.
  if (( swapping )) && [[ -d "$saved" ]]; then
    for name in "${names[@]}"; do
      if ! exists "$incoming/$name"; then
        move "$APP_DIR/$name" "$incoming/$name" || failed=1
      fi
      if exists "$saved/$name"; then
        move "$saved/$name" "$APP_DIR/$name" || failed=1
      fi
    done
    if exists "$pending/retired"; then
      move "$pending/retired" "$previous" || failed=1
    fi
  fi
  rm -f "$client_archive" "$server_archive" "$0"
  if (( failed )); then
    echo "Source recovery incomplete. Inspect $pending before retrying." >&2
    exit 70
  fi
  if (( owned )); then rm -rf "$pending" || exit 70; fi
  exit "$rc"
}
trap finish EXIT
trap 'exit 143' TERM
trap 'exit 130' INT

# Keep the two existing host locks and coordinate with manual updates at this site.
exec 8>>"${DEPLOY_UPLOAD_LOCK_FILE:-/var/lock/dicomvision-upload.lock}"
flock -w 300 8
exec 9>>"${DEPLOY_LOCK_FILE:-/var/lock/dicomvision-deploy.lock}"
flock -w 300 9
[[ "$APP_DIR" == /* && "$APP_DIR" != / && ! -L "$APP_DIR" ]] || die "invalid site directory"
mkdir -p "$APP_DIR"
exec 7<"$APP_DIR"
flock -w 300 7

valid_pair() {
  local client="$1/DicomVisionClient" server="$1/DicomVisionServer"
  [[ -d "$client" && ! -L "$client" && -d "$server" && ! -L "$server" &&
     -d "$client/deploy" && ! -L "$client/deploy" &&
     -f "$client/deploy/docker-compose.yml" && -f "$client/deploy/deploy.sh" &&
     -f "$client/Dockerfile.web" && -f "$server/Dockerfile" && -f "$server/app/main.py" ]] &&
    ! exists "$client/.git" && ! exists "$server/.git" &&
    grep -Eq '"name"[[:space:]]*:[[:space:]]*"dicom-vision"' "$client/package.json" &&
    grep -Eq '^name[[:space:]]*=[[:space:]]*"dicomvision-server"' "$server/pyproject.toml"
}

marker=dicomvision-source-pair-v1
managed() {
  [[ -d "$1" && ! -L "$1" && -f "$1/owner" && ! -L "$1/owner" &&
     "$(<"$1/owner")" == "$marker" ]]
}
existing=0
if exists "$APP_DIR/DicomVisionClient" || exists "$APP_DIR/DicomVisionServer"; then
  valid_pair "$APP_DIR" || die "incomplete or unmanaged source directories"
  existing=1
fi
if exists "$state"; then
  managed "$state" || die "unrecognized deployment state"
else
  if (( existing )); then
    legacy="$APP_DIR/.dicomvision-deploy-runner.sh"
    [[ -f "$legacy" && ! -L "$legacy" ]] &&
      grep -Fxq 'exec 9>"${DEPLOY_LOCK_FILE:-/var/lock/dicomvision-deploy.lock}"' "$legacy" &&
      grep -Fxq 'bash "$APP_DIR/DicomVisionClient/deploy/deploy.sh"' "$legacy" ||
      die "existing site does not belong to the upload workflow"
  fi
  mkdir -m 700 "$state"
  printf '%s\n' "$marker" > "$state/owner"
fi
if exists "$previous"; then
  (( existing )) && managed "$previous" && valid_pair "$previous" ||
    die "unrecognized or unpaired backup"
fi
mkdir "$pending" || die "inspect previous unfinished deployment in $pending"
owned=1
mkdir "$incoming" "$saved"
printf '%s\n' "$marker" > "$saved/owner"
for name in "${names[@]}"; do mkdir "$incoming/$name"; done
tar -xzf "$client_archive" -C "$incoming/DicomVisionClient"
tar -xzf "$server_archive" -C "$incoming/DicomVisionServer"
valid_pair "$incoming" || die "invalid source archives"
if (( existing )); then
  # Only the standard single-volume layout is managed by this workflow.
  # Check the old declaration without loading or interpolating a site's YAML.
  template="$APP_DIR/DicomVisionClient/deploy/docker-compose.yml"
  [[ ! -L "$template" ]] && LC_ALL=C awk '
    { sub(/\r$/, "") }
    /^[[:blank:]]*(#|$)/ { next }
    table { if ($0 != "  dicomvision-data:" || ++entries != 1) exit 1; next }
    /^volumes:$/ { table=1; next }
    /^[^ ]/ && $0 != "services:" { exit 1 }
    /^  [^ ]/ { backend=($0 == "  backend:") }
    /^    volumes:$/ { if (!backend || ++mounts != 1) exit 1; block=1; next }
    block && /^      / {
      if ($0 != "      - dicomvision-data:/data" || ++refs != 1) exit 1
      next
    }
    { block=0 }
    END { if (refs != 1 || entries != 1) exit 1 }
  ' "$template" || die "Check the existing Compose project and /data mount. Keep custom deployments under manual control."
fi
bash "$incoming/DicomVisionClient/deploy/check-site-settings.sh" "$APP_DIR/DicomVisionClient/deploy/.env"

# Site settings stay local. Do not source them or follow a link to another site.
for item in DicomVisionClient/.env DicomVisionClient/deploy/.env DicomVisionServer/.env; do
  ! exists "$incoming/$item" || die "unexpected environment file in archive"
  if exists "$APP_DIR/$item"; then
    [[ -f "$APP_DIR/$item" && ! -L "$APP_DIR/$item" ]] || die "unsupported settings file"
    cp -p "$APP_DIR/$item" "$incoming/$item"
  fi
done

swapping=1
if (( existing )); then
  for name in "${names[@]}"; do move "$APP_DIR/$name" "$saved/$name"; done
fi
for name in "${names[@]}"; do move "$incoming/$name" "$APP_DIR/$name"; done
SKIP_GIT_SYNC=1 APP_DIR="$APP_DIR" bash "$APP_DIR/DicomVisionClient/deploy/deploy.sh" --upload-lock
if (( existing )); then
  if exists "$previous"; then move "$previous" "$pending/retired"; fi
  move "$saved" "$previous"
fi
swapping=0
echo "Deployed the source pair. Verify the site and its running containers."
