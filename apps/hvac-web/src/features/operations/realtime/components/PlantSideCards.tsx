import { memo } from 'react';
import { Panel, PanelHeader } from '@/blocks/panel';
import { formatDecimal } from '@/lib/operator-format';
import { cn } from '@/lib/utils';
import { LowConfidenceBadge } from '../device-presentation';
import type { PlantReading, PlantUnit } from '../plant-model';
import type { PowerSplit } from '../process-flow-model';

// The quiet cards beside the plant diagram: where the electricity goes, and the outdoor air the towers work against.

const SHARE_TONES: readonly string[] = ['bg-foreground', 'bg-subtle-foreground', 'bg-chart-inactive', 'bg-input', 'bg-secondary'];

export const PowerSplitCard = memo(function PowerSplitCard({ split }: { readonly split: PowerSplit }) {
  return (
    <Panel role="region" aria-label="电用在哪">
      <PanelHeader title="电用在哪" caption="各设备电表" action={<span className="font-mono text-xs text-subtle-foreground">共 {formatDecimal(split.totalKw, 0)} kW</span>} />
      <div className="flex flex-col gap-3 px-4 pt-3 pb-4">
        <div className="flex h-2 gap-0.5 overflow-hidden rounded-sm" aria-hidden="true">
          {split.shares.map((share, index) => (
            <span key={share.key} className={cn('h-full', SHARE_TONES[index % SHARE_TONES.length])} style={{ flexGrow: share.kw, flexBasis: 0 }} />
          ))}
        </div>
        <ul className="flex flex-col gap-1.5">
          {split.shares.map((share, index) => (
            <li key={share.key} className="flex items-center gap-2 text-sm">
              <span className={cn('size-2 rounded-sm', SHARE_TONES[index % SHARE_TONES.length])} aria-hidden="true" />
              <span className="flex-1 text-muted-foreground">{share.label}</span>
              <span className="font-mono font-medium tabular-nums">{formatDecimal(share.kw, 0)} kW</span>
              <span className="w-10 text-right font-mono text-micro text-subtle-foreground tabular-nums">{Math.round(share.share * 100)} %</span>
            </li>
          ))}
        </ul>
        {split.unmetered.length > 0 ? <p className="text-micro text-subtle-foreground">{split.unmetered.join('、')}没有单独电表，计在其他里</p> : null}
      </div>
    </Panel>
  );
});

function AirReading({ label, reading }: { readonly label: string; readonly reading: PlantReading | null }) {
  const present = reading && reading.state === 'PRESENT' ? reading : null;
  const stale = present ? !present.current && !present.lowConfidence : false;
  return (
    <div className="flex min-w-0 flex-col">
      <span className="text-micro font-medium text-subtle-foreground">{label}</span>
      <span className={cn('text-metric-md font-semibold tabular-nums', present && !stale ? 'text-foreground' : 'text-muted-foreground')}>
        {present ? present.display : '—'}
        {present?.unit ? <span className="ml-0.5 text-micro font-medium tracking-normal text-subtle-foreground">{present.unit}</span> : null}
        {present?.lowConfidence ? <LowConfidenceBadge /> : null}
      </span>
    </div>
  );
}

export const OutdoorCard = memo(function OutdoorCard({ dryBulb, wetBulb, humidity, weather, onInspect }: {
  readonly dryBulb: PlantReading | null;
  readonly wetBulb: PlantReading | null;
  readonly humidity: PlantReading | null;
  readonly weather: PlantUnit | null;
  readonly onInspect: (deviceId: string) => void;
}) {
  const stale = [dryBulb, wetBulb, humidity].filter((reading) => reading?.state === 'PRESENT' && !reading.current && !reading.lowConfidence);
  return (
    <Panel role="region" aria-label="室外">
      <PanelHeader
        title="室外"
        action={weather ? <button type="button" onClick={() => onInspect(weather.deviceId)} className="cursor-pointer text-xs font-medium text-primary outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring-soft">看点位 ›</button> : null}
      />
      <div className="flex flex-col gap-2 px-4 pt-3 pb-4">
        <div className="grid grid-cols-3 gap-2">
          <AirReading label="干球" reading={dryBulb} />
          <AirReading label="湿球" reading={wetBulb} />
          <AirReading label="湿度" reading={humidity} />
        </div>
        {stale.length > 0 ? (
          <p className="flex items-center gap-1.5 text-micro font-medium text-warning-text">
            <span className="size-1.5 rounded-full bg-warning" aria-hidden="true" />
            {stale.map((reading) => reading!.label).join('、')}读数过期{stale.includes(wetBulb) ? '，与湿球差暂不可信' : ''}
          </p>
        ) : null}
      </div>
    </Panel>
  );
});
