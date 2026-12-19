\set ON_ERROR_STOP on

BEGIN;

SET LOCAL ROLE s1_core_migrator;

CREATE TABLE IF NOT EXISTS core_registry.savings_monthly_demand_results (
  tenant_id uuid NOT NULL CHECK (core_registry.is_uuid_v7(tenant_id)),
  site_id uuid NOT NULL CHECK (core_registry.is_uuid_v7(site_id)),
  billing_month text NOT NULL CHECK (billing_month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  billing_mode text NOT NULL CHECK (billing_mode IN ('NONE','MONTHLY_MAX_KW','TOU_PERIOD_MAX_KW')),
  counterfactual_peak_kw double precision NOT NULL CHECK (counterfactual_peak_kw >= 0),
  target_ceiling_kw double precision NOT NULL CHECK (target_ceiling_kw >= 0),
  actual_billed_peak_kw double precision NOT NULL CHECK (actual_billed_peak_kw >= 0),
  avoided_demand_kw double precision NOT NULL CHECK (avoided_demand_kw >= 0),
  demand_rate_per_kw double precision NOT NULL CHECK (demand_rate_per_kw >= 0),
  avoided_demand_cost_cny double precision NOT NULL CHECK (avoided_demand_cost_cny >= 0),
  verified_shaving_commands integer NOT NULL CHECK (verified_shaving_commands >= 0),
  verified_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, site_id, billing_month),
  FOREIGN KEY (tenant_id, site_id) REFERENCES core_registry.sites(tenant_id, id)
);

COMMENT ON TABLE core_registry.savings_monthly_demand_results IS '站点月度需量削峰核证结果表，记录反事实需量峰值、目标上限、实际计费峰值、核证削减需量与节省需量电费。';

ALTER TABLE core_registry.savings_monthly_demand_results ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_registry.savings_monthly_demand_results FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS savings_monthly_demand_results_migrator_all ON core_registry.savings_monthly_demand_results;
CREATE POLICY savings_monthly_demand_results_migrator_all ON core_registry.savings_monthly_demand_results
  FOR ALL TO s1_core_migrator USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS savings_monthly_demand_results_mv_scope ON core_registry.savings_monthly_demand_results;
CREATE POLICY savings_monthly_demand_results_mv_scope ON core_registry.savings_monthly_demand_results
  FOR ALL TO mv_runtime
  USING (tenant_id = core_registry.current_tenant_id() AND core_registry.is_authorized_site(site_id))
  WITH CHECK (tenant_id = core_registry.current_tenant_id() AND core_registry.is_authorized_site(site_id));

DROP POLICY IF EXISTS savings_monthly_demand_results_runtime_select ON core_registry.savings_monthly_demand_results;
CREATE POLICY savings_monthly_demand_results_runtime_select ON core_registry.savings_monthly_demand_results
  FOR SELECT TO s1_core_runtime
  USING (tenant_id = core_registry.current_tenant_id() AND core_registry.is_authorized_site(site_id));

DROP POLICY IF EXISTS savings_monthly_demand_results_read_port ON core_registry.savings_monthly_demand_results;
CREATE POLICY savings_monthly_demand_results_read_port ON core_registry.savings_monthly_demand_results
  FOR SELECT TO core_registry_read_port
  USING (tenant_id = core_registry.current_tenant_id());

REVOKE ALL ON core_registry.savings_monthly_demand_results FROM PUBLIC;
GRANT ALL ON core_registry.savings_monthly_demand_results TO s1_core_migrator;
GRANT SELECT, INSERT, UPDATE ON core_registry.savings_monthly_demand_results TO mv_runtime;
GRANT SELECT ON core_registry.savings_monthly_demand_results TO s1_core_runtime, core_registry_read_port;

RESET ROLE;

COMMIT;
