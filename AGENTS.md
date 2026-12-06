# AGENTS.md

商用 HVAC 智能节能平台（React SPA + 微信小程序 + Go 后端 + Node AI 助手 + Python 求解器），Phase 1 单机 Docker Compose 部署。规则与代码冲突时以代码为准；全部构建与检验脚本见 [`package.json`](package.json)。

## 本地文档索引

- [`GLOSSARY.md`](GLOSSARY.md)、[`docs/adr/`](docs/adr/) — 业务名词与架构决策
- [`PRODUCT.md`](PRODUCT.md)、[`docs/specs/`](docs/specs/) — 产品安全红线与功能边界
- [`DESIGN.md`](DESIGN.md)、[`docs/architecture/web-design-system-index.md`](docs/architecture/web-design-system-index.md)、[`apps/hvac-web/AGENTS.md`](apps/hvac-web/AGENTS.md) — 网页 UI 原型与设计令牌
- [`apps/hvac-miniprogram/AGENTS.md`](apps/hvac-miniprogram/AGENTS.md)、[`services/operations-agent-service/AGENTS.md`](services/operations-agent-service/AGENTS.md) — 小程序与只读 AI 助手边界
- [`docs/HANDOFF.md`](docs/HANDOFF.md)、[`docs/operations/`](docs/operations/) — 生产服务器、松雅轩现场基线与值班手册

## 双平台与编码约束

- WSL 执行 Node/npm、Go、Docker、Playwright 与 `gh`（`apps/hvac-web` 仅支持 Linux Node）；Windows 执行 `git push`（WSL 连 GitHub 存在 TLS 异常）。
- 文本文件统一 LF；功能替换直接删旧路径，不留双写、并行旧逻辑或废弃开关。

## 三层操作边界

- **直做**：只读排查、本地构建/单测/形式化检验、运行 `package.json` 代码生成与同步脚本、特性分支提交并提 PR。
- **先问**：触发生产发布（`deploy-production.yml`、`139.199.58.47`、松雅轩现场 EG8200）、重置或清空数据（`local:reset`、`docker compose down -v`）、对外发消息、改动现场点位基线。
- **禁止**：读取/打印/提交受保护密钥（`deploy/platform/phase1/runtime/**`、`*.runtime.env`、`deploy/platform/phase1/observability/{wecom-webhook-url,smtp.env,smtp-password}`）、手改生成物/同步镜像或已冻结 PostgreSQL/ClickHouse 迁移 SQL、直推 `main` / `--force` / `--hard`、调松 `scripts/*-baseline.json`、破坏 `.agents/skills/` ↔ `.claude/skills/` 1:1 镜像。
