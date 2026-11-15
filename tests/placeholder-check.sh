#!/bin/sh
# The all-zero placeholder image digest must fail closed:
#   1. scripts/require-real-digest.sh refuses it (and an empty list), and
#      accepts a real digest and a local tag;
#   2. Dockerfile.market and Dockerfile.superagent default BASE_IMAGE to the
#      placeholder and refuse it again in the final stage;
#   3. compose.yaml defaults to the placeholder (so it cannot be pulled);
#   4. the Makefile checks the base image before both variant builds and the
#      Compose image before `up` and `superagent-up`;
#   5. CI checks the base images before the variant builds and proves that a
#      build without BASE_IMAGE fails.
set -eu
repo="$(cd "$(dirname "$0")/.." && pwd)"
cd "${repo}"
zero='0000000000000000000000000000000000000000000000000000000000000000'
placeholder="ghcr.io/cc-gkb/deepseek-harness-hardened@sha256:${zero}"
status=0
fail() {
  echo "FAIL $*" >&2
  status=1
}
pass() {
  echo "ok   $*"
}

if sh scripts/require-real-digest.sh "${placeholder}" >/dev/null 2>&1; then fail "require-real-digest accepted the placeholder"; else pass "require-real-digest refuses the placeholder"; fi
if sh scripts/require-real-digest.sh dhd-ci:default "${placeholder}" >/dev/null 2>&1; then fail "require-real-digest accepted a list containing the placeholder"; else pass "require-real-digest refuses a list containing the placeholder"; fi
if sh scripts/require-real-digest.sh >/dev/null 2>&1; then fail "require-real-digest accepted no reference"; else pass "require-real-digest refuses an empty list"; fi
if sh scripts/require-real-digest.sh "" >/dev/null 2>&1; then fail "require-real-digest accepted an empty reference"; else pass "require-real-digest refuses an empty reference"; fi
if sh scripts/require-real-digest.sh "ghcr.io/cc-gkb/deepseek-harness-hardened@sha256:6e5d4c38403930b420404f190be8563396dca2bd156a6cb4722707b0efcf6fc1" dhd-ci:market >/dev/null; then pass "require-real-digest accepts a real digest and a local tag"; else fail "require-real-digest refused a real digest or a local tag"; fi

for variant in market superagent; do
  file="Dockerfile.${variant}"
  if grep -q -x -F "ARG BASE_IMAGE=${placeholder}" "${file}"; then pass "${file}: BASE_IMAGE defaults to the placeholder"; else fail "${file}: BASE_IMAGE default is not the placeholder digest"; fi
  if awk '/^FROM \$\{BASE_IMAGE\}/ { final = 1; next } final && /^FROM / { final = 0 } final' "${file}" \
      | grep -q -F "*@sha256:${zero})"; then
    pass "${file}: the final stage refuses the placeholder base"
  else
    fail "${file}: the final stage does not refuse the placeholder base"
  fi
done

if grep -q -F "image: \${DSH_IMAGE:-${placeholder}}" compose.yaml; then pass "compose.yaml: default image is the placeholder"; else fail "compose.yaml: default image is not the placeholder digest"; fi

recipe() {
  awk -v target="$1:" '$1 == target { found = 1; next } found && /^\t/ { print; next } found { exit }' Makefile
}
for target in market-build superagent-build up superagent-up; do
  first="$(recipe "${target}" | head -n 1)"
  case "${first}" in
    *"sh scripts/require-real-digest.sh "*) pass "Makefile ${target}: checks the image reference first" ;;
    *) fail "Makefile ${target}: does not start with scripts/require-real-digest.sh" ;;
  esac
done

ci=.github/workflows/ci.yml
if grep -q -F 'Placeholder base image fails the build' "${ci}"; then pass "ci.yml: proves that a build without BASE_IMAGE fails"; else fail "ci.yml: no placeholder fail-closed build step"; fi
count="$(grep -c -F 'sh scripts/require-real-digest.sh "dhd-ci:' "${ci}" || true)"
if [ "${count}" -ge 2 ]; then pass "ci.yml: checks the base image before the market and superagent builds"; else fail "ci.yml: base images are not checked before the variant builds (${count})"; fi

if [ "${status}" -eq 0 ]; then
  echo "placeholder check passed"
fi
exit "${status}"
