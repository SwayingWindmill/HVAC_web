\set ON_ERROR_STOP on

BEGIN;

SET LOCAL ROLE s1_core_migrator;

CREATE TABLE IF NOT EXISTS core_registry.optimization_demand_evaluations (
  id uuid PRIMARY KEY CHECK (core_registry.is_uuid_v7(id)),
  tenant_id uuid NOT NULL CHECK (core_registry.is_uuid_v7(tenant_id)),
  site_id uuid NOT NULL CHECK (core_registry.is_uuid_v7(site_id)),
  evaluated_at timestamptz NOT NULL,
  status text NOT NULL
    CHECK (status IN ('DISABLED','NORMAL','FORECAST_WARNING','FORECAST_BREACH','LIVE_SURGE_IMMINENT','INSUFFICIENT_DATA')),
  billing_mode text NOT NULL
    CHECK (billing_mode IN ('NONE','MONTHLY_MAX_KW','TOU_PERIOD_MAX_KW')),
  effective_ceiling_kw double precision NOT NULL
    CHECK (effective_ceiling_kw >= 0),
  warning_threshold_kw double precision NOT NULL
    CHECK (warning_threshold_kw >= 0),
  month_metered_peak_kw double precision NOT NULL
    CHECK (month_metered_peak_kw >= 0),
  current_bucket_start timestamptz,
  elapsed_minutes double precision
    CHECK (elapsed_minutes IS NULL OR (elapsed_minutes >= 0 AND elapsed_minutes <= 15)),
  elapsed_avg_kw double precision
    CHECK (elapsed_avg_kw IS NULL OR elapsed_avg_kw >= 0),
  live_power_kw double precision
    CHECK (live_power_kw IS NULL OR live_power_kw >= 0),
  projected_demand_kw double precision
    CHECK (projected_demand_kw IS NULL OR projected_demand_kw >= 0),
  required_reduction_kw double precision NOT NULL DEFAULT 0
    CHECK (required_reduction_kw >= 0),
  marginal_demand_rate_per_kw double precision NOT NULL DEFAULT 0
    CHECK (marginal_demand_rate_per_kw >= 0),
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  FOREIGN KEY (tenant_id, site_id) REFERENCES core_registry.sites(tenant_id, id)
);

COMMENT ON TABLE core_registry.optimization_demand_evaluations IS '站点需量削峰评估结果表，记录需量预警状态、15分钟窗口外推需量、需削减功率、边际需量电价与分级控制建议快照。';

CREATE INDEX IF NOT EXISTS optimization_demand_evaluations_site_evaluated_idx
  ON core_registry.optimization_demand_evaluations (tenant_id, site_id, evaluated_at DESC);

ALTER TABLE core_registry.optimization_demand_evaluations ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_registry.optimization_demand_evaluations FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS optimization_demand_evaluations_migrator_all ON core_registry.optimization_demand_evaluations;
CREATE POLICY optimization_demand_evaluations_migrator_all ON core_registry.optimization_demand_evaluations
  FOR ALL TO s1_core_migrator USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS optimization_demand_evaluations_optimization_select ON core_registry.optimization_demand_evaluations;
CREATE POLICY optimization_demand_evaluations_optimization_select ON core_registry.optimization_demand_evaluations
  FOR SELECT TO optimization_runtime
  USING (tenant_id = core_registry.current_tenant_id() AND core_registry.is_authorized_site(site_id));

DROP POLICY IF EXISTS optimization_demand_evaluations_optimization_insert ON core_registry.optimization_demand_evaluations;
CREATE POLICY optimization_demand_evaluations_optimization_insert ON core_registry.optimization_demand_evaluations
  FOR INSERT TO optimization_runtime
  WITH CHECK (tenant_id = core_registry.current_tenant_id() AND core_registry.is_authorized_site(site_id));

DROP POLICY IF EXISTS optimization_demand_evaluations_mv_select ON core_registry.optimization_demand_evaluations;
CREATE POLICY optimization_demand_evaluations_mv_select ON core_registry.optimization_demand_evaluations
  FOR SELECT TO mv_runtime
  USING (tenant_id = core_registry.current_tenant_id() AND core_registry.is_authorized_site(site_id));

DROP POLICY IF EXISTS optimization_demand_evaluations_runtime_select ON core_registry.optimization_demand_evaluations;
CREATE POLICY optimization_demand_evaluations_runtime_select ON core_registry.optimization_demand_evaluations
  FOR SELECT TO s1_core_runtime
  USING (tenant_id = core_registry.current_tenant_id() AND core_registry.is_authorized_site(site_id));

DROP POLICY IF EXISTS optimization_demand_evaluations_read_port ON core_registry.optimization_demand_evaluations;
CREATE POLICY optimization_demand_evaluations_read_port ON core_registry.optimization_demand_evaluations
  FOR SELECT TO core_registry_read_port
  USING (tenant_id = core_registry.current_tenant_id());

REVOKE ALL ON core_registry.optimization_demand_evaluations FROM PUBLIC;
GRANT ALL ON core_registry.optimization_demand_evaluations TO s1_core_migrator;
GRANT SELECT, INSERT ON core_registry.optimization_demand_evaluations TO optimization_runtime;
GRANT SELECT ON core_registry.optimization_demand_evaluations TO mv_runtime, s1_core_runtime, core_registry_read_port;

-- Allow optimization_runtime to read active tariff periods and calendar holiday overrides for demand pricing.
DROP POLICY IF EXISTS tariff_periods_optimization_select ON core_registry.tariff_periods;
CREATE POLICY tariff_periods_optimization_select ON core_registry.tariff_periods
  FOR SELECT TO optimization_runtime
  USING (tenant_id = core_registry.current_tenant_id() AND core_registry.is_authorized_site(site_id));

DROP POLICY IF EXISTS site_calendar_holidays_optimization_select ON core_registry.site_calendar_holidays;
CREATE POLICY site_calendar_holidays_optimization_select ON core_registry.site_calendar_holidays
  FOR SELECT TO optimization_runtime
  USING (tenant_id = core_registry.current_tenant_id() AND core_registry.is_authorized_site(site_id));

GRANT SELECT ON core_registry.tariff_periods, core_registry.site_calendar_holidays TO optimization_runtime;

RESET ROLE;

COMMIT;
