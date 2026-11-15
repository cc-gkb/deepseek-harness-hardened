#!/usr/bin/env bash
# Image smoke test for the hardened default, market and superagent images.
#   bash scripts/smoke.sh IMAGE [DSH_VERSION] [PNPM_VERSION] [DSHMARKET_VERSION]
# Needs a container runtime (GitHub Actions); it cannot run on a machine
# without one. Each block's comment states what it proves.
set -Eeuo pipefail

image="${1:?usage: smoke.sh IMAGE [DSH_VERSION] [PNPM_VERSION] [DSHMARKET_VERSION]}"
expected_version="${2:-0.2.2-rc.3}"
expected_pnpm_version="${3:-10.15.1}"
expected_market_version="${4:-}"
repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
suffix="${RANDOM}-$$"
container="deepseek-harness-smoke-${suffix}"
volume="deepseek-harness-smoke-home-${suffix}"

cleanup() {
  docker container rm --force "${container}" >/dev/null 2>&1 || true
  docker volume rm "${volume}" >/dev/null 2>&1 || true
}
trap cleanup EXIT INT TERM

actual_version="$(docker run --rm "${image}" --version)"
if [[ "${actual_version}" != "${expected_version}" ]]; then
  echo "expected dsh ${expected_version}, got ${actual_version}" >&2
  exit 1
fi

actual_pnpm_version="$(docker run --rm --entrypoint pnpm "${image}" --version)"
if [[ "${actual_pnpm_version}" != "${expected_pnpm_version}" ]]; then
  echo "expected pnpm ${expected_pnpm_version}, got ${actual_pnpm_version}" >&2
  exit 1
fi

browser_use_versions="$(docker run --rm --entrypoint node "${image}" -e '
  const root = "/usr/local/lib/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai"
  const core = require(`${root}/dsh-browser-use/package.json`).version
  const provider = require(`${root}/dsh-experimental-browser-use-playwright-mcp/package.json`).version
  process.stdout.write(`${core}\n${provider}`)
')"
if [[ "${browser_use_versions}" != "${expected_version}"$'\n'"${expected_version}" ]]; then
  echo "official Browser Use packages do not match DSH ${expected_version}: ${browser_use_versions}" >&2
  exit 1
fi

actual_node_version="$(docker run --rm --entrypoint node "${image}" --version)"
if [[ "${actual_node_version}" != v24.* ]]; then
  echo "expected Node.js 24.x from the upstream image, got ${actual_node_version}" >&2
  exit 1
fi

# --- Remote desktop removed -------------------------------
exposed_ports="$(docker image inspect --format '{{ range $port, $_ := .Config.ExposedPorts }}{{ $port }} {{ end }}' "${image}")"
if [[ "${exposed_ports}" != "3080/tcp " ]]; then
  echo "expected ExposedPorts to be exactly 3080/tcp, got: ${exposed_ports}" >&2
  exit 1
fi
artifacts="${repo_root}/tests/desktop-artifacts.txt"
desktop_report="$(docker run --rm --entrypoint sh --volume "${repo_root}/scripts/assert-no-desktop.sh:/tmp/assert-no-desktop.sh:ro" --volume "${artifacts}:/tmp/desktop-artifacts.txt:ro" "${image}" /tmp/assert-no-desktop.sh /tmp/desktop-artifacts.txt 2>&1)" || {
  echo "remote desktop components are still present in ${image}: ${desktop_report}" >&2
  exit 1
}
chromium_mode="$(docker image inspect --format '{{ index .Config.Labels "io.github.cc-gkb.deepseek-harness-hardened.chromium.mode" }}' "${image}")"
if [[ "${chromium_mode}" != headless ]]; then
  echo "expected the headless Chromium label, got ${chromium_mode:-missing label}" >&2
  exit 1
fi

inherited_node_env="$(docker run --rm --entrypoint node "${image}" -e \
  'process.stdout.write(process.env.NODE_ENV ?? "")')"
