---
date: 2026-12-01
category: 新增
---
- 新增独立零状态边缘反向 SSH 隧道救生艇 `hvac-edge-tunnel`（`cmd/edge-tunnel`、`deploy/edge-tunnel`），与业务守护进程 `hvac-edge-gateway` 及 OTA 升级路径彻底解耦，确保业务进程故障、缓存异常或错误配置时仍可通过平台反向隧道登录网关排障；
- 新增服务端多网关零配置 SSH 路由与会话列表能力（`connectivity -tunnel-list` / `-tunnel-gateway <id>`），并补齐边缘多路复用半开连接超时重连、单流阻塞防死锁、FD/协程防泄漏及会话主关闭原因原子审计；
- 加固 14 天证书自动续签机制：支持 HTTPS 根证书（`caFile`）与内部网关 CA（`gatewayCaFile`）拆分验证、跨进程文件锁与 `CreateTemp` 原子落盘防并发踩踏、服务端新证 `NotBefore` 5 分钟时钟偏差回拨以及未对时冷启动短退避重试，并在服务端自动拒绝并踢出已过期证书隧道会话。
