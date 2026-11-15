# syntax=docker/dockerfile:1.7

# Hardened derivative of runzhliu/deepseek-harness-docker@52b155d (MIT).
# See NOTICE and UPSTREAM.md for attribution and the full list of changes.
#
# The base image is pinned by manifest-list digest (resolved 2026-11-15 from
# Docker Hub; node 24.22.3, npm 11.19.1). Dependabot's docker
# ecosystem proposes digest updates.
ARG NODE_IMAGE=docker.io/library/node:24-trixie@sha256:6e5d4c38403930b420404f190be8563396dca2bd156a6cb4722707b0efcf6fc1
# Debian packages come from a fixed snapshot.debian.org timestamp, so a
# rebuild installs the same package versions on every architecture. Bump it
# (and rebuild) to pick up Debian security updates; see SECURITY.md.
ARG DEBIAN_SNAPSHOT=20261114T000000Z
FROM ${NODE_IMAGE} AS installer

ARG DSH_VERSION=0.2.2-rc.3
ARG PNPM_VERSION=10.15.1
ENV NPM_CONFIG_REGISTRY=https://registry.npmjs.org/
ARG DEBIAN_SNAPSHOT

# node-pty publishes prebuilds for only some Linux architectures. Keep the
# installer requirements explicit so linux/arm64 can fall back to node-gyp.
# The npm check guards the --strict-allow-scripts flag used below.
RUN set -eux; \
    node -e 'const [major, minor] = process.argv[1].split(".").map(Number); if (!(major > 11 || (major === 11 && minor >= 19))) { console.error("npm >= 11.19 is required (--strict-allow-scripts), found " + process.argv[1]); process.exit(1) }' "$(npm --version)"; \
    rm -f /etc/apt/sources.list; \
    printf '%s\n' \
      'Types: deb' \
      "URIs: https://snapshot.debian.org/archive/debian/${DEBIAN_SNAPSHOT}" \
      'Suites: trixie trixie-updates' \
      'Components: main' \
      'Signed-By: /usr/share/keyrings/debian-archive-keyring.gpg' \
      'Check-Valid-Until: no' \
      '' \
      'Types: deb' \
      "URIs: https://snapshot.debian.org/archive/debian-security/${DEBIAN_SNAPSHOT}" \
      'Suites: trixie-security' \
      'Components: main' \
      'Signed-By: /usr/share/keyrings/debian-archive-keyring.gpg' \
      'Check-Valid-Until: no' \
      > /etc/apt/sources.list.d/debian.sources; \
    apt-get update; \
    apt-get install --yes --no-install-recommends \
      build-essential \
      ca-certificates \
      python3; \
    rm -rf /var/lib/apt/lists/*

# DSH and pnpm come from a committed lockfile (image/dsh/package-lock.json).
# `npm ci` verifies every tarball against the lockfile's sha512 integrity.
# --strict-allow-scripts (npm >= 11.19) turns any dependency install script
# not listed in package.json "allowScripts" into a hard error. npm rejects
# --allow-scripts on the command line for project-scoped installs, so the
# five reviewed packages are pinned by exact version in package.json instead.
# install-strategy=shallow (image/dsh/.npmrc) keeps DSH's dependencies nested
# under node_modules/@deepseek-ai/dsh, the same layout `npm install --global`
# produced upstream.
COPY image/dsh/package.json image/dsh/package-lock.json image/dsh/.npmrc /opt/dsh-install/
RUN cd /opt/dsh-install \
    && npm ci --omit=dev --no-audit --no-fund --strict-allow-scripts \
    && test "$(node -p 'require("./node_modules/@deepseek-ai/dsh/package.json").version')" = "${DSH_VERSION}" \
    && test "$(node -p 'require("./node_modules/pnpm/package.json").version')" = "${PNPM_VERSION}" \
    && npm cache clean --force

# An official bundle that is offered but not installed has its detail
# page read from public npm file CDNs. Patch that path out so the Plugins page
# never makes a remote request for an uninstalled bundle's README. The patch
# script fails the build if its anchor text is not found exactly once.
COPY image/patches/dsh-plugin-manager-no-remote-detail.mjs /tmp/dsh-plugin-manager-no-remote-detail.mjs
RUN node /tmp/dsh-plugin-manager-no-remote-detail.mjs \
      /opt/dsh-install/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-plugin-manager/lib/index.js \
    && rm -f /tmp/dsh-plugin-manager-no-remote-detail.mjs

# The market accepts authenticated GET requests without an Origin header;
# that relies on the DSH session cookie being HttpOnly and SameSite=Strict.
# Fail the build if the installed DSH ever changes that.
COPY tests/session-cookie.test.mjs /tmp/session-cookie.test.mjs
RUN node /tmp/session-cookie.test.mjs /opt/dsh-install/node_modules/@deepseek-ai/dsh \
    && rm -f /tmp/session-cookie.test.mjs

# Browser Use is installed outside DSH's package prefix first (as upstream
# does) and merged after DSH itself has been copied into the runtime image.
# It has no install scripts; strict mode keeps it that way.
COPY image/browser-use/package.json image/browser-use/package-lock.json image/browser-use/.npmrc /opt/dsh-browser-use/
RUN cd /opt/dsh-browser-use \
    && npm ci --omit=dev --no-audit --no-fund --strict-allow-scripts \
    && test "$(node -p 'require("./node_modules/@deepseek-ai/dsh-browser-use/package.json").version')" = "${DSH_VERSION}" \
    && test "$(node -p 'require("./node_modules/@deepseek-ai/dsh-experimental-browser-use-playwright-mcp/package.json").version')" = "${DSH_VERSION}" \
    && npm cache clean --force

FROM ${NODE_IMAGE}

ARG NODE_IMAGE
ARG DSH_VERSION=0.2.2-rc.3
ARG PNPM_VERSION=10.15.1
ARG DEBIAN_SNAPSHOT

# Node's non-slim Trixie variant keeps the compiler and common development
# utilities a coding agent may need. Chromium comes from Debian and runs
# headless only; there is no X server, VNC server, window manager or remote
# desktop in this image. Packages come from the snapshot.debian.org
# timestamp in DEBIAN_SNAPSHOT (the sources list stays in the image, so
# later stages and derived images resolve the same versions).
RUN set -eux; \
    rm -f /etc/apt/sources.list; \
    printf '%s\n' \
      'Types: deb' \
      "URIs: https://snapshot.debian.org/archive/debian/${DEBIAN_SNAPSHOT}" \
      'Suites: trixie trixie-updates' \
      'Components: main' \
      'Signed-By: /usr/share/keyrings/debian-archive-keyring.gpg' \
      'Check-Valid-Until: no' \
      '' \
      'Types: deb' \
      "URIs: https://snapshot.debian.org/archive/debian-security/${DEBIAN_SNAPSHOT}" \
      'Suites: trixie-security' \
      'Components: main' \
      'Signed-By: /usr/share/keyrings/debian-archive-keyring.gpg' \
      'Check-Valid-Until: no' \
      > /etc/apt/sources.list.d/debian.sources; \
    apt-get update; \
    apt-get install --yes --no-install-recommends \
      ca-certificates \
      chromium \
      curl \
      file \
      fonts-liberation \
      fonts-noto-cjk \
      git \
      jq \
      less \
      openssh-client \
      procps \
      python3 \
      ripgrep \
      rsync \
      tini \
      unzip \
      wget \
      zip; \
    rm -rf /var/lib/apt/lists/*; \
    mkdir -p /usr/local/lib/node_modules/@deepseek-ai

# dsh misdetects Docker Desktop's WSL2 kernel as WSL and spawns wslpath /
# powershell.exe to open native paths. wslpath echoes the target path back.
# powershell.exe is a no-op that exits 0: there is no desktop to open files
# on, and the Web UI's own editor remains available.
RUN cat > /usr/local/bin/wslpath <<'SHIM'
#!/bin/sh
# Fake wslpath: dsh calls `wslpath -w <path>`; echo the path unchanged.
out=""
for arg in "$@"; do
  case "$arg" in
    -w|-u|-m|--*) ;;
    *) out="$arg" ;;
  esac
done
printf '%s\n' "${out:-/}"
exit 0
SHIM
RUN cat > /usr/local/bin/powershell.exe <<'SHIM'
#!/bin/sh
# Fake powershell.exe: this image has no desktop session, so "open" requests
# from dsh are acknowledged and ignored.
exit 0
SHIM
RUN chmod 0755 /usr/local/bin/wslpath /usr/local/bin/powershell.exe

COPY --from=installer /opt/dsh-install/node_modules/@deepseek-ai/dsh /usr/local/lib/node_modules/@deepseek-ai/dsh
COPY --from=installer /opt/dsh-install/node_modules/pnpm /usr/local/lib/node_modules/pnpm
COPY --from=installer /opt/dsh-browser-use/node_modules/. /usr/local/lib/node_modules/@deepseek-ai/dsh/node_modules/
# Every file in the repository is mode 0644; executables get their mode here.
COPY --chmod=0755 scripts/chromium-docker /usr/local/bin/chromium-docker
COPY --chmod=0755 scripts/dsh-container /usr/local/bin/dsh
COPY --chmod=0755 scripts/deepseek-harness-entrypoint /usr/local/bin/deepseek-harness-entrypoint
COPY scripts/dsh-web-relay.cjs /opt/deepseek-harness/dsh-web-relay.cjs
COPY scripts/assert-no-desktop.sh tests/desktop-artifacts.txt /tmp/desktop-check/

RUN ln -s ../lib/node_modules/pnpm/bin/pnpm.cjs /usr/local/bin/pnpm \
    && ln -s ../lib/node_modules/pnpm/bin/pnpx.cjs /usr/local/bin/pnpx \
    && ln -s chromium-docker /usr/local/bin/chrome \
    && ln -s chromium-docker /usr/local/bin/google-chrome \
    && ln -s chromium-docker /usr/local/bin/google-chrome-stable \
    && test "$(dsh --version)" = "${DSH_VERSION}" \
    && test "$(pnpm --version)" = "${PNPM_VERSION}" \
    && test "$(node -p 'require("/usr/local/lib/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-browser-use/package.json").version')" = "${DSH_VERSION}" \
    && test "$(node -p 'require("/usr/local/lib/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-experimental-browser-use-playwright-mcp/package.json").version')" = "${DSH_VERSION}" \
    && node -e "Promise.all([import('/usr/local/lib/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-browser-use/lib/index.js'), import('/usr/local/lib/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-experimental-browser-use-playwright-mcp/lib/index.js')])" \
    && chromium-docker --version \
    && sh /tmp/desktop-check/assert-no-desktop.sh /tmp/desktop-check/desktop-artifacts.txt \
    && rm -rf /tmp/desktop-check

# Privacy defaults. DSH_TELEMETRY_DISABLED opts the process
# out of session telemetry; the OTLP URL is additionally pointed at the
# discard port on loopback, and web.cordis.patch.yml disables every
# telemetry, analytics, feedback and recommendation row it knows about.
ENV DSH_HOME=/home/node/.dsh \
    DSH_TELEMETRY_DISABLED=1 \
    DSH_TELEMETRY_OTLP_URL=http://127.0.0.1:9/disabled \
    DSH_PRODUCT_ANALYTICS_OTLP_URL=http://127.0.0.1:9/disabled \
    NPM_CONFIG_REGISTRY=https://registry.npmjs.org/ \
    npm_config_update_notifier=false \
    HOME=/workspace \
    NPM_CONFIG_CACHE=/home/node/.dsh/npm-cache \
    XDG_RUNTIME_DIR=/tmp/runtime-node \
    CHROME_BIN=/usr/local/bin/chromium-docker \
    CHROME_PATH=/usr/local/bin/chromium-docker \
    BROWSER=/usr/local/bin/chromium-docker \
    PUPPETEER_EXECUTABLE_PATH=/usr/local/bin/chromium-docker \
    XDG_CACHE_HOME=/tmp/.cache \
    XDG_CONFIG_HOME=/tmp/.config \
    XDG_DATA_HOME=/tmp/.local/share

# The privacy configuration is owned by root and read-only for the node user
# that runs DSH, so nothing running in the container can edit it.
COPY --chmod=0644 web.cordis.patch.yml /opt/deepseek-harness/web.cordis.patch.yml

RUN mkdir -p "${DSH_HOME}" /workspace \
    && chown -R node:node "${DSH_HOME}" /workspace

USER node
WORKDIR /workspace

EXPOSE 3080

# Keep source metadata after every filesystem-producing instruction so a new
# commit revision updates only image configuration.
ARG IMAGE_VERSION=0.2.2-rc.3-h1
ARG IMAGE_REVISION=unknown
LABEL org.opencontainers.image.title="DeepSeek Harness (hardened, unofficial)" \
      org.opencontainers.image.description="Unofficial hardened container image for the DeepSeek Harness CLI and Web UI with headless Chromium for Browser Use; no remote desktop, telemetry off by default" \
      org.opencontainers.image.source="https://github.com/cc-gkb/deepseek-harness-hardened" \
      org.opencontainers.image.url="https://github.com/cc-gkb/deepseek-harness-hardened" \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.version="${IMAGE_VERSION}" \
      org.opencontainers.image.revision="${IMAGE_REVISION}" \
      org.opencontainers.image.base.name="${NODE_IMAGE}" \
      io.github.cc-gkb.deepseek-harness-hardened.upstream.repository="https://github.com/runzhliu/deepseek-harness-docker" \
      io.github.cc-gkb.deepseek-harness-hardened.upstream.revision="52b155d941d0a1fea75d494638d784d3edcd165a" \
      io.github.cc-gkb.deepseek-harness-hardened.debian-codename="trixie" \
      io.github.cc-gkb.deepseek-harness-hardened.chromium.mode="headless" \
      io.github.cc-gkb.deepseek-harness-hardened.browser-use.provider="playwright-mcp" \
      io.github.cc-gkb.deepseek-harness-hardened.browser-use.mode="attach" \
      io.github.cc-gkb.deepseek-harness-hardened.dsh.repository="https://github.com/deepseek-ai/deepseek-harness" \
      io.github.cc-gkb.deepseek-harness-hardened.dsh.npm="@deepseek-ai/dsh@${DSH_VERSION}"

# The CLI mounts a config-only HMR watcher after profile boot. Scope Node's
# internal-module access flag to the dsh process instead of exporting it via
# NODE_OPTIONS to every child process the agent starts.
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/deepseek-harness-entrypoint"]
CMD ["web", "--patch", "/opt/deepseek-harness/web.cordis.patch.yml", "--no-open"]
