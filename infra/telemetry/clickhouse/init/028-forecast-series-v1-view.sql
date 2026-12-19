-- Expose a read-only contract view over analytics.forecast_series so optimization-service
-- can evaluate 24-hour SITE_LOAD demand alerts without crossing the table ownership boundary.
CREATE OR REPLACE VIEW analytics.forecast_series_v1 AS
SELECT
  forecast_id,
  tenant_id,
  site_id,
  subject_type,
  subject_id,
  target,
  forecast_job_id,
  forecast_snapshot_id,
  forecast_origin,
  forecast_for,
  horizon_minutes,
  value,
  unit,
  lower_bound,
  upper_bound,
  quantile,
  quality,
  generated_at
FROM analytics.forecast_series;

GRANT SELECT ON analytics.forecast_series_v1 TO optimization_service_reader;
