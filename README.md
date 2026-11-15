# DeepSeek Harness 加固版容器

中文 | [English](README.en.md)

> **非官方。** 本仓库基于 [runzhliu/deepseek-harness-docker](https://github.com/runzhliu/deepseek-harness-docker)
> 修改（导入自提交 `52b155d941d0a1fea75d494638d784d3edcd165a`，MIT 许可），
> 与上游项目及 DeepSeek 均无隶属关系，也未获其认可或支持。来源和全部改动见
> [NOTICE](NOTICE) 与 [UPSTREAM.md](UPSTREAM.md)。

本镜像打包官方 [`@deepseek-ai/dsh`](https://www.npmjs.com/package/@deepseek-ai/dsh)
`0.2.2-rc.3` CLI（DeepSeek Harness），并做了隐私和供应链加固：

- **没有远程桌面。** VNC 服务、网页 VNC 客户端、X 服务器和窗口管理器、对应端口以及桌面插件全部移除。
  官方 Browser Use 驱动一个 **headless** 的 Debian Chromium，使用独立的未登录 profile（每次启动清空），
  并关闭 Chromium 的后台联网。CDP 只监听容器内回环地址。
- **遥测和反馈关闭。** 组合配置里禁用了 OpenTelemetry 导出、产品分析、消息/命令反馈、推荐和 Liveshare；
  OTLP 地址指向回环丢弃地址；每次启动删除匿名用户 ID；插件详情页不再远程拉取文件列表。
- **只用官方源。** 构建和运行时都不使用第三方 npm 镜像或 GitHub 代理。
- **锁定的供应链。** 所有 npm 安装都用提交到仓库的 lockfile 和 `npm ci --strict-allow-scripts`
  （只有各 `package.json` 的 `allowScripts` 里按精确版本列出的包可以运行安装脚本）；基础镜像按 digest 固定，
  workflow 的 action 按提交 SHA 固定。发布只推到 GHCR，并附带 GitHub 构建来源证明（provenance attestation）
  和 cosign keyless 签名。

共三个变体，都在 `ghcr.io/cc-gkb/deepseek-harness-hardened`：

| 变体 | tag | 内容 |
| --- | --- | --- |
| default | `0.2.2-rc.3-h1` | DSH、官方 Browser Use、headless Chromium |
| market | `0.2.2-rc.3-h1-market` | default + 社区插件市场 `dshmarket@1.66.9`；固定 global 区域，目录打包进镜像，只能安装已提交 allowlist 里的插件 |
| superagent | `0.2.2-rc.3-h1-superagent` | market + DeepSeek Super Agent 原型（提交 `6337fc8`） |

market 和 superagent 镜像要等各自审核通过后才发布；在此之前请自行构建（见[本地构建](#本地构建)）。

## 校验镜像

务必**按 digest 拉取**。从 GitHub Release 说明里复制 digest，运行前先校验来源证明和签名：

```bash
digest=sha256:...   # 来自 Release 说明
gh attestation verify oci://ghcr.io/cc-gkb/deepseek-harness-hardened@${digest} \
  -R cc-gkb/deepseek-harness-hardened
cosign verify ghcr.io/cc-gkb/deepseek-harness-hardened@${digest} \
  --certificate-identity-regexp '^https://github\.com/cc-gkb/deepseek-harness-hardened/\.github/workflows/release\.yml@refs/(tags/v.*|heads/main)$' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
```

### 镜像 digest

`compose.yaml` 默认使用一个全零的占位 digest，它无法拉取，因此 Compose 不会退回到可变的 tag；
`make up`、变体镜像构建和 CI 都会显式拒绝这个占位值。
请从 Release 说明里取得真实 digest，或者自己解析 release tag，再按上面的方法校验：

```bash
docker buildx imagetools inspect ghcr.io/cc-gkb/deepseek-harness-hardened:0.2.2-rc.3-h1 \
  --format '{{json .Manifest}}' | jq -r .digest
```

## 用 Docker Compose 快速开始

把校验过的 digest 写进 `.env`（参考 [.env.example](.env.example)），然后：

```bash
cp .env.example .env    # 设置 DSH_IMAGE=ghcr.io/cc-gkb/deepseek-harness-hardened@sha256:...
docker compose pull
DSH_WORKSPACE=/absolute/path/to/your/project docker compose up -d --no-build
docker compose logs --no-color deepseek-harness | grep 'dsh web:'
```

打开日志中 `dsh web:` 后面完整的 `http://127.0.0.1:3080/?token=...`。Harness 会把启动 token 换成签名 cookie；
不带 token 访问根路径返回 `401`。在设置里配置模型和凭据，镜像里不含任何 API key。

不设置 `DSH_WORKSPACE` 时，Compose 使用独立的 `dsh-workspace` 卷，避免 Agent 误改本仓库。`dsh-home`
卷保存设置、凭据和会话，重建容器不会丢失；`docker compose down --volumes` 会删除它们。

只发布 `127.0.0.1:3080`。不要改成 `-p 3080:3080`、LoadBalancer 或公网 Ingress：Web UI 可以执行代码，
而且本配置没有启用 TLS。

### 浏览器

`DSH_BROWSER_ENABLED=1`（默认）会在容器内启动 headless Chromium，CDP 监听 `127.0.0.1:9222`，
官方 Browser Use 连接到它。宿主机无法查看或接管这个浏览器。`/home/node/.dsh/chrome-profile-agent`
这个 profile 每次启动都会清空（设置 `DSH_BROWSER_PERSIST_PROFILE=1` 可以保留）。`DSH_BROWSER_ENABLED=0`
完全不启动浏览器；`DSH_BROWSER_USE_ENABLED=0` 同时禁用 Browser Use。Chromium 带
`--disable-background-networking`、`--disable-component-update`、`--disable-sync`、
`--disable-domain-reliability`、`--no-pings`、`--disable-breakpad` 运行，只访问 Agent 打开的页面。

## 直接用 Docker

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

## Headless 模式

入口等同于 `dsh`，参数会替换默认的 Web 命令：

```bash
docker run --rm --env DEEPSEEK_API_KEY \
  --mount type=volume,src=dsh-home,dst=/home/node/.dsh \
  --mount type=bind,src="$PWD",dst=/workspace \
  ghcr.io/cc-gkb/deepseek-harness-hardened@sha256:... \
  --profile headless "summarize this repository"
```

只在运行时传入 provider key。`desktop` profile 会被拒绝（退出码 64），因为它会启用产品分析。

## 可选：插件市场

```bash
DSH_MARKET_IMAGE=ghcr.io/cc-gkb/deepseek-harness-hardened@sha256:... \
  docker compose -f compose.yaml -f compose.market.yaml up -d --no-build
```

`dshmarket` 是第三方社区包，不是 DeepSeek 组件。在本镜像里：

- 区域固定为 `global`，不做区域探测，替代镜像和 GitHub 代理的代码已被替换；
- 所有 `/dsh-market/*` 路由都需要已登录的 DSH 会话，修改状态的请求还需要同源的 `Origin`；
  build-env、restore、WebDAV、gist、GitHub 代理和区域路由已移除（返回 410）；
- 目录和更新说明打包进镜像（`/opt/deepseek-harness/market/catalog.json`），市场不会每小时拉取目录。
  设置 `DSH_MARKET_ONLINE_CATALOG=1` 可恢复在线目录；
- 插件安装经过一个 `pnpm` 守卫：只允许 [market/plugin-allowlist.lock.json](market/plugin-allowlist.lock.json)
  里固定的包（名称、精确版本、sha512），并且 registry.npmjs.org 当前报告的 sha512 必须一致。已提交的
  allowlist 里只有 `dshmarket` 本身，增加插件需要另行审核。`DSH_MARKET_ALLOW_UNPINNED=1`（必须在容器启动时设置，
  只从主进程读取）会关闭守卫，风险自负。守卫是针对市场 UI 和插件管理器的策略检查，不是沙箱。

复用旧的 `dsh-home` 卷时如果出现 `ERR_PNPM_UNEXPECTED_STORE`：先停止服务，然后执行一次
`docker compose -f compose.yaml -f compose.market.yaml run --rm --no-deps --entrypoint dsh-market-repair-store deepseek-harness`。

## 可选：Super Agent 镜像

在 market 镜像基础上加入 [DeepSeek Super Agent 原型](https://github.com/deepseek-ai/dsh-superagent-prototype)
（提交 `6337fc823ce20251c8de8085948165c81aaa701e`，构建时校验源码 SHA-256）、GitHub CLI 2.103.3（校验 SHA-256）、
tmux 和 Git LFS。首次启动时处理、Sources 和自动评估都是关闭的。请作为独立的 Compose 项目运行：

```bash
DSH_PORT=3082 DSH_MARKET_IMAGE=... DSH_SUPERAGENT_IMAGE=... \
  docker compose -p dsh-superagent -f compose.yaml -f compose.superagent.yaml up -d --no-build
```

它的执行器在容器内使用 `danger-full-access`：只挂载需要它处理的项目，不要挂载 Docker socket 或个人主目录。
GitHub CLI 的更新检查、交互提示和遥测（`GH_TELEMETRY=0`）都通过环境变量关闭。

## 本地构建

```bash
make build              # default 镜像
make market-build       # 基于本地 default 镜像
make superagent-build   # 基于本地 market 镜像
make smoke market-smoke superagent-smoke
```

`make check` 运行全部离线检查（不需要容器运行时）：shell 和 JavaScript 语法、单元测试、移除检查、
遥测关闭检查、allowlist 检查、版本一致性检查和 workflow 策略检查。`make allowlist-check-online`
会把 allowlist 和 registry.npmjs.org 对比。

## 目录结构

| 路径 | 用途 |
| --- | --- |
| `Dockerfile`、`Dockerfile.market`、`Dockerfile.superagent` | 三个变体 |
| `image/` | 每次安装用的 `package.json`/lockfile/`.npmrc`，以及 DSH 插件管理器补丁 |
| `market/` | dshmarket 的 lockfile、插件 allowlist、打包的目录和更新说明 |
| `web.cordis.patch.yml`、`web.market.cordis.patch.yml` | 回环绑定、Browser Use attach 模式和隐私覆盖 |
| `scripts/` | 入口脚本、Chromium 包装、pnpm 守卫、检查和 smoke 测试 |
| `tests/` | 离线检查（移除、端口/基础镜像/主机、遥测关闭、allowlist、pnpm 守卫、市场路由鉴权、workflow） |
| `superagent/` | Super Agent 原型的容器兼容补丁和运行时文件 |
| `plugins/dsh-alertmanager/` | 实验性的 Alertmanager source 插件（未预装） |
| `.github/workflows/ci.yml`、`release.yml` | CI（无 secret、不推送）和 tag 触发的 GHCR 发布 |

## 发布（维护者）

`release.yml` 只在推送 `v*` tag 时运行，或在 `main` 上手动运行。能推送 `v*` tag 的人就能发布，
所以请在仓库设置里：

- 保护 `v*` tag（用 tag ruleset 把创建、更新和删除限制为维护者），并保护 `main`；
- 考虑为发布 job 配置一个带必需审核人（required reviewers）的 `release` environment，让每次发布都需要明确批准。

这些是仓库设置，workflow 本身无法强制。

## 安全

部署边界、全部网络目的地和剩余风险见 [SECURITY.md](SECURITY.md)。

## 许可

MIT，见 [LICENSE](LICENSE)。保留上游版权，见 [NOTICE](NOTICE)。
