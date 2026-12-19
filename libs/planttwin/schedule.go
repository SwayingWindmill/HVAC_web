package planttwin

import (
	"errors"
	"fmt"
	"math"
	"sort"
	"strings"
	"time"
)

// ErrInvalidTimezone indicates that an operating schedule has an empty or unknown IANA timezone.
var ErrInvalidTimezone = errors.New("operating schedule timezone is invalid or empty")

// ScheduleEvaluation captures the deterministic operating state at a specific site-local instant.
type ScheduleEvaluation struct {
	LocalTime             time.Time     `json:"localTime"`
	LocalDate             string        `json:"localDate"`
	InBaseSlot            bool          `json:"inBaseSlot"`
	InPreCool             bool          `json:"inPreCool"`
	InCoastDown           bool          `json:"inCoastDown"`
	WithinOperatingWindow bool          `json:"withinOperatingWindow"`
	Suppressed            bool          `json:"suppressed"`
	ActiveSlot            *ScheduleSlot `json:"activeSlot,omitempty"`
	// ActiveSlotStart, ActiveSlotEnd, and MinutesUntilClose describe the merged continuous open
	// interval across the ±1 day lookaround horizon around LocalDate (nil outside SCHEDULED_OPEN).
	ActiveSlotStart   *time.Time         `json:"activeSlotStart,omitempty"`
	ActiveSlotEnd     *time.Time         `json:"activeSlotEnd,omitempty"`
	MinutesUntilClose *int               `json:"minutesUntilClose,omitempty"`
	ActiveException   *ScheduleException `json:"activeException,omitempty"`
	TargetSupplyTempC *float64           `json:"targetSupplyTempC,omitempty"`
	OperatingState    string             `json:"operatingState"`
	Reason            string             `json:"reason"`
}

type candidateWindow struct {
	slot      ScheduleSlot
	exc       *ScheduleException
	baseStart time.Time
	baseEnd   time.Time
}

