#!/usr/bin/env bash
set -euo pipefail

APP_DIR="${APP_DIR:-/opt/dicomvision}"
PUBLIC_ORIGIN="${PUBLIC_ORIGIN:-same-origin}"
WEB_PORT="${WEB_PORT:-127.0.0.1:18080}"
LOG_DIR="${DEPLOY_LOG_DIR:-/var/log/dicomvision}"
LOCK_FILE="${DEPLOY_LOCK_FILE:-/var/lock/dicomvision-deploy.lock}"

mkdir -p "$LOG_DIR"
log_file="$LOG_DIR/deploy-$(date +%Y%m%d%H%M%S)-$$.log"
(umask 077; set -C; : > "$log_file")

nohup env \
  APP_DIR="$APP_DIR" \
  PUBLIC_ORIGIN="$PUBLIC_ORIGIN" \
  WEB_PORT="$WEB_PORT" \
  SKIP_GIT_SYNC="${SKIP_GIT_SYNC:-0}" \
  DEPLOY_LOCK_FILE="$LOCK_FILE" \
  bash -c '
    set -euo pipefail
    exec 9>>"$DEPLOY_LOCK_FILE"
    echo "Waiting for DicomVision deployment lock..."
    flock 9
    exec bash "$APP_DIR/DicomVisionClient/deploy/deploy.sh"
  ' >> "$log_file" 2>&1 < /dev/null &

echo "Started DicomVision deployment."
echo "PID: $!"
echo "Log: $log_file"
