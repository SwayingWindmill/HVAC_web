-- Support stopped-branch bypass mixing diagnostics: persist structured diagnostic
-- detail on FDD findings and allow STOPPED_BRANCH_BYPASS_MIXING rule revisions
-- with JSON rule parameters.
BEGIN;

SET LOCAL ROLE s1_core_migrator;

ALTER TABLE core_registry.fdd_findings
  ADD COLUMN IF NOT EXISTS diagnostic_detail jsonb
    CHECK (diagnostic_detail IS NULL OR jsonb_typeof(diagnostic_detail) = 'object');

ALTER TABLE core_registry.fdd_rule_revisions
  DROP CONSTRAINT IF EXISTS fdd_rule_revisions_rule_code_check;

ALTER TABLE core_registry.fdd_rule_revisions
  ADD CONSTRAINT fdd_rule_revisions_rule_code_check
    CHECK (rule_code IN ('CHILLED_WATER_LOW_DELTA_T', 'STOPPED_BRANCH_BYPASS_MIXING'));

ALTER TABLE core_registry.fdd_rule_revisions
  ADD COLUMN IF NOT EXISTS rule_parameters jsonb NOT NULL
    DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(rule_parameters) = 'object');

GRANT SELECT (diagnostic_detail) ON core_registry.fdd_findings TO fdd_runtime, s1_core_runtime, report_runtime;
GRANT INSERT (diagnostic_detail) ON core_registry.fdd_findings TO fdd_runtime;
GRANT UPDATE (diagnostic_detail) ON core_registry.fdd_findings TO fdd_runtime;
GRANT SELECT (rule_parameters) ON core_registry.fdd_rule_revisions TO fdd_runtime;

RESET ROLE;
COMMIT;