// EvaluateOperatingSchedule evaluates sched at instant at in sched.Timezone.
// It fails fast with ErrInvalidTimezone if Timezone is empty or unknown.
func EvaluateOperatingSchedule(at time.Time, sched OperatingSchedule) (ScheduleEvaluation, error) {
	tz := strings.TrimSpace(sched.Timezone)
	if tz == "" {
		return ScheduleEvaluation{}, fmt.Errorf("%w: timezone is empty", ErrInvalidTimezone)
	}
	loc, err := time.LoadLocation(tz)
	if err != nil {
		return ScheduleEvaluation{}, fmt.Errorf("%w: %q: %v", ErrInvalidTimezone, tz, err)
	}

	atLocal := at.In(loc)
	day0 := time.Date(atLocal.Year(), atLocal.Month(), atLocal.Day(), 0, 0, 0, 0, loc)
	localDate := day0.Format("2006-01-02")
	lead := time.Duration(max(0, sched.PreCoolLeadMinutes)) * time.Minute
	lag := time.Duration(max(0, sched.CoastDownLagMinutes)) * time.Minute

	todayExc := findExceptionForDate(sched.Exceptions, localDate)
	if todayExc != nil {
		if isClosedExceptionKind(strings.ToUpper(strings.TrimSpace(todayExc.Kind))) {
			return ScheduleEvaluation{
				LocalTime:       atLocal,
				LocalDate:       localDate,
				Suppressed:      true,
				ActiveException: todayExc,
				OperatingState:  OperatingStateExceptionClosed,
				Reason:          formatExceptionReason(todayExc),
			}, nil
		}
	}

	var candidates []candidateWindow
	appendWindow := func(day time.Time, slot ScheduleSlot, exc *ScheduleException) {
		start, end, ok := resolveSlotBounds(day, slot, loc)
		if !ok {
			return
		}
		candidates = append(candidates, candidateWindow{
			slot:      cloneScheduleSlot(slot),
			exc:       exc,
			baseStart: start,
			baseEnd:   end,
		})
	}

	hasOvertimeToday := todayExc != nil && strings.EqualFold(strings.TrimSpace(todayExc.Kind), ExceptionOvertimeCooling)
	configured := len(sched.Slots) > 0 || hasOvertimeToday

	if hasOvertimeToday {
		for _, slot := range todayExc.ReplacementSlots {
			appendWindow(day0, slot, todayExc)
		}
		// Allow next day's early pre-cool window without letting yesterday's slots bleed into today.
		tomorrow := day0.AddDate(0, 0, 1)
		forEachDaySlot(tomorrow, sched, func(slot ScheduleSlot, exc *ScheduleException) {
			start, end, ok := resolveSlotBounds(tomorrow, slot, loc)
			if !ok || lead == 0 {
				return
			}
			// Only include tomorrow's window for its pre-cool lead onto day0.
			if !atLocal.Before(start.Add(-lead)) && atLocal.Before(start) {
				candidates = append(candidates, candidateWindow{
					slot:      cloneScheduleSlot(slot),
					exc:       exc,
					baseStart: start,
					baseEnd:   end,
				})
			}
		})
	} else {
		for _, day := range []time.Time{day0.AddDate(0, 0, -1), day0, day0.AddDate(0, 0, 1)} {
			forEachDaySlot(day, sched, func(slot ScheduleSlot, exc *ScheduleException) {
				appendWindow(day, slot, exc)
			})
		}
	}

	for _, c := range candidates {
		if !atLocal.Before(c.baseStart) && atLocal.Before(c.baseEnd) {
			slotCopy := cloneScheduleSlot(c.slot)
			reason := "within scheduled cooling slot"
			if c.exc != nil {
				reason = formatExceptionReason(c.exc)
			}
			ev := ScheduleEvaluation{
				LocalTime:             atLocal,
				LocalDate:             localDate,
				InBaseSlot:            true,
				WithinOperatingWindow: true,
				ActiveSlot:            &slotCopy,
				ActiveException:       c.exc,
				TargetSupplyTempC:     cloneFloatPtr(c.slot.TargetSupplyTempC),
				OperatingState:        OperatingStateScheduledOpen,
				Reason:                reason,
			}
			if ws, we, ok := resolveActiveOpenWindow(atLocal, day0, hasOvertimeToday, sched, loc); ok {
				ev.ActiveSlotStart, ev.ActiveSlotEnd = &ws, &we
				mins := max(1, int(math.Ceil(we.Sub(at.UTC()).Minutes())))
				ev.MinutesUntilClose = &mins
			}
			return ev, nil
		}
	}

	var preCoolMatch *candidateWindow
	var coastDownMatch *candidateWindow
	for i := range candidates {
		c := &candidates[i]
		if lead > 0 && !atLocal.Before(c.baseStart.Add(-lead)) && atLocal.Before(c.baseStart) {
			if preCoolMatch == nil {
				preCoolMatch = c
			}
		}
		if lag > 0 && !atLocal.Before(c.baseEnd) && atLocal.Before(c.baseEnd.Add(lag)) {
			if coastDownMatch == nil {
				coastDownMatch = c
			}
		}
	}

	inPreCool, inCoastDown := preCoolMatch != nil, coastDownMatch != nil
	if inPreCool || inCoastDown {
		match, state, reason, suffix := coastDownMatch, OperatingStateCoastDown, "within coast-down lag window", "coast-down lag"
		if inPreCool {
			match, state, reason, suffix = preCoolMatch, OperatingStatePreCool, "within pre-cool lead window", "pre-cool lead"
		}
		slotCopy := cloneScheduleSlot(match.slot)
		if match.exc != nil {
			reason = fmt.Sprintf("%s (%s)", formatExceptionReason(match.exc), suffix)
		}
		return ScheduleEvaluation{
			LocalTime:             atLocal,
			LocalDate:             localDate,
			InPreCool:             inPreCool,
			InCoastDown:           inCoastDown,
			WithinOperatingWindow: true,
			ActiveSlot:            &slotCopy,
			ActiveException:       match.exc,
			TargetSupplyTempC:     cloneFloatPtr(match.slot.TargetSupplyTempC),
			OperatingState:        state,
			Reason:                reason,
		}, nil
	}

	if !configured {
		return ScheduleEvaluation{
			LocalTime:      atLocal,
			LocalDate:      localDate,
			OperatingState: OperatingStateUnconfigured,
			Reason:         "no operating schedule slots configured",
		}, nil
	}

	reason := "outside scheduled cooling window"
	if todayExc != nil {
		reason = fmt.Sprintf("%s: outside replacement cooling slots", formatExceptionReason(todayExc))
	}
	return ScheduleEvaluation{
		LocalTime:       atLocal,
		LocalDate:       localDate,
		ActiveException: todayExc,
		OperatingState:  OperatingStateOutsideSchedule,
		Reason:          reason,
	}, nil
}

func isClosedExceptionKind(kind string) bool {
	return kind == ExceptionHolidayShutdown || kind == ExceptionMaintenanceWindow
}