if [[ -n "${inherited_node_env}" ]]; then
  echo "the image must not inject NODE_ENV into user commands: ${inherited_node_env}" >&2
  exit 1
fi

runtime_contract="$(docker run --rm --entrypoint sh "${image}" -ec '
  . /etc/os-release
  if [ "${VERSION_CODENAME:-}" != trixie ]; then
    echo "expected Debian trixie, got ${VERSION_CODENAME:-unknown}" >&2
    exit 1
  fi
  libc_version="$(getconf GNU_LIBC_VERSION)"
  if [ "${libc_version}" != "glibc 2.41" ]; then
    echo "expected glibc 2.41, got ${libc_version}" >&2
    exit 1
  fi
  for command_name in bash cc curl file git jq less make python3 rg rsync ssh tar unzip wget xz zip; do
    if ! command -v "${command_name}" >/dev/null 2>&1; then
      echo "required coding-agent command is missing: ${command_name}" >&2
      exit 1
    fi
  done
  printf "debian=%s libc=%s tools=ok\n" "${VERSION_CODENAME}" "${libc_version}"
')"
echo "runtime contract passed for ${image} (${runtime_contract})"

if [[ -n "${expected_market_version}" ]]; then
  actual_market_version="$(docker run --rm --entrypoint node "${image}" -p \
    'require("/usr/local/lib/node_modules/@deepseek-ai/dsh/node_modules/dshmarket/package.json").version')"
  if [[ "${actual_market_version}" != "${expected_market_version}" ]]; then
    echo "expected dshmarket ${expected_market_version}, got ${actual_market_version}" >&2
    exit 1
  fi
  if ! docker run --rm --entrypoint sh --volume "${repo_root}/scripts/check-no-mirror-hosts:/tmp/check-no-mirror-hosts:ro" "${image}" -ec '
    test ! -e /usr/local/lib/node_modules/@deepseek-ai/dsh/node_modules/dshmarket/src
    sh /tmp/check-no-mirror-hosts /usr/local/lib/node_modules/@deepseek-ai/dsh/node_modules/dshmarket
    test "$(readlink /usr/local/bin/pnpm)" = dsh-pnpm-allowlist-guard
    test -f /opt/deepseek-harness/market/plugin-allowlist.lock.json
    test -f /opt/deepseek-harness/market/catalog.json
  '; then
    echo "market image is missing a market hardening step (patched dshmarket, pnpm guard or baked catalog)" >&2
    exit 1
  fi
elif ! docker run --rm --entrypoint sh "${image}" -c \
  'test ! -e /usr/local/lib/node_modules/@deepseek-ai/dsh/node_modules/dshmarket'; then
  echo "the default DSH image unexpectedly contains the optional community market" >&2
  exit 1
fi

# --- Non-root runtime and read-only configuration -------
image_user="$(docker image inspect --format '{{.Config.User}}' "${image}")"
if [[ "${image_user}" != node ]]; then
  echo "expected the image to run as node, got '${image_user}'" >&2
  exit 1
fi
if ! docker run --rm --entrypoint sh "${image}" -ec '
  test "$(id -u)" = 1000
  test "$(stat -c %U /opt/deepseek-harness/web.cordis.patch.yml)" = root
  test ! -w /opt/deepseek-harness/web.cordis.patch.yml
  if test -e /opt/dsh-superagent; then
    test "$(stat -c %U /opt/dsh-superagent/package.json)" = root
    test ! -w /opt/dsh-superagent/package.json
    test ! -w /opt/dsh-superagent
  fi
  test "$(powershell.exe open /workspace/x; echo $?)" = 0
  test "$(wslpath -w /workspace/x)" = /workspace/x
  grep -q "snapshot.debian.org" /etc/apt/sources.list.d/debian.sources
  ! grep -R -q "deb.debian.org" /etc/apt/sources.list.d/
