package tariffmodel

import (
	"math"
	"testing"
	"time"
)

func demandFloatPtr(v float64) *float64 { return &v }

func TestComputeEffectiveDemandCeiling(t *testing.T) {
	tests := []struct {
		name     string
		policy   SiteDemandPolicy
		peakKW   float64
		wantCeil float64
		wantWarn float64
		wantBrch bool
	}{
		{
			name:     "below target without contract cap",
			policy:   SiteDemandPolicy{Enabled: true, TargetDemandKW: 1000, WarningShare: 0.90},
			peakKW:   850,
			wantCeil: 1000,
			wantWarn: 900,
			wantBrch: false,
		},
		{
			name:     "ratchets up to metered billed peak below contract",
			policy:   SiteDemandPolicy{Enabled: true, TargetDemandKW: 1000, ContractDemandKW: demandFloatPtr(1200), WarningShare: 0.90},
			peakKW:   1100,
			wantCeil: 1100,
			wantWarn: 990,
			wantBrch: false,
		},
		{
			name:     "capped at contract demand and flags breach when exceeded",
			policy:   SiteDemandPolicy{Enabled: true, TargetDemandKW: 1000, ContractDemandKW: demandFloatPtr(1200), WarningShare: 0.85},
			peakKW:   1260,
			wantCeil: 1200,
			wantWarn: 1020,
			wantBrch: true,
		},
		{
			name:     "target above contract is capped at contract without breach",
			policy:   SiteDemandPolicy{Enabled: true, TargetDemandKW: 1350, ContractDemandKW: demandFloatPtr(1200), WarningShare: 0.90},
			peakKW:   900,
			wantCeil: 1200,
			wantWarn: 1080,
			wantBrch: false,
		},
		{
			name:     "zero contract demand ignored",
			policy:   SiteDemandPolicy{Enabled: true, TargetDemandKW: 750, ContractDemandKW: demandFloatPtr(0), WarningShare: 0.80},
			peakKW:   820,
			wantCeil: 820,
			wantWarn: 656,
			wantBrch: false,
		},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got := ComputeEffectiveDemandCeiling(tc.policy, tc.peakKW)
			if math.Abs(got.EffectiveCeilingKW-tc.wantCeil) > 1e-9 || math.Abs(got.WarningThresholdKW-tc.wantWarn) > 1e-9 || got.ContractBreached != tc.wantBrch {
				t.Fatalf("ComputeEffectiveDemandCeiling() = %+v, want ceil=%v warn=%v breached=%v", got, tc.wantCeil, tc.wantWarn, tc.wantBrch)
			}
		})
	}
}

func TestMarginalDemandRateAt(t *testing.T) {
	shanghai := mustLocation(t, "Asia/Shanghai")
	periods := []Period{
		{Code: PeriodValley, DayType: DayTypeWeekday, StartMinute: 0, EndMinute: 480, DemandRatePerKW: 0},
		{Code: PeriodPeak, DayType: DayTypeWeekday, StartMinute: 480, EndMinute: 1440, DemandRatePerKW: 42.5},
		{Code: PeriodFlat, DayType: DayTypeWeekend, StartMinute: 0, EndMinute: 1440, DemandRatePerKW: 12.0},
		{Code: PeriodDeepValley, DayType: DayTypeHoliday, StartMinute: 0, EndMinute: 1440, DemandRatePerKW: 0},
	}
	holidays := map[string]string{"2026-10-01": DayTypeHoliday}

	weekdayPeak := time.Date(2026, 10, 12, 10, 15, 0, 0, shanghai)
	weekdayValley := time.Date(2026, 10, 12, 3, 0, 0, 0, shanghai)
	holiday := time.Date(2026, 10, 1, 10, 15, 0, 0, shanghai)
	weekend := time.Date(2026, 10, 10, 14, 0, 0, 0, shanghai)

	disabled := SiteDemandPolicy{Enabled: false, BillingMode: DemandBillingMonthlyMaxKW, MonthlyDemandRatePerKW: 40}
	if got := MarginalDemandRateAt(weekdayPeak, disabled, periods, holidays); got != 0 {
		t.Fatalf("disabled marginal rate = %v, want 0", got)
	}
	nonePolicy := SiteDemandPolicy{Enabled: true, BillingMode: DemandBillingNone, MonthlyDemandRatePerKW: 40}
	if got := MarginalDemandRateAt(weekdayPeak, nonePolicy, periods, holidays); got != 0 {
		t.Fatalf("NONE marginal rate = %v, want 0", got)
	}
	monthly := SiteDemandPolicy{Enabled: true, BillingMode: DemandBillingMonthlyMaxKW, MonthlyDemandRatePerKW: 38.4}
	if got := MarginalDemandRateAt(weekdayValley, monthly, periods, holidays); got != 38.4 {
		t.Fatalf("MONTHLY_MAX_KW marginal rate = %v, want 38.4", got)
	}
	tou := SiteDemandPolicy{Enabled: true, BillingMode: DemandBillingTouPeriodMaxKW}
	if got := MarginalDemandRateAt(weekdayPeak, tou, periods, holidays); got != 42.5 {
		t.Fatalf("TOU weekday peak rate = %v, want 42.5", got)
	}
	if got := MarginalDemandRateAt(weekdayValley, tou, periods, holidays); got != 0 {
		t.Fatalf("TOU weekday valley rate = %v, want 0", got)
	}
	if got := MarginalDemandRateAt(holiday, tou, periods, holidays); got != 0 {
		t.Fatalf("TOU holiday rate = %v, want 0", got)
	}
	if got := MarginalDemandRateAt(weekend, tou, periods, holidays); got != 12.0 {
		t.Fatalf("TOU weekend rate = %v, want 12.0", got)
	}
}

