import type { ReactNode } from 'react';
import { Panel, PanelHeader } from '@/blocks/panel';
import { EquipmentSymbol } from '@/components/hvac/equipment-symbol';
import { StatusBadge } from '@/components/status-badge';
import { Skeleton } from '@/components/ui/skeleton';
import { formatDecimal } from '@/lib/operator-format';
import { changesSupply, formatCelsius as celsius, type OptimizationRecommendation } from '../optimization-model';
import type { ChangeGroup, PlantChangeView } from '../plant-change-model';
import { RangeTrack } from './RangeTrack';

// The plant as it runs now, with what the recommendations would change marked on it: machines to stop
// get a dashed frame (a change that has not happened yet), loop settings and the supply temperature
// show "now → proposed". Nothing here sends a command; the cards beside it do, one by one.

function Row({ label, setting, children }: { readonly label: string; readonly setting?: string | null; readonly children: ReactNode }) {
  return (
    <div className="grid grid-cols-[96px_minmax(0,1fr)] items-center gap-4 border-b border-divider px-5 py-4 last:border-b-0">
      <span className="flex flex-col gap-0.5">
        <span className="text-xs font-medium text-muted-foreground">{label}</span>
        {setting ? <span className="text-xs font-semibold text-primary tabular-nums">{setting}</span> : null}
      </span>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

function GroupCell({ group }: { readonly group: ChangeGroup }) {
  return (
    <div className="flex min-w-0 flex-col gap-3 px-4 py-4">
      <span className="flex flex-wrap items-baseline gap-x-2">
        <span className="text-xs font-medium text-muted-foreground">{group.title}</span>
        {group.setting ? <span className="text-xs font-semibold text-primary tabular-nums">{group.setting}</span> : null}
      </span>
      {group.tiles.length === 0 ? (
        <span className="text-xs text-muted-foreground">未登记设备</span>
      ) : (
        <ul className="flex flex-wrap gap-2" aria-label={group.title}>
          {group.tiles.map((tile) => (
            <li
              key={tile.deviceId}
              data-change={tile.stop ? 'stop' : undefined}
              className={tile.stop
                ? 'flex w-24 flex-col items-center gap-1 rounded-lg px-1 py-1.5 outline-2 outline-offset-0 outline-primary outline-dashed'
                : 'flex w-24 flex-col items-center gap-1 px-1 py-1.5'}
            >
              <EquipmentSymbol kind={group.kind} status={tile.status} size="lg" layout="below" name={tile.name} commandLabel="已提交" />
              {tile.stop ? <span className="text-xs font-semibold text-primary">→ 停机</span> : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function SupplyRow({ recommendation }: { readonly recommendation: OptimizationRecommendation | null }) {
  if (!recommendation) {
    return (
      <Row label="冷冻水供水温度">
        <span className="text-xs text-muted-foreground">暂无调温建议</span>
      </Row>
    );
  }
  const { baseline, candidate, supplyRange } = recommendation;
  const change = changesSupply(recommendation);
  return (
    <Row
      label="冷冻水供水温度"
      setting={change ? `${formatDecimal(baseline.supplyTempC, 1)} → ${celsius(candidate.supplyTempC)}` : `保持 ${celsius(baseline.supplyTempC)}`}
    >
      <div className="max-w-[560px]">
        <RangeTrack
          label="冷冻水供水温度"
          axis={[Math.floor(supplyRange.minC) - 1, Math.ceil(supplyRange.maxC) + 1]}
          band={[supplyRange.minC, supplyRange.maxC]}
          bandLabel="安全范围"
          markers={change
            ? [{ value: baseline.supplyTempC, label: '当前' }, { value: candidate.supplyTempC, label: '调整为', emphasis: true }]
            : [{ value: baseline.supplyTempC, label: '当前', emphasis: true }]}
        />
      </div>
    </Row>
  );
}

function ZoneRow({ recommendation }: { readonly recommendation: OptimizationRecommendation }) {
  const { baseline, candidate, comfortRange } = recommendation;
  const change = changesSupply(recommendation);
  return (
    <Row label="室内温度" setting={change ? `预计 ${celsius(candidate.projectedZoneTempC)}` : null}>
      <div className="max-w-[560px]">
        <RangeTrack
          label="室内温度"
          axis={[Math.floor(comfortRange.minC) - 2, Math.ceil(comfortRange.maxC) + 2]}
          band={[comfortRange.minC, comfortRange.maxC]}
          bandLabel="舒适范围"
          markers={change
            ? [{ value: baseline.zoneTempC, label: '当前' }, { value: candidate.projectedZoneTempC, label: '预计', emphasis: true }]
            : [{ value: baseline.zoneTempC, label: '当前', emphasis: true }]}
        />
      </div>
    </Row>
  );
}

export function PlantChangePreview({ view, recommendation, loading }: {
  readonly view: PlantChangeView;
  readonly recommendation: OptimizationRecommendation | null;
  readonly loading: boolean;
}) {
  return (
    <Panel role="region" aria-label="冷站改动预览" className="flex flex-col">
      <PanelHeader
        title="冷站改动预览"
        badge={view.changeCount > 0
          ? <StatusBadge tone="info" label={`${view.changeCount} 处改动`} />
          : <StatusBadge tone="neutral" label="暂无改动" />}
        caption="现在 → 建议"
        action={<span className="flex items-center gap-1.5 text-xs text-muted-foreground"><span className="size-3 rounded-sm outline-2 outline-primary outline-dashed" aria-hidden="true" />虚线框为建议停机</span>}
      />
      {loading ? (
        <div className="flex flex-col gap-3 p-5"><Skeleton className="h-16" /><Skeleton className="h-16" /><Skeleton className="h-16" /></div>
      ) : (
        <div className="flex flex-col">
          {view.groups.length > 0 ? (
            <div className="grid grid-cols-2 divide-divider border-b border-divider @4xl/main:grid-cols-4 @4xl/main:divide-x">
              {view.groups.map((group) => <GroupCell key={group.category} group={group} />)}
            </div>
          ) : null}
          <SupplyRow recommendation={recommendation} />
          {recommendation ? <ZoneRow recommendation={recommendation} /> : null}
          {view.groups.length === 0 ? (
            <p className="px-5 py-4 text-xs text-muted-foreground">站点还没有登记冷机、水泵或冷却塔，无法标出停机位置</p>
          ) : null}
        </div>
      )}
    </Panel>
  );
}
