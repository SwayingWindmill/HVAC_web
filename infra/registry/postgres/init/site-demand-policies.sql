\set ON_ERROR_STOP on

BEGIN;

SET LOCAL ROLE s1_core_migrator;

CREATE TABLE IF NOT EXISTS core_registry.site_demand_policies (
  tenant_id uuid NOT NULL CHECK (core_registry.is_uuid_v7(tenant_id)),
  site_id uuid NOT NULL CHECK (core_registry.is_uuid_v7(site_id)),
  enabled boolean NOT NULL DEFAULT false,
  billing_mode text NOT NULL DEFAULT 'NONE'
    CHECK (billing_mode IN ('NONE', 'MONTHLY_MAX_KW', 'TOU_PERIOD_MAX_KW')),
  monthly_demand_rate_per_kw numeric(12,4) NOT NULL DEFAULT 0
    CHECK (monthly_demand_rate_per_kw >= 0),
  contract_demand_kw numeric(12,2)
    CHECK (contract_demand_kw IS NULL OR contract_demand_kw > 0),
  target_demand_kw numeric(12,2) NOT NULL DEFAULT 0
    CHECK (target_demand_kw >= 0),
  warning_share numeric(5,4) NOT NULL DEFAULT 0.90
    CHECK (warning_share > 0 AND warning_share <= 1),
  stagger_start_interval_minutes integer NOT NULL DEFAULT 15
    CHECK (stagger_start_interval_minutes >= 0 AND stagger_start_interval_minutes <= 120),
  note text NOT NULL DEFAULT ''
    CHECK (char_length(note) <= 1000),
  revision bigint NOT NULL DEFAULT 1
    CHECK (revision >= 1),
  updated_by uuid NOT NULL CHECK (core_registry.is_uuid_v7(updated_by)),
  updated_by_display text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, site_id),
  FOREIGN KEY (tenant_id) REFERENCES iam.tenants(id),
  FOREIGN KEY (tenant_id, site_id) REFERENCES core_registry.sites(tenant_id, id),
  CHECK (contract_demand_kw IS NULL OR target_demand_kw <= contract_demand_kw),
  CHECK (updated_at >= created_at)
);

COMMENT ON TABLE core_registry.site_demand_policies IS '站点需量控制策略表，记录两部制电价需量计费模式、合同需量上限、目标需量、预警比例与错峰启动间隔。';

ALTER TABLE core_registry.registry_audit_facts
  DROP CONSTRAINT IF EXISTS registry_audit_facts_resource_type_check;
ALTER TABLE core_registry.registry_audit_facts
  ADD CONSTRAINT registry_audit_facts_resource_type_check
  CHECK (resource_type IN (
    'SITE', 'SPACE', 'ASSET', 'DEVICE', 'SENSOR', 'POINT', 'BINDING',
    'TEMPLATE_REVISION', 'TEMPLATE_ASSIGNMENT', 'IMPORT', 'RETIREMENT',
    'OPERATING_SCHEDULE', 'OPERATING_EXCEPTION',
    'MONTHLY_ELECTRICITY_BUDGET', 'UTILITY_BILL',
    'SITE_CONTROL_STATE', 'ASSET_CONTROL_LOCK', 'AUTO_CONTROL_LEASE',
    'SITE_DEMAND_POLICY'
  ));

ALTER TABLE core_registry.site_demand_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_registry.site_demand_policies FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS site_demand_policies_migrator_all ON core_registry.site_demand_policies;
CREATE POLICY site_demand_policies_migrator_all ON core_registry.site_demand_policies
  FOR ALL TO s1_core_migrator USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS site_demand_policies_writer_scope ON core_registry.site_demand_policies;
CREATE POLICY site_demand_policies_writer_scope ON core_registry.site_demand_policies
  FOR ALL TO s1_core_writer
  USING (tenant_id = core_registry.current_tenant_id() AND core_registry.is_authorized_site(site_id))
  WITH CHECK (tenant_id = core_registry.current_tenant_id() AND core_registry.is_authorized_site(site_id));

DROP POLICY IF EXISTS site_demand_policies_runtime_scope ON core_registry.site_demand_policies;
CREATE POLICY site_demand_policies_runtime_scope ON core_registry.site_demand_policies
  FOR SELECT TO s1_core_runtime
  USING (tenant_id = core_registry.current_tenant_id() AND core_registry.is_authorized_site(site_id));

DROP POLICY IF EXISTS site_demand_policies_read_port ON core_registry.site_demand_policies;
CREATE POLICY site_demand_policies_read_port ON core_registry.site_demand_policies
  FOR SELECT TO core_registry_read_port
  USING (tenant_id = core_registry.current_tenant_id());

DROP POLICY IF EXISTS site_demand_policies_optimization_scope ON core_registry.site_demand_policies;
CREATE POLICY site_demand_policies_optimization_scope ON core_registry.site_demand_policies
  FOR SELECT TO optimization_runtime
  USING (tenant_id = core_registry.current_tenant_id() AND core_registry.is_authorized_site(site_id));

DROP POLICY IF EXISTS site_demand_policies_forecast_scope ON core_registry.site_demand_policies;
CREATE POLICY site_demand_policies_forecast_scope ON core_registry.site_demand_policies
  FOR SELECT TO forecast_runtime
  USING (tenant_id = core_registry.current_tenant_id() AND core_registry.is_authorized_site(site_id));

DROP POLICY IF EXISTS site_demand_policies_mv_scope ON core_registry.site_demand_policies;
CREATE POLICY site_demand_policies_mv_scope ON core_registry.site_demand_policies
  FOR SELECT TO mv_runtime
  USING (tenant_id = core_registry.current_tenant_id() AND core_registry.is_authorized_site(site_id));

REVOKE ALL ON core_registry.site_demand_policies FROM PUBLIC;
GRANT ALL ON core_registry.site_demand_policies TO s1_core_migrator;
GRANT SELECT, INSERT, UPDATE ON core_registry.site_demand_policies TO s1_core_writer;
GRANT SELECT ON core_registry.site_demand_policies TO s1_core_runtime, core_registry_read_port, optimization_runtime, forecast_runtime, mv_runtime;

RESET ROLE;

COMMIT;
