package edgecontrol

import (
	"bufio"
	"encoding/json"
	"fmt"
	"os"
	"time"
)

func (store *FileTimedata) referenceNowLocked(hintNow time.Time) time.Time {
	if store.opts.Now != nil {
		return store.opts.Now().UTC()
	}
	ref := hintNow.UTC()
	for _, rec := range store.records {
		obs := rec.Sample.ObservedAt.UTC()
		if ref.IsZero() || obs.After(ref) {
			ref = obs
		}
	}
	return ref
}

func (store *FileTimedata) enforceRetentionLocked(hintNow time.Time, forceDiskCompact bool) error {
	affected := make(map[string]uint64)
	recordDrop := func(rec TimedataRecord) {
		if prev, ok := affected[rec.Address]; !ok || rec.Sequence > prev {
			affected[rec.Address] = rec.Sequence
		}
	}

	pruned := 0

	// 1. Age-based eviction.
	refNow := store.referenceNowLocked(hintNow)
	if !refNow.IsZero() && store.opts.MaxAge > 0 && len(store.records) > 0 {
		cutoff := refNow.Add(-store.opts.MaxAge)
		kept := store.records[:0]
		keptSizes := store.recordSizes[:0]
		for i, rec := range store.records {
			if rec.Sample.ObservedAt.Before(cutoff) {
				recordDrop(rec)
				pruned++
				continue
			}
			kept = append(kept, rec)
			keptSizes = append(keptSizes, store.recordSizes[i])
		}
		if pruned > 0 {
			store.records = append([]TimedataRecord(nil), kept...)
			store.recordSizes = append([]int(nil), keptSizes...)
		}
	}

	// 2. Count-based eviction.
	if store.opts.MaxRecords > 0 && len(store.records) > store.opts.MaxRecords {
		excess := len(store.records) - store.opts.MaxRecords
		for i := range excess {
			recordDrop(store.records[i])
		}
		store.records = append([]TimedataRecord(nil), store.records[excess:]...)
		store.recordSizes = append([]int(nil), store.recordSizes[excess:]...)
		pruned += excess
	}

	// 3. Disk-size-based eviction.
	var retainedBytes int64
	for _, sz := range store.recordSizes {
		retainedBytes += int64(sz)
	}
	diskOverBudget := store.historyBytes > store.opts.MaxDiskBytes || retainedBytes > store.opts.MaxDiskBytes
	if store.opts.MaxDiskBytes > 0 && retainedBytes > store.opts.MaxDiskBytes {
		drop := 0
		for drop < len(store.records) && retainedBytes > store.opts.MaxDiskBytes {
			recordDrop(store.records[drop])
			retainedBytes -= int64(store.recordSizes[drop])
			drop++
		}
		if drop > 0 {
			store.records = append([]TimedataRecord(nil), store.records[drop:]...)
			store.recordSizes = append([]int(nil), store.recordSizes[drop:]...)
			pruned += drop
		}
	}

	if pruned > 0 {
		store.evictedOnDisk += pruned
		store.rebuildAffectedLatestLocked(affected)
	}

	needDiskCompact := diskOverBudget ||
		(store.evictedOnDisk > 0 && (forceDiskCompact ||
			len(store.records) == 0 ||
			store.opts.MaxRecords <= timedataImmediateDiskTrimRecords ||
			store.evictedOnDisk >= max(timedataDiskCompactBatchThreshold, store.opts.MaxRecords/10)))

	if needDiskCompact {
		return store.compactHistoryLocked()
	}
	return nil
}

func (store *FileTimedata) rebuildAffectedLatestLocked(affected map[string]uint64) {
	if len(affected) == 0 {
		return
	}
	dirty := make(map[string]struct{}, len(affected))
	for addr, maxDroppedSeq := range affected {
		if cur, exists := store.latest[addr]; exists && cur.Sequence <= maxDroppedSeq {
			delete(store.latest, addr)
			dirty[addr] = struct{}{}
		}
	}
	if len(dirty) == 0 {
		return
	}
	for _, rec := range store.records {
		if _, need := dirty[rec.Address]; !need {
			continue
		}
		if cur, exists := store.latest[rec.Address]; !exists || sampleIsNewer(rec.Sample, cur.Sample) {
			store.latest[rec.Address] = rec
		}
	}
}

func (store *FileTimedata) compactHistoryLocked() error {
	tmpPath := store.historyPath() + ".tmp"
	file, err := os.OpenFile(tmpPath, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o600)
	if err != nil {
		return fmt.Errorf("create Edge Timedata compacted history: %w", err)
	}

	bw := bufio.NewWriterSize(file, 64*1024)
	newSizes := make([]int, len(store.records))
	var totalBytes int64
	for i, record := range store.records {
		payload, err := json.Marshal(record)
		if err != nil {
			_ = file.Close()
			_ = os.Remove(tmpPath)
			return err
		}
		payload = append(payload, '\n')
		if _, err := bw.Write(payload); err != nil {
			_ = file.Close()
			_ = os.Remove(tmpPath)
			return fmt.Errorf("write Edge Timedata compacted history: %w", err)
		}
		newSizes[i] = len(payload)
		totalBytes += int64(len(payload))
	}
	if err := bw.Flush(); err != nil {
		_ = file.Close()
		_ = os.Remove(tmpPath)
		return fmt.Errorf("flush Edge Timedata compacted history: %w", err)
	}
	if err := file.Sync(); err != nil {
		_ = file.Close()
		_ = os.Remove(tmpPath)
		return fmt.Errorf("sync Edge Timedata compacted history: %w", err)
	}
	if err := file.Close(); err != nil {
		_ = os.Remove(tmpPath)
		return fmt.Errorf("close Edge Timedata compacted history: %w", err)
	}
	if err := os.Rename(tmpPath, store.historyPath()); err != nil {
		_ = os.Remove(tmpPath)
		return fmt.Errorf("commit Edge Timedata compacted history: %w", err)
	}
	store.recordSizes = newSizes
	store.historyBytes = totalBytes
	store.evictedOnDisk = 0
	return nil
}
