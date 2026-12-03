# Operations schedules

The `/operations/schedules` route shows a two-week rolling view centred on today: each row is one date with the planned cooling slots, the actual chiller run line, `计划外开机` marks and dashed previews of pending exception requests. The weekly rule (including cross-midnight intervals) is a side card, and exceptions are approved from the inspector sheet or the `运行例外记录` table.

## Sub-features

- `schedules-weekly-editor` populates default workday windows or custom weekday/time/cross-midnight (`跨日`) slots with mandatory `变更原因`, from `配置每周规则` (empty state) or `编辑每周规则` (side card).
- `schedules-deviation-inspection` highlights `计划外开机` intervals detected via `QUARTER_HOUR` power buckets with an estimated extra kWh, inspects them in `计划外开机核查`, links into `/operations/trends`, and creates deduplicated inspection work orders.
- `schedules-exceptions` previews pending requests on future rows (`查看 <date> 的待审批申请：<title>`), shows `批准前后` and the effects in the sheet, and approves overtime/holiday/maintenance overrides that clear false-positive deviations; temperature targets stay read-only (`仅作冷站值班交接参考`).

## How to get to it (user POV)

- Open `运行` → `运行计划` in the sidebar, or navigate to `/operations/schedules?site=<SITE_ID>` (add `&date=YYYY-MM-DD` to centre another fortnight).

## Driving it with Playwright

Preconditions:

- Tier 1: run `CI=1 PLAYWRIGHT_PORT=5194 npm run web:e2e -- --workers=1 e2e/schedules.spec.ts` (pins clock to `2026-10-14T07:00:00.000Z` and injects off-window chiller power buckets).

- **Configure the weekly rule and check the cross-midnight split.** Click `配置每周规则`, populate `填充工作日 08:00–21:00`, add a Saturday `22:00` cross-midnight (`跨日`) `02:00` slot, save, check the side card reads `周一至周五` and `22:00–次日 02:00`, and verify `document.documentElement.scrollWidth <= document.documentElement.clientWidth` at `1440×900`.
- **Audit unscheduled running and exceptions.** Click a `计划外开机：<date> …` mark, verify `在历史趋势查看` link (`granularity=QUARTER_HOUR`), click `创建核查工单`, then open a pending preview, approve it and confirm the deviation clears (`已过去的日期都按计划运行`).
- **Proof.** Capture pass output and a `1440×900` PNG of the two-week view under `.scratch/verify/<slug>/`.

## Gotchas

- `schedules.spec.ts` installs Playwright clock pinning and custom `gateway.aggregateHandler` buckets (`PINNED_NOW_ISO`); live Tier-2 checks depend on the site's actual configured schedule and timezone.
- A stale `dist-e2e` build or a server already on port 5194 makes the spec run against old UI; the failure snapshot then shows the old controls.
