-- Site commissioning doctor inspections: persist 24-hour cross-sensor
-- physical sanity checks, findings, and trigger metadata per site.
\set ON_ERROR_STOP on

BEGIN;

SET LOCAL ROLE s1_core_migrator;

CREATE TABLE IF NOT EXISTS core_registry.site_commissioning_inspections (
  id uuid PRIMARY KEY CHECK (core_registry.is_uuid_v7(id)),
  tenant_id uuid NOT NULL CHECK (core_registry.is_uuid_v7(tenant_id)),
  site_id uuid NOT NULL CHECK (core_registry.is_uuid_v7(site_id)),
  window_from timestamptz NOT NULL,
  window_to timestamptz NOT NULL,
  overall_status text NOT NULL CHECK (overall_status IN ('PASS', 'WARN', 'FAIL', 'INSUFFICIENT_ACTIVITY')),
  checks jsonb NOT NULL CHECK (jsonb_typeof(checks) = 'array'),
  created_by uuid,
  created_at timestamptz NOT NULL,
  FOREIGN KEY (tenant_id, site_id) REFERENCES core_registry.sites(tenant_id, id),
  CHECK (window_to > window_from)
);

CREATE INDEX IF NOT EXISTS site_commissioning_inspections_site_created_idx
  ON core_registry.site_commissioning_inspections (tenant_id, site_id, created_at DESC, id DESC);

COMMENT ON TABLE core_registry.site_commissioning_inspections IS '站点调试体检自检结果记录，保存近24小时跨传感器物理交叉核验状态、异常明细与触发信息。';

ALTER TABLE core_registry.site_commissioning_inspections ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_registry.site_commissioning_inspections FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS site_commissioning_inspections_runtime_select ON core_registry.site_commissioning_inspections;
CREATE POLICY site_commissioning_inspections_runtime_select
  ON core_registry.site_commissioning_inspections
  FOR SELECT TO fdd_runtime
  USING (tenant_id = core_registry.current_tenant_id() AND core_registry.is_authorized_site(site_id));

DROP POLICY IF EXISTS site_commissioning_inspections_runtime_insert ON core_registry.site_commissioning_inspections;
CREATE POLICY site_commissioning_inspections_runtime_insert
  ON core_registry.site_commissioning_inspections
  FOR INSERT TO fdd_runtime
  WITH CHECK (tenant_id = core_registry.current_tenant_id() AND core_registry.is_authorized_site(site_id));

DROP POLICY IF EXISTS site_commissioning_inspections_core_scope ON core_registry.site_commissioning_inspections;
CREATE POLICY site_commissioning_inspections_core_scope
  ON core_registry.site_commissioning_inspections
  FOR SELECT TO s1_core_runtime
  USING (tenant_id = core_registry.current_tenant_id() AND core_registry.is_authorized_site(site_id));

DROP POLICY IF EXISTS site_commissioning_inspections_read_port ON core_registry.site_commissioning_inspections;
CREATE POLICY site_commissioning_inspections_read_port
  ON core_registry.site_commissioning_inspections
  FOR SELECT TO core_registry_read_port
  USING (tenant_id = core_registry.current_tenant_id() AND core_registry.is_authorized_site(site_id));

REVOKE ALL ON core_registry.site_commissioning_inspections FROM PUBLIC;
GRANT SELECT, INSERT ON core_registry.site_commissioning_inspections TO fdd_runtime;
GRANT SELECT ON core_registry.site_commissioning_inspections TO s1_core_runtime, core_registry_read_port;

RESET ROLE;
COMMIT;
