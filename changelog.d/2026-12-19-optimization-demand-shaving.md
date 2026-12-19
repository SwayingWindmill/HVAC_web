---
date: 2026-12-19
category: 新增
---
- 新增站点需量削峰评估与预警能力，支持基于两部制需量策略、未来 24 小时负荷预测与当前 15 分钟窗口功率外推识别超限风险，并按站点控制能力分级输出错峰启动、冷机减台或冷冻水供水温度微调建议（含避免月度需量电费估算）。
- 新增需量削峰评估结果表 `core_registry.optimization_demand_evaluations` 及查询/触发评估接口 `GET /api/v1/sites/{siteId}/optimization/demand-shaving/latest`、`POST /api/v1/sites/{siteId}/optimization/demand-shaving/evaluate`。
