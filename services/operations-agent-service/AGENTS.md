# services/operations-agent-service/AGENTS.md

遵循根目录 [`AGENTS.md`](../../AGENTS.md) 与 [`docs/specs/operations-assistant-v1.md`](../../docs/specs/operations-assistant-v1.md)；本包不在根目录 npm workspaces 中，运行命令须加 `--prefix services/operations-agent-service`。

- 坚持只读运维助手边界，不新增写工具；涉及租户数据时保持 RLS 事务隔离与领域用语规范。
