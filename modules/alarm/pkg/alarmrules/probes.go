package alarmrules

import (
	"fmt"
	"sort"
	"strconv"
	"strings"

	"github.com/quanlaihe/hvac-web/libs/alarmmodel"
	"github.com/quanlaihe/hvac-web/modules/alarm/pkg/alarmservice"
)

// Rules over the Site's temperature probes: a supply/return pair drifting apart (probePairs in the
// site file) and a wireless probe dropping off its concentrator (probeOffline in the rules file).

// probePair is one supply/return pair. The offset itself is estimated by telemetry;
// the alarm fires when that estimate's health reason is PROBE_OFFSET.
type probePair struct {
	Code   string `json:"code"`
	Supply *struct {
		Device string `json:"device"`
		Point  string `json:"point"`
	} `json:"supply"`
	Alarm *struct {
		Title    string              `json:"title"`
		Summary  string              `json:"summary"`
		Severity alarmmodel.Severity `json:"severity"`
	} `json:"alarm"`
}

// probeOfflineRule raises, per wireless probe, once the concentrator has reported its channel
// OFFLINE for durationSeconds, and clears when the channel reads ONLINE again. Each active statusN
// point on statusDevice is one probe; its temperature is temperatureDevice/tN, whose 数据不可信 rule
// then holds back while the probe is offline, so a dropped probe raises 探头离线 and not both.
// {probe}, {channel} and {minutes} in the wording are the probe's place, its channel number and
// durationSeconds in minutes.
type probeOfflineRule struct {
	StatusDevice      string              `json:"statusDevice"`
	TemperatureDevice string              `json:"temperatureDevice"`
	Title             string              `json:"title"`
	Summary           string              `json:"summary"`
	Severity          alarmmodel.Severity `json:"severity"`
	DurationSeconds   int64               `json:"durationSeconds"`
}

// A probe channel as the concentrator reports it: statusN is ONLINE or OFFLINE.
type probeChannel struct {
	channel     string
	place       string
	statusInput string
}

const (
	probeOfflineState      = "OFFLINE"
	probeOnlineState       = "ONLINE"
	probeStatusPrefix      = "status"
	probeTemperaturePrefix = "t"
)

// probeChannels is each probe the rule watches, keyed by its temperature reading
// "<temperature device code>/tN"; none when the rules file has no probeOffline.
func probeChannels(rule *probeOfflineRule, devices map[string]device) (map[string]probeChannel, error) {
	probes := map[string]probeChannel{}
	if rule == nil {
		return probes, nil
	}
	status, ok := devices[rule.StatusDevice]
	if !ok {
		return nil, fmt.Errorf("probeOffline statusDevice %s is not in the site file", rule.StatusDevice)
	}
	temperature, ok := devices[rule.TemperatureDevice]
	if !ok {
		return nil, fmt.Errorf("probeOffline temperatureDevice %s is not in the site file", rule.TemperatureDevice)
	}
	for _, point := range status.points {
		channel, isStatus := strings.CutPrefix(point.Code, probeStatusPrefix)
		if !isStatus || channel == "" || strings.Trim(channel, "0123456789") != "" {
			continue
		}
		found := false
		for _, candidate := range temperature.points {
			if candidate.Code == probeTemperaturePrefix+channel {
				found = true
			}
		}
		if !found {
			return nil, fmt.Errorf("probeOffline: %s/%s has no active temperature %s/%s%s", rule.StatusDevice, point.Code, rule.TemperatureDevice, probeTemperaturePrefix, channel)
		}
		probes[rule.TemperatureDevice+"/"+probeTemperaturePrefix+channel] = probeChannel{
			channel: channel, place: plainName(point.Name), statusInput: status.id + "/" + point.Code,
		}
	}
	if len(probes) == 0 {
		return nil, fmt.Errorf("probeOffline: %s has no active statusN point", rule.StatusDevice)
	}
	return probes, nil
}

