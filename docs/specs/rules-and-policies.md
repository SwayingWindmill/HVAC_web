# 规则与策略

侧栏「配置」组的「规则与策略」页（`/settings/rules?site=<站点>`，站点级）。它回答一个问题：规则和上限设得对不对？告警什么时候响、波形什么时候抓、自动控制能动到哪一步，都只在这里改；值班页面（告警、故障诊断、优化建议）只看和处理这些规则产生的结果。2026-12-04 随导航方向 B 定下（#1101、#1107）。

## 版面

DESIGN.md 5.3 的配置原型，左侧分区目录 + 右侧内容（效果图 B）：

| 分区（`?section=`） | 内容 | 搬自 |
| --- | --- | --- |
| 告警规则（默认，不带参数） | 正在生效的规则表、拓扑画布、改动记录、网关规则包、模板偏离核对、模拟试算、草稿发布与回滚；右上「告警通知与发送失败记录 ›」 | 告警页 `?tab=rules` |
| 告警规则模板（`alarm-templates`） | 跨站点告警规则基准模板库、发布版本、差异预检与下发 | 系统管理 › 工程治理 › 告警规则模板库 |
| 波形抓拍规则（`waveforms`） | 高频波形触发规则、手动抓拍、瞬态波形回流任务 | 故障诊断 `?view=waveforms` |
| 优化与自动控制（`optimization`） | 当前生效求解器与分回路策略、被安全规则拦截的建议（明细与导出）、自动控制授权（下发前提、边界、每小时指令上限）、执行后 30 分钟跟踪 | 优化建议 › 分析与页面下方；系统管理 › 工程治理 › 分回路策略与拦截记录（两处求解器合为一处） |

目录每项下面写一行现状：告警规则条数、模板个数、自动控制方式（人工确认下发 / 限时自动控制生效中）。读不到时写「—」或「暂时无法读取」。

## 权限

只搬家，不改权限和保存逻辑：

- 告警规则：所有能进站点的账号可看，`schedule.manage` 才能编辑和发布；网关规则包看 `device.read`、下发看 `device.write`。
- 告警规则模板、求解器与拦截记录：和原来的「工程治理」一样，账号有 `schedule.manage`、`iam.admin`、`audit.read`、`device.write` 之一才显示；编辑仍要 `schedule.manage`。
- 波形抓拍规则：`device.read` 才能看，`device.write` 才能新建、删除和手动抓拍。
- 自动控制授权：`site.read` 可看，`schedule.manage` 才能开启、调整和撤回。

## 旧入口

- 告警页、故障诊断页、优化建议页（页头与「模型与负荷分析」）、系统管理 › 工程治理各留一个「已移到 规则与策略 ›」链接，一个版本后删除。
- 旧网址自动跳转：`/operations/alarms?tab=rules` → 告警规则；`/operations/diagnostics?view=waveforms` → 波形抓拍规则。系统管理的 `section=optimization`、`section=alarm-templates` 不再识别，落到工程治理第一项。
- 运行控制页「管理自动授权 ›」改为指向「优化与自动控制」分区。

## 验收

- `e2e/alarms.spec.ts`、`e2e/alarm-templates.spec.ts`、`e2e/gateway-waveform-diagnostics.spec.ts`、`e2e/optimization.spec.ts`、`e2e/control.spec.ts`：原有规则、模板、波形、授权与分回路策略流程在新页通过，旧链接跳到对应分区。
- `scripts/test-rms-shell-runtime-tenant-switch.ts`：「配置」组按顺序列出运行计划、规则与策略、系统管理。
