#!/usr/bin/env bash
# Resolve the browser site separately from the backend target. No network or file changes.
set -euo pipefail

origin() {
  local pattern='^(https?)://([a-zA-Z0-9][a-zA-Z0-9.-]*|\[[0-9a-fA-F:.]+\])(:([0-9]{1,5}))?/?$'
  if [[ ! "$1" =~ $pattern ]]; then return 1; fi
  local scheme="${BASH_REMATCH[1]}" host="${BASH_REMATCH[2]}" port="${BASH_REMATCH[4]}"
  if [[ -n "$port" ]]; then
    port=$((10#$port))
    ((port > 0 && port <= 65535)) || return 1
    case "$scheme:$port" in
      http:80|https:443) port='' ;;
      *) port=":$port" ;;
    esac
  fi
  printf '%s://%s%s\n' "$scheme" "$host" "$port" | LC_ALL=C tr '[:upper:]' '[:lower:]'
}

backend="${1:-same-origin}"
browser="${2:-}"
case "$backend" in
  same-origin|self|auto|page-host|same-host|network-host) ;;
  *)
    resolved="$(origin "$backend")" || { echo 'Invalid PUBLIC_ORIGIN' >&2; exit 1; }
    browser="${browser:-$resolved}"
    ;;
esac

if [[ -n "$browser" ]]; then
  origin "$browser" || { echo 'Invalid WEB_BROWSER_ORIGIN' >&2; exit 1; }
fi
