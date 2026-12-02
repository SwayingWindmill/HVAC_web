package edgecontrol

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func timedataDescriptor(componentID, channelID, pointID string, localPriority DataPriority, access AccessMode) ChannelDescriptor {
	return ChannelDescriptor{
		ComponentID:               componentID,
		ChannelID:                 channelID,
		PointID:                   pointID,
		DataType:                  DataTypeDouble,
		Access:                    access,
		Unit:                      "kW",
		Category:                  ChannelCategoryOpenemsType,
		PollPriority:              PriorityHigh,
		LocalPersistencePriority:  localPriority,
		RemotePersistencePriority: localPriority,
		AggregationPriority:       PriorityMedium,
		ResendPriority:            localPriority,
	}
}

func TestFileTimedataFiltersByLocalPersistenceAndExcludesWriteOnly(t *testing.T) {
	store, err := OpenFileTimedata(t.TempDir(), PriorityHigh)
	if err != nil {
		t.Fatal(err)
	}
	runtime := NewRuntime()
	high := timedataDescriptor("chiller01", "Power", "point-power", PriorityHigh, AccessReadOnly)
	low := timedataDescriptor("chiller01", "Diagnostic", "point-diagnostic", PriorityLow, AccessReadOnly)
	writeOnly := timedataDescriptor("chiller01", "Setpoint", "point-setpoint", PriorityVeryHigh, AccessWriteOnly)
	for _, descriptor := range []ChannelDescriptor{high, low, writeOnly} {
		if err := runtime.Register(descriptor); err != nil {
			t.Fatal(err)
		}
	}
	observed := time.Unix(5000, 0).UTC()
	for index, descriptor := range []ChannelDescriptor{high, low, writeOnly} {
		if err := runtime.PublishNext(descriptor.Address(), Sample{Value: DoubleValue(float64(index + 1)), Quality: QualityGood, ObservedAt: observed, Sequence: 1}); err != nil {
			t.Fatal(err)
		}
	}
	written, err := store.RecordImage(runtime.SwitchProcessImage(observed))
	if err != nil {
		t.Fatal(err)
	}
	if written != 1 {
		t.Fatalf("local persistence policy wrote %d records, want 1", written)
	}
	if _, ok := store.Latest(high.Address()); !ok {
		t.Fatal("eligible high-priority Channel was not persisted")
	}
	if _, ok := store.Latest(low.Address()); ok {
		t.Fatal("low-priority Channel bypassed local persistence threshold")
	}
	if _, ok := store.Latest(writeOnly.Address()); ok {
		t.Fatal("write-only Channel was persisted")
	}
}