'; then
  echo "non-root, read-only configuration, shim or apt snapshot check failed" >&2
  exit 1
fi

# --- Privacy defaults -----------------------------------
if docker run --rm "${image}" --profile desktop --version >/dev/null 2>&1; then
  echo "the entrypoint must refuse the desktop profile" >&2
  exit 1
fi

if [[ -n "${expected_market_version}" ]]; then
  config="$(docker run --rm "${image}" --profile web --patch /opt/deepseek-harness/web.cordis.patch.yml --dump-config)"
else
  config="$(docker run --rm "${image}" web --patch /opt/deepseek-harness/web.cordis.patch.yml --dump-config)"
fi
if [[ "${config}" != *"host: 127.0.0.1"* && "${config}" != *"host: '127.0.0.1'"* ]]; then
  echo "container Web patch must retain the upstream loopback listener" >&2
  exit 1
fi
if [[ "${config}" != *"name: '@deepseek-ai/dsh-browser-use'"* ]] \
    || [[ "${config}" != *"name: '@deepseek-ai/dsh-experimental-browser-use-playwright-mcp'"* ]] \
    || [[ "${config}" != *"mode: attach"* ]] \
    || [[ "${config}" != *"endpoint: http://127.0.0.1:9222"* ]]; then
  echo "container Web patch did not attach official Playwright Browser Use to Chromium" >&2
  exit 1
fi
while read -r kind value; do
  if [[ "${kind}" == config && "${config}" == *"${value}"* ]]; then
    echo "the composed config still references the removed desktop (${value})" >&2
    exit 1
  fi
done < <(grep -v '^#' "${artifacts}")
printf '%s\n' "${config}" | node "${repo_root}/tests/telemetry-off-check.mjs" --dump-config -
if [[ -n "${expected_market_version}" ]]; then
  if [[ "${config}" != *"name: dshmarket"* ]] || [[ "${config}" != *"region: global"* && "${config}" != *"region: 'global'"* ]]; then
    echo "market image did not load dshmarket with the fixed global region" >&2
    exit 1
  fi
elif [[ "${config}" == *"name: dshmarket"* ]]; then
  echo "the default DSH Web patch unexpectedly loads the community market" >&2
  exit 1
fi

docker run --rm --entrypoint node "${image}" -e '
  const pty = require("/usr/local/lib/node_modules/@deepseek-ai/dsh/node_modules/node-pty")
  let output = ""
  const child = pty.spawn("/bin/sh", ["-lc", "printf PTY_OK"], {
    name: "xterm", cols: 80, rows: 24, cwd: "/workspace", env: process.env,
  })
  child.onData(data => { output += data })
  child.onExit(event => {
    if (event.exitCode !== 0 || output !== "PTY_OK") process.exit(1)
  })
'

chromium_version="$(docker run --rm --entrypoint chromium-docker "${image}" --version)"
if [[ "${chromium_version}" != Chromium* ]]; then
  echo "expected Chromium in the runtime image, got ${chromium_version}" >&2
  exit 1
fi

browser_dom="$(docker run --rm \
  --entrypoint chromium-docker \
  --read-only \
  --tmpfs /tmp:rw,noexec,nosuid,nodev,size=512m \
  --tmpfs /workspace:rw,nosuid,nodev,size=512m,uid=1000,gid=1000 \
  --shm-size 1g \
  --cap-drop ALL \
  --security-opt no-new-privileges:true \
  "${image}" \
  --headless=new \
  --dump-dom \
  'data:text/html,<main>DSH_BROWSER_OK</main>' \
  2>/dev/null)"
if [[ "${browser_dom}" != *"DSH_BROWSER_OK"* ]]; then
  echo "Chromium did not render a page under the hardened runtime settings" >&2
  exit 1
fi

