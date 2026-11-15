# Security Policy

This is an unofficial, hardened derivative of
[runzhliu/deepseek-harness-docker](https://github.com/runzhliu/deepseek-harness-docker);
see [UPSTREAM.md](UPSTREAM.md).

## Supported versions

Only the DSH version pinned by the default `DSH_VERSION` build argument
(`0.2.2-rc.3`) and the latest `-h<N>` image revision are supported. Use images
by digest and verify them as described in the README.

## Deployment boundary

DeepSeek Harness Web uses a process launch token, a signed browser cookie and
Host/Origin checks, and its Agent tools can execute code. The supported
deployment is a trusted, single-user instance reached through host loopback
(`127.0.0.1:3080`). DSH itself binds container loopback; the entrypoint adds a
raw TCP relay on one concrete container interface address (never a wildcard)
that does not alter authentication, headers or WebSockets. Ambiguous interface
selection fails closed; `DSH_WEB_RELAY_INTERFACE` selects the intended one.

Outside the supported model: public Ingress, LoadBalancer, NodePort,
unrestricted `-p 3080:3080`, host networking, sharing one instance between
mutually untrusted users, Docker socket mounts, privileged containers and
extra capabilities. Compose runs the container with a read-only root
filesystem, all capabilities dropped, `no-new-privileges` and a PID limit.

There is no remote desktop. Headless Chromium exposes CDP on
`127.0.0.1:9222` inside the container only. CDP has no authentication, so any
process in the container (including Agent tools) can drive the browser; do not
publish that port.

Chromium runs with `--no-sandbox`. Its own sandbox needs user namespaces or
a setuid helper, which the container does not grant (all capabilities are
dropped, `no-new-privileges` is set and the default seccomp profile blocks
unprivileged user namespaces). A renderer compromise therefore runs with the
`node` user's access inside the container: the workspace, the DSH profile
and the browser profile, but no host access beyond the published loopback
port and the mounted volumes. The container boundary (non-root user,
read-only root filesystem, dropped capabilities, PID limit) is the isolation
layer; do not mount anything sensitive into the container.

The DSH privacy configuration (`/opt/dsh-web/web.cordis.patch.yml`, and the
market patch in the market image) and the Super Agent tree
(`/opt/dsh-superagent`) are owned by root and not writable by the `node`
user, so Agent tools cannot re-enable telemetry rows or alter the Super Agent
code at run time. Compose also mounts the root filesystem read-only, with
a size-limited, `noexec` `tmpfs` only for `/tmp`; the profile and workspace
live on the mounted volumes.

## Network destinations

Build time (CI and `make build`):

- `docker.io` for `library/node:24-trixie`, pinned by digest. This is the
  only Docker Hub image: it is the official Node.js image, the digest fixes
  its content, and no image is pushed to or pulled from Docker Hub
  otherwise (the checks reject any other `docker.io` reference);
- `snapshot.debian.org` over HTTPS for Debian packages, fixed to the
  `DEBIAN_SNAPSHOT` date in the Dockerfile, so a rebuild installs the same
  package versions; the apt keyring of the pinned base image verifies them;
- `registry.npmjs.org` for every npm package, installed from committed
  lockfiles with sha512 integrity;
- `codeload.github.com` (superagent source tarball, SHA-256 verified) and
  `github.com` release assets (GitHub CLI, SHA-256 verified), superagent
  image only.

No third-party npm mirror or GitHub proxy is used. dshmarket's region module
is replaced at build time by one that only knows `global`
(registry.npmjs.org and github.com); the mirror region, the GitHub prefix
proxies and their settings, routes and environment variables no longer
exist, and the build fails if a mirror or proxy host appears anywhere in the
installed, patched dshmarket tree.

Run time:

| Destination | When |
| --- | --- |
| The model provider you configure | Every model call. With DeepSeek as the provider, upstream's design adds an `x-deepseek-harness-user-id` header (inherited, not re-verified in this package). |
| Pages the Agent opens with Browser Use | Only when the Agent browses. Chromium background networking, component updates, sync, domain reliability, pings and crash upload are switched off. |
| `registry.npmjs.org` | Only when a plugin is installed or updated through DSH or the market (the market's pnpm guard also fetches the version's metadata to compare the sha512). |
| GitHub, for plugins installed from GitHub | Only when such a plugin is installed. |
| `awesome-dsh-plugin.com` (third-party dshmarket catalog) | Market image, only with `DSH_MARKET_ONLINE_CATALOG=1`. By default the catalog and update notes are read from files baked into the image. |
| GitHub / Feishu sources of the Super Agent | Superagent image, only after you configure and enable them; off on first start. |
| `edge.microsoft.com` (Edge translate), `translate.googleapis.com` (Google translate) | Reasoning translation, an optional bundle, not loaded by default (shipped profiles leave it disabled). When enabled, the reasoning text is sent to the selected anonymous endpoint. |
| `huggingface.co`, `hf-mirror.com` (SenseVoice model files) | Voice input, an optional bundle, not loaded by default (shipped profiles leave it disabled). When enabled and the model is first prepared, it probes both origins and downloads pinned files (SHA-256 verified) from the first that answers. |

Not contacted: the DSH OpenTelemetry collector and product analytics (rows
disabled, endpoints set to a loopback discard address, anonymous id deleted
on every start), the feedback endpoints (feedback UI and `/feedback`
disabled), the npm file CDNs for plugin detail pages (remote fetch patched
out), the npm fallback mirror (`fallbackRegistries: []`) and the dshmarket
region probe (region fixed to `global`).

## Market variant

Every `/dsh-market/*` route requires an authenticated DSH session (401
otherwise) and fails closed with 503 when the session service is not
available. Requests that change state (anything but GET and HEAD) must also
carry an `Origin` header matching the host (403 otherwise); GET requests are
authenticated but do not need `Origin`. That is safe because the DSH session
cookie is `HttpOnly` and `SameSite=Strict` (set by
`@deepseek-ai/dsh-client-connection`): browsers do not send it with any
cross-site request and page scripts cannot read it. The image build and the
smoke test fail if either attribute changes. The build-environment, restore,
restore-snapshot, WebDAV, gist, GitHub proxy and region routes are removed
and answer 410, and the market UI no longer shows the controls that called
them (backup download and snapshot creation remain).

`pnpm` and `pnpx` are a guard in front of the real pnpm. It installs only
packages in `market/plugin-allowlist.lock.json` (also for a bare `install`
in a project whose `package.json` lists other dependencies), compares the
registry's sha512 with the allowlist, accepts only registry.npmjs.org and
the image's own store directory, and refuses `dlx`, `create`, `exec`, `pnpx`
and any option it does not know.

Opt-ins:

- `DSH_MARKET_ONLINE_CATALOG=1` loads the third-party catalog and update notes
  hourly instead of the baked copies.
- `DSH_MARKET_ALLOW_UNPINNED=1` lets the market and the plugin manager install
  packages that are not in the allowlist. The guard reads it only from the
  environment of the container's main process (PID 1), so it has to be set
  when the container starts (`docker run -e` or Compose); setting it in a
  shell or an Agent tool inside the container has no effect.

Every installed plugin runs with the Harness process's access to the
workspace and the persisted profile. The allowlist guard is a policy check on
`pnpm` invocations, not a sandbox: anything with a shell in the container can
download and run code without pnpm.

## Remaining risks

- Debian packages come from a fixed snapshot date, so security fixes
  published after that date are not included until `DEBIAN_SNAPSHOT` is
  moved forward (a reviewed change, scanned by CI).
- `@deepseek-ai/dsh` has no npm provenance attestation; the lockfile pins its
  sha512, but its origin cannot be verified beyond the npm registry.
- CDP on container loopback is unauthenticated (see above).
- dshmarket's source classifier and DSH's plugin-detail module still contain
  strings naming the npm mirror host (to recognise its tarball URLs, and an
  unused constant whose value the build patch replaces); no request is made
  to it. The optional voice input bundle names a model mirror (see the
  network table).
- Optional bundles that are not loaded by default (reasoning translation,
  voice input) contact the hosts listed in the network table once enabled.
- The market allowlist contains only `dshmarket`; choosing third-party plugins
  is a separate trust decision.

## Reporting

Do not publish credentials, session content, private workspace paths or
exploitable deployment details in a public issue. Report vulnerabilities in
this repository privately through GitHub Security Advisories on
`cc-gkb/deepseek-harness-hardened`. Report vulnerabilities in DeepSeek Harness
itself through the upstream project's security channel.
