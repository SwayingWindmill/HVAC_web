import { memo } from 'react';
import { FactTile } from '@/blocks/fact-list';
import { Panel, PanelHeader, PanelLink } from '@/blocks/panel';
import { ReadingMetric } from '../device-presentation';
import type { PlantReading, PlantUnit } from '../plant-model';

// The quiet cards beside the plant diagram: the way to the electricity breakdown, and the outdoor air the towers work against.

/** Where the electricity goes belongs to 能耗分析 (DESIGN.md 事实归属); this page only points there. */
export function EnergyUseLink({ siteId }: { readonly siteId: string }) {
  return (
    <Panel role="region" aria-label="用电去向">
      <div className="flex h-12 items-center gap-1.5 px-4 text-sm">
        <span className="font-medium">用电去向</span>
        <span className="text-subtle-foreground" aria-hidden="true">·</span>
        <PanelLink to="/energy-analysis/consumption" search={{ site: siteId }}>前往能耗分析</PanelLink>
      </div>
    </Panel>
  );
}

function AirReading({ label, reading }: { readonly label: string; readonly reading: PlantReading | null }) {
  return (
    <FactTile label={label} valueClassName="text-metric-md font-semibold">
      <ReadingMetric reading={reading} />
    </FactTile>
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
        <dl className="grid grid-cols-3 gap-2">
          <AirReading label="干球" reading={dryBulb} />
          <AirReading label="湿球" reading={wetBulb} />
          <AirReading label="湿度" reading={humidity} />
        </dl>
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
