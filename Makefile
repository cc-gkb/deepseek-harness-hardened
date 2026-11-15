# Local helpers for deepseek-harness-hardened. Image builds need Docker with
# buildx; the `check` target runs only offline checks and needs Node.js 24,
# ripgrep, sh and bash.
IMAGE ?= ghcr.io/cc-gkb/deepseek-harness-hardened
DSH_VERSION ?= 0.2.2-rc.3
IMAGE_VERSION ?= 0.2.2-rc.3-h1
NODE_IMAGE ?= docker.io/library/node:24-trixie@sha256:6e5d4c38403930b420404f190be8563396dca2bd156a6cb4722707b0efcf6fc1
PNPM_VERSION ?= 10.15.1
DSH_MARKET_VERSION ?= 1.66.9
MARKET_IMAGE_VERSION ?= $(IMAGE_VERSION)-market
SUPERAGENT_IMAGE_VERSION ?= $(IMAGE_VERSION)-superagent
# Base images of the variants: local tags by default; never the placeholder.
MARKET_BASE_IMAGE ?= $(IMAGE):$(IMAGE_VERSION)
SUPERAGENT_BASE_IMAGE ?= $(IMAGE):$(MARKET_IMAGE_VERSION)
SUPERAGENT_REVISION ?= 6337fc823ce20251c8de8085948165c81aaa701e
PLATFORMS ?= linux/amd64,linux/arm64

.PHONY: help build market-build superagent-build multiarch-build up down logs superagent-up superagent-down \
	compose-check syntax-check plugin-check version-check removal-check telemetry-check allowlist-check \
	allowlist-check-online workflow-check file-check placeholder-check check smoke market-smoke superagent-smoke

help:
	@echo "build              Build the default image locally"
	@echo "market-build       Build the market image on top of the local default image"
	@echo "superagent-build   Build the Super Agent image on top of the local market image"
	@echo "multiarch-build    Build the default image for both platforms without pushing"
	@echo "up/down/logs       Manage the Compose service"
	@echo "superagent-up/down Manage the Super Agent Compose project"
	@echo "check              Offline checks: syntax, unit tests, removal, ports/images/hosts, telemetry-off, allowlist, versions, workflows, file modes"
	@echo "allowlist-check-online  Compare the market allowlist with registry.npmjs.org"
	@echo "compose-check      Validate the Compose files (needs Docker Compose)"
	@echo "smoke / market-smoke / superagent-smoke  Container smoke tests (need Docker)"
	@echo "Publishing happens only in .github/workflows/release.yml (tag-triggered)."

build:
	docker build --pull --build-arg NODE_IMAGE=$(NODE_IMAGE) --build-arg DSH_VERSION=$(DSH_VERSION) --build-arg PNPM_VERSION=$(PNPM_VERSION) --build-arg IMAGE_VERSION=$(IMAGE_VERSION) --build-arg IMAGE_REVISION=$$(git rev-parse HEAD) --tag $(IMAGE):$(IMAGE_VERSION) .

market-build:
	sh scripts/require-real-digest.sh $(MARKET_BASE_IMAGE)
	docker build --file Dockerfile.market --build-arg BASE_IMAGE=$(MARKET_BASE_IMAGE) --build-arg NODE_IMAGE=$(NODE_IMAGE) --build-arg DSH_MARKET_VERSION=$(DSH_MARKET_VERSION) --build-arg MARKET_IMAGE_VERSION=$(MARKET_IMAGE_VERSION) --tag $(IMAGE):$(MARKET_IMAGE_VERSION) .

superagent-build:
	sh scripts/require-real-digest.sh $(SUPERAGENT_BASE_IMAGE)
	docker build --file Dockerfile.superagent --build-arg BASE_IMAGE=$(SUPERAGENT_BASE_IMAGE) --build-arg NODE_IMAGE=$(NODE_IMAGE) --build-arg SUPERAGENT_IMAGE_VERSION=$(SUPERAGENT_IMAGE_VERSION) --build-arg SUPERAGENT_REVISION=$(SUPERAGENT_REVISION) --build-arg IMAGE_REVISION=$$(git rev-parse HEAD) --tag $(IMAGE):$(SUPERAGENT_IMAGE_VERSION) .

