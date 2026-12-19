\set ON_ERROR_STOP on

-- Savings candidate command adoption ledger (ADR 0021): records commands dispatched from
-- optimization recommendations, staging stops, auxiliary targets, demand shaving, or automated
-- closed-loop optimization so mv-service can reconcile command completion and adopt executed
-- commands into savings_measures without browser involvement or direct command_runtime SQL access.
BEGIN;

SET LOCAL ROLE s1_core_migrator;

CREATE TABLE IF NOT EXISTS core_registry.savings_candidate_dispatches (
  tenant_id uuid NOT NULL CHECK (core_registry.is_uuid_v7(tenant_id)),
  site_id uuid NOT NULL CHECK (core_registry.is_uuid_v7(site_id)),
  command_intent_id uuid NOT NULL,
  candidate_source text NOT NULL CHECK (candidate_source IN (
    'SUPPLY_SETPOINT', 'AUXILIARY_TARGET', 'STAGING_STOP', 'AUTO_CONTROL', 'DEMAND_SHAVING'
  )),
  candidate_ref text NOT NULL CHECK (length(btrim(candidate_ref)) BETWEEN 1 AND 200),
  measure_name text NOT NULL CHECK (length(btrim(measure_name)) BETWEEN 1 AND 100),
  measure_kind text NOT NULL CHECK (measure_kind IN (
    'SETPOINT_RESET', 'CONTROL_SEQUENCE', 'EQUIPMENT_RETROFIT', 'OPERATING_SCHEDULE', 'OTHER'
  )),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 2000),
  evidence text NOT NULL DEFAULT '' CHECK (length(evidence) <= 200),
  boundary_device_id uuid,
  actor_id uuid NOT NULL,
  adoption_status text NOT NULL DEFAULT 'PENDING_COMMAND' CHECK (adoption_status IN (
    'PENDING_COMMAND', 'ADOPTED', 'JOINED_ACTIVE_MEASURE', 'COMMAND_FAILED'
  )),
  adopted_measure_id uuid,
  failure_reason text,
  command_executed_at timestamptz,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, site_id, command_intent_id),
  FOREIGN KEY (tenant_id, site_id) REFERENCES core_registry.sites(tenant_id, id),
  CHECK (updated_at >= created_at)
);

COMMENT ON TABLE core_registry.savings_candidate_dispatches IS '记录由优化建议、减台评估或闭环自动优化下发且等待核实采纳的控制指令，供节能核验服务异步对账并自动写入措施台账。';

CREATE INDEX IF NOT EXISTS savings_candidate_dispatches_pending_idx
  ON core_registry.savings_candidate_dispatches (created_at ASC, command_intent_id ASC)
  WHERE adoption_status = 'PENDING_COMMAND';

ALTER TABLE core_registry.savings_candidate_dispatches ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_registry.savings_candidate_dispatches FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS savings_candidate_dispatches_migrator_all ON core_registry.savings_candidate_dispatches;
CREATE POLICY savings_candidate_dispatches_migrator_all ON core_registry.savings_candidate_dispatches
  FOR ALL TO s1_core_migrator USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS savings_candidate_dispatches_mv_scope ON core_registry.savings_candidate_dispatches;
CREATE POLICY savings_candidate_dispatches_mv_scope ON core_registry.savings_candidate_dispatches
  FOR ALL TO mv_runtime
  USING (tenant_id = core_registry.current_tenant_id() AND core_registry.is_authorized_site(site_id))
  WITH CHECK (tenant_id = core_registry.current_tenant_id() AND core_registry.is_authorized_site(site_id));

DROP POLICY IF EXISTS savings_candidate_dispatches_mv_poll ON core_registry.savings_candidate_dispatches;
CREATE POLICY savings_candidate_dispatches_mv_poll ON core_registry.savings_candidate_dispatches
  FOR SELECT TO mv_runtime
  USING (adoption_status = 'PENDING_COMMAND');

REVOKE ALL ON core_registry.savings_candidate_dispatches FROM PUBLIC;
GRANT ALL ON core_registry.savings_candidate_dispatches TO s1_core_migrator;
GRANT SELECT, INSERT, UPDATE ON core_registry.savings_candidate_dispatches TO mv_runtime;

RESET ROLE;

COMMIT;
