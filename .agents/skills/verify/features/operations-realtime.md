# Operations realtime

The `/operations/realtime` route presents the plant's live COP, total power, instantaneous cooling load and chilled supply/return as a big-number strip, the `冷站流程` process diagram (condenser and chilled-water loops with pipe readings and grouped equipment tiles), a one-line link to 能耗分析 for the power breakdown, outdoor air, recent events, and the quarter-hour `制冷量与功率` trend. A `流程图 / 三维` toggle in the header switches to the 3D scene (`?view=3d`, see `operations-digital-twin.md`).

## Sub-features

- `realtime-plant-metrics` displays the `[data-slot="page-metrics"]` strip (`冷站 COP`, `瞬时制冷量`, `冷站总功率`, `冷冻水 供 / 回`), active equipment counts (`主要设备 4 / 4 运行`), and the `冷站流程` region whose `末端` group shows zone temperatures; equipment tiles are buttons named `<设备名>，<状态>` that open the inspector.
- `realtime-stream-honesty` renders `[data-testid="real-realtime-status"]` (`未订阅` + `每 30 秒刷新`) when no WebSocket grant is present rather than faking a stream connection.
- `realtime-gap-preserving-curve` syncs the `window=` search param and breaks missing quarter-hour buckets instead of interpolating across telemetry outages.

## How to get to it (user POV)

- Select `运行` → `实时运行` in the sidebar, or open `/operations/realtime?site=<SITE_ID>`.

## Driving it with Playwright

Preconditions:

- Tier 1: run `CI=1 PLAYWRIGHT_PORT=5194 npm run web:e2e -- --workers=1 e2e/realtime.spec.ts`.

- **Inspect live KPIs and honest polling status.** On `/operations/realtime?site=${SITE_ID}`, verify the metric strip shows `冷站 COP`, the `冷站流程` `末端` group shows `24.1 °C`, `每 30 秒刷新` is visible, and `[data-testid="real-realtime-status"]` has `data-realtime-state="idle"` (`未订阅`).
- **Verify URL state and device drilldown.** Click radio `24 小时` (`window=24h`), click `主要设备` link to `/operations/systems-devices`, and test outage gaps via `gateway.aggregateHandler`.
- **Proof.** Capture test stdout and `1440×900` screenshot under `.scratch/verify/<slug>/`.

## Gotchas

- `realtime.spec.ts` verifies outage discontinuities on `QUARTER_HOUR` `active_power` buckets by injecting missing indices `[0..3, 8..11]` via `gateway.aggregateHandler`.
- The trend panel sits below the fold; scroll it into view before hovering by coordinates.
