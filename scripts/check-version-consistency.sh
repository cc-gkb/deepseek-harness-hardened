#!/usr/bin/env bash
# Verify that every pinned version agrees across the Dockerfiles, lockfile
# manifests, Compose files, workflows and the market allowlist.
#   bash scripts/check-version-consistency.sh DSH_VERSION IMAGE_VERSION PNPM_VERSION DSH_MARKET_VERSION NODE_IMAGE
set -Eeuo pipefail

dsh_version="${1:?missing DSH version}"
image_version="${2:?missing image version}"
pnpm_version="${3:?missing pnpm version}"
market_version="${4:?missing dshmarket version}"
node_image="${5:?missing pinned Node.js base image}"
market_image_version="${image_version}-market"
superagent_image_version="${image_version}-superagent"
repository="ghcr.io/cc-gkb/deepseek-harness-hardened"

failures=0
require_literal() {
  local file="$1"
  local literal="$2"
  if ! grep -F --quiet -- "${literal}" "${file}"; then
    printf 'version consistency check failed: %s does not contain %s\n' "${file}" "${literal}" >&2
    failures=$((failures + 1))
  fi
}
json_value() {
  node -e 'const v = process.argv[2].split(".").reduce((o, k) => o?.[k], require(require("path").resolve(process.argv[1]))); process.stdout.write(String(v))' "$1" "$2"
}
require_json() {
  local file="$1" path="$2" expected="$3" actual
  actual="$(json_value "${file}" "${path}")"
  if [[ "${actual}" != "${expected}" ]]; then
    printf 'version consistency check failed: %s %s is %s, expected %s\n' "${file}" "${path}" "${actual}" "${expected}" >&2
    failures=$((failures + 1))
  fi
}

if [[ ! "${node_image}" =~ @sha256:[0-9a-f]{64}$ ]]; then
  echo "version consistency check failed: NODE_IMAGE must be pinned by digest: ${node_image}" >&2
  exit 1
fi

# Default image
require_literal Dockerfile "ARG NODE_IMAGE=${node_image}"
require_literal Dockerfile "ARG DSH_VERSION=${dsh_version}"
require_literal Dockerfile "ARG PNPM_VERSION=${pnpm_version}"
require_literal Dockerfile "ARG IMAGE_VERSION=${image_version}"
require_literal Dockerfile 'npm ci --omit=dev --no-audit --no-fund --strict-allow-scripts'
require_literal Dockerfile 'COPY --chmod=0755 scripts/dsh-container /usr/local/bin/dsh'
require_literal Dockerfile 'COPY scripts/dsh-web-relay.cjs /opt/deepseek-harness/dsh-web-relay.cjs'
require_literal web.cordis.patch.yml "host: '127.0.0.1'"
require_literal web.market.cordis.patch.yml "host: '127.0.0.1'"
require_json image/dsh/package.json 'dependencies.@deepseek-ai/dsh' "${dsh_version}"
require_json image/dsh/package.json dependencies.pnpm "${pnpm_version}"
require_json image/dsh/package-lock.json 'packages.node_modules/@deepseek-ai/dsh.version' "${dsh_version}"
require_json image/dsh/package-lock.json 'packages.node_modules/pnpm.version' "${pnpm_version}"
require_json image/browser-use/package.json 'dependencies.@deepseek-ai/dsh-browser-use' "${dsh_version}"
require_json image/browser-use/package.json 'dependencies.@deepseek-ai/dsh-experimental-browser-use-playwright-mcp' "${dsh_version}"

# Market image
require_literal Dockerfile.market "ARG NODE_IMAGE=${node_image}"
require_literal Dockerfile.market "ARG BASE_IMAGE=${repository}@sha256:"
require_literal Dockerfile.market "ARG DSH_MARKET_VERSION=${market_version}"
require_literal Dockerfile.market "ARG MARKET_IMAGE_VERSION=${market_image_version}"
require_json market/package.json dependencies.dshmarket "${market_version}"
require_json market/package-lock.json 'packages.node_modules/dshmarket.version' "${market_version}"
require_json market/plugin-allowlist.lock.json 0.name dshmarket
require_json market/plugin-allowlist.lock.json 0.version "${market_version}"

# Super Agent image
require_literal Dockerfile.superagent "ARG NODE_IMAGE=${node_image}"
require_literal Dockerfile.superagent "ARG BASE_IMAGE=${repository}@sha256:"
require_literal Dockerfile.superagent "ARG SUPERAGENT_IMAGE_VERSION=${superagent_image_version}"

# Compose
require_literal compose.yaml "DSH_VERSION:-${dsh_version}"
require_literal compose.yaml "DSH_IMAGE_VERSION:-${image_version}"
require_literal compose.yaml "PNPM_VERSION:-${pnpm_version}"
require_literal compose.yaml "NODE_IMAGE:-${node_image}"
require_literal compose.yaml 'DSH_BROWSER_USE_ENABLED: ${DSH_BROWSER_USE_ENABLED:-1}'
require_literal compose.market.yaml "DSH_MARKET_VERSION:-${market_version}"
require_literal compose.market.yaml "MARKET_IMAGE_VERSION:-${market_image_version}"
require_literal compose.market.yaml "NODE_IMAGE:-${node_image}"
require_literal compose.superagent.yaml "SUPERAGENT_IMAGE_VERSION:-${superagent_image_version}"

# Workflows
require_literal .github/workflows/release.yml "IMAGE_VERSION: ${image_version}"
require_literal .github/workflows/release.yml "IMAGE_REPOSITORY: ${repository}"
require_literal .github/workflows/release.yml "NODE_IMAGE: ${node_image}"
require_literal .github/workflows/ci.yml "NODE_IMAGE: ${node_image}"

# Makefile defaults
require_literal Makefile "DSH_VERSION ?= ${dsh_version}"
require_literal Makefile "IMAGE_VERSION ?= ${image_version}"
require_literal Makefile "NODE_IMAGE ?= ${node_image}"

if (( failures > 0 )); then
  echo "version consistency check: ${failures} failure(s)" >&2
  exit 1
fi
echo "version consistency check passed: dsh ${dsh_version}, image ${image_version}, pnpm ${pnpm_version}, dshmarket ${market_version}"
