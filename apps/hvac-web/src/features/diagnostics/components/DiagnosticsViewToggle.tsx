import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';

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
      value={view}
      onValueChange={(v) => {
        if (v === 'findings' || v === 'waveforms') onChange(v);
      }}
      aria-label="诊断工作区视图切换"
    >
      <ToggleGroupItem value="findings">诊断结论</ToggleGroupItem>
      <ToggleGroupItem value="waveforms">高频波形抓拍</ToggleGroupItem>
    </ToggleGroup>
  );
}
