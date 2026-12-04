# Rules and policies

The `/settings/rules` route (site scope, sidebar `配置` → `规则与策略`) is the one place where rules and limits are edited: a section index on the left (each item with a one-line state) and the selected section on the right. The duty pages (`告警`, `故障诊断`, `优化建议`) and `系统管理 › 工程治理` only keep a `已移到 规则与策略 ›` link.

## Sub-features

- `rules-alarm-rules` (default, no `section`) hosts the alarm rules table: list/canvas views, revisions, gateway rule package, template drift, dry-run, draft publish and rollback.
- `rules-alarm-templates` (`?section=alarm-templates`) hosts the cross-site template library; shown only to accounts with `schedule.manage`, `iam.admin`, `audit.read` or `device.write`.
- `rules-waveforms` (`?section=waveforms`) hosts waveform trigger rules, manual capture and capture tasks (`device.read` to view, `device.write` to change).
- `rules-optimization` (`?section=optimization`) hosts the solver in force with solver routing and blocked suggestions (engineering accounts only), then the auto-control authorization and its 30-minute tracking.
- Old links redirect: `/operations/alarms?tab=rules` → alarm rules, `/operations/diagnostics?view=waveforms` → waveforms; 运行控制 `管理自动授权 ›` opens the optimization section.

## How to get to it (user POV)

- Open `配置` → `规则与策略` in the sidebar, or navigate to `/settings/rules?site=<SITE_ID>&section=<section>`.

## Driving it with Playwright

Preconditions:

- Tier 1: run `CI=1 PLAYWRIGHT_PORT=5194 npm run web:e2e -- --workers=1 e2e/rules-and-policies.spec.ts` (set `RULES_SCREENSHOT` / `RULES_OPT_SCREENSHOT` to capture `1440×900` PNGs). The moved flows are exercised by `e2e/alarms.spec.ts`, `e2e/alarm-templates.spec.ts`, `e2e/gateway-waveform-diagnostics.spec.ts`, `e2e/optimization.spec.ts` and `e2e/control.spec.ts`.

- **Walk the index.** From `/overview` click `规则与策略`, check the four index items and their states, open each section and check its panel (`正在生效的规则`, `跨站点告警规则基准模板库`, `高频波形触发规则`, `分回路策略与拦截记录` + `自动控制授权`).
- **Old links.** Open `/operations/alarms?tab=rules` and expect `/settings/rules`; click `波形抓拍规则已移到 规则与策略` on 故障诊断 and expect `section=waveforms`.
- **Proof.** Capture pass output and `1440×900` PNGs under `.scratch/verify/<slug>/`.

## Gotchas

- The engineering sections hide for accounts without any of the four engineering capabilities; the index then lists three sections.
- With parallel workers on a loaded machine the optimization and control specs time out; run with `--workers=1`.
