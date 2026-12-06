# apps/hvac-web/AGENTS.md

遵循根目录 [`AGENTS.md`](../../AGENTS.md)，改动 UI 前先读 [`DESIGN.md`](../../DESIGN.md) 与 [`PRODUCT.md`](../../PRODUCT.md)。

- 定制阶梯：优先复用 `src/blocks/*` 与 `src/components/hvac/*`，再基于 `src/components/ui/` 组合；严禁向操作员暴露内部错误码、技术枚举、设备 UUID 或 `sourceKey`，未接通能力写「未接入」。
- 交互约束：不将复杂表单或列表页硬塞进全屏弹窗，实体详情通过 `?inspect=<id>` 打开；UI 改动须在 1440px 视口下实看核验。
