/*
  点位正常范围：
  1. 在 core_registry.telemetry_points 增加 normal_min / normal_max（正常下限 / 上限，可只填一个），单位与点位 unit 相同
  2. 只有数值型（value_type = 'NUMBER'）点位可以填；两个都填时下限必须小于上限
  页面用它在读数旁画正常范围条；不填就不画，绝不按经验值补。
*/
\set ON_ERROR_STOP on

BEGIN;

SET LOCAL ROLE s1_core_migrator;

ALTER TABLE core_registry.telemetry_points
  ADD COLUMN IF NOT EXISTS normal_min double precision NULL,
  ADD COLUMN IF NOT EXISTS normal_max double precision NULL;

ALTER TABLE core_registry.telemetry_points
  DROP CONSTRAINT IF EXISTS telemetry_points_normal_range_check;
ALTER TABLE core_registry.telemetry_points
  ADD CONSTRAINT telemetry_points_normal_range_check CHECK (
    (normal_min IS NULL AND normal_max IS NULL)
    OR (
      value_type = 'NUMBER'
      AND (normal_min IS NULL OR normal_max IS NULL OR normal_min < normal_max)
    )
  );

COMMENT ON COLUMN core_registry.telemetry_points.normal_min IS '正常范围下限（与点位单位相同）；为空表示不设下限';
COMMENT ON COLUMN core_registry.telemetry_points.normal_max IS '正常范围上限（与点位单位相同）；为空表示不设上限';

COMMIT;
