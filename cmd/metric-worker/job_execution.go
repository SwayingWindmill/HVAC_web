package main

import (
	"log/slog"

	"github.com/quanlaihe/hvac-web/libs/observability"
	"github.com/quanlaihe/hvac-web/modules/metric/pkg/metric"
)

// classifyMetricExecutionResult turns expected empty/low-confidence metric windows into
// terminal skipped outputs instead of retrying into DEAD alerts, while preserving real failures.
func classifyMetricExecutionResult(bindingID string, period metric.Period, result metric.Result, err error) (map[string]any, string, bool, error) {
	if err != nil {
		if reason := metric.ExpectedSkipReason(err); reason != "" {
			return map[string]any{
				"bindingId":   bindingID,
				"periodStart": period.Start,
				"periodEnd":   period.End,
				"skipped":     true,
				"skipReason":  reason,
			}, "", false, nil
		}
		return nil, "METRIC_EXECUTION_FAILED", true, err
	}
	return map[string]any{
		"bindingId":   bindingID,
		"runId":       result.RunID,
		"resultId":    result.ResultID,
		"periodStart": period.Start,
		"periodEnd":   period.End,
	}, "", false, nil
}

// recordMetricJobCompleted emits completion or skip metrics and structured logs for a finished job.
func recordMetricJobCompleted(telemetry *observability.Runtime, logger *slog.Logger, job metric.SchedulerJob, output map[string]any) {
	skipReason, _ := output["skipReason"].(string)
	if skipReason != "" {
		recordMetricWorkerResult(telemetry, "skipped")
		if telemetry != nil && telemetry.Metrics != nil {
			_ = telemetry.Metrics.AddCounter("job_succeeded_total", "Succeeded durable Jobs.", map[string]string{"job_type": job.JobType}, 1)
			_ = telemetry.Metrics.AddCounter("hvac_metric_worker_skipped_total", "Metric Jobs skipped due to expected data quality or empty window.", map[string]string{"job_type": job.JobType, "reason": skipReason}, 1)
		}
		if logger != nil {
			logger.Info("metric_job_skipped", "job_id", job.JobID, "job_type", job.JobType, "attempt_no", job.AttemptNo, "skip_reason", skipReason, "trace_id", job.TraceID)
		}
		return
	}
	recordMetricWorkerResult(telemetry, "succeeded")
	if telemetry != nil && telemetry.Metrics != nil {
		_ = telemetry.Metrics.AddCounter("job_succeeded_total", "Succeeded durable Jobs.", map[string]string{"job_type": job.JobType}, 1)
	}
	if logger != nil {
		logger.Info("metric_job_succeeded", "job_id", job.JobID, "job_type", job.JobType, "attempt_no", job.AttemptNo, "trace_id", job.TraceID)
	}
}