func resolveActiveOpenWindow(atLocal, day0 time.Time, overtimeToday bool, sched OperatingSchedule, loc *time.Location) (time.Time, time.Time, bool) {
	nextDay := day0.AddDate(0, 0, 1)
	clampAtNextDay := false
	if ne := findExceptionForDate(sched.Exceptions, nextDay.Format("2006-01-02")); ne != nil {
		k := strings.ToUpper(strings.TrimSpace(ne.Kind))
		clampAtNextDay = isClosedExceptionKind(k) || k == ExceptionOvertimeCooling
	}
	days := []time.Time{day0.AddDate(0, 0, -1), day0, nextDay}
	if overtimeToday {
		days = days[1:]
	}
	var ivs [][2]time.Time
	for _, day := range days {
		forEachDaySlot(day, sched, func(slot ScheduleSlot, _ *ScheduleException) {
			if s, e, ok := resolveSlotBounds(day, slot, loc); ok {
				if clampAtNextDay && day.Before(nextDay) && e.After(nextDay) {
					e = nextDay
				}
				ivs = append(ivs, [2]time.Time{s, e})
			}
		})
	}
	sort.Slice(ivs, func(i, j int) bool {
		if !ivs[i][0].Equal(ivs[j][0]) {
			return ivs[i][0].Before(ivs[j][0])
		}
		return ivs[i][1].Before(ivs[j][1])
	})
	merged := ivs[:0]
	for _, iv := range ivs {
		if len(merged) == 0 || iv[0].After(merged[len(merged)-1][1]) {
			merged = append(merged, iv)
		} else if iv[1].After(merged[len(merged)-1][1]) {
			merged[len(merged)-1][1] = iv[1]
		}
	}
	for _, iv := range merged {
		if atLocal.Before(iv[0]) || !atLocal.Before(iv[1]) {
			continue
		}
		return iv[0], iv[1], true
	}
	return time.Time{}, time.Time{}, false
}

func forEachDaySlot(day time.Time, sched OperatingSchedule, emit func(ScheduleSlot, *ScheduleException)) {
	exc := findExceptionForDate(sched.Exceptions, day.Format("2006-01-02"))
	if exc != nil {
		kind := strings.ToUpper(strings.TrimSpace(exc.Kind))
		if isClosedExceptionKind(kind) {
			return
		}
		if kind == ExceptionOvertimeCooling {
			for _, slot := range exc.ReplacementSlots {
				emit(slot, exc)
			}
			return
		}
	}

	dow := isoWeekday(day.Weekday())
	for _, slot := range sched.Slots {
		slotDow := slot.DayOfWeek
		if slotDow == 0 {
			slotDow = 7
		}
		if slotDow == dow {
			emit(slot, nil)
		}
	}
}

func resolveSlotBounds(day time.Time, slot ScheduleSlot, loc *time.Location) (time.Time, time.Time, bool) {
	if slot.StartMinute < 0 || slot.StartMinute >= 1440 || slot.EndMinute <= 0 || slot.EndMinute > 1440 {
		return time.Time{}, time.Time{}, false
	}
	if slot.EndMinute == slot.StartMinute {
		return time.Time{}, time.Time{}, false
	}
	start := time.Date(day.Year(), day.Month(), day.Day(), slot.StartMinute/60, slot.StartMinute%60, 0, 0, loc)
	if slot.EndMinute > slot.StartMinute {
		end := time.Date(day.Year(), day.Month(), day.Day(), slot.EndMinute/60, slot.EndMinute%60, 0, 0, loc)
		return start, end, true
	}
	// EndMinute < StartMinute represents an unsplit cross-midnight slot ending next day.
	nextDay := day.AddDate(0, 0, 1)
	end := time.Date(nextDay.Year(), nextDay.Month(), nextDay.Day(), slot.EndMinute/60, slot.EndMinute%60, 0, 0, loc)
	return start, end, true
}

func isoWeekday(wd time.Weekday) int {
	if wd == time.Sunday {
		return 7
	}
	return int(wd)
}

func findExceptionForDate(exceptions []ScheduleException, dateStr string) *ScheduleException {
	var best *ScheduleException
	bestRank := 0
	rankOf := func(kind string) int {
		switch strings.ToUpper(strings.TrimSpace(kind)) {
		case ExceptionMaintenanceWindow:
			return 3
		case ExceptionHolidayShutdown:
			return 2
		case ExceptionOvertimeCooling:
			return 1
		default:
			return 0
		}
	}
	for _, exc := range exceptions {
		start := strings.TrimSpace(exc.StartDate)
		end := strings.TrimSpace(exc.EndDate)
		if start == "" || end == "" || start > end {
			continue
		}
		if dateStr < start || dateStr > end {
			continue
		}
		rank := rankOf(exc.Kind)
		if best == nil || rank > bestRank {
			copied := cloneScheduleException(exc)
			best = &copied
			bestRank = rank
		}
	}
	return best
}

func formatExceptionReason(exc *ScheduleException) string {
	if exc == nil {
		return ""
	}
	label := strings.TrimSpace(exc.Title)
	if label == "" {
		label = strings.TrimSpace(exc.Kind)
	}
	kind := strings.ToUpper(strings.TrimSpace(exc.Kind))
	if reason := strings.TrimSpace(exc.Reason); reason != "" {
		return fmt.Sprintf("%s (%s): %s", kind, label, reason)
	}
	return fmt.Sprintf("%s (%s)", kind, label)
}
