# 独立边缘反向隧道救生艇（`cmd/edge-tunnel`）

`cmd/edge-tunnel` 是从 `hvac-edge-gateway` 剥离出来的极简、零状态独立常驻服务，专门负责维持 EG8200 到平台的受控 SSH 反向隧道与 14 天证书自动续签，不碰串口、历史缓存或控制业务，也不随 `edge-gateway` OTA 升级重启。

## 目录规划

- `/opt/hvac-edge-tunnel/hvac-edge-tunnel`：独立静态可执行文件（不放在 `/opt/hvac-edge-gateway/ota/` 内）
- `/opt/hvac-edge-tunnel/config.json`：极简配置（仅含 `gatewayId`、`platformBaseUrl`、HTTPS `caFile`、内部 `gatewayCaFile`、`certFile`、`keyFile`、端口白名单 `[22]`、心跳与证书续签策略）
- `/opt/hvac-edge-tunnel/cutover-from-edge-gateway.sh`：脱离 SSH 会话执行的原子切流及 35 秒死人开关回退脚本

## 交叉编译（ARMv7）

```bash
bash deploy/edge-tunnel/build-armv7.sh 0.1.0
```

产物位于 `out/edge-tunnel-linux-armv7`（及 `.sha256`）。

## 零锁死远程切流流程

1. 上传 `edge-tunnel-linux-armv7` 与 `deploy/edge-tunnel/` 到网关后安装：
   ```bash
   sudo bash /root/edge-tunnel-deploy/install.sh /root/edge-tunnel-linux-armv7
   ```
2. 写入 `/opt/hvac-edge-tunnel/config.json`（`0600`，显式配置 `caFile` 走公网根池、`gatewayCaFile` 钉选 `/root/hvac-platform/broker-ca.crt`）并先做 `--validate-config`。
3. 用脱离当前 SSH 会话的瞬态 `systemd-run` 单元执行原子切流（先禁用 `edge-gateway` 的内嵌隧道和双写续签，再拉起 `hvac-edge-tunnel`；若 35 秒未建连则自动还原回 `edge-gateway`）：
   ```bash
   sudo systemd-run --unit=hvac-tunnel-cutover /bin/bash /opt/hvac-edge-tunnel/cutover-from-edge-gateway.sh
   ```
