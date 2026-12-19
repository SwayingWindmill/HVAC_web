package tariffmodel

import (
	"errors"
	"fmt"
	"math"
	"sort"
	"time"

	"github.com/quanlaihe/hvac-web/libs/fixedpoint"
)

// DemandBillingMode specifies how two-part tariff demand charges are billed for a Site.
type DemandBillingMode string

const (
	DemandBillingNone           DemandBillingMode = "NONE"
	DemandBillingMonthlyMaxKW   DemandBillingMode = "MONTHLY_MAX_KW"
	DemandBillingTouPeriodMaxKW DemandBillingMode = "TOU_PERIOD_MAX_KW"
)

// SiteDemandPolicy configures demand charge billing and demand ceiling targets for a Site.
type SiteDemandPolicy struct {
	Enabled                     bool
	BillingMode                 DemandBillingMode
	MonthlyDemandRatePerKW      float64
	ContractDemandKW            *float64
	TargetDemandKW              float64
	WarningShare                float64
	StaggerStartIntervalMinutes int
}

// QuarterHourDemandSample represents average active power demand (kW) over a 15-minute bucket.
type QuarterHourDemandSample struct {
	BucketStart time.Time
	AvgKW       float64
}

// EffectiveDemandCeiling captures the ratcheted monthly ceiling and warning threshold in kW.
type EffectiveDemandCeiling struct {
	EffectiveCeilingKW float64
	WarningThresholdKW float64
	ContractBreached   bool
}

// PeriodDemandPeak records peak demand and billed demand charge for a single TOU period code.
type PeriodDemandPeak struct {
	PeriodCode      string
	PeakKW          float64
	PeakAt          time.Time
	DemandRatePerKW float64
	DemandCharge    fixedpoint.Decimal6
}

// MonthDemandSummary summarizes quarter-hour demand and two-part demand charges for a billing month.
type MonthDemandSummary struct {
	BillingMode      DemandBillingMode
	PeakKW           float64
	PeakAt           time.Time
	PeakPeriodCode   string
	DemandCharge     fixedpoint.Decimal6
	PeriodPeaks      map[string]PeriodDemandPeak
	EffectiveCeiling EffectiveDemandCeiling
	SampleCount      int
}

type demandPeriodSlot struct {
	code           string
	startMinute    int
	endMinute      int
	demandRate     float64
	demandRateDec6 fixedpoint.Decimal6
}

type demandSchedule struct {
	slots map[string][]demandPeriodSlot
}

func nonNegativeFinite(v float64) bool {
	return !math.IsNaN(v) && !math.IsInf(v, 0) && v >= 0
}

func buildDemandSchedule(periods []Period) (demandSchedule, error) {
	slots := make(map[string][]demandPeriodSlot, 4)
	for _, p := range periods {
		if !nonNegativeFinite(p.DemandRatePerKW) {
			return demandSchedule{}, fmt.Errorf("tariffmodel: invalid demand rate %v for period %q", p.DemandRatePerKW, p.Code)
		}
		rateDec, err := fixedpoint.FromFloat64(p.DemandRatePerKW)
		if err != nil {
			return demandSchedule{}, fmt.Errorf("tariffmodel: demand rate overflow for period %q: %w", p.Code, err)
		}
		slots[p.DayType] = append(slots[p.DayType], demandPeriodSlot{p.Code, p.StartMinute, p.EndMinute, p.DemandRatePerKW, rateDec})
	}
	for dt := range slots {
		if len(slots[dt]) > 1 {
			sort.Slice(slots[dt], func(l, r int) bool { return slots[dt][l].startMinute < slots[dt][r].startMinute })
		}
	}
	return demandSchedule{slots: slots}, nil
}

func (s demandSchedule) hasDayType(kind string) bool {
	_, ok := s.slots[kind]
	return ok
}

