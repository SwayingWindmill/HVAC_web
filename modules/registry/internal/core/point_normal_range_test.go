package core

import (
	"errors"
	"math"
	"testing"
)

func TestPointMutationNormalRangeIsNumericAndOrdered(t *testing.T) {
	t.Parallel()
	value := func(v float64) *float64 { return &v }
	base := PointMutation{
		SiteID:            testSiteA1,
		ReportingDeviceID: testDeviceA1,
		PointCode:         "supply_water_temperature",
		SourceKey:         "btu_meter.supply_water_temperature",
		DisplayName:       "冷冻水供水温度",
		PointType:         "TELEMETRY",
		ValueType:         "NUMBER",
		Unit:              "Cel",
		SampleIntervalMS:  1000,
		PublishIntervalMS: 5000,
		StaleAfterMS:      15000,
		SourceMetadata:    map[string]any{},
		Status:            "ACTIVE",
		Meta:              MutationMeta{IdempotencyKey: "k-normal-range-0001", Reason: "set normal range"},
	}

	cases := []struct {
		name      string
		valueType string
		min, max  *float64
		valid     bool
	}{
		{name: "no range", valueType: "NUMBER", valid: true},
		{name: "both limits", valueType: "NUMBER", min: value(6.5), max: value(8), valid: true},
		{name: "upper only", valueType: "NUMBER", max: value(95), valid: true},
		{name: "lower only", valueType: "NUMBER", min: value(-5), valid: true},
		{name: "lower above upper", valueType: "NUMBER", min: value(8), max: value(6.5)},
		{name: "equal limits", valueType: "NUMBER", min: value(7), max: value(7)},
		{name: "not a number", valueType: "NUMBER", min: value(math.NaN())},
		{name: "infinite", valueType: "NUMBER", max: value(math.Inf(1))},
		{name: "boolean point", valueType: "BOOLEAN", max: value(1)},
	}
	for _, tc := range cases {
		input := base
		input.ValueType = tc.valueType
		input.NormalMin, input.NormalMax = tc.min, tc.max
		err := input.Validate()
		if tc.valid && err != nil {
			t.Errorf("%s: expected valid, got %v", tc.name, err)
		}
		if !tc.valid && !errors.Is(err, ErrInvalidMutation) {
			t.Errorf("%s: expected ErrInvalidMutation, got %v", tc.name, err)
		}
	}
}
