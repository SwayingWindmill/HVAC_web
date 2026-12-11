# 服务器、现场与环境基线

- **生产服务器**：`139.199.58.47`（Ubuntu 24.04 + Docker Compose，域名 `hvac.qlhtech.com`），镜像拉取 `ccr.ccs.tencentyun.com/hvac-prod/*`，加密备份 COS `hvac-backups-1324777512`；故障与变更操作见 `docs/operations/`。
- **松雅轩现场基线**：31 台挂接网关设备与 4 台冷机电表映射固定保存在 [`deploy/sites/songyaxuan.site.json`](../deploy/sites/songyaxuan.site.json) 及模板目录下，现场点位变更须以铭牌与点表实核为准。
- **本地环境偏差**：WSL 缺少 `gcc` 时 Go `-race` 单测需在 `golang:1.27.5-bookworm` 容器内复现；`npm run verify:live` 依赖已启动的 `https://localhost:8443`（无服务时返回退出码 `2`）。
