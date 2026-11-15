# Upstream and changes

| | |
| --- | --- |
| Upstream | https://github.com/runzhliu/deepseek-harness-docker |
| Imported commit | `52b155d941d0a1fea75d494638d784d3edcd165a` |
| Import method | Single snapshot commit of that tree (no upstream history, no GitHub fork), without its four PNG screenshots and with every file mode 0644 |
| License | MIT, kept in [LICENSE](LICENSE) with an added modifications line; see [NOTICE](NOTICE) |
| This repository | https://github.com/cc-gkb/deepseek-harness-hardened (unofficial, not affiliated with upstream or DeepSeek) |

The repository has two commits. The first, "Import upstream snapshot", is
the upstream tree at the commit above with two mechanical differences:

- four binary screenshots are not included:
  `assets/browser-desktop-webui.png`, `assets/deepseek-harness-superagent.png`,
  `assets/deepseek-harness-web.png` and `assets/plugin-market-webui.png`
  (upstream's READMEs, `assets/README.md` and screenshot scripts in that
  commit still refer to them);
- every file is stored with mode 0644 (upstream marks eight scripts
  executable; they are run through their interpreter instead).

The second commit holds every change made here, so `git diff <first commit>`
shows the complete difference from upstream apart from those two points.

## Removed

- **Remote desktop:** the VNC server, web VNC client and its websocket proxy,
  X virtual framebuffer, window manager, terminal and Tk editor, their port,
  the `dsh-browser-desktop` plugin and its `/browser-desktop/*` routes, the
  desktop screenshot.
- **Variants:** the bubblewrap sandbox image, the alternative Chromium flavor
  image, the HTTPS LAN gateway (Caddy), the rootless Podman overlay and the
  Helm chart, with their CI jobs, Make targets and documentation.
- **Publishing:** Docker Hub publishing and description workflows, the GHCR
  mirror and Super Agent publish workflows, the screenshot capture workflows
  and scripts, and the daily upstream-version workflow and script.

## Changed

- **Browser:** headless Debian Chromium for Browser Use, CDP on container
  loopback, a dedicated profile wiped on every start, background networking,
  component updates, sync, domain reliability, pings and crash upload off.
- **Privacy:** OTel export, product analytics, feedback, recommendations and
  Liveshare rows disabled in both Cordis patch files; OTLP endpoints set to a
  loopback discard address; the anonymous id deleted on every start; the
  `desktop` profile refused; the DSH plugin manager patched so that plugin
  detail pages no longer fetch remote file listings and no npm fallback
  mirror is configured.
- **Registries:** registry.npmjs.org only; dshmarket's regional module
  replaced by a `global`-only one, so the third-party npm mirror and the
  GitHub prefix proxies no longer exist in the image (no region or proxy
  setting, route or environment variable has any effect).
- **Market:** fixed `global` region, catalog and update notes baked into the
  image, dshmarket installed from a committed lockfile (sha512). Every
  `/dsh-market/*` route requires an authenticated DSH session and fails
  closed (503) when the session service is unavailable; state-changing
  requests also need a same-origin `Origin` header. The build-env, restore,
  restore-snapshot, WebDAV, gist, GitHub proxy and region routes answer 410.
  A `pnpm`/`pnpx` guard limits plugin installs to
  `market/plugin-allowlist.lock.json`, refuses `dlx`, `create`, `exec` and
  unknown options, and reads its only override from the container's PID 1.
- **Supply chain:** committed `package.json`/lockfile per install
  (`image/dsh`, `image/browser-use`, `image/superagent-pnpm`, `market`),
  installed with `npm ci --strict-allow-scripts`; Node base image and the
  market/Super Agent base images pinned by digest; Debian packages installed
  from a fixed snapshot.debian.org date; every workflow action and CI tool
  pinned by commit SHA or SHA-256.
