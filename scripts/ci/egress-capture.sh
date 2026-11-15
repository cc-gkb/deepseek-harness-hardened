#!/usr/bin/env bash
# Start an image with its default command on a dedicated bridge network,
# capture every DNS query and outgoing TCP connection attempt on that bridge
# for the given number of seconds, and fail on any destination.
#
#   bash scripts/ci/egress-capture.sh IMAGE LABEL [SECONDS] [market]
#
# With "market", the market status and plugin APIs are also requested with a
# DSH session while the capture runs. Results are written to
# egress-LABEL-dns.txt, egress-LABEL-syn.txt and egress-LABEL-ss.txt in the
# current directory. Needs docker, sudo and tcpdump (pinned by the workflow).
set -Eeuo pipefail

image="${1:?image}"
label="${2:?label}"
seconds="${3:-60}"
mode="${4:-}"
network="dhd-egress-${label}"
bridge="dhdeg${RANDOM}"
container="dhd-egress-${label}"
port=13080
pcap="egress-${label}.pcap"

cleanup() {
  docker rm --force "${container}" >/dev/null 2>&1 || true
  if [[ -n "${capture_pid:-}" ]]; then sudo kill "${capture_pid}" 2>/dev/null || true; wait "${capture_pid}" 2>/dev/null || true; fi
  docker network rm "${network}" >/dev/null 2>&1 || true
}
trap cleanup EXIT

docker network create --driver bridge --opt "com.docker.network.bridge.name=${bridge}" "${network}" >/dev/null
sudo tcpdump -i "${bridge}" -nn -U -w "${pcap}" \
  'udp port 53 or tcp port 53 or (tcp[tcpflags] & tcp-syn != 0 and tcp[tcpflags] & tcp-ack == 0) or (udp and not port 53)' &
capture_pid=$!
sleep 2

docker run --detach --name "${container}" --network "${network}" \
  --publish "127.0.0.1:${port}:3080" \
  --env DEEPSEEK_API_KEY=sk-fake-ci \
  --env DSH_MARKET_ONLINE_CATALOG=0 \
  "${image}" >/dev/null

if [[ "${mode}" == market ]]; then
  jar="$(mktemp)"
  for _ in $(seq 1 60); do
    token="$(docker logs "${container}" 2>&1 | sed -n 's#^dsh web: http://127\.0\.0\.1:[0-9][0-9]*/?token=\([^ ]*\).*#\1#p' | tail -n 1)"
    if [[ -n "${token}" ]] && curl --fail --silent --location --cookie-jar "${jar}" --cookie "${jar}" "http://127.0.0.1:${port}/?token=${token}" >/dev/null; then
      break
    fi
    sleep 1
  done
  for route in /dsh-market/status /dsh-market/installed /dsh-market/registry /dsh-market/updates/summary; do
    curl --silent --output /dev/null --cookie "${jar}" "http://127.0.0.1:${port}${route}" || true
  done
  rm -f "${jar}"
fi

sleep "$(( seconds / 2 ))"
docker exec "${container}" sh -c 'cat /proc/net/tcp /proc/net/tcp6' > "egress-${label}-ss.txt" || true
sleep "$(( seconds - seconds / 2 ))"
docker rm --force "${container}" >/dev/null
sleep 2
sudo kill "${capture_pid}"
wait "${capture_pid}" 2>/dev/null || true
capture_pid=""

tcpdump -nn -r "${pcap}" 'udp port 53 or tcp port 53' 2>/dev/null \
  | grep -oE ' (A|AAAA|HTTPS|SVCB|SRV|TXT|PTR|CNAME)\? [^ ]+' | awk '{print $2}' | sed 's/\.$//' | sort -u > "egress-${label}-dns.txt"
tcpdump -nn -r "${pcap}" 'tcp[tcpflags] & tcp-syn != 0 and tcp[tcpflags] & tcp-ack == 0' 2>/dev/null \
  | awk '{print $5}' | sed 's/:$//' | sort -u > "egress-${label}-syn.txt"

echo "DNS queries (${label}):"; cat "egress-${label}-dns.txt"
echo "TCP connection attempts (${label}):"; cat "egress-${label}-syn.txt"

status=0
# Explicitly named hosts that must never appear (telemetry, Google services,
# the online catalog, model hubs; mirror and proxy hosts use the shared list
# in scripts/check-no-mirror-hosts), then the general rule: an idle start
# makes no outbound request at all.
if grep -E -i 'deepseeksvc|googleapis|gvt1|google\.com|mtalk|awesome-dsh-plugin|huggingface' "egress-${label}-dns.txt"; then
  echo "telemetry, Google, catalog or model hub host contacted (above)" >&2
  status=1
fi
scan_dir="$(mktemp -d)"
cp "egress-${label}-dns.txt" "${scan_dir}/"
if ! sh "$(dirname "$0")/../check-no-mirror-hosts" "${scan_dir}"; then
  status=1
fi
rm -rf -- "${scan_dir}"
if grep -E '\.5228$' "egress-${label}-syn.txt"; then
  echo "connection to port 5228 (GCM)" >&2
  status=1
fi
if [[ -s "egress-${label}-dns.txt" ]] || [[ -s "egress-${label}-syn.txt" ]]; then
  echo "the idle ${label} container made outbound DNS queries or connections (listed above); none are allowed" >&2
  status=1
fi
exit "${status}"
