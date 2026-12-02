package metric

import (
	"context"
	"errors"
	"fmt"
	"testing"
)

func TestExpectedSkipReasonAndClassification(t *testing.T) {
	t.Parallel()

	cases := []struct {
		name string
		err  error
		want string
	}{
		{
			name: "strict quality direct",
			err:  ErrStrictQualityRejected,
			want: "STRICT_QUALITY_REJECTED",
		},
		{
			name: "strict quality wrapped persisted run",
			err:  fmt.Errorf("%w: persisted run inputs", ErrStrictQualityRejected),
			want: "STRICT_QUALITY_REJECTED",
		},
		{
			name: "no numeric observations wrapped",
			err:  fmt.Errorf("resolve metric dependency site_cooling: %w", ErrNoNumericObservations),
			want: "NO_ELIGIBLE_OBSERVATIONS",
		},
		{
			name: "empty point dependency wrapped",
			err:  fmt.Errorf("resolve metric dependency site_load: %w", ErrEmptyPointDependency),
			want: "EMPTY_POINT_DEPENDENCY",
		},
		{
			name: "missing metric dependency wrapped",
			err:  fmt.Errorf("resolve metric dependency upstream: %w", ErrMissingMetricDependency),
			want: "MISSING_METRIC_DEPENDENCY",
		},
		{
			name: "no active COP buckets",
			err:  ErrNoActiveCOPBuckets,
			want: "NO_ACTIVE_COP_BUCKETS",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			if got := ExpectedSkipReason(tc.err); got != tc.want {
				t.Fatalf("ExpectedSkipReason(%v) = %q, want %q", tc.err, got, tc.want)
			}
			if !IsExpectedSkipError(tc.err) {
				t.Fatalf("IsExpectedSkipError(%v) = false, want true", tc.err)
			}
		})
	}

	nonSkipCases := []struct {
		name string
		err  error
	}{
		{name: "nil error", err: nil},
		{name: "deadline exceeded", err: context.DeadlineExceeded},
		{name: "clickhouse 500 oom", err: errors.New("resolve metric dependency site_energy: metric ClickHouse query returned 500: MEMORY_LIMIT_EXCEEDED")},
		{name: "generic execution error", err: errors.New("metric run request is invalid")},
	}

	for _, tc := range nonSkipCases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			if got := ExpectedSkipReason(tc.err); got != "" {
				t.Fatalf("ExpectedSkipReason(%v) = %q, want empty", tc.err, got)
			}
			if IsExpectedSkipError(tc.err) {
				t.Fatalf("IsExpectedSkipError(%v) = true, want false", tc.err)
			}
		})
	}
}
