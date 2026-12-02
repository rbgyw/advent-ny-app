#!/usr/bin/env bash
set -euo pipefail

scratch=
# The EXIT trap also reports failures that occur before SSH is started.
# shellcheck disable=SC2329
finish() {
  if [[ -n "${GITHUB_STEP_SUMMARY:-}" ]]; then
    if [[ -n "$scratch" && -s "$scratch/summary" ]]; then
      cat "$scratch/summary" >> "$GITHUB_STEP_SUMMARY"
    else
      printf '%s\n' '### Production release' '' '- Previous version: unknown' \
        '- Active version: unknown' '- Health check: no result returned by the server' >> "$GITHUB_STEP_SUMMARY"
    fi
  fi
  if [[ -n "$scratch" ]]; then
    rm -rf -- "$scratch"
  fi
}
trap 'finish' EXIT

operation=${1:?Expected deploy or rollback}
case "$operation" in
  deploy)
    sha=${GITHUB_SHA:?Missing commit SHA}
    [[ "$sha" =~ ^[0-9a-f]{40}$ ]] || { echo 'Invalid commit SHA' >&2; exit 1; }
    case "${PREFLIGHT_ONLY:-true}" in
      true) operation=preflight ;;
      false) ;;
      *) echo 'Invalid preflight value' >&2; exit 1 ;;
    esac
    ;;
  rollback)
    sha=${RELEASE_SHA:-}
    [[ -z "$sha" || "$sha" =~ ^[0-9a-f]{7,40}$ ]] ||
      { echo 'release_sha must be 7–40 lowercase hexadecimal characters' >&2; exit 1; }
    ;;
  *) echo 'Expected deploy or rollback' >&2; exit 1 ;;
esac

host=${YANDEX_SSH_HOST:?Missing YANDEX_SSH_HOST}
port=${YANDEX_SSH_PORT:-22}
[[ "$host" =~ ^[A-Za-z0-9:][A-Za-z0-9.:-]*$ ]] || { echo 'Invalid SSH host' >&2; exit 1; }
if ! [[ "$port" =~ ^[0-9]{1,5}$ ]] || ! ((10#$port > 0 && 10#$port <= 65535)); then
  echo 'Invalid SSH port' >&2
  exit 1
fi

umask 077
scratch=$(mktemp -d)
printf '%s\n' "${YANDEX_SSH_PRIVATE_KEY:?Missing YANDEX_SSH_PRIVATE_KEY}" > "$scratch/key"
printf '%s\n' "${YANDEX_SSH_KNOWN_HOSTS:?Missing YANDEX_SSH_KNOWN_HOSTS}" > "$scratch/known_hosts"
unset YANDEX_SSH_PRIVATE_KEY YANDEX_SSH_KNOWN_HOSTS

scripts=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
bundle=(-C "$scripts" yandex-release.py verify-publication.py)
if [[ "$operation" != rollback ]]; then
  bundle+=(-C "${2:?Missing build archive directory}" release.tgz)
fi

# This script is quoted for the login shell. Its two arguments are validated above.
# shellcheck disable=SC2016
remote='
  umask 022
  work=$(mktemp -d /var/www/advent/.deploy-state/upload.XXXXXXXX)
  cleanup() { rm -rf -- "$work"; }
  trap cleanup EXIT
  tar -xzf - --no-same-owner --no-same-permissions -C "$work"
  if [ "$1" != rollback ]; then
    tar -xzf "$work/release.tgz" --no-same-owner --no-same-permissions -C "$work"
  fi
  python3 "$work/yandex-release.py" "$1" "$2" --source "$work/dist" --checksums "$work/release-checksums.json"
'

result=0
tar -czf - "${bundle[@]}" |
  ssh -F /dev/null -i "$scratch/key" -l rbgyw -p "$port" \
    -o BatchMode=yes -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes \
    -o "UserKnownHostsFile=$scratch/known_hosts" -o GlobalKnownHostsFile=/dev/null \
    -o UpdateHostKeys=no -o ConnectTimeout=15 -o ServerAliveInterval=15 -o ServerAliveCountMax=3 \
    -T "$host" "flock -w 60 /var/www/advent/.deploy-state/lock sh -euc '$remote' sh '$operation' '$sha'" |
  tee "$scratch/summary" || result=$?

exit "$result"
