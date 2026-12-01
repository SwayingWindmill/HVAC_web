---
date: 2026-12-01
category: 修复
---
- 修复遥测指标粘滞与合格率口径失真导致的长期误报：
  - `telemetry-worker` 的 `hvac_s2_snapshot_age_seconds` 在快照恢复正常 2 分钟后自动清理静默的 `outcome="unavailable"` Gauge 序列，恢复即自动消警 `S2SnapshotAgeHigh`，无需手工或定时重启进程；
  - 为 `hvac_s2_data_quality_records_total` 增补有限标签 `reason_family`（`none`/`low_confidence`/`source_untrusted`/`anomaly`），使 `S2DataGoodRateLow` 与 `S2DataQualityCritical` 聚焦真实仪器与管道异常（同时保留全站原始好读数 `< 70%` 严重告警兜底）。