func TestEvaluateMonthDemandMonthlyAndTOUWithFixedPoint(t *testing.T) {
	shanghai := mustLocation(t, "Asia/Shanghai")
	periods := []Period{
		{Code: PeriodValley, DayType: DayTypeWeekday, StartMinute: 0, EndMinute: 480, EnergyRatePerKWh: 0.3, DemandRatePerKW: 0},
		{Code: PeriodFlat, DayType: DayTypeWeekday, StartMinute: 480, EndMinute: 720, EnergyRatePerKWh: 0.7, DemandRatePerKW: 10.1},
		{Code: PeriodPeak, DayType: DayTypeWeekday, StartMinute: 720, EndMinute: 1440, EnergyRatePerKWh: 1.2, DemandRatePerKW: 32.2},
		{Code: PeriodValley, DayType: DayTypeWeekend, StartMinute: 0, EndMinute: 1440, EnergyRatePerKWh: 0.3, DemandRatePerKW: 0},
	}
	holidays := map[string]string{"2026-10-01": DayTypeHoliday}
	samples := []QuarterHourDemandSample{
		{BucketStart: time.Date(2026, 10, 1, 14, 0, 0, 0, shanghai).UTC(), AvgKW: 900.0},
		{BucketStart: time.Date(2026, 10, 12, 3, 0, 0, 0, shanghai).UTC(), AvgKW: 600.0},
		{BucketStart: time.Date(2026, 10, 12, 9, 0, 0, 0, shanghai).UTC(), AvgKW: 100.0},
		{BucketStart: time.Date(2026, 10, 12, 13, 0, 0, 0, shanghai).UTC(), AvgKW: 200.0},
		{BucketStart: time.Date(2026, 10, 12, 14, 15, 0, 0, shanghai).UTC(), AvgKW: 1000.0},
	}

	monthlyPolicy := SiteDemandPolicy{
		Enabled:                true,
		BillingMode:            DemandBillingMonthlyMaxKW,
		MonthlyDemandRatePerKW: 38.55,
		ContractDemandKW:       demandFloatPtr(950),
		TargetDemandKW:         800,
		WarningShare:           0.90,
	}
	monthly, err := EvaluateMonthDemand(samples, monthlyPolicy, shanghai, periods, holidays)
	if err != nil {
		t.Fatalf("EvaluateMonthDemand(monthly) err = %v", err)
	}
	if monthly.PeakKW != 1000.0 || monthly.PeakPeriodCode != PeriodPeak || monthly.DemandCharge.String() != "38550" {
		t.Fatalf("monthly summary = %+v, want peak=1000 PEAK charge=38550", monthly)
	}
	if !monthly.EffectiveCeiling.ContractBreached || monthly.EffectiveCeiling.EffectiveCeilingKW != 950 {
		t.Fatalf("monthly ceiling = %+v, want breached capped at 950", monthly.EffectiveCeiling)
	}

	touPolicy := SiteDemandPolicy{
		Enabled:          true,
		BillingMode:      DemandBillingTouPeriodMaxKW,
		ContractDemandKW: demandFloatPtr(1200),
		TargetDemandKW:   850,
		WarningShare:     0.90,
	}
	tou, err := EvaluateMonthDemand(samples, touPolicy, shanghai, periods, holidays)
	if err != nil {
		t.Fatalf("EvaluateMonthDemand(tou) err = %v", err)
	}
	if tou.DemandCharge.String() != "33210" || len(tou.PeriodPeaks) != 3 {
		t.Fatalf("tou summary = %+v, want charge=33210 across 3 period codes", tou)
	}
	if tou.PeriodPeaks[PeriodValley].PeakKW != 900 || tou.PeriodPeaks[PeriodValley].DemandCharge.String() != "0" {
		t.Fatalf("valley period peak = %+v, want 900 kW and 0 charge", tou.PeriodPeaks[PeriodValley])
	}
	if tou.PeriodPeaks[PeriodFlat].DemandCharge.String() != "1010" || tou.PeriodPeaks[PeriodPeak].DemandCharge.String() != "32200" {
		t.Fatalf("unexpected period charges: flat=%s peak=%s", tou.PeriodPeaks[PeriodFlat].DemandCharge, tou.PeriodPeaks[PeriodPeak].DemandCharge)
	}

	disabled := touPolicy
	disabled.Enabled = false
	off, err := EvaluateMonthDemand(samples, disabled, shanghai, periods, holidays)
	if err != nil || off.PeakKW != 1000 || off.DemandCharge != 0 {
		t.Fatalf("disabled summary = (%+v, %v), want peak=1000 charge=0", off, err)
	}

	precSamples := []QuarterHourDemandSample{
		{BucketStart: time.Date(2026, 10, 12, 9, 0, 0, 0, shanghai), AvgKW: 1},
		{BucketStart: time.Date(2026, 10, 12, 13, 0, 0, 0, shanghai), AvgKW: 1},
	}
	precPeriods := []Period{
		{Code: PeriodFlat, DayType: DayTypeWeekday, StartMinute: 480, EndMinute: 720, DemandRatePerKW: 0.1},
		{Code: PeriodPeak, DayType: DayTypeWeekday, StartMinute: 720, EndMinute: 1440, DemandRatePerKW: 0.2},
	}
	prec, err := EvaluateMonthDemand(precSamples, touPolicy, shanghai, precPeriods, nil)
	if err != nil || prec.DemandCharge.String() != "0.3" || prec.DemandCharge.Cents() != 30 {
		t.Fatalf("decimal6 precision = (%s, cents=%d, err=%v), want 0.3 / 30", prec.DemandCharge, prec.DemandCharge.Cents(), err)
	}

	if _, err := EvaluateMonthDemand(samples, touPolicy, nil, periods, nil); err == nil {
		t.Fatal("expected error for nil location")
	}
	if _, err := EvaluateMonthDemand(samples, SiteDemandPolicy{BillingMode: "UNKNOWN"}, shanghai, periods, nil); err == nil {
		t.Fatal("expected error for unknown billing mode")
	}
	if _, err := EvaluateMonthDemand([]QuarterHourDemandSample{{AvgKW: -1}}, monthlyPolicy, shanghai, periods, nil); err == nil {
		t.Fatal("expected error for negative demand sample")
	}
}

