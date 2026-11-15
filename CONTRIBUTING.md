# Contributing

This is an unofficial hardened derivative of
runzhliu/deepseek-harness-docker (see [UPSTREAM.md](UPSTREAM.md)). Before
opening a pull request:

1. Keep `@deepseek-ai/dsh` pinned through `DSH_VERSION` and the committed
   lockfile in `image/dsh/`, and give every container change a new
   `IMAGE_VERSION` (`-h<N>`). Never reuse a published tag.
2. Change npm dependencies only by regenerating the committed lockfiles with
   the npm version bundled in the pinned Node image. Every install must stay
   `npm ci --strict-allow-scripts`; add an `allowScripts` entry only for an
   exact package version whose install script was reviewed.
3. Keep base images pinned by digest and workflow actions pinned by full
   commit SHA (with the version in a trailing comment).
4. Adding a plugin to `market/plugin-allowlist.lock.json` (name, exact version,
   sha512 from registry.npmjs.org) is a trust decision that needs a separate
   review. Run `make allowlist-check-online`.
5. Do not reintroduce a remote desktop, telemetry, feedback upload, third-party
   registry mirrors or proxies, or a publish target other than GHCR.
6. Preserve the local-only Web security posture: no public Ingress,
   LoadBalancer, unrestricted host port, Docker socket mount, `privileged` or
   extra capabilities.
7. Run `make check` (offline) and, with Docker, `make build smoke`,
   `make market-build market-smoke` and `make superagent-build
   superagent-smoke`. Test native dependencies on both `linux/amd64` and
   `linux/arm64` when changing Node, Debian, npm or DSH versions.
8. Update both `README.md` and `README.en.md`, and `UPSTREAM.md` when the
   difference from upstream changes.
9. Commit every file as a regular text file with mode 0644 (no executable
   bit, no binaries, no symlinks; `make file-check`). Run scripts through
   their interpreter (`sh`, `bash`, `node`); the Dockerfiles set the mode of
   anything executable inside the image with `COPY --chmod=0755`.

Report upstream Harness defects through the upstream contribution guide.
