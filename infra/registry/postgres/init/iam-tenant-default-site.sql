\set ON_ERROR_STOP on

BEGIN;

SET LOCAL ROLE s1_iam_migrator;

ALTER TABLE iam.tenants
  ADD COLUMN IF NOT EXISTS default_site_id uuid
    CHECK (default_site_id IS NULL OR iam.is_uuid_v7(default_site_id));

COMMENT ON COLUMN iam.tenants.default_site_id IS '组织默认站点标识，成员首次登录或未选择站点且对该站点有权限时优先进入。';

GRANT UPDATE (default_site_id) ON iam.tenants TO s1_iam_admin;

RESET ROLE;

GRANT USAGE ON SCHEMA core_registry TO s1_iam_admin;
GRANT SELECT ON core_registry.sites_v1 TO s1_iam_admin;

COMMIT;