func TestEvaluateMonthDemandTOUSameCodeDifferentRatesKeepsHighestCharge(t *testing.T) {
	shanghai := mustLocation(t, "Asia/Shanghai")
	periods := []Period{
		{Code: PeriodFlat, DayType: DayTypeWeekday, StartMinute: 0, EndMinute: 1440, DemandRatePerKW: 12.5},
		{Code: PeriodFlat, DayType: DayTypeWeekend, StartMinute: 0, EndMinute: 1440, DemandRatePerKW: 10.0},
	}
	samples := []QuarterHourDemandSample{
		{BucketStart: time.Date(2026, 10, 12, 10, 0, 0, 0, shanghai).UTC(), AvgKW: 500},
		{BucketStart: time.Date(2026, 10, 10, 10, 0, 0, 0, shanghai).UTC(), AvgKW: 600},
	}
	policy := SiteDemandPolicy{Enabled: true, BillingMode: DemandBillingTouPeriodMaxKW, TargetDemandKW: 500, WarningShare: 0.90}
	summary, err := EvaluateMonthDemand(samples, policy, shanghai, periods, nil)
	if err != nil {
		t.Fatalf("EvaluateMonthDemand() err = %v", err)
	}
	flatPeak := summary.PeriodPeaks[PeriodFlat]
	if flatPeak.PeakKW != 500 || flatPeak.DemandRatePerKW != 12.5 || flatPeak.DemandCharge.String() != "6250" || summary.DemandCharge.String() != "6250" {
		t.Fatalf("unexpected FLAT peak=%+v total=%s, want 500 kW at 12.5 = 6250", flatPeak, summary.DemandCharge)
	}
}

