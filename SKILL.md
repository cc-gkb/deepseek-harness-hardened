---
name: deepseek-harness-hardened
description: Deploy, configure, verify, upgrade, and troubleshoot DeepSeek Harness with the unofficial hardened container (ghcr.io/cc-gkb/deepseek-harness-hardened) and Docker Compose, including headless Browser Use, the optional pinned plugin market and the optional Super Agent image. Use when users ask to run DSH or DeepSeek Harness locally in a container, mount a writable workspace, configure model credentials safely, verify the image signature, choose the market or superagent image, or diagnose container health and startup problems.
---

# DeepSeek Harness, hardened container

Use the `cc-gkb/deepseek-harness-hardened` repository as the source of truth.
It is an unofficial derivative of runzhliu/deepseek-harness-docker around the
official `@deepseek-ai/dsh` npm package; it is not an official DeepSeek image.

## Preserve the security boundary

- Publish only `127.0.0.1:3080`. Never create a public Ingress, LoadBalancer,
  NodePort, unrestricted `-p 3080:3080`, privileged container or Docker socket
  mount, and never publish CDP port 9222.
- Use images by digest and verify them first (`gh attestation verify` and
  `cosign verify`, see README "Verify the image").
- Pass provider keys only at run time through Harness settings, environment
  variables, `.env` or Secrets. Never write credentials into Dockerfiles,
  images, committed Compose files, logs or answers.
- Keep the named `dsh-home` volume unless the user explicitly asks to delete
  all Harness settings, credentials and sessions.
- Mount only the workspace the user authorizes.
- Do not re-enable telemetry, feedback, the desktop profile, third-party
  registry mirrors, the online market catalog (`DSH_MARKET_ONLINE_CATALOG=1`)
  or unpinned market installs (`DSH_MARKET_ALLOW_UNPINNED=1`) unless the user
  explicitly asks and understands SECURITY.md.

## Choose the smallest suitable mode

- Default image: Web UI or headless tasks with headless Browser Use.
- Market image: only when the user wants the community plugin market; installs
  are limited to `market/plugin-allowlist.lock.json`.
- Superagent image: only for the Super Agent prototype, as a separate Compose
  project with its own volumes.

## Start the default local runtime

```bash
cp .env.example .env   # set DSH_IMAGE to the verified digest
DSH_WORKSPACE=/absolute/path/to/project docker compose up -d --no-build
docker compose ps
docker compose logs --no-color deepseek-harness | grep 'dsh web:'
```

Give the user the complete `http://127.0.0.1:3080/?token=...` URL from the
logs only if they asked for it; it grants access to the instance.

## Run a headless task

```bash
docker run --rm --env DEEPSEEK_API_KEY \
  --mount type=volume,src=dsh-home,dst=/home/node/.dsh \
  --mount type=bind,src=/absolute/path/to/project,dst=/workspace \
  ghcr.io/cc-gkb/deepseek-harness-hardened@sha256:<digest> \
  --profile headless "summarize this repository"
```

The `desktop` profile is refused by the entrypoint (exit 64).

## Build or upgrade safely

- Run `make check` (offline) before building changes.
- Run `make build smoke`, `make market-build market-smoke` and
  `make superagent-build superagent-smoke` when Docker is available.
- On version upgrades, regenerate the committed lockfiles, update every pinned
  reference together (`make version-check`), and re-run all checks on both
  `linux/amd64` and `linux/arm64`. Publishing happens only through the
  tag-triggered `release.yml`.

## Diagnose failures

```bash
docker compose config
docker compose ps
docker compose logs --tail=200 deepseek-harness
```

- `3080` in use: choose another loopback host port with `DSH_PORT`.
- Workspace not writable: check the bind source and its ownership; do not make
  broad host directories writable.
- Browser unhealthy: check `/dev/shm` and `http://127.0.0.1:9222/json/version`
  from inside the container; logs are in `/tmp/dsh-browser`.
- Market install refused by the pnpm guard: the package is not in the
  allowlist, not pinned to the allowlisted version, or its registry sha512
  changed. Do not bypass it without the user's explicit decision.
- Model request failure: verify provider URL, model name and the presence of
  the expected environment variable without revealing its value.

Do not use `docker compose down --volumes`, remove named volumes or overwrite
profile files without explicit user approval.

## Report completion

State the image digest, workspace mount, loopback URL, container health and
the verification performed. Distinguish a healthy Web UI from a successful
model or tool call.