multiarch-build:
	docker buildx build --platform $(PLATFORMS) --build-arg NODE_IMAGE=$(NODE_IMAGE) --build-arg DSH_VERSION=$(DSH_VERSION) --build-arg PNPM_VERSION=$(PNPM_VERSION) --build-arg IMAGE_VERSION=$(IMAGE_VERSION) --build-arg IMAGE_REVISION=$$(git rev-parse HEAD) .

up:
	sh scripts/require-real-digest.sh $$(docker compose config --images)
	docker compose up --detach --no-build

down:
	docker compose down

logs:
	docker compose logs --follow deepseek-harness

superagent-up:
	sh scripts/require-real-digest.sh $$(docker compose -p dsh-superagent -f compose.yaml -f compose.superagent.yaml config --images)
	docker compose -p dsh-superagent -f compose.yaml -f compose.superagent.yaml up -d --no-build

superagent-down:
	docker compose -p dsh-superagent -f compose.yaml -f compose.superagent.yaml down

compose-check:
	docker compose config --quiet
	docker compose -f compose.yaml -f compose.market.yaml config --quiet
	docker compose -p dsh-superagent -f compose.yaml -f compose.superagent.yaml config --quiet

syntax-check:
	@for file in scripts/deepseek-harness-entrypoint scripts/deepseek-harness-market-entrypoint scripts/deepseek-harness-superagent-entrypoint scripts/dsh-container scripts/chromium-docker scripts/check-no-mirror-hosts scripts/assert-no-desktop.sh scripts/ci/node-modules-manifest.sh scripts/require-real-digest.sh tests/placeholder-check.sh tests/removal-check.sh tests/telemetry-off-check.sh tests/allowlist-check.sh; do sh -n "$$file" || exit 1; done
	@for file in scripts/smoke.sh scripts/check-version-consistency.sh scripts/ci/egress-capture.sh; do bash -n "$$file" || exit 1; done
	@for file in scripts/dsh-web-relay.cjs scripts/superagent-init.cjs scripts/superagent-smoke.cjs scripts/dsh-market-repair-store scripts/dsh-pnpm-allowlist-guard scripts/check-plugin-allowlist.mjs image/patches/dsh-plugin-manager-no-remote-detail.mjs image/patches/dshmarket-hardening.mjs image/patches/dshmarket/regions.js image/patches/dshmarket/region-probe.js tests/telemetry-off-check.mjs tests/lib/config-rows.mjs tests/lib/dockerfile.mjs tests/lib/yaml.mjs tests/exposure-check.mjs tests/market-routes-auth.test.mjs tests/pnpm-guard.test.cjs tests/workflow-check.mjs tests/repo-files-check.mjs tests/session-cookie.test.mjs; do node --check "$$file" || exit 1; done
	@echo "syntax check passed"

plugin-check:
	node --test plugins/dsh-alertmanager/incident.test.js
	@for file in plugins/dsh-alertmanager/*.js; do node --check "$$file" || exit 1; done
	node --check plugins/dsh-alertmanager/integration/install-panel.cjs
	node --test scripts/dsh-web-relay.test.cjs

version-check:
	bash scripts/check-version-consistency.sh $(DSH_VERSION) $(IMAGE_VERSION) $(PNPM_VERSION) $(DSH_MARKET_VERSION) $(NODE_IMAGE)

removal-check:
	sh tests/removal-check.sh

telemetry-check:
	sh tests/telemetry-off-check.sh

allowlist-check:
	sh tests/allowlist-check.sh

allowlist-check-online:
	node scripts/check-plugin-allowlist.mjs --online

workflow-check:
	node tests/workflow-check.mjs

file-check:
	node tests/repo-files-check.mjs

placeholder-check:
	sh tests/placeholder-check.sh

check: file-check syntax-check plugin-check version-check removal-check telemetry-check allowlist-check workflow-check placeholder-check

smoke:
	bash scripts/smoke.sh $(IMAGE):$(IMAGE_VERSION) $(DSH_VERSION) $(PNPM_VERSION)

market-smoke:
	bash scripts/smoke.sh $(IMAGE):$(MARKET_IMAGE_VERSION) $(DSH_VERSION) $(PNPM_VERSION) $(DSH_MARKET_VERSION)

superagent-smoke:
	node scripts/superagent-smoke.cjs $(IMAGE):$(SUPERAGENT_IMAGE_VERSION)