docker volume create "${volume}" >/dev/null
if [[ "$(docker image inspect --format '{{ index .Config.Labels "io.github.cc-gkb.deepseek-harness-hardened.variant" }}' "${image}")" == superagent ]]; then
  # Initialize the dedicated variant before exercising market patch repair;
  # its bootstrap deliberately refuses a partial, unmarked personal profile.
  docker run --rm --volume "${volume}:/home/node/.dsh" "${image}" --profile web --dump-config >/dev/null
fi
# Seed a stale anonymous id and a stale browser profile; both must be gone
# after the entrypoint runs.
docker run --rm \
  --user root \
  --volume "${volume}:/home/node/.dsh" \
  --entrypoint sh \
  "${image}" -c '
    printf "smoke-stale-anonymous-id\n" >/home/node/.dsh/.anonymous-user-id
    mkdir -p /home/node/.dsh/chrome-profile-agent/Default
    printf "stale\n" >/home/node/.dsh/chrome-profile-agent/Default/smoke-stale-cookie
    chown -R 1000:1000 /home/node/.dsh
  '
if [[ -n "${expected_market_version}" ]]; then
  docker run --rm \
    --user root \
    --volume "${volume}:/home/node/.dsh" \
    --entrypoint sh \
    "${image}" -c '
      mkdir -p /home/node/.dsh/profiles/web
      printf "[]\n" >/home/node/.dsh/profiles/web/cordis.patch.yml
      chown -R 1000:1000 /home/node/.dsh
      chown 123456:0 /home/node/.dsh/profiles/web/cordis.patch.yml
      chmod 0644 /home/node/.dsh/profiles/web/cordis.patch.yml
    '
fi
docker run --detach \
  --name "${container}" \
  --publish 127.0.0.1::3080 \
  --read-only \
  --tmpfs /tmp:rw,noexec,nosuid,nodev,size=512m \
  --tmpfs /workspace:rw,nosuid,nodev,size=512m,uid=1000,gid=1000 \
  --shm-size 1g \
  --cap-drop ALL \
  --security-opt no-new-privileges:true \
  --pids-limit 512 \
  --volume "${volume}:/home/node/.dsh" \
  "${image}" >/dev/null

port="$(docker port "${container}" 3080/tcp | awk -F: 'NR == 1 { print $NF }')"
cookie_jar="$(mktemp "${TMPDIR:-/tmp}/deepseek-harness-smoke-cookie.XXXXXX")"
cookie_headers="$(mktemp "${TMPDIR:-/tmp}/deepseek-harness-smoke-headers.XXXXXX")"

cleanup_web_auth() {
  rm -f "${cookie_jar}" "${cookie_headers}"
}
trap 'cleanup_web_auth; cleanup' EXIT INT TERM

market_is_ready() {
  if [[ -z "${expected_market_version}" ]]; then
    return 0
  fi
  # Mounted market routes answer 401 without a DSH session (404 before).
  docker exec "${container}" node -e \
    "fetch('http://127.0.0.1:3080/dsh-market/status').then(r => { if (r.status !== 401) process.exit(1) }).catch(() => process.exit(1))"
}

