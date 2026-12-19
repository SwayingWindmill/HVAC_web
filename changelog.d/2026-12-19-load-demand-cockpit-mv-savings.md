---
date: 2026-12-19
category: 新增
---
- 新增计费设置中的「需量控制策略」配置卡片与编辑弹窗，支持维护两部制需量计费方式、合同需量上限、目标控制上限、预警比例与错峰启动间隔（含乐观锁冲突刷新提示）。
- 升级能耗分析「用电负荷」驾驶舱：接入需量控制上限覆盖 `demandOutlook` 告警判定，展示当前 15 分钟窗口均值/外推需量/距上限余量/未来 24 小时风险窗口及分级削峰建议，并支持复用既有确认弹窗下发匹配的减台或供水温度微调指令。
- 新增 M&V 月度需量削峰核证表 `core_registry.savings_monthly_demand_results` 与 `GET /api/v1/sites/{siteId}/savings/demand-months` 接口，并在 `savings/summary` 中以独立字段 `demandSavings` 展示基本需量电费节省，保持电度电费统计与需量电费节省双列分离核算、互不重复计入。