func TestFileTimedataPersistsHighResolutionHistoryAndRestoresLatest(t *testing.T) {
	directory := t.TempDir()
	store, err := OpenFileTimedata(directory, PriorityLow)
	if err != nil {
		t.Fatal(err)
	}
	runtime := NewRuntime()
	descriptor := timedataDescriptor("chwp01", "Power", "point-chwp-power", PriorityHigh, AccessReadOnly)
	if err := runtime.Register(descriptor); err != nil {
		t.Fatal(err)
	}
	base := time.Unix(5100, 0).UTC()
	for index, value := range []float64{10, 11, 12} {
		observed := base.Add(time.Duration(index) * time.Second)
		if err := runtime.PublishNext(descriptor.Address(), Sample{Value: DoubleValue(value), Quality: QualityGood, ObservedAt: observed, Sequence: uint64(index + 1)}); err != nil {
			t.Fatal(err)
		}
		if written, err := store.RecordImage(runtime.SwitchProcessImage(observed)); err != nil || written != 1 {
			t.Fatalf("record sample %d: written=%d err=%v", index, written, err)
		}
	}

	history, err := store.History(descriptor.Address(), 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(history) != 3 || history[0].Sample.Value.Double != 10 || history[1].Sample.Value.Double != 11 || history[2].Sample.Value.Double != 12 {
		t.Fatalf("high-resolution history was not preserved: %#v", history)
	}

	reopened, err := OpenFileTimedata(directory, PriorityLow)
	if err != nil {
		t.Fatal(err)
	}
	latest, ok := reopened.Latest(descriptor.Address())
	if !ok || latest.Sample.Value.Double != 12 || latest.PointID != descriptor.PointID || latest.Sequence != 3 {
		t.Fatalf("latest value did not survive restart: %#v ok=%v", latest, ok)
	}

	observed := base.Add(3 * time.Second)
	if err := runtime.PublishNext(descriptor.Address(), Sample{Value: DoubleValue(13), Quality: QualityGood, ObservedAt: observed, Sequence: 4}); err != nil {
		t.Fatal(err)
	}
	if written, err := reopened.RecordImage(runtime.SwitchProcessImage(observed)); err != nil || written != 1 {
		t.Fatalf("record after reopen: written=%d err=%v", written, err)
	}
	latest, _ = reopened.Latest(descriptor.Address())
	if latest.Sequence != 4 || latest.Sample.Value.Double != 13 {
		t.Fatalf("durable Timedata sequence did not continue after restart: %#v", latest)
	}
}

func TestFileTimedataDoesNotDuplicateUnchangedProcessImage(t *testing.T) {
	store, err := OpenFileTimedata(t.TempDir(), PriorityLow)
	if err != nil {
		t.Fatal(err)
	}
	runtime := NewRuntime()
	descriptor := timedataDescriptor("chiller01", "Power", "point-chiller-power", PriorityHigh, AccessReadOnly)
	if err := runtime.Register(descriptor); err != nil {
		t.Fatal(err)
	}
	observed := time.Unix(5200, 0).UTC()
	if err := runtime.PublishNext(descriptor.Address(), Sample{Value: DoubleValue(220), Quality: QualityGood, ObservedAt: observed, Sequence: 1}); err != nil {
		t.Fatal(err)
	}
	if written, err := store.RecordImage(runtime.SwitchProcessImage(observed)); err != nil || written != 1 {
		t.Fatalf("record first image: written=%d err=%v", written, err)
	}
	// Channel UPDATE fires every Cycle, but local Timedata must not duplicate the
	// identical canonical observation just because another Process Image was cut.
	if written, err := store.RecordImage(runtime.SwitchProcessImage(observed.Add(time.Second))); err != nil || written != 0 {
		t.Fatalf("unchanged process image duplicated Timedata: written=%d err=%v", written, err)
	}
}

func TestFileTimedataQueryRangeSelectsTimeAndChannels(t *testing.T) {
	store, err := OpenFileTimedata(t.TempDir(), PriorityLow)
	if err != nil {
		t.Fatal(err)
	}
	runtime := NewRuntime()
	first := timedataDescriptor("chwp01", "Power", "point-power-1", PriorityHigh, AccessReadOnly)
	second := timedataDescriptor("cwp01", "Power", "point-power-2", PriorityHigh, AccessReadOnly)
	for _, descriptor := range []ChannelDescriptor{first, second} {
		if err := runtime.Register(descriptor); err != nil {
			t.Fatal(err)
		}
	}
	base := time.Unix(5300, 0).UTC()
	for sequence := 1; sequence <= 3; sequence++ {
		observed := base.Add(time.Duration(sequence-1) * time.Minute)
		for index, descriptor := range []ChannelDescriptor{first, second} {
			if err := runtime.PublishNext(descriptor.Address(), Sample{Value: DoubleValue(float64(sequence*10 + index)), Quality: QualityGood, ObservedAt: observed, Sequence: uint64(sequence)}); err != nil {
				t.Fatal(err)
			}
		}
		if _, err := store.RecordImage(runtime.SwitchProcessImage(observed)); err != nil {
			t.Fatal(err)
		}
	}

	records, err := store.QueryRange(base.Add(time.Minute), base.Add(3*time.Minute), []string{first.Address()}, 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(records) != 2 || records[0].Address != first.Address() || records[0].Sample.Value.Double != 20 || records[1].Sample.Value.Double != 30 {
		t.Fatalf("range query returned wrong records: %#v", records)
	}
}

func TestFileTimedataRecoversTruncatedTrailingLineAndContinuesCleanly(t *testing.T) {
	dir := t.TempDir()
	store, err := OpenFileTimedata(dir, PriorityLow)
	if err != nil {
		t.Fatal(err)
	}
	runtime := NewRuntime()
	desc := timedataDescriptor("chiller01", "Power", "point-power", PriorityHigh, AccessReadOnly)
	if err := runtime.Register(desc); err != nil {
		t.Fatal(err)
	}
	base := time.Unix(6000, 0).UTC()
	for i := 1; i <= 3; i++ {
		at := base.Add(time.Duration(i) * time.Second)
		if err := runtime.PublishNext(desc.Address(), Sample{Value: DoubleValue(float64(i * 10)), Quality: QualityGood, ObservedAt: at, Sequence: uint64(i)}); err != nil {
			t.Fatal(err)
		}
		if _, err := store.RecordImage(runtime.SwitchProcessImage(at)); err != nil {
			t.Fatal(err)
		}
	}

	historyPath := filepath.Join(dir, "history.jsonl")
	f, err := os.OpenFile(historyPath, os.O_WRONLY|os.O_APPEND, 0o600)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.WriteString(`{"sequence":4,"address":"chiller01/Power"`); err != nil {
		_ = f.Close()
		t.Fatal(err)
	}
	_ = f.Close()

	reopened, err := OpenFileTimedata(dir, PriorityLow)
	if err != nil {
		t.Fatalf("OpenFileTimedata failed on truncated trailing line: %v", err)
	}
	if reopened.LatestSequence() != 3 {
		t.Fatalf("LatestSequence() = %d, want 3", reopened.LatestSequence())
	}

	at4 := base.Add(4 * time.Second)
	if err := runtime.PublishNext(desc.Address(), Sample{Value: DoubleValue(40), Quality: QualityGood, ObservedAt: at4, Sequence: 4}); err != nil {
		t.Fatal(err)
	}
	if _, err := reopened.RecordImage(runtime.SwitchProcessImage(at4)); err != nil {
		t.Fatalf("RecordImage after crash recovery failed: %v", err)
	}

	raw, err := os.ReadFile(historyPath)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(raw), `"sequence":4,"address":"chiller01/Power"`+"\n") == false && len(strings.Split(strings.TrimSpace(string(raw)), "\n")) != 4 {
		t.Fatalf("expected 4 clean lines after truncation and append, got:\n%s", string(raw))
	}

	reopened2, err := OpenFileTimedata(dir, PriorityLow)
	if err != nil {
		t.Fatalf("second reopen failed: %v", err)
	}
	if reopened2.LatestSequence() != 4 {
		t.Fatalf("LatestSequence() after append = %d, want 4", reopened2.LatestSequence())
	}
}

func TestFileTimedataQueryAfterSequenceBatchedAndLookup(t *testing.T) {
	dir := t.TempDir()
	store, err := OpenFileTimedata(dir, PriorityLow)
	if err != nil {
		t.Fatal(err)
	}
	runtime := NewRuntime()
	high := timedataDescriptor("chiller01", "Power", "point-power", PriorityHigh, AccessReadOnly)
	low := timedataDescriptor("chiller01", "Temp", "point-temp", PriorityLow, AccessReadOnly)
	for _, desc := range []ChannelDescriptor{high, low} {
		if err := runtime.Register(desc); err != nil {
			t.Fatal(err)
		}
	}

	base := time.Unix(7000, 0).UTC()
	const totalCycles = 1500
	for i := 1; i <= totalCycles; i++ {
		at := base.Add(time.Duration(i) * time.Second)
		_ = runtime.PublishNext(high.Address(), Sample{Value: DoubleValue(float64(i)), Quality: QualityGood, ObservedAt: at, Sequence: uint64(i)})
		_ = runtime.PublishNext(low.Address(), Sample{Value: DoubleValue(float64(i) * 0.1), Quality: QualityGood, ObservedAt: at, Sequence: uint64(i)})
		if _, err := store.RecordImage(runtime.SwitchProcessImage(at)); err != nil {
			t.Fatal(err)
		}
	}

	var cursor uint64
	var drained []TimedataRecord
	for {
		batch, err := store.QueryAfterSequence(cursor, 50, func(rec TimedataRecord) bool {
			return rec.Address == high.Address()
		})
		if err != nil {
			t.Fatal(err)
		}
		if len(batch) == 0 {
			break
		}
		drained = append(drained, batch...)
		cursor = batch[len(batch)-1].Sequence
	}
	if len(drained) != totalCycles {
		t.Fatalf("drained %d HIGH records, want %d", len(drained), totalCycles)
	}
	if seq, ok := store.LookupSequence(high.Address(), base.Add(100*time.Second), 0); !ok || seq == 0 {
		t.Fatalf("expected LookupSequence hit for 100s observation, got seq=%d ok=%v", seq, ok)
	}
}

func TestFileTimedataPurgeClearsMemoryAndDisk(t *testing.T) {
	dir := t.TempDir()
	store, err := OpenFileTimedata(dir, PriorityLow)
	if err != nil {
		t.Fatal(err)
	}
	runtime := NewRuntime()
	desc := timedataDescriptor("chiller01", "Power", "point-power", PriorityHigh, AccessReadOnly)
	if err := runtime.Register(desc); err != nil {
		t.Fatal(err)
	}
	at := time.Unix(8000, 0).UTC()
	_ = runtime.PublishNext(desc.Address(), Sample{Value: DoubleValue(42.5), Quality: QualityGood, ObservedAt: at, Sequence: 1})
	if _, err := store.RecordImage(runtime.SwitchProcessImage(at)); err != nil {
		t.Fatal(err)
	}
	if store.LatestSequence() == 0 {
		t.Fatal("expected non-zero LatestSequence before Purge")
	}

	if err := store.Purge(); err != nil {
		t.Fatalf("Purge failed: %v", err)
	}
	if store.LatestSequence() != 0 {
		t.Fatalf("expected LatestSequence=0 after Purge, got %d", store.LatestSequence())
	}
	if _, ok := store.Latest(desc.Address()); ok {
		t.Fatal("expected Latest to miss after Purge")
	}
	reopened, err := OpenFileTimedata(dir, PriorityLow)
	if err != nil {
		t.Fatalf("OpenFileTimedata after Purge failed: %v", err)
	}
	if reopened.LatestSequence() != 0 {
		t.Fatalf("expected clean disk reopen LatestSequence=0, got %d", reopened.LatestSequence())
	}
}

func TestFileTimedataDefaultsMatchEG8200RetentionLimits(t *testing.T) {
	store, err := OpenFileTimedata(t.TempDir(), PriorityLow)
	if err != nil {
		t.Fatal(err)
	}
	if store.opts.MaxRecords != 50000 || store.opts.MaxDiskBytes != 32<<20 || store.opts.MaxAge != 7*24*time.Hour {
		t.Fatalf("unexpected default retention options: %+v", store.opts)
	}
}

func TestFileTimedataBoundsMaxRecordsAndPreservesMonotonicSequence(t *testing.T) {
	dir := t.TempDir()
	store, err := OpenFileTimedataWithOptions(dir, PriorityLow, FileTimedataOptions{
		MaxRecords: 5,
	})
	if err != nil {
		t.Fatal(err)
	}
	rt := NewRuntime()
	desc := timedataDescriptor("chiller01", "Power", "point-power", PriorityHigh, AccessReadOnly)
	if err := rt.Register(desc); err != nil {
		t.Fatal(err)
	}

	base := time.Date(2026, 11, 20, 0, 0, 0, 0, time.UTC)
	for i := 1; i <= 12; i++ {
		at := base.Add(time.Duration(i) * time.Second)
		if err := rt.PublishNext(desc.Address(), Sample{Value: DoubleValue(float64(i * 10)), Quality: QualityGood, ObservedAt: at, Sequence: uint64(i)}); err != nil {
			t.Fatal(err)
		}
		if _, err := store.RecordImage(rt.SwitchProcessImage(at)); err != nil {
			t.Fatal(err)
		}
	}

	if store.LatestSequence() != 12 {
		t.Fatalf("LatestSequence = %d, want 12", store.LatestSequence())
	}
	recs, err := store.QueryAfterSequence(0, 100, nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(recs) != 5 || recs[0].Sequence != 8 || recs[4].Sequence != 12 {
		t.Fatalf("retained records = %+v, want sequences 8..12", recs)
	}

	historyBytes, err := os.ReadFile(filepath.Join(dir, "history.jsonl"))
	if err != nil {
		t.Fatal(err)
	}
	if lines := strings.Split(strings.TrimSpace(string(historyBytes)), "\n"); len(lines) != 5 {
		t.Fatalf("compacted history.jsonl lines = %d, want 5", len(lines))
	}

	reopened, err := OpenFileTimedataWithOptions(dir, PriorityLow, FileTimedataOptions{
		MaxRecords: 5,
	})
	if err != nil {
		t.Fatal(err)
	}
	if reopened.LatestSequence() != 12 {
		t.Fatalf("reopened LatestSequence = %d, want 12", reopened.LatestSequence())
	}
	at13 := base.Add(13 * time.Second)
	if err := rt.PublishNext(desc.Address(), Sample{Value: DoubleValue(130), Quality: QualityGood, ObservedAt: at13, Sequence: 13}); err != nil {
		t.Fatal(err)
	}
	if _, err := reopened.RecordImage(rt.SwitchProcessImage(at13)); err != nil {
		t.Fatal(err)
	}
	if reopened.LatestSequence() != 13 {
		t.Fatalf("LatestSequence after reopen append = %d, want 13", reopened.LatestSequence())
	}
	recsAfter, err := reopened.QueryAfterSequence(0, 100, nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(recsAfter) != 5 || recsAfter[0].Sequence != 9 || recsAfter[4].Sequence != 13 {
		t.Fatalf("retained records after reopen = %+v, want sequences 9..13", recsAfter)
	}
}

func TestFileTimedataBoundsMaxDiskBytes(t *testing.T) {
	dir := t.TempDir()
	const maxDiskBytes = int64(600)
	store, err := OpenFileTimedataWithOptions(dir, PriorityLow, FileTimedataOptions{
		MaxRecords:   1000,
		MaxDiskBytes: maxDiskBytes,
	})
	if err != nil {
		t.Fatal(err)
	}
	rt := NewRuntime()
	desc := timedataDescriptor("chiller01", "Power", "point-power", PriorityHigh, AccessReadOnly)
	if err := rt.Register(desc); err != nil {
		t.Fatal(err)
	}

	base := time.Date(2026, 11, 20, 1, 0, 0, 0, time.UTC)
	for i := 1; i <= 15; i++ {
		at := base.Add(time.Duration(i) * time.Second)
		_ = rt.PublishNext(desc.Address(), Sample{Value: DoubleValue(float64(i)), Quality: QualityGood, ObservedAt: at, Sequence: uint64(i)})
		if _, err := store.RecordImage(rt.SwitchProcessImage(at)); err != nil {
			t.Fatal(err)
		}
	}

	info, err := os.Stat(filepath.Join(dir, "history.jsonl"))
	if err != nil {
		t.Fatal(err)
	}
	if info.Size() > maxDiskBytes {
		t.Fatalf("history.jsonl size = %d, exceeds MaxDiskBytes=%d", info.Size(), maxDiskBytes)
	}
	recs, err := store.QueryAfterSequence(0, 100, nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(recs) == 0 || len(recs) >= 15 || recs[len(recs)-1].Sequence != 15 {
		t.Fatalf("expected trimmed newest records ending at seq 15, got %+v", recs)
	}
	if store.LatestSequence() != 15 {
		t.Fatalf("LatestSequence = %d, want 15", store.LatestSequence())
	}

	reopened, err := OpenFileTimedataWithOptions(dir, PriorityLow, FileTimedataOptions{
		MaxRecords:   1000,
		MaxDiskBytes: maxDiskBytes,
	})
	if err != nil {
		t.Fatal(err)
	}
	if reopened.LatestSequence() != 15 {
		t.Fatalf("reopened LatestSequence = %d, want 15", reopened.LatestSequence())
	}
}

func TestFileTimedataBoundsMaxAgeAndPreservesNextSequenceWhenAllExpired(t *testing.T) {
	dir := t.TempDir()
	curTime := time.Date(2026, 11, 20, 8, 0, 0, 0, time.UTC)
	nowFn := func() time.Time { return curTime }

	store, err := OpenFileTimedataWithOptions(dir, PriorityLow, FileTimedataOptions{
		MaxAge: 24 * time.Hour,
		Now:    nowFn,
	})
	if err != nil {
		t.Fatal(err)
	}
	rt := NewRuntime()
	desc := timedataDescriptor("chiller01", "Power", "point-power", PriorityHigh, AccessReadOnly)
	if err := rt.Register(desc); err != nil {
		t.Fatal(err)
	}

	for i := 1; i <= 5; i++ {
		at := curTime.Add(time.Duration(i) * time.Minute)
		_ = rt.PublishNext(desc.Address(), Sample{Value: DoubleValue(float64(i)), Quality: QualityGood, ObservedAt: at, Sequence: uint64(i)})
		if _, err := store.RecordImage(rt.SwitchProcessImage(at)); err != nil {
			t.Fatal(err)
		}
	}
	if store.LatestSequence() != 5 {
		t.Fatalf("LatestSequence = %d, want 5", store.LatestSequence())
	}

	// Advance clock past MaxAge so all 5 samples expire on reopen.
	curTime = curTime.Add(26 * time.Hour)
	reopened, err := OpenFileTimedataWithOptions(dir, PriorityLow, FileTimedataOptions{
		MaxAge: 24 * time.Hour,
		Now:    nowFn,
	})
	if err != nil {
		t.Fatal(err)
	}
	if reopened.LatestSequence() != 5 {
		t.Fatalf("LatestSequence after full MaxAge expiry = %d, want 5", reopened.LatestSequence())
	}
	if _, ok := reopened.Latest(desc.Address()); ok {
		t.Fatal("expected expired Latest sample to be evicted")
	}
	recs, err := reopened.QueryAfterSequence(0, 100, nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(recs) != 0 {
		t.Fatalf("expected 0 retained records after MaxAge expiry, got %d", len(recs))
	}
	info, err := os.Stat(filepath.Join(dir, "history.jsonl"))
	if err != nil {
		t.Fatal(err)
	}
	if info.Size() != 0 {
		t.Fatalf("expected compacted history.jsonl size=0 after all expired, got %d", info.Size())
	}

	// Subsequent sample continues monotonically at sequence 6.
	_ = rt.PublishNext(desc.Address(), Sample{Value: DoubleValue(99), Quality: QualityGood, ObservedAt: curTime, Sequence: 6})
	if _, err := reopened.RecordImage(rt.SwitchProcessImage(curTime)); err != nil {
		t.Fatal(err)
	}
	if reopened.LatestSequence() != 6 {
		t.Fatalf("LatestSequence after post-expiry append = %d, want 6", reopened.LatestSequence())
	}
	latest, ok := reopened.Latest(desc.Address())
	if !ok || latest.Sequence != 6 || latest.Sample.Value.Double != 99 {
		t.Fatalf("unexpected Latest after post-expiry append: %+v ok=%v", latest, ok)
	}
}

func TestFileTimedataOpenCleansOrphanTmpAndDefersSmallExcessCompact(t *testing.T) {
	dir := t.TempDir()
	const seedRecords = 2100
	const reopenMaxRecords = 2050

	store, err := OpenFileTimedataWithOptions(dir, PriorityLow, FileTimedataOptions{
		MaxRecords:   5000,
		MaxDiskBytes: 32 << 20,
	})
	if err != nil {
		t.Fatal(err)
	}
	rt := NewRuntime()
	desc := timedataDescriptor("chiller01", "Power", "point-power", PriorityHigh, AccessReadOnly)
	if err := rt.Register(desc); err != nil {
		t.Fatal(err)
	}

	base := time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC)
	for i := 1; i <= seedRecords; i++ {
		at := base.Add(time.Duration(i) * time.Second)
		_ = rt.PublishNext(desc.Address(), Sample{Value: DoubleValue(float64(i)), Quality: QualityGood, ObservedAt: at, Sequence: uint64(i)})
		if _, err := store.RecordImage(rt.SwitchProcessImage(at)); err != nil {
			t.Fatal(err)
		}
	}

	orphanTmpPath := filepath.Join(dir, "history.jsonl.tmp")
	if err := os.WriteFile(orphanTmpPath, []byte(`{"partial":`), 0o600); err != nil {
		t.Fatal(err)
	}

	reopened, err := OpenFileTimedataWithOptions(dir, PriorityLow, FileTimedataOptions{
		MaxRecords:   reopenMaxRecords,
		MaxDiskBytes: 32 << 20,
	})
	if err != nil {
		t.Fatalf("reopen FileTimedata: %v", err)
	}
	if _, statErr := os.Stat(orphanTmpPath); !os.IsNotExist(statErr) {
		t.Fatalf("expected orphan %s to be removed on open, statErr=%v", orphanTmpPath, statErr)
	}

	memRecs, err := reopened.QueryAfterSequence(0, 5000, nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(memRecs) != reopenMaxRecords || memRecs[0].Sequence != 51 || memRecs[len(memRecs)-1].Sequence != seedRecords {
		t.Fatalf("in-memory retained count=%d range=[%d..%d], want %d [51..%d]",
			len(memRecs), memRecs[0].Sequence, memRecs[len(memRecs)-1].Sequence, reopenMaxRecords, seedRecords)
	}

	// Small excess (50 < max(256, 2050/10)=256) should skip blocking disk compaction on cold start.
	rawBeforeBatch, err := os.ReadFile(filepath.Join(dir, "history.jsonl"))
	if err != nil {
		t.Fatal(err)
	}
	if lines := strings.Split(strings.TrimSpace(string(rawBeforeBatch)), "\n"); len(lines) != seedRecords {
		t.Fatalf("expected cold-start to defer small excess disk rewrite (lines=%d, want %d)", len(lines), seedRecords)
	}

	// Appending 206 more records crosses evictedOnDisk=256 and triggers buffered compaction.
	for i := seedRecords + 1; i <= seedRecords+206; i++ {
		at := base.Add(time.Duration(i) * time.Second)
		_ = rt.PublishNext(desc.Address(), Sample{Value: DoubleValue(float64(i)), Quality: QualityGood, ObservedAt: at, Sequence: uint64(i)})
		if _, err := reopened.RecordImage(rt.SwitchProcessImage(at)); err != nil {
			t.Fatal(err)
		}
	}

	rawCompacted, err := os.ReadFile(filepath.Join(dir, "history.jsonl"))
	if err != nil {
		t.Fatal(err)
	}
	if lines := strings.Split(strings.TrimSpace(string(rawCompacted)), "\n"); len(lines) != reopenMaxRecords {
		t.Fatalf("compacted history.jsonl lines = %d, want %d", len(lines), reopenMaxRecords)
	}

	reopened2, err := OpenFileTimedataWithOptions(dir, PriorityLow, FileTimedataOptions{
		MaxRecords:   reopenMaxRecords,
		MaxDiskBytes: 32 << 20,
	})
	if err != nil {
		t.Fatalf("second reopen after buffered compaction failed: %v", err)
	}
	if reopened2.LatestSequence() != seedRecords+206 {
		t.Fatalf("LatestSequence after buffered compaction reopen = %d, want %d", reopened2.LatestSequence(), seedRecords+206)
	}
}