func (s demandSchedule) match(kind string, minute int) (demandPeriodSlot, bool) {
	for _, slot := range s.slots[kind] {
		if minute >= slot.startMinute && minute < slot.endMinute {
			return slot, true
		}
	}
	return demandPeriodSlot{}, false
}

// ComputeEffectiveDemandCeiling returns the ratcheted effective demand ceiling, warning threshold,
// and whether the metered billed peak has exceeded the contracted demand limit.
// It evaluates policy limits regardless of policy.Enabled so disabled policies can still surface
// diagnostic peaks; callers MUST gate actuation and warning emission on policy.Enabled.
func ComputeEffectiveDemandCeiling(policy SiteDemandPolicy, monthMeteredBilledPeakKW float64) EffectiveDemandCeiling {
	target, peak := policy.TargetDemandKW, monthMeteredBilledPeakKW
	if !nonNegativeFinite(target) {
		target = 0
	}
	if !nonNegativeFinite(peak) {
		peak = 0
	}
	effective, breached := math.Max(target, peak), false
	if policy.ContractDemandKW != nil && nonNegativeFinite(*policy.ContractDemandKW) && *policy.ContractDemandKW > 0 {
		breached = peak > *policy.ContractDemandKW
		effective = math.Min(effective, *policy.ContractDemandKW)
	}
	share := math.Max(0, math.Min(1, policy.WarningShare))
	if math.IsNaN(share) {
		share = 0
	}
	return EffectiveDemandCeiling{EffectiveCeilingKW: effective, WarningThresholdKW: effective * share, ContractBreached: breached}
}

// MarginalDemandRateAt returns the active marginal demand rate (currency/kW-month) at local time.
func MarginalDemandRateAt(local time.Time, policy SiteDemandPolicy, periods []Period, holidayDates map[string]string) float64 {
	if !policy.Enabled {
		return 0
	}
	if policy.BillingMode == DemandBillingMonthlyMaxKW {
		if nonNegativeFinite(policy.MonthlyDemandRatePerKW) {
			return policy.MonthlyDemandRatePerKW
		}
		return 0
	}
	if policy.BillingMode == DemandBillingTouPeriodMaxKW {
		if sched, err := buildDemandSchedule(periods); err == nil {
			kind := ResolveDayType(local, holidayDates, sched.hasDayType)
			if slot, ok := sched.match(kind, local.Hour()*60+local.Minute()); ok {
				return slot.demandRate
			}
		}
	}
	return 0
}

