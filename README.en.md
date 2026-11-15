# DeepSeek Harness, hardened container

[中文](README.md) | English

> **Unofficial.** This repository is a modified version of
> [runzhliu/deepseek-harness-docker](https://github.com/runzhliu/deepseek-harness-docker)
> (imported at commit `52b155d941d0a1fea75d494638d784d3edcd165a`, MIT). It is
> not affiliated with, endorsed by, or supported by the upstream project or
> DeepSeek. See [NOTICE](NOTICE) and [UPSTREAM.md](UPSTREAM.md) for the source
> and every change.

It packages the official [`@deepseek-ai/dsh`](https://www.npmjs.com/package/@deepseek-ai/dsh)
`0.2.2-rc.3` CLI (DeepSeek Harness) as a container image with privacy and
supply-chain hardening:

- **No remote desktop.** The VNC stack, the web VNC client, the X server and
  window manager, their ports and the desktop plugin are gone. The official
  Browser Use provider drives a **headless** Debian Chromium with its own
  logged-out profile (wiped on every start) and Chromium background
  networking switched off. CDP listens on container loopback only.
- **Telemetry and feedback off.** OpenTelemetry export, product analytics,
  message/command feedback, recommendations and Liveshare rows are disabled
  in the composed configuration; the OTLP endpoints point at a loopback
  discard address; the anonymous user id is deleted on every start; the
  plugin detail page no longer fetches remote file listings.
- **Official registries only.** No third-party npm mirror or GitHub proxy is
  used at build or run time.
- **Locked supply chain.** Every npm install uses a committed lockfile with
  `npm ci --strict-allow-scripts` (install scripts run only for the packages
  named, at exact versions, in each `package.json` `allowScripts`), base images
  are pinned by digest, workflow actions by commit SHA. Releases go to GHCR
  only, with a GitHub build-provenance attestation and a cosign keyless
  signature.

Three variants exist, all from `ghcr.io/cc-gkb/deepseek-harness-hardened`:

| Variant | Tag | Contents |
| --- | --- | --- |
| default | `0.2.2-rc.3-h1` | DSH, official Browser Use, headless Chromium |
| market | `0.2.2-rc.3-h1-market` | default + the community `dshmarket@1.66.9` plugin market, global region, catalog baked into the image, installs limited to a committed allowlist |
| superagent | `0.2.2-rc.3-h1-superagent` | market + the DeepSeek Super Agent prototype at commit `6337fc8` |

The market and superagent images are published only after their separate
reviews; until then build them yourself (see [Build](#build-locally)).

## Verify the image

Always pull **by digest**. Copy the digest from the GitHub Release notes, then
verify both the provenance attestation and the signature before running it:

```bash
digest=sha256:...   # from the release notes
gh attestation verify oci://ghcr.io/cc-gkb/deepseek-harness-hardened@${digest} \
  -R cc-gkb/deepseek-harness-hardened
cosign verify ghcr.io/cc-gkb/deepseek-harness-hardened@${digest} \
  --certificate-identity-regexp '^https://github\.com/cc-gkb/deepseek-harness-hardened/\.github/workflows/release\.yml@refs/(tags/v.*|heads/main)$' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
```

### Image digest

`compose.yaml` ships with an all-zero placeholder digest that cannot be
pulled, so Compose never falls back to a mutable tag; `make up`, the variant
builds and CI refuse the placeholder explicitly. Take the real digest
from the release notes, or resolve a release tag yourself and verify the
result as above:

```bash
docker buildx imagetools inspect ghcr.io/cc-gkb/deepseek-harness-hardened:0.2.2-rc.3-h1 \
  --format '{{json .Manifest}}' | jq -r .digest
```

## Quick start with Docker Compose

Put the verified digest into `.env` (see [.env.example](.env.example)), then:

```bash
cp .env.example .env    # set DSH_IMAGE=ghcr.io/cc-gkb/deepseek-harness-hardened@sha256:...
docker compose pull
DSH_WORKSPACE=/absolute/path/to/your/project docker compose up -d --no-build
docker compose logs --no-color deepseek-harness | grep 'dsh web:'
```

Open the complete `http://127.0.0.1:3080/?token=...` URL printed after
`dsh web:`. Harness exchanges the launch token for a signed cookie; the root
without a token returns `401`. Configure a model and its credentials in
Settings. The image contains no API keys.

Without `DSH_WORKSPACE`, Compose uses a separate `dsh-workspace` volume so the
Agent cannot modify this repository by accident. The `dsh-home` volume keeps
settings, credentials and sessions across container re-creation;
`docker compose down --volumes` deletes them.

Only `127.0.0.1:3080` is published. Do not change it to `-p 3080:3080`, a
LoadBalancer or a public Ingress: the Web UI can execute code and this
configuration does not enable TLS.

### Browser

`DSH_BROWSER_ENABLED=1` (default) starts headless Chromium with CDP on
`127.0.0.1:9222` inside the container; the official Browser Use provider
attaches to it. There is no way to view or take over that browser from the
host. The profile at `/home/node/.dsh/chrome-profile-agent` is wiped on every
start (`DSH_BROWSER_PERSIST_PROFILE=1` keeps it). `DSH_BROWSER_ENABLED=0` runs
without a browser; `DSH_BROWSER_USE_ENABLED=0` also disables the Browser Use
rows. Chromium runs with `--disable-background-networking`,
`--disable-component-update`, `--disable-sync`,
`--disable-domain-reliability`, `--no-pings` and `--disable-breakpad`, so it
contacts only the pages the Agent opens.

## Plain Docker

```bash
docker volume create dsh-home
docker run --rm --name deepseek-harness \
  --publish 127.0.0.1:3080:3080 \
  --shm-size 1g --read-only --tmpfs /tmp:rw,noexec,nosuid,nodev,size=512m \
  --cap-drop ALL --security-opt no-new-privileges:true \
  --mount type=volume,src=dsh-home,dst=/home/node/.dsh \
  --mount type=bind,src="$PWD",dst=/workspace \
  ghcr.io/cc-gkb/deepseek-harness-hardened@sha256:...
```

## Headless mode

The entry point behaves like `dsh`, so arguments replace the Web command:

```bash
docker run --rm --env DEEPSEEK_API_KEY \
  --mount type=volume,src=dsh-home,dst=/home/node/.dsh \
  --mount type=bind,src="$PWD",dst=/workspace \
  ghcr.io/cc-gkb/deepseek-harness-hardened@sha256:... \
  --profile headless "summarize this repository"
```

Pass provider keys only at run time. The `desktop` profile is refused (exit
code 64) because it enables product analytics.

## Optional plugin market

```bash
DSH_MARKET_IMAGE=ghcr.io/cc-gkb/deepseek-harness-hardened@sha256:... \
  docker compose -f compose.yaml -f compose.market.yaml up -d --no-build
```

`dshmarket` is a third-party community package, not a DeepSeek component.
In this image:

- the region is fixed to `global`, there is no region probe, and the
  alternative mirror and GitHub proxy code is replaced;
- every `/dsh-market/*` route needs a signed-in DSH session, state-changing
  requests also need a same-origin `Origin`, and the build-env, restore,
  WebDAV, gist, GitHub proxy and region routes are removed (410);
- the catalog and update notes are baked into the image
  (`/opt/deepseek-harness/market/catalog.json`), so the market makes no
  hourly catalog requests. `DSH_MARKET_ONLINE_CATALOG=1` restores the online
  catalog;
- plugin installs go through a `pnpm` guard that allows only packages pinned
  in [market/plugin-allowlist.lock.json](market/plugin-allowlist.lock.json)
  (name, exact version, sha512) and only when registry.npmjs.org still reports
  that sha512. The committed allowlist contains only `dshmarket` itself;
  adding plugins is a separate review decision. `DSH_MARKET_ALLOW_UNPINNED=1`,
  set when the container starts (it is read from the main process only),
  disables the guard at your own risk. The guard is a policy check for the
  market UI and the plugin manager, not a sandbox.

`ERR_PNPM_UNEXPECTED_STORE` on a reused `dsh-home` volume: stop the service and
run `docker compose -f compose.yaml -f compose.market.yaml run --rm --no-deps
--entrypoint dsh-market-repair-store deepseek-harness` once.

## Optional Super Agent image

Extends the market image with the
[DeepSeek Super Agent prototype](https://github.com/deepseek-ai/dsh-superagent-prototype)
at commit `6337fc823ce20251c8de8085948165c81aaa701e` (source SHA-256
verified at build), GitHub CLI 2.103.3 (SHA-256 verified), tmux and Git LFS.
Processing, Sources and automatic evaluation are off on first start. Run it as
its own Compose project:

```bash
DSH_PORT=3082 DSH_MARKET_IMAGE=... DSH_SUPERAGENT_IMAGE=... \
  docker compose -p dsh-superagent -f compose.yaml -f compose.superagent.yaml up -d --no-build
```

Its executors use `danger-full-access` inside the container: mount only the
project they should work on, never a Docker socket or your home directory.
GitHub CLI update checks, prompts and telemetry (`GH_TELEMETRY=0`) are
switched off by environment variables.

## Build locally

```bash
make build              # default image
make market-build       # on top of the local default image
make superagent-build   # on top of the local market image
make smoke market-smoke superagent-smoke
```

`make check` runs every offline check (no container runtime needed): shell and
JavaScript syntax, unit tests, the removal check, the telemetry-off check, the
allowlist check, the version-consistency check and the workflow policy check.
`make allowlist-check-online` compares the allowlist with registry.npmjs.org.

## Repository layout

| Path | Purpose |
| --- | --- |
| `Dockerfile`, `Dockerfile.market`, `Dockerfile.superagent` | The three variants |
| `image/` | Committed `package.json`/lockfile/`.npmrc` per install, and the DSH plugin-manager patch |
| `market/` | dshmarket lockfile, plugin allowlist, baked catalog and update notes |
| `web.cordis.patch.yml`, `web.market.cordis.patch.yml` | Loopback binding, Browser Use attach mode and privacy overrides |
| `scripts/` | Entrypoints, Chromium wrapper, pnpm guard, checks and smoke tests |
| `tests/` | Offline checks (removal, ports/base images/hosts, telemetry-off, allowlist, pnpm guard, market route auth, workflows) |
| `superagent/` | Container compatibility patch and runtime files for the prototype |
| `plugins/dsh-alertmanager/` | Experimental Alertmanager source plugin (not preinstalled) |
| `.github/workflows/ci.yml`, `release.yml` | CI (no secrets, no push) and the tag-triggered GHCR release |

## Releases (maintainers)

`release.yml` runs on `v*` tag pushes and on a manual run from `main` only.
Anyone who can push a `v*` tag can publish, so in the repository settings:

- protect `v*` tags (a tag ruleset that restricts creation, update and
  deletion to maintainers) and protect `main`;
- consider a `release` environment with required reviewers and use it for
  the publish job, so every publication needs an explicit approval.

These are repository settings; the workflow cannot enforce them itself.

## Security

See [SECURITY.md](SECURITY.md) for the deployment boundary, the full list of
network destinations and the remaining risks.

## License

MIT, see [LICENSE](LICENSE). Upstream copyright is retained; see [NOTICE](NOTICE).
