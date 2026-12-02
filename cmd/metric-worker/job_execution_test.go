package main

import (
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/quanlaihe/hvac-web/libs/observability"
	"github.com/quanlaihe/hvac-web/modules/metric/pkg/metric"
)

func TestClassifyMetricExecutionResult(t *testing.T) {
	t.Parallel()

	period := metric.Period{
		Start: time.Date(2026, 12, 1, 4, 0, 0, 0, time.UTC),
		End:   time.Date(2026, 12, 1, 5, 0, 0, 0, time.UTC),
	}
	bindingID := "01a14000-7500-7000-8000-000000000008"

	skipCases := []struct {
		name       string
		err        error
		wantReason string
	}{
		{
			name:       "wrapped ErrNoNumericObservations",
			err:        fmt.Errorf("resolve metric dependency site_cooling: %w", metric.ErrNoNumericObservations),
			wantReason: "NO_ELIGIBLE_OBSERVATIONS",
		},
		{
			name:       "ErrStrictQualityRejected",
			err:        metric.ErrStrictQualityRejected,
			wantReason: "STRICT_QUALITY_REJECTED",
		},
		{
			name:       "ErrNoActiveCOPBuckets",
			err:        metric.ErrNoActiveCOPBuckets,
			wantReason: "NO_ACTIVE_COP_BUCKETS",
		},
	}

	for _, tc := range skipCases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			output, errCode, retryable, outErr := classifyMetricExecutionResult(bindingID, period, metric.Result{}, tc.err)
			if outErr != nil || errCode != "" || retryable {
				t.Fatalf("got (errCode=%q, retryable=%v, err=%v), want terminal skip", errCode, retryable, outErr)
			}
			if skipped, _ := output["skipped"].(bool); !skipped {
				t.Fatalf("expected output[skipped]=true, got %+v", output)
			}
			if gotReason, _ := output["skipReason"].(string); gotReason != tc.wantReason {
				t.Fatalf("skipReason = %q, want %q", gotReason, tc.wantReason)
			}
			if output["bindingId"] != bindingID {
				t.Fatalf("bindingId = %v, want %s", output["bindingId"], bindingID)
			}
		})
	}

	t.Run("real clickhouse failure stays retryable error", func(t *testing.T) {
		t.Parallel()
		chErr := errors.New("resolve metric dependency site_energy: metric ClickHouse query returned 500: MEMORY_LIMIT_EXCEEDED")
		output, errCode, retryable, outErr := classifyMetricExecutionResult(bindingID, period, metric.Result{}, chErr)
		if output != nil || errCode != "METRIC_EXECUTION_FAILED" || !retryable || !errors.Is(outErr, chErr) {
			t.Fatalf("got (output=%v, errCode=%q, retryable=%v, err=%v), want retryable METRIC_EXECUTION_FAILED", output, errCode, retryable, outErr)
		}
	})

	t.Run("normal execution result", func(t *testing.T) {
		t.Parallel()
		res := metric.Result{RunID: "run-1", ResultID: "res-1"}
		output, errCode, retryable, outErr := classifyMetricExecutionResult(bindingID, period, res, nil)
		if outErr != nil || errCode != "" || retryable {
			t.Fatalf("got (errCode=%q, retryable=%v, err=%v), want nil error", errCode, retryable, outErr)
		}
		if output["runId"] != "run-1" || output["resultId"] != "res-1" {
			t.Fatalf("unexpected normal output: %+v", output)
		}
		if _, hasSkip := output["skipped"]; hasSkip {
			t.Fatalf("normal output should not set skipped: %+v", output)
		}
	})
}

func TestRecordMetricJobCompletedEmitsSkipAndSuccessTelemetry(t *testing.T) {
	telemetry := observability.NewRuntime(observability.RuntimeConfig{Service: "metric-worker"})
	var logs syncBuffer
	logger := observability.NewJSONLogger(&logs, slog.LevelInfo)

	skippedJob := metric.SchedulerJob{
		JobID:     "job-skip-1",
		JobType:   "METRIC_WINDOW_CALC",
		AttemptNo: 1,
		TraceID:   "trace-skip",
	}
	recordMetricJobCompleted(telemetry, logger, skippedJob, map[string]any{
		"skipped":    true,
		"skipReason": "NO_ELIGIBLE_OBSERVATIONS",
	})

	okJob := metric.SchedulerJob{
		JobID:     "job-ok-1",
		JobType:   "METRIC_WINDOW_CALC",
		AttemptNo: 1,
		TraceID:   "trace-ok",
	}
	recordMetricJobCompleted(telemetry, logger, okJob, map[string]any{
		"runId":    "run-1",
		"resultId": "res-1",
	})

	rec := httptest.NewRecorder()
	telemetry.Metrics.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/metrics", nil))
	body := rec.Body.String()

	for _, want := range []string{
		`hvac_metric_worker_runs_total{result="skipped"} 1`,
		`hvac_metric_worker_runs_total{result="succeeded"} 1`,
		`hvac_metric_worker_skipped_total{job_type="METRIC_WINDOW_CALC",reason="NO_ELIGIBLE_OBSERVATIONS"} 1`,
		`job_succeeded_total{job_type="METRIC_WINDOW_CALC"} 2`,
	} {
		if !strings.Contains(body, want) {
			t.Fatalf("prometheus metrics missing %q:\n%s", want, body)
		}
	}
	if strings.Contains(body, "job_dead_total") {
		t.Fatalf("expected no job_dead_total metric on skipped/succeeded completion:\n%s", body)
	}

	logOut := logs.String()
	if !strings.Contains(logOut, `"msg":"metric_job_skipped"`) || !strings.Contains(logOut, `"skip_reason":"NO_ELIGIBLE_OBSERVATIONS"`) {
		t.Fatalf("expected metric_job_skipped log, got:\n%s", logOut)
	}
	if !strings.Contains(logOut, `"msg":"metric_job_succeeded"`) {
		t.Fatalf("expected metric_job_succeeded log, got:\n%s", logOut)
	}
}