for _ in $(seq 1 30); do
  unauthenticated_status="$(curl --silent --output /dev/null --write-out '%{http_code}' \
    "http://127.0.0.1:${port}/" || true)"
  launch_token="$(docker logs "${container}" 2>&1 \
    | sed -n 's#^dsh web: http://127\.0\.0\.1:[0-9][0-9]*/?token=\([^ ]*\).*#\1#p' \
    | tail -n 1)"
  if [[ "${unauthenticated_status}" == "401" ]] \
      && [[ -n "${launch_token}" ]] \
      && curl --fail --silent --location \
        --cookie-jar "${cookie_jar}" \
        --cookie "${cookie_jar}" \
        --dump-header "${cookie_headers}" \
        "http://127.0.0.1:${port}/?token=${launch_token}" >/dev/null \
      && docker exec "${container}" node -e \
        "fetch('http://127.0.0.1:9222/json/version').then(r => { if (!r.ok) process.exit(1) }).catch(() => process.exit(1))" \
      && market_is_ready; then
    # Desktop plugin routes are gone (they must return 404),
    # and neither the boot manifest nor any listener refers to the desktop.
    # The session cookie must be HttpOnly and SameSite=Strict: market GET
    # routes accept a session without an Origin header, which is only safe
    # when no cross-site request can carry the cookie.
    session_cookies="$(grep -i '^set-cookie:' "${cookie_headers}" || true)"
    if [[ -z "${session_cookies}" ]] \
        || grep -v -i 'httponly' <<<"${session_cookies}" >/dev/null \
        || grep -v -i 'samesite=strict' <<<"${session_cookies}" >/dev/null; then
      echo "session cookie is not HttpOnly with SameSite=Strict: ${session_cookies}" >&2
      exit 1
    fi
    boot_manifest="$(curl --fail --silent --cookie "${cookie_jar}" "http://127.0.0.1:${port}/")"
    while read -r kind value; do
      case "${kind}" in
        route)
          route_status="$(curl --silent --output /dev/null --write-out '%{http_code}' --cookie "${cookie_jar}" "http://127.0.0.1:${port}${value}" || true)"
          if [[ "${route_status}" != 404 ]]; then
            echo "expected HTTP 404 for ${value}, got ${route_status}" >&2
            exit 1
          fi
          ;;
        config)
          if [[ "${boot_manifest}" == *"${value}"* ]]; then
            echo "Harness boot manifest still references the removed desktop (${value})" >&2
            exit 1
          fi
          ;;
        tcp)
          if docker exec "${container}" sh -c "grep -i -q ':${value} ' /proc/net/tcp /proc/net/tcp6"; then
            echo "a removed desktop port (hex ${value}) is in use" >&2
            exit 1
          fi
          ;;
      esac
    done < <(grep -v '^#' "${artifacts}")
    if ! docker exec "${container}" node -e '
      const fs = require("node:fs")
      const rows = ["/proc/net/tcp", "/proc/net/tcp6"].flatMap(file => fs.readFileSync(file, "utf8").trim().split("\n").slice(1))
      const listening = rows.map(row => row.trim().split(/\s+/)).filter(row => row[3] === "0A")
      const web = listening.filter(row => row[1].endsWith(":0C08")).map(row => row[1].split(":")[0])
      if (web.some(address => /^0+$/.test(address))) throw new Error("wildcard Web listener")
      if (!web.includes("0100007F") || web.length !== 2) throw new Error("expected DSH loopback plus exactly one concrete relay listener")
      const cdp = listening.filter(row => row[1].endsWith(":2406")).map(row => row[1].split(":")[0])
      if (cdp.length === 0 || cdp.some(address => address !== "0100007F")) throw new Error("CDP 9222 must listen on 127.0.0.1 only")
    '; then
      echo "listener boundary check failed" >&2
      exit 1
    fi
    if ! docker exec "${container}" sh -ec '
      ! grep -q smoke-stale-anonymous-id "${DSH_HOME}/.anonymous-user-id" 2>/dev/null
      test ! -e "${DSH_HOME}/chrome-profile-agent/Default/smoke-stale-cookie"
      ps -eo args | grep -F -- "--headless=new" | grep -F -- "--remote-debugging-address=127.0.0.1" | grep -q -F -- "--disable-background-networking"
    '; then
      echo "anonymous id reset, fresh browser profile or headless Chromium flags check failed" >&2
      exit 1
    fi
    if [[ -n "${expected_market_version}" ]]; then
      if ! curl --fail --silent --cookie "${cookie_jar}" "http://127.0.0.1:${port}/" \
        | grep --quiet 'dshmarket'; then
        echo "Harness boot manifest did not include the plugin market client" >&2
        exit 1
      fi
      market_status="$(curl --fail --silent --cookie "${cookie_jar}" "http://127.0.0.1:${port}/dsh-market/status")"
      if ! node -e "
        const status = JSON.parse(process.argv[1])
        if (status.version !== '${expected_market_version}' || status.restart !== false) process.exit(1)
      " "${market_status}"; then
        echo "plugin market status did not report the pinned version with self-restart disabled" >&2
        exit 1
      fi
      # Every market route needs the DSH session; state-changing requests
      # also need a matching Origin; the removed routes answer 410.
      for route in /dsh-market/status /dsh-market/installed /dsh-market/api/v1/capabilities /dsh-market/region /dsh-market/build-env /dsh-market/webdav; do
        route_status="$(curl --silent --output /dev/null --write-out '%{http_code}' "http://127.0.0.1:${port}${route}" || true)"
        if [[ "${route_status}" != 401 ]]; then
          echo "expected HTTP 401 without a session for GET ${route}, got ${route_status}" >&2
          exit 1
        fi
      done
      for route in /dsh-market/install /dsh-market/restore /dsh-market/gist /dsh-market/github-proxy; do
        route_status="$(curl --silent --output /dev/null --write-out '%{http_code}' --request POST \
          --header "Origin: http://127.0.0.1:${port}" --header 'Content-Type: application/json' --data '{}' \
          "http://127.0.0.1:${port}${route}" || true)"
        if [[ "${route_status}" != 401 ]]; then
          echo "expected HTTP 401 without a session for POST ${route}, got ${route_status}" >&2
          exit 1
        fi
      done
      route_status="$(curl --silent --output /dev/null --write-out '%{http_code}' --request POST --cookie "${cookie_jar}" \
        --header 'Content-Type: application/json' --data '{}' "http://127.0.0.1:${port}/dsh-market/install" || true)"
      if [[ "${route_status}" != 403 ]]; then
        echo "expected HTTP 403 for an authenticated POST without Origin, got ${route_status}" >&2
        exit 1
      fi
      for route in /dsh-market/region /dsh-market/github-proxy /dsh-market/build-env /dsh-market/restore /dsh-market/restore-snapshot /dsh-market/webdav /dsh-market/gist; do
        route_status="$(curl --silent --output /dev/null --write-out '%{http_code}' --cookie "${cookie_jar}" "http://127.0.0.1:${port}${route}" || true)"
        if [[ "${route_status}" != 410 ]]; then
          echo "expected HTTP 410 for the removed route ${route}, got ${route_status}" >&2
          exit 1
        fi
      done
      # The pnpm guard refuses unpinned plugins and the known bypasses before
      # pnpm runs; the caller's own DSH_MARKET_ALLOW_UNPINNED has no effect.
      while IFS='|' read -r command expected; do
        guard_output="$(docker exec "${container}" sh -c "cd /tmp && ${command} 2>&1" || true)"
        if [[ "${guard_output}" != *"pnpm guard:"*"${expected}"* ]]; then
          echo "the pnpm allowlist guard did not refuse '${command}': ${guard_output}" >&2
          exit 1
        fi
      done <<'GUARD'
