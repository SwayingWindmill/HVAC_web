#!/usr/bin/env bash
set -euo pipefail

BIN_SRC="${1:-}"
BASE_DIR="${BASE_DIR:-/opt/hvac-edge-tunnel}"
INSTALL_SYSTEMD="${INSTALL_SYSTEMD:-1}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

if [[ -z "${BIN_SRC}" || ! -f "${BIN_SRC}" ]]; then
  echo "usage: $0 <path-to-edge-tunnel-binary>" >&2
  exit 2
fi

mkdir -p "${BASE_DIR}"
chmod 750 "${BASE_DIR}"

install -m 0755 "${BIN_SRC}" "${BASE_DIR}/hvac-edge-tunnel.tmp"
mv -f "${BASE_DIR}/hvac-edge-tunnel.tmp" "${BASE_DIR}/hvac-edge-tunnel"
install -m 0755 "${SCRIPT_DIR}/cutover-from-edge-gateway.sh" "${BASE_DIR}/cutover-from-edge-gateway.sh.tmp"
mv -f "${BASE_DIR}/cutover-from-edge-gateway.sh.tmp" "${BASE_DIR}/cutover-from-edge-gateway.sh"

if [[ -f "${BASE_DIR}/config.json" ]]; then
  "${BASE_DIR}/hvac-edge-tunnel" --validate-config --config "${BASE_DIR}/config.json"
fi

if [[ "${INSTALL_SYSTEMD}" == "1" ]]; then
  install -m 0644 "${SCRIPT_DIR}/hvac-edge-tunnel.service" /etc/systemd/system/hvac-edge-tunnel.service
  systemctl daemon-reload
  systemctl enable hvac-edge-tunnel.service
  echo "Installed systemd unit /etc/systemd/system/hvac-edge-tunnel.service"
fi