// EvaluateMonthDemand computes monthly peak demand, per-period peaks, effective ceiling, and
// two-part demand charges using fixedpoint.Decimal6 arithmetic.
func EvaluateMonthDemand(samples []QuarterHourDemandSample, policy SiteDemandPolicy, loc *time.Location, periods []Period, holidayDates map[string]string) (MonthDemandSummary, error) {
	if loc == nil {
		return MonthDemandSummary{}, errors.New("tariffmodel: location is required")
	}
	mode := policy.BillingMode
	if mode == "" {
		mode = DemandBillingNone
	}
	if mode != DemandBillingNone && mode != DemandBillingMonthlyMaxKW && mode != DemandBillingTouPeriodMaxKW {
		return MonthDemandSummary{}, fmt.Errorf("tariffmodel: unsupported demand billing mode %q", policy.BillingMode)
	}
	monthlyRateDec := fixedpoint.Zero
	if mode == DemandBillingMonthlyMaxKW {
		if !nonNegativeFinite(policy.MonthlyDemandRatePerKW) {
			return MonthDemandSummary{}, fmt.Errorf("tariffmodel: invalid monthly demand rate %v", policy.MonthlyDemandRatePerKW)
		}
		var err error
		if monthlyRateDec, err = fixedpoint.FromFloat64(policy.MonthlyDemandRatePerKW); err != nil {
			return MonthDemandSummary{}, fmt.Errorf("tariffmodel: monthly demand rate overflow: %w", err)
		}
	}
	sched, err := buildDemandSchedule(periods)
	if err != nil {
		return MonthDemandSummary{}, err
	}

	summary := MonthDemandSummary{BillingMode: mode, PeriodPeaks: map[string]PeriodDemandPeak{}, SampleCount: len(samples)}
	type periodRateKey struct {
		code     string
		rateDec6 fixedpoint.Decimal6
	}
	type periodAcc struct {
		peakKW  float64
		peakDec fixedpoint.Decimal6
		peakAt  time.Time
		slot    demandPeriodSlot
	}
	periodAccs := make(map[periodRateKey]periodAcc, 4)
	var lastYear, lastDay int
	var lastMonth time.Month
	var lastDayType string
	hasDateCache, hasPeak, peakDec := false, false, fixedpoint.Zero

	for _, sample := range samples {
		if !nonNegativeFinite(sample.AvgKW) {
			return MonthDemandSummary{}, fmt.Errorf("tariffmodel: invalid demand sample %v", sample.AvgKW)
		}
		sampleDec, err := fixedpoint.FromFloat64(sample.AvgKW)
		if err != nil {
			return MonthDemandSummary{}, fmt.Errorf("tariffmodel: demand sample overflow: %w", err)
		}
		local := sample.BucketStart.In(loc)
		y, m, d := local.Date()
		if !hasDateCache || y != lastYear || m != lastMonth || d != lastDay {
			lastDayType = ResolveDayType(local, holidayDates, sched.hasDayType)
			lastYear, lastMonth, lastDay, hasDateCache = y, m, d, true
		}
		slot, matched := sched.match(lastDayType, local.Hour()*60+local.Minute())
		if !hasPeak || sampleDec > peakDec {
			hasPeak, peakDec, summary.PeakKW, summary.PeakAt, summary.PeakPeriodCode = true, sampleDec, sample.AvgKW, sample.BucketStart, ""
			if matched {
				summary.PeakPeriodCode = slot.code
			}
		}
		if mode == DemandBillingTouPeriodMaxKW && matched {
			key := periodRateKey{code: slot.code, rateDec6: slot.demandRateDec6}
			if existing, ok := periodAccs[key]; !ok || sampleDec > existing.peakDec {
				periodAccs[key] = periodAcc{sample.AvgKW, sampleDec, sample.BucketStart, slot}
			}
		}
	}

	if policy.Enabled && hasPeak && mode == DemandBillingMonthlyMaxKW {
		if summary.DemandCharge, err = peakDec.Mul(monthlyRateDec); err != nil {
			return MonthDemandSummary{}, err
		}
	} else if mode == DemandBillingTouPeriodMaxKW {
		bestPeakDecs := make(map[string]fixedpoint.Decimal6, len(periodAccs))
		for key, acc := range periodAccs {
			charge := fixedpoint.Zero
			if policy.Enabled {
				if charge, err = acc.peakDec.Mul(acc.slot.demandRateDec6); err != nil {
					return MonthDemandSummary{}, err
				}
			}
			existing, exists := summary.PeriodPeaks[key.code]
			if !exists || charge > existing.DemandCharge ||
				(charge == existing.DemandCharge && acc.peakDec > bestPeakDecs[key.code]) ||
				(charge == existing.DemandCharge && acc.peakDec == bestPeakDecs[key.code] && acc.slot.demandRate > existing.DemandRatePerKW) {
				summary.PeriodPeaks[key.code] = PeriodDemandPeak{key.code, acc.peakKW, acc.peakAt, acc.slot.demandRate, charge}
				bestPeakDecs[key.code] = acc.peakDec
			}
		}
		total := fixedpoint.Zero
		for _, peak := range summary.PeriodPeaks {
			if total, err = total.Add(peak.DemandCharge); err != nil {
				return MonthDemandSummary{}, err
			}
		}
		summary.DemandCharge = total
	}
	summary.EffectiveCeiling = ComputeEffectiveDemandCeiling(policy, summary.PeakKW)
	return summary, nil
}
