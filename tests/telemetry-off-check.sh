#!/bin/sh
# Telemetry-off check, static part plus an entrypoint behaviour check that
# needs no container runtime. Run from the repository root.
set -eu
repo="$(cd "$(dirname "$0")/.." && pwd)"
node "${repo}/tests/telemetry-off-check.mjs"

scratch="$(mktemp -d)"
trap 'rm -rf "${scratch}"' EXIT INT TERM

# The entrypoint removes the anonymous id before starting dsh. dsh is not
# installed outside the image, so the final exec fails; the reset must have
# happened before that.
mkdir -p "${scratch}/home"
printf 'stale-id\n' >"${scratch}/home/.anonymous-user-id"
DSH_HOME="${scratch}/home" XDG_RUNTIME_DIR="${scratch}/run" sh "${repo}/scripts/deepseek-harness-entrypoint" --version >/dev/null 2>&1 || true
if [ -e "${scratch}/home/.anonymous-user-id" ]; then
  echo "FAIL entrypoint did not remove .anonymous-user-id" >&2
  exit 1
fi
echo "ok   entrypoint removed a stale .anonymous-user-id"

# The desktop profile (product analytics) is refused before anything starts.
for arguments in "--profile desktop --version" "--profile=desktop --version"; do
  status=0
  # shellcheck disable=SC2086
  DSH_HOME="${scratch}/home" sh "${repo}/scripts/deepseek-harness-entrypoint" ${arguments} >/dev/null 2>&1 || status=$?
  if [ "${status}" -ne 64 ]; then
    echo "FAIL entrypoint did not refuse: ${arguments} (exit ${status})" >&2
    exit 1
  fi
done
status=0
DSH_PROFILE=desktop DSH_HOME="${scratch}/home" sh "${repo}/scripts/deepseek-harness-entrypoint" --version >/dev/null 2>&1 || status=$?
if [ "${status}" -ne 64 ]; then
  echo "FAIL entrypoint did not refuse DSH_PROFILE=desktop (exit ${status})" >&2
  exit 1
fi
echo "ok   entrypoint refused the desktop profile (3 forms)"
echo "telemetry-off check (shell part) passed"
