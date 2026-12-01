package edgedaemon

import (
	"context"
	"errors"
	"sync/atomic"
	"testing"
	"time"
)

func TestEnsureMQTTSessionWithRetryRecoversAfterTransientStartupError(t *testing.T) {
	var attempts atomic.Int32
	ok := ensureMQTTSessionWithRetry(t.Context(), time.Millisecond, 4*time.Millisecond, nil, func(context.Context) error {
		if attempts.Add(1) < 3 {
			return errors.New("transient missing cert during atomic cutover")
		}
		return nil
	})
	if !ok || attempts.Load() != 3 {
		t.Fatalf("expected recovery on 3rd attempt, got ok=%v attempts=%d", ok, attempts.Load())
	}

	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if ensureMQTTSessionWithRetry(ctx, time.Millisecond, 4*time.Millisecond, nil, func(context.Context) error {
		return errors.New("unreachable")
	}) {
		t.Fatal("expected canceled ctx to stop retry loop cleanly")
	}
}
