import { Panel } from '@/blocks/panel';
import { InfoTip } from '@/components/info-tip';
import { Skeleton } from '@/components/ui/skeleton';
import { formatDecimal } from '@/lib/operator-format';
import { cn } from '@/lib/utils';
import { siteSavingsRate, type DemandSavingsSummary, type SavingsTotals } from '../savings-model';
import { money, OTHERS_COLOR, type MeasureColor } from './savings-presentation';

export interface Share {
  readonly id: string;
  readonly name: string;
  readonly cost: number;
  readonly color: MeasureColor | undefined;
}

/**
 * The month at the top: energy savings (kept strictly energy-only), verified monthly demand-charge
 * savings alongside it, the measure share bar, and cumulative energy savings.
 */
export function MonthSummary({ totals, demandSavings, pending, failed, shares, lifetime, since }: {
  readonly totals: SavingsTotals | undefined;
  readonly demandSavings?: DemandSavingsSummary | null;
  readonly pending: boolean;
  readonly failed: boolean;
  readonly shares: readonly Share[];
  readonly lifetime: { readonly cost: number; readonly kwh: number } | null;
  readonly since: string | null;
}) {
  const counted = totals !== undefined && totals.days > 0;
  const hasDemand = demandSavings !== undefined && demandSavings !== null && demandSavings.monthCount > 0;
  const rate = counted ? siteSavingsRate(totals) : null;
  const grey = shares.filter((share) => share.color === OTHERS_COLOR);
  const legend: Share[] = [...shares.filter((share) => share.color !== OTHERS_COLOR), ...(grey.length > 0
    ? [{ id: 'others', name: `其他 ${grey.length} 项`, cost: grey.reduce((sum, share) => sum + share.cost, 0), color: OTHERS_COLOR }] : [])];
  const shareTotal = legend.reduce((sum, share) => sum + Math.max(0, share.cost), 0);
  return (
    <Panel role="region" aria-label="本月节能成效" className="flex-row flex-wrap items-center gap-x-10 gap-y-4 px-5 py-4">
      <div className="flex min-w-40 flex-col gap-0.5">
        <span className="flex items-center gap-1 text-xs font-medium text-muted-foreground">
          本月已省 · 电度电费节省
          <InfoTip>节电量 = 未实施措施时的预计用电（按当天实际供冷量调整）− 实际用电；电费按逐时分时电度电价，不含需量电费。每天 02:00 统计前一天</InfoTip>
        </span>
        {pending ? <Skeleton className="h-8 w-32" /> : (
          <span className="text-metric-lg font-semibold tabular-nums">{counted ? `¥${money(totals.avoidedCost)}` : '—'}</span>
        )}
        <span className="text-xs text-muted-foreground tabular-nums">
          {failed ? '节能统计暂时无法获取' : pending ? '\u00a0' : counted
            ? `节电 ${money(totals.avoidedKWh)} kWh · 节电率 ${rate === null ? '—' : `${formatDecimal(rate * 100, 1)}%`} · 已统计 ${totals.days} 天`
            : '本月暂无统计结果'}
        </span>
      </div>

      <div className="flex min-w-40 flex-col gap-0.5 sm:border-l sm:border-divider sm:pl-6">
        <span className="flex items-center gap-1 text-xs font-medium text-muted-foreground">
          基本需量电费节省
          <InfoTip>按已核实的削峰指令与两部制需量单价单独计算，不重复计入电度电费节省与日度节电量</InfoTip>
        </span>
        {pending ? <Skeleton className="h-8 w-28" /> : (
          <span className="text-metric-lg font-semibold tabular-nums">{hasDemand ? `¥${money(demandSavings.avoidedDemandCostCny)}` : '—'}</span>
        )}
        <span className="text-xs text-muted-foreground tabular-nums">
          {failed ? '需量核证暂时无法获取' : pending ? ' ' : hasDemand
            ? `削减 ${formatDecimal(demandSavings.avoidedDemandKw, 1)} kW · 核证指令 ${demandSavings.verifiedShavingCommands} 次`
            : '本月暂无需量削峰核证记录'}
        </span>
      </div>

      <div className="flex flex-col gap-0.5 border-l border-divider pl-8">
        <span className="text-xs font-medium text-muted-foreground">累计节省</span>
        <span className="text-title font-semibold tabular-nums">{lifetime ? `¥${money(lifetime.cost)}` : '—'}</span>
        <span className="text-xs text-muted-foreground tabular-nums">{lifetime ? `${money(lifetime.kwh)} kWh${since ? ` · ${since} 起` : ''}` : '暂无统计结果'}</span>
      </div>

      {counted && shareTotal > 0 ? (
        <div className="order-last flex min-w-60 basis-full flex-col gap-2 @4xl/main:order-none @4xl/main:basis-0 @4xl/main:flex-1 @4xl/main:border-l @4xl/main:border-divider @4xl/main:pl-8">
          <span className="text-xs text-muted-foreground">按措施构成</span>
          <div className="flex h-2.5 gap-0.5 overflow-hidden rounded-full" role="img" aria-label={legend.map((share) => `${share.name} ¥${money(share.cost)}`).join('，')}>
            {legend.filter((share) => share.cost > 0).map((share) => (
              <span key={share.id} className={cn('h-full', share.color?.fill ?? 'bg-chart-5')} style={{ width: `${(share.cost / shareTotal) * 100}%` }} />
            ))}
          </div>
          <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
            {legend.map((share) => (
              <li key={share.id} className="flex max-w-64 min-w-0 items-center gap-1.5">
                <span className={cn('size-2 shrink-0 rounded-full', share.color?.fill ?? 'bg-chart-5')} aria-hidden="true" />
                <span className="truncate" title={share.name}>{share.name}</span>
                <span className="shrink-0 tabular-nums">¥{money(share.cost)}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </Panel>
  );
}
