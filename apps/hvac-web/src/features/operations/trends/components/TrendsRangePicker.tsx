import { useState } from 'react';
import { CalendarClock } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { siteMidnight, wallTime } from '@/lib/site-time';
import type { TrendGranularity } from '../timeline';
import type { ResolvedTrendWindow, TrendWindowPreset } from '../trends-model';
import { GRANULARITY_LABELS } from '../trends-presentation';

const WINDOW_ITEMS: readonly { readonly value: Exclude<TrendWindowPreset, 'custom'>; readonly label: string }[] = [
  { value: '1h', label: '1 小时' },
  { value: '6h', label: '6 小时' },
  { value: 'today', label: '今日' },
  { value: '7d', label: '7 天' },
];

const MAX_CUSTOM_MS = 366 * 86_400_000;

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function toLocalInput(ms: number, timezone: string): string {
  const w = wallTime(new Date(ms), timezone);
  return `${w.year}-${pad2(w.month)}-${pad2(w.day)}T${pad2(w.hour)}:${pad2(w.minute)}`;
}

function fromLocalInput(raw: string, timezone: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(raw.trim());
  if (!match) return null;
  const part = (index: number) => Number(match[index]);
  const ms = siteMidnight(part(1), part(2), part(3), timezone).getTime() + (part(4) * 60 + part(5)) * 60_000;
  return Number.isFinite(ms) ? ms : null;
}

export function TrendsRangePicker({
  windowState,
  timezone,
  nowMs,
  onSelectWindow,
  onApplyCustomRange,
  onSelectGranularity,
}: {
  readonly windowState: ResolvedTrendWindow;
  readonly timezone: string;
  readonly nowMs: number;
  readonly onSelectWindow: (preset: Exclude<TrendWindowPreset, 'custom'>) => void;
  readonly onApplyCustomRange: (fromMs: number, toMs: number) => void;
  readonly onSelectGranularity: (granularity: TrendGranularity) => void;
}) {
  const [open, setOpen] = useState(false);
  const [fromDraft, setFromDraft] = useState('');
  const [toDraft, setToDraft] = useState('');
  const fromMs = fromLocalInput(fromDraft, timezone);
  const toMs = fromLocalInput(toDraft, timezone);
  const problem =
    fromMs === null || toMs === null
      ? '请填写开始和结束时间'
      : toMs <= fromMs
        ? '结束时间要晚于开始时间'
        : toMs - fromMs > MAX_CUSTOM_MS
          ? '一次最多查看 366 天'
          : fromMs >= nowMs
            ? '开始时间不能晚于现在'
            : null;

  return (
    <div className="flex flex-wrap items-center gap-2">
      <ToggleGroup
        type="single"
        variant="outline"
        size="sm"
        spacing={0}
        value={windowState.preset === 'custom' ? '' : windowState.preset}
        onValueChange={(value) => {
          const matched = WINDOW_ITEMS.find((item) => item.value === value);
          if (matched) onSelectWindow(matched.value);
        }}
        aria-label="时间范围"
      >
        {WINDOW_ITEMS.map((item) => (
          <ToggleGroupItem key={item.value} value={item.value} className="px-3">
            {item.label}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>

      <Popover
        open={open}
        onOpenChange={(next) => {
          if (next) {
            setFromDraft(toLocalInput(windowState.fromMs, timezone));
            setToDraft(toLocalInput(windowState.toMs, timezone));
          }
          setOpen(next);
        }}
      >
        <PopoverTrigger asChild>
          <Button variant="outline" size="sm" aria-pressed={windowState.preset === 'custom'}>
            <CalendarClock data-icon="inline-start" />
            自定义
          </Button>
        </PopoverTrigger>
        <PopoverContent align="end" className="flex w-72 flex-col gap-3">
          <p className="text-xs font-medium">自定义时段（站点时间）</p>
          <label className="flex flex-col gap-1.5 text-xs font-medium text-muted-foreground">
            开始时间
            <Input type="datetime-local" value={fromDraft} onChange={(ev) => setFromDraft(ev.target.value)} className="font-mono tabular-nums" />
          </label>
          <label className="flex flex-col gap-1.5 text-xs font-medium text-muted-foreground">
            结束时间
            <Input type="datetime-local" value={toDraft} onChange={(ev) => setToDraft(ev.target.value)} className="font-mono tabular-nums" />
          </label>
          {problem && fromDraft && toDraft ? <p className="text-xs text-destructive-text">{problem}</p> : null}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={() => setOpen(false)}>
              取消
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={problem !== null}
              onClick={() => {
                if (problem !== null || fromMs === null || toMs === null) return;
                onApplyCustomRange(fromMs, Math.min(toMs, nowMs));
                setOpen(false);
              }}
            >
              查看这段时间
            </Button>
          </div>
        </PopoverContent>
      </Popover>

      <Select value={windowState.granularity} onValueChange={(value) => {
          const matched = windowState.allowedGranularities.find((granularity) => granularity === value);
          if (matched) onSelectGranularity(matched);
        }}>
        <SelectTrigger aria-label="时间间隔" className="w-32 min-w-0">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {windowState.allowedGranularities.map((granularity) => (
            <SelectItem key={granularity} value={granularity}>
              {GRANULARITY_LABELS[granularity]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
