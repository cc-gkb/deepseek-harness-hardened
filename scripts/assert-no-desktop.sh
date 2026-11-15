#!/bin/sh
# Fail if any remote desktop binary, path or environment variable listed in
# the artifacts file is present in the current filesystem/environment.
#   assert-no-desktop.sh tests/desktop-artifacts.txt
set -eu
list="${1:?usage: assert-no-desktop.sh ARTIFACTS_FILE}"
status=0
while read -r kind value; do
  case "${kind}" in
    ''|'#'*) continue ;;
    bin)
      if command -v "${value}" >/dev/null 2>&1; then
        echo "remote desktop binary present: ${value}" >&2
        status=1
      fi
      ;;
    path)
      if [ -e "${value}" ]; then
        echo "remote desktop path present: ${value}" >&2
        status=1
      fi
      ;;
    env)
      if [ -n "$(printenv "${value}" 2>/dev/null || true)" ]; then
        echo "remote desktop environment variable set: ${value}" >&2
        status=1
      fi
      ;;
  esac
done <"${list}"
[ "${status}" -eq 0 ] && echo "no remote desktop artifacts present"
exit "${status}"
