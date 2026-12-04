# Energy savings

The `已批准` / `执行中` / `已核实` tabs of `/energy-analysis/conservation` (the old `/energy-analysis/savings` redirects to `?tab=verified`, keeping `inspect`) list the Site's energy conservation measures by stage: `已批准` is status `PLANNED`, `执行中` is implemented without a verified day (baseline untrusted or waiting for the first day), `已核实` has at least one verified day and alone carries saved energy (`本月节能成效` on top). `登记措施` registers on Site time; the right column `选中措施` shows the four-step `进度` and opens the measure sheet (`确认实施并计算基线`, baseline checks, daily results).

## Sub-features

- `savings-register-and-implement` converts Site-local `datetime-local` inputs (`2026-10-12T15:17` Asia/Shanghai) to UTC (`2026-10-12T07:17:00.000Z`), registers a measure, and fits its 14-day hourly baseline.
- `savings-baseline-quality-gate` detects thin baselines (`对比基线不可靠，暂不统计`, `15 / 336（4%）`, `未拟合`), withholds unverified savings, and exposes `重新拟合基线`.
- `savings-multi-measure-allocation` distinguishes plant-meter vs device-level verified measures in `节能成效`.

## How to get to it (user POV)

- Click `能源` → `节能` in the sidebar and pick a tab, or open `/energy-analysis/conservation?site=<SITE_ID>&tab=verified`.

## Driving it with Playwright

Preconditions:

- Tier 1: run `CI=1 PLAYWRIGHT_PORT=5194 npm run web:e2e -- --workers=1 e2e/savings.spec.ts`.

- **Register, implement, and inspect baseline fit.** On `/energy-analysis/conservation?site=${SITE_ID}&tab=verified`, click `登记措施`, submit `冷冻水供水温度由 7 °C 提高到 8 °C`, click `确认实施` → `确认实施并拟合基线`, assert `对比基线的检验` table (`15 / 336（4%）`, `未拟合`), press `Escape`, switch to `执行中`, and verify the `执行中的措施` row shows `对比基线不可靠`.
- **Proof.** Capture pass output and `1440×900` screenshot under `.scratch/verify/<slug>/`.

## Gotchas

- `plannedAt` and `implementedAt` inputs use Site-local wall-clock time (`Asia/Shanghai`) even when the browser timezone differs; assert exact UTC serialization (`...T07:17:00.000Z` for `15:17`).
