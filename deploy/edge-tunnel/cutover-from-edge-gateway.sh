#!/usr/bin/env bash
set -euo pipefail

TUNNEL_DIR="${TUNNEL_DIR:-/opt/hvac-edge-tunnel}"
GATEWAY_DIR="${GATEWAY_DIR:-/opt/hvac-edge-gateway}"
DEADMAN_TIMEOUT_SEC="${DEADMAN_TIMEOUT_SEC:-35}"
SYSLOG_FILE="${SYSLOG_FILE:-/var/log/syslog}"
CUTOVER_LOG="${CUTOVER_LOG:-${TUNNEL_DIR}/last-cutover.log}"

TUNNEL_BIN="${TUNNEL_DIR}/hvac-edge-tunnel"
TUNNEL_CFG="${TUNNEL_DIR}/config.json"
GATEWAY_CFG="${GATEWAY_DIR}/config.json"
GATEWAY_BIN="${GATEWAY_DIR}/ota/current"
BACKUP_CFG="${GATEWAY_CFG}.bak-pre-tunnel-cutover"

for req in "${TUNNEL_BIN}" "${TUNNEL_CFG}" "${GATEWAY_CFG}" "${GATEWAY_BIN}"; do
  if [[ ! -e "${req}" ]]; then
    echo "missing required path: ${req}" >&2
    exit 1
  fi
done

log_cutover() {
  local line
  line="[$(date -Is)] $*"
  echo "${line}"
  printf '%s\n' "${line}" >> "${CUTOVER_LOG}"
}

rm -f "${CUTOVER_LOG}"
touch "${CUTOVER_LOG}"
chmod 0600 "${CUTOVER_LOG}"

"${TUNNEL_BIN}" --validate-config --config "${TUNNEL_CFG}"

if [[ ! -f "${BACKUP_CFG}" ]]; then
  install -m 0600 "${GATEWAY_CFG}" "${BACKUP_CFG}.tmp"
  mv -f "${BACKUP_CFG}.tmp" "${BACKUP_CFG}"
fi

TMP_GW_CFG="${GATEWAY_CFG}.cutover.tmp"
trap 'rm -f "${TMP_GW_CFG}"' EXIT

python3 - "${GATEWAY_CFG}" "${TMP_GW_CFG}" <<'PY'
import json, os, sys
src_path, dst_path = sys.argv[1], sys.argv[2]
with open(src_path, "r", encoding="utf-8") as f:
    cfg = json.load(f)
tunnel = cfg.get("tunnel")
if not isinstance(tunnel, dict):
    tunnel = {}
tunnel["enabled"] = False
cfg["tunnel"] = tunnel
cfg["certRenewEnabled"] = False
fd = os.open(dst_path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
with os.fdopen(fd, "w", encoding="utf-8") as out:
    json.dump(cfg, out, indent=2, ensure_ascii=False)
    out.write("\n")
    out.flush()
    os.fsync(out.fileno())
PY

"${GATEWAY_BIN}" --validate-config --config "${TMP_GW_CFG}"

SYSLOG_INODE=""
SYSLOG_OFFSET=0
if [[ -r "${SYSLOG_FILE}" ]]; then
  SYSLOG_INODE="$(stat -c '%i' "${SYSLOG_FILE}" 2>/dev/null || echo "")"
  SYSLOG_OFFSET="$(stat -c '%s' "${SYSLOG_FILE}" 2>/dev/null || echo 0)"
  if [[ ! "${SYSLOG_OFFSET}" =~ ^[0-9]+$ ]]; then
    SYSLOG_OFFSET=0
  fi
fi

tunnel_connected_since_cutover() {
  if command -v journalctl >/dev/null 2>&1; then
    if journalctl -u hvac-edge-tunnel.service --since "${CUTOVER_SINCE}" --no-pager 2>/dev/null | grep -Fq '"gateway_tunnel_connected"'; then
      return 0
    fi
  fi
  if [[ -r "${SYSLOG_FILE}" ]]; then
    local cur_inode cur_size
    cur_inode="$(stat -c '%i' "${SYSLOG_FILE}" 2>/dev/null || echo "")"
    cur_size="$(stat -c '%s' "${SYSLOG_FILE}" 2>/dev/null || echo 0)"
    if [[ ! "${cur_size}" =~ ^[0-9]+$ ]]; then
      cur_size=0
    fi
    if [[ -n "${SYSLOG_INODE}" && "${cur_inode}" == "${SYSLOG_INODE}" && "${cur_size}" -ge "${SYSLOG_OFFSET}" ]]; then
      if tail -c "+$((SYSLOG_OFFSET + 1))" "${SYSLOG_FILE}" 2>/dev/null | grep -F 'hvac-edge-tunnel' | grep -Fq '"gateway_tunnel_connected"'; then
        return 0
      fi
    else
      # Syslog rotated or shrunk since cutover started; scan the new active log file from byte 1.
      if grep -F 'hvac-edge-tunnel' "${SYSLOG_FILE}" 2>/dev/null | grep -Fq '"gateway_tunnel_connected"'; then
        return 0
      fi
    fi
  fi
  return 1
}

rollback() {
  log_cutover "edge-tunnel dead-man check failed; restoring edge-gateway embedded tunnel" >&2
  systemctl stop hvac-edge-tunnel.service || true
  systemctl disable hvac-edge-tunnel.service || true
  install -m 0600 "${BACKUP_CFG}" "${TMP_GW_CFG}"
  mv -f "${TMP_GW_CFG}" "${GATEWAY_CFG}"
  systemctl restart hvac-edge-gateway.service
  exit 1
}

CUTOVER_SINCE="$(date '+%Y-%m-%d %H:%M:%S')"
log_cutover "starting edge-tunnel cutover (syslog=${SYSLOG_FILE}, offset=${SYSLOG_OFFSET})"
mv -f "${TMP_GW_CFG}" "${GATEWAY_CFG}"

systemctl restart hvac-edge-gateway.service
systemctl enable --now hvac-edge-tunnel.service

deadline=$((SECONDS + DEADMAN_TIMEOUT_SEC))
while (( SECONDS < deadline )); do
  if systemctl is-active --quiet hvac-edge-tunnel.service; then
    if tunnel_connected_since_cutover; then
      log_cutover "cutover succeeded: hvac-edge-tunnel connected cleanly"
      exit 0
    fi
  fi
  sleep 1
done

rollback
