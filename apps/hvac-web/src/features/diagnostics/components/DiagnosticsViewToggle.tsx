import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';

const SELECTED = 'data-[state=on]:border-primary data-[state=on]:bg-primary-soft data-[state=on]:text-primary';

export function DiagnosticsViewToggle({
  view,
  onChange,
}: {
  readonly view: 'findings' | 'waveforms';
  readonly onChange: (next: 'findings' | 'waveforms') => void;
}) {
  return (
    <ToggleGroup
      type="single"
      variant="outline"
      value={view}
      onValueChange={(v) => {
        if (v === 'findings' || v === 'waveforms') onChange(v);
      }}
      aria-label="诊断工作区视图切换"
    >
      <ToggleGroupItem value="findings" className={SELECTED}>诊断结论</ToggleGroupItem>
      <ToggleGroupItem value="waveforms" className={SELECTED}>高频波形抓拍</ToggleGroupItem>
    </ToggleGroup>
  );
}
