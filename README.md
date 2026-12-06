# 泉来禾智慧能源平台

商用暖通空调智能节能平台（React SPA 网页端 + 微信小程序 + Go 后端与网关 + Node 只读 AI 助手 + Python 求解器），Phase 1 通过单机 Docker Compose 部署。

## 开发与校验入口

- Node/npm、Go、Docker 与 Playwright 命令均在 WSL 中运行（`apps/hvac-web` 拒绝 Windows Node）。
- 全套静态治理、类型与构建门禁见 [`package.json`](package.json)：常用 [`npm run check`](package.json) 与 `npm run preflight -- --skip-e2e`。
- 仓库协作约定与安全边界见 [`AGENTS.md`](AGENTS.md)，Phase 1 部署清单见 [`deploy/platform/phase1/README.md`](deploy/platform/phase1/README.md)，服务器与现场基线见 [`docs/HANDOFF.md`](docs/HANDOFF.md)。
