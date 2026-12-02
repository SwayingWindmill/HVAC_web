package metric

import "errors"

var (
	// ErrStrictQualityRejected signals that quality-eligible samples were incomplete for a STRICT quality policy binding.
	ErrStrictQualityRejected = errors.New("metric strict quality policy rejected inputs")
	// ErrNoActiveCOPBuckets signals that zero cooling/power buckets exceeded the standby deadband in the window.
	ErrNoActiveCOPBuckets = errors.New("COP window has no active cooling/power buckets above standby deadband")
)

// ExpectedSkipReason classifies metric errors caused by expected missing/low-quality telemetry
// (such as standby windows or LOW_CONFIDENCE thermal intervals) rather than worker or DB failures.
func ExpectedSkipReason(err error) string {
	switch {
	case errors.Is(err, ErrStrictQualityRejected):
		return "STRICT_QUALITY_REJECTED"
	case errors.Is(err, ErrNoNumericObservations):
		return "NO_ELIGIBLE_OBSERVATIONS"
	case errors.Is(err, ErrEmptyPointDependency):
		return "EMPTY_POINT_DEPENDENCY"
	case errors.Is(err, ErrMissingMetricDependency):
		return "MISSING_METRIC_DEPENDENCY"
	case errors.Is(err, ErrNoActiveCOPBuckets):
		return "NO_ACTIVE_COP_BUCKETS"
	default:
		return ""
	}
}

// IsExpectedSkipError reports whether err reflects an expected empty/low-quality calculation window.
func IsExpectedSkipError(err error) bool {
	return ExpectedSkipReason(err) != ""
}