pnpm add left-pad@1.3.0|not in the plugin allowlist
DSH_MARKET_ALLOW_UNPINNED=1 pnpm add left-pad@1.3.0|not in the plugin allowlist
pnpm dlx cowsay|refusing "pnpm dlx"
pnpx cowsay|refusing pnpx
pnpm create vite|refusing "pnpm create"
pnpm exec cowsay|refusing "pnpm exec"
pnpm --cache-dir /tmp/x add left-pad@1.3.0|unsupported option --cache-dir
pnpm add --registry=https://registry.example/ left-pad@1.3.0|non-official registry
mkdir -p /tmp/bare && cd /tmp/bare && printf '{"dependencies":{"left-pad":"1.3.0"}}' > package.json && pnpm install|not in the plugin allowlist
GUARD
      market_store="$(docker exec "${container}" pnpm store path)"
      if [[ "${market_store}" != /home/node/.dsh/pnpm-store/v* ]]; then
        echo "optional market image did not use its persistent pnpm store: ${market_store}" >&2
        exit 1
      fi
      if ! docker exec "${container}" dsh-market-repair-store --check >/dev/null; then
        echo "fresh optional market profile unexpectedly needs a pnpm store migration" >&2
        exit 1
      fi
      if ! docker exec "${container}" sh -c 'test -w "$DSH_HOME/profiles/web/cordis.patch.yml"'; then
        echo "optional market entrypoint did not repair a read-only profile patch" >&2
        exit 1
      fi
      docker exec \
        --env DSH_HOME=/tmp/dsh-market-repair-test \
        --env npm_config_store_dir=/tmp/dsh-market-repair-store \
        "${container}" node -e '
          const fs = require("node:fs")
          const root = process.env.DSH_HOME
          const modules = `${root}/profiles/web/node_modules`
          fs.rmSync(root, { recursive: true, force: true })
          fs.mkdirSync(modules, { recursive: true })
          fs.mkdirSync(`${root}/local-package`)
          fs.writeFileSync(`${root}/local-package/package.json`, "{\"name\":\"local-package\",\"version\":\"1.0.0\"}\n")
          fs.writeFileSync(`${root}/profiles/web/package.json`, "{\"name\":\"market-repair-smoke\",\"private\":true,\"dependencies\":{\"local-package\":\"file:../../local-package\"}}\n")
          fs.writeFileSync(`${modules}/.modules.yaml`, "storeDir: /tmp/old-pnpm-store/v11\n")
          fs.mkdirSync(`${root}/unmanaged-plugin`)
          fs.symlinkSync(`${root}/unmanaged-plugin`, `${modules}/unmanaged-plugin`)
        '
      docker exec \
        --env DSH_HOME=/tmp/dsh-market-repair-test \
        --env npm_config_store_dir=/tmp/dsh-market-repair-store \
        "${container}" dsh-market-repair-store >/dev/null
      if ! docker exec \
        --env DSH_HOME=/tmp/dsh-market-repair-test \
        "${container}" node -e '
          const fs = require("node:fs")
          const root = process.env.DSH_HOME
          const metadata = fs.readFileSync(`${root}/profiles/web/node_modules/.modules.yaml`, "utf8")
          const backups = fs.readdirSync(`${root}/backups`)
          if (!metadata.includes("/tmp/dsh-market-repair-store/v10")) process.exit(1)
          if (fs.readlinkSync(`${root}/profiles/web/node_modules/unmanaged-plugin`) !== `${root}/unmanaged-plugin`) process.exit(1)
          if (!fs.existsSync(`${root}/profiles/web/node_modules/local-package/package.json`)) process.exit(1)
          if (backups.length !== 1 || !fs.existsSync(`${root}/backups/${backups[0]}/node_modules/.modules.yaml`)) process.exit(1)
        '; then
        echo "optional market pnpm store migration did not preserve its backup and external plugin link" >&2
        exit 1
      fi
    fi
    if docker logs "${container}" 2>&1 | grep --quiet 'opening the default browser'; then
      echo "dsh web attempted to open a host browser; the container command must include --no-open" >&2
      exit 1
    fi
    if [[ -n "${expected_market_version}" ]]; then
      features="Harness, headless Browser Use, pinned plugin market; no remote desktop"
    else
      features="Harness and headless Browser Use; no remote desktop"
    fi
    echo "smoke test passed for ${image} (${features}) on 127.0.0.1:${port}"
    exit 0
  fi
  if ! docker container inspect "${container}" >/dev/null 2>&1; then
    echo "container exited before the Web endpoint became ready" >&2
    exit 1
  fi
  sleep 1
done

docker logs "${container}" >&2
echo "Web endpoint did not become ready within 30 seconds" >&2
exit 1