func BenchmarkEvaluateMonthDemand(b *testing.B) {
	shanghai, err := time.LoadLocation("Asia/Shanghai")
	if err != nil {
		b.Fatal(err)
	}
	periods := []Period{
		{Code: PeriodDeepValley, DayType: DayTypeWeekday, StartMinute: 0, EndMinute: 240, DemandRatePerKW: 0},
		{Code: PeriodValley, DayType: DayTypeWeekday, StartMinute: 240, EndMinute: 480, DemandRatePerKW: 0},
		{Code: PeriodFlat, DayType: DayTypeWeekday, StartMinute: 480, EndMinute: 660, DemandRatePerKW: 12.5},
		{Code: PeriodPeak, DayType: DayTypeWeekday, StartMinute: 660, EndMinute: 840, DemandRatePerKW: 38.0},
		{Code: PeriodSuperPeak, DayType: DayTypeWeekday, StartMinute: 840, EndMinute: 960, DemandRatePerKW: 45.0},
		{Code: PeriodFlat, DayType: DayTypeWeekday, StartMinute: 960, EndMinute: 1320, DemandRatePerKW: 12.5},
		{Code: PeriodValley, DayType: DayTypeWeekday, StartMinute: 1320, EndMinute: 1440, DemandRatePerKW: 0},
		{Code: PeriodValley, DayType: DayTypeWeekend, StartMinute: 0, EndMinute: 480, DemandRatePerKW: 0},
		{Code: PeriodFlat, DayType: DayTypeWeekend, StartMinute: 480, EndMinute: 1440, DemandRatePerKW: 10.0},
	}
	holidays := map[string]string{
		"2026-10-01": DayTypeHoliday,
		"2026-10-02": DayTypeHoliday,
		"2026-10-03": DayTypeHoliday,
	}
	const buckets = 31 * 96
	start := time.Date(2026, 10, 1, 0, 0, 0, 0, shanghai).UTC()
	samples := make([]QuarterHourDemandSample, buckets)
	for i := range samples {
		samples[i] = QuarterHourDemandSample{
			BucketStart: start.Add(time.Duration(i) * 15 * time.Minute),
			AvgKW:       420 + float64((i*37)%650),
		}
	}
	policy := SiteDemandPolicy{
		Enabled:          true,
		BillingMode:      DemandBillingTouPeriodMaxKW,
		ContractDemandKW: demandFloatPtr(1200),
		TargetDemandKW:   900,
		WarningShare:     0.90,
	}

	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		summary, err := EvaluateMonthDemand(samples, policy, shanghai, periods, holidays)
		if err != nil {
			b.Fatal(err)
		}
		if summary.SampleCount != buckets {
			b.Fatalf("sample count = %d, want %d", summary.SampleCount, buckets)
		}
	}
	elapsedPerOp := b.Elapsed() / time.Duration(b.N)
	if elapsedPerOp >= 3*time.Millisecond {
		b.Fatalf("EvaluateMonthDemand took %v/op, exceeding 3ms threshold", elapsedPerOp)
	}
}