- **CI/CD:** `ci.yml` builds and smoke-tests all three variants on native
  amd64 and arm64 runners (pull requests and every branch push) with
  read-only permissions and no push. It also checks reproducibility, egress
  of an idle container, vulnerabilities, lockfile tampering, SBOM and
  provenance after `imagetools create`, and lints workflows and scripts; the new
  `release.yml` publishes to `ghcr.io/cc-gkb/deepseek-harness-hardened` only,
  with buildx SBOM/provenance, a GitHub build-provenance attestation and a
  cosign keyless signature (recursive), never overwrites a tag, runs manual
  releases only from `main`, and verifies what it published. QEMU and
  `docker/login-action` are no longer used.
- **Images and labels:** image references, OCI labels, Compose defaults
  (digest placeholders), `.env.example`, CODEOWNERS and Dependabot point at
  this repository; image revision `0.2.2-rc.3-h1`.
- **Documentation:** README (both languages), SECURITY (network
  destinations, remaining risks), CONTRIBUTING and SKILL rewritten for the
  hardened variants; `assets/README.md`, which described the screenshots,
  removed. CHANGELOG keeps the upstream history below a new entry.

## Added

- `NOTICE`, `UPSTREAM.md`.
- `image/patches/*.mjs` build-time patches, each failing the build unless its
  anchor matches exactly once.
- `scripts/check-plugin-allowlist.mjs`, `scripts/dsh-pnpm-allowlist-guard`,
  `scripts/check-no-mirror-hosts`, `scripts/assert-no-desktop.sh`.
- `image/patches/dshmarket/`: the `global`-only replacements for dshmarket's
  region modules.
- `scripts/ci/`: egress capture and node_modules manifest helpers for CI.
- `.github/action-pins.json`: the action owner allowlist and pinned SHAs.
- `scripts/require-real-digest.sh`: refuses the placeholder image digest
  before variant builds and `make up`.
- `.gitleaks.toml`: the default gitleaks rules plus one exception for the
  RFC 6455 sample nonce in upstream's LAN smoke test (first commit only).
- `tests/`: removal check, port/base-image/host allowlist check,
  telemetry-off check, allowlist check, pnpm guard unit tests, market route
  authentication and UI test, session cookie test, placeholder digest test,
  repository file mode/binary check, workflow policy check, and a vendored
  copy of js-yaml 4.1.0 (MIT) used by the checks.

## Kept unchanged in purpose

DSH loopback binding and the TCP relay, the read-only, capability-dropped
Compose hardening, the Super Agent container patch and runtime lockfile, the
market store repair tool and the experimental Alertmanager plugin (still
named `@runzhliu/dsh-alertmanager`; it is not preinstalled or published here).

## Deviations from plan

Places where the implementation differs from the original hardening plan,
and why.

- **Global installs via `npm ci`.** DSH and pnpm are installed with `npm ci`
  from a committed lockfile into a staging directory and then copied to the
  global `node_modules` path, instead of `npm install --global`, which cannot
  use a lockfile and would not verify integrity.
- **Baked market catalog.** The market image ships its catalog and update
  notes inside the image. The online catalog is off by default and only
  reachable when a user opts in, so the default install makes no catalog
  request.
- **Release publishes the tested layouts.** The release workflow pushes the
  OCI layouts that the build job built and tested, rather than rebuilding in
  the publish job. This relies on the SBOM and provenance surviving
  `docker buildx imagetools create`, which CI checks on every run and the
  release workflow checks again after publishing, for both platforms.
- **Compose image digest placeholder.** `compose.yaml` and the overlays use
  an all-zero digest as the default image, which cannot be pulled. Users set
  `DSH_IMAGE` to the real digest from the release notes or from
  `docker buildx imagetools inspect ghcr.io/cc-gkb/deepseek-harness-hardened:<tag>`
  (README, "Image digest").
- **`powershell.exe` shim.** DSH calls `powershell.exe` to open native paths
  when it believes it runs under WSL. The image installs a no-op
  `powershell.exe` that exits 0 instead of removing the call site, because
  there is no desktop to open anything in and patching the call is more
  fragile across DSH releases.
- **Base image of the variants.** The market and Super Agent Dockerfiles take
  their base image by digest (`BASE_IMAGE=...@sha256:...`); the default is
  the unpullable placeholder digest, so a build that forgets to pass the
  tested default image's digest fails instead of using a mutable tag. The
  local `make market-build` and `make superagent-build` targets still pass a
  local tag, which never leaves the machine.