// appendProbeOffline raises 探头离线 per probe, in channel order.
func appendProbeOffline(compiled *Compiled, rules *rulesFile, site siteFile, devices map[string]device) error {
	rule := rules.ProbeOffline
	probes, err := probeChannels(rule, devices)
	if err != nil || len(probes) == 0 {
		return err
	}
	ordered := make([]probeChannel, 0, len(probes))
	for _, probe := range probes {
		ordered = append(ordered, probe)
	}
	sort.Slice(ordered, func(left, right int) bool {
		a, _ := strconv.Atoi(ordered[left].channel)
		b, _ := strconv.Atoi(ordered[right].channel)
		return a < b
	})
	mode := alarmservice.TriggerSimple
	if rule.DurationSeconds > 0 {
		mode = alarmservice.TriggerDuration
	}
	for _, probe := range ordered {
		wording := strings.NewReplacer("{probe}", probe.place, "{channel}", probe.channel, "{minutes}", strconv.FormatInt(rule.DurationSeconds/60, 10))
		compiled.Policies = append(compiled.Policies, sitePolicy(site.Site.ID, site.Site.Code, "probe-offline/"+rule.StatusDevice+"/"+probeStatusPrefix+probe.channel, alarmservice.AlarmPolicyRevision{
			Title: wording.Replace(rule.Title), Summary: wording.Replace(rule.Summary), Severity: rule.Severity,
			QualityPolicy: alarmservice.EvaluationQualityUsable, FreshnessSeconds: physicsFreshnessSeconds,
			TriggerMode: mode, DurationSeconds: rule.DurationSeconds,
			Raise: alarmservice.Condition{Kind: alarmservice.ConditionCompare, Input: probe.statusInput, Operator: alarmservice.CompareEQ, Value: alarmservice.StringValue(probeOfflineState)},
			Clear: alarmservice.Condition{Kind: alarmservice.ConditionCompare, Input: probe.statusInput, Operator: alarmservice.CompareEQ, Value: alarmservice.StringValue(probeOnlineState)},
		}))
	}
	return nil
}

// unlessProbeOffline holds a reading's 数据不可信 back while its probe is offline: that is said
// by the probe's own 探头离线 alarm.
func unlessProbeOffline(probes map[string]probeChannel, reading string, raise, clear alarmservice.Condition) (alarmservice.Condition, alarmservice.Condition) {
	probe, ok := probes[reading]
	if !ok {
		return raise, clear
	}
	offline := alarmservice.Condition{Kind: alarmservice.ConditionCompare, Input: probe.statusInput, Operator: alarmservice.CompareEQ, Value: alarmservice.StringValue(probeOfflineState)}
	notOffline := alarmservice.Condition{Kind: alarmservice.ConditionCompare, Input: probe.statusInput, Operator: alarmservice.CompareNE, Value: alarmservice.StringValue(probeOfflineState)}
	return alarmservice.Condition{Kind: alarmservice.ConditionAnd, Children: []alarmservice.Condition{raise, notOffline}},
		alarmservice.Condition{Kind: alarmservice.ConditionOr, Children: []alarmservice.Condition{clear, offline}}
}

func appendProbeOffsets(compiled *Compiled, site siteFile, devices map[string]device) error {
	for _, pair := range site.ProbePairs {
		if pair.Alarm == nil || pair.Alarm.Title == "" || pair.Supply == nil {
			continue
		}
		entry, ok := devices[pair.Supply.Device]
		if !ok {
			return fmt.Errorf("probe pair %s names unknown device %s", pair.Code, pair.Supply.Device)
		}
		found := false
		for _, point := range entry.points {
			if point.Code == pair.Supply.Point && len(point.From) == 0 {
				found = true
			}
		}
		if !found {
			return fmt.Errorf("probe pair %s names %s/%s, which is not an active reading of that device", pair.Code, pair.Supply.Device, pair.Supply.Point)
		}
		input := entry.id + "/" + pair.Supply.Point
		severity := pair.Alarm.Severity
		if severity == "" {
			severity = alarmmodel.SeverityWarning
		}
		compiled.Policies = append(compiled.Policies, sitePolicy(site.Site.ID, site.Site.Code, "probe-offset/"+pair.Code, alarmservice.AlarmPolicyRevision{
			Title: pair.Alarm.Title, Summary: pair.Alarm.Summary, Severity: severity,
			QualityPolicy: alarmservice.EvaluationQualityUsable, FreshnessSeconds: physicsFreshnessSeconds,
			TriggerMode: alarmservice.TriggerSimple,
			Raise:       alarmservice.Condition{Kind: alarmservice.ConditionReasons, Input: input, Match: alarmservice.ReasonMatchAny, Reasons: []string{"PROBE_OFFSET"}},
			Clear:       alarmservice.Condition{Kind: alarmservice.ConditionReasons, Input: input, Match: alarmservice.ReasonMatchNone, Reasons: []string{"PROBE_OFFSET"}},
		}))
	}
	return nil
}
