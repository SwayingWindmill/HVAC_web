package optimization

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"os"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/quanlaihe/hvac-web/libs/commandmodel"
	"github.com/quanlaihe/hvac-web/libs/observability"
)

// CandidateCitation declares the optimization source attached to an automated command so the
// Gateway can register it with mv-service for automatic M&V measure adoption after execution.
type CandidateCitation struct {
	Source           string  `json:"source"`
	ReferenceID      string  `json:"referenceId"`
	Name             string  `json:"name"`
	Kind             string  `json:"kind"`
	Description      string  `json:"description,omitempty"`
	Evidence         string  `json:"evidence,omitempty"`
	BoundaryDeviceID *string `json:"boundaryDeviceId,omitempty"`
}

func truncateRunes(value string, maxRunes int) string {
	trimmed := strings.TrimSpace(value)
	if utf8.RuneCountInString(trimmed) <= maxRunes {
		return trimmed
	}
	runes := []rune(trimmed)
	return string(runes[:maxRunes])
}

func buildSupplyAutoControlCitation(recommendation Recommendation, baselineSupplyC, appliedSupplyC float64) *CandidateCitation {
	ref := truncateRunes(recommendation.ID, 200)
	if ref == "" {
		return nil
	}
	name := truncateRunes(fmt.Sprintf("自动优化供水温度 %.1f → %.1f °C", baselineSupplyC, appliedSupplyC), 100)
	description := truncateRunes(fmt.Sprintf("闭环自动优化下发冷冻水供水温度 %.1f → %.1f °C（建议 %s）", baselineSupplyC, appliedSupplyC, ref), 2000)
	return &CandidateCitation{
		Source:      "AUTO_CONTROL",
		ReferenceID: ref,
		Name:        name,
		Kind:        "SETPOINT_RESET",
		Description: description,
		Evidence:    "自动优化闭环下发",
	}
}

func buildAuxiliaryAutoControlCitation(
	recommendation Recommendation,
	loopKey string,
	capability commandmodel.Capability,
	appliedValue float64,
	unit string,
) *CandidateCitation {
	ref := truncateRunes(recommendation.ID+":"+strings.ToLower(strings.TrimSpace(loopKey)), 200)
	if strings.TrimSpace(recommendation.ID) == "" || ref == "" {
		return nil
	}
	name := truncateRunes(fmt.Sprintf("自动优化 %s %.1f%s", loopKey, appliedValue, unit), 100)
	description := truncateRunes(fmt.Sprintf("闭环自动优化下发 %s（%s）目标值 %.1f%s（建议 %s）", loopKey, capability, appliedValue, unit, recommendation.ID), 2000)
	return &CandidateCitation{
		Source:      "AUTO_CONTROL",
		ReferenceID: ref,
		Name:        name,
		Kind:        "SETPOINT_RESET",
		Description: description,
		Evidence:    "自动优化闭环下发",
	}
}

func defaultAutoControlWorkerID() string {
	hostname, err := os.Hostname()
	if err != nil || strings.TrimSpace(hostname) == "" {
		hostname = "optimization"
	}
	suffix := make([]byte, 4)
	if _, randErr := rand.Read(suffix); randErr != nil {
		return fmt.Sprintf("%s:%d", strings.TrimSpace(hostname), os.Getpid())
	}
	return fmt.Sprintf("%s:%d:%s", strings.TrimSpace(hostname), os.Getpid(), hex.EncodeToString(suffix))
}

func normalizeExecutionMode(raw string) string {
	if strings.EqualFold(strings.TrimSpace(raw), ExecutionModeShadow) {
		return ExecutionModeShadow
	}
	return ExecutionModeClosedLoop
}

func ensureDecisionAndTraceContext(ctx context.Context, now time.Time) (context.Context, string, string, error) {
	decisionID, err := optimizationUUIDv7(now)
	if err != nil {
		return ctx, "", "", fmt.Errorf("generate decision id: %w", err)
	}
	spanCtx := observability.SpanContextFromContext(ctx)
	if spanCtx.Valid() {
		return ctx, decisionID, spanCtx.TraceID, nil
	}
	traceID := randomNonZeroHexID(16)
	spanID := randomNonZeroHexID(8)
	traceparent := fmt.Sprintf("00-%s-%s-01", traceID, spanID)
	tracer := observability.NewTracer("optimization-service", nil)
	return observability.ContextWithRemoteParent(ctx, tracer, traceparent, ""), decisionID, traceID, nil
}

func ensureMonitorTraceContext(ctx context.Context, monitorTraceID string) (context.Context, string) {
	if clean := normalizeTraceID(monitorTraceID); clean != "" {
		if spanCtx := observability.SpanContextFromContext(ctx); spanCtx.Valid() && spanCtx.TraceID == clean {
			return ctx, clean
		}
		traceparent := fmt.Sprintf("00-%s-%s-01", clean, randomNonZeroHexID(8))
		tracer := observability.NewTracer("optimization-service", nil)
		return observability.ContextWithRemoteParent(ctx, tracer, traceparent, ""), clean
	}
	if spanCtx := observability.SpanContextFromContext(ctx); spanCtx.Valid() {
		return ctx, spanCtx.TraceID
	}
	traceID := randomNonZeroHexID(16)
	traceparent := fmt.Sprintf("00-%s-%s-01", traceID, randomNonZeroHexID(8))
	tracer := observability.NewTracer("optimization-service", nil)
	return observability.ContextWithRemoteParent(ctx, tracer, traceparent, ""), traceID
}

func normalizeTraceID(raw string) string {
	trimmed := strings.ToLower(strings.TrimSpace(raw))
	if len(trimmed) != 32 {
		return ""
	}
	allZero := true
	for i := 0; i < len(trimmed); i++ {
		ch := trimmed[i]
		isHex := (ch >= '0' && ch <= '9') || (ch >= 'a' && ch <= 'f')
		if !isHex {
			return ""
		}
		if ch != '0' {
			allZero = false
		}
	}
	if allZero {
		return ""
	}
	return trimmed
}

func randomNonZeroHexID(byteLen int) string {
	buf := make([]byte, byteLen)
	for {
		if _, err := rand.Read(buf); err != nil {
			now := uint64(time.Now().UnixNano())
			for idx := range buf {
				buf[idx] = byte(now >> ((idx % 8) * 8))
			}
			buf[0] |= 0x01
			return hex.EncodeToString(buf)
		}
		nonZero := false
		for _, b := range buf {
			if b != 0 {
				nonZero = true
				break
			}
		}
		if nonZero {
			return hex.EncodeToString(buf)
		}
	}
}
