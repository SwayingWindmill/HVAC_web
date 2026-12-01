---
date: 2026-12-01
category: 修复
---
- 修复指标计算任务因预期空窗口或低可信读数反复重试并触发 `DeadJobDetected` 误报的问题：
  - 为 `metric` 引擎与重算任务统一补充 `ErrStrictQualityRejected`、`ErrNoActiveCOPBuckets` 等预期跳过分类，命中全停机无读数或 `LOW_CONFIDENCE` 等严格质量剔除时段时直接跳过收口，不再重试 3 次进入 `DEAD`；
  - ClickHouse 查询异常、超时、参数错误与内部持久化异常仍保持重试与 `DEAD` 告警，不掩盖真实基础设施故障。
