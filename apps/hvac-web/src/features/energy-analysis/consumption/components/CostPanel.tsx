import { ReceiptText } from 'lucide-react';
import type { SiteTariff } from '@/api/generated/platformGateway.gen';
import { Panel, PanelHeader } from '@/blocks/panel';
import { InfoTip } from '@/components/info-tip';
import { Button } from '@/components/ui/button';
import { DeltaBadge } from '@/components/ui/delta-badge';
import { Skeleton } from '@/components/ui/skeleton';
import { PERIOD_COLOR } from '@/features/tariff/period-presentation';
import { daySchedule, PERIOD_LABEL, type PeriodCode, type SiteTariffWithCalendar } from '@/features/tariff/tariff-model';
import { formatDecimal } from '@/lib/operator-format';
import { relativeChange } from '../model';
import type { Pricing } from './PeriodChart';

/** Each period's energy rate today, falling back to any day that has it. */
function ratesOn(tariff: SiteTariffWithCalendar, timeZone: string): Map<PeriodCode, number> {
  const rates = new Map<PeriodCode, number>();
  for (const period of [...daySchedule(tariff, new Date(), timeZone), ...tariff.periods]) {
    if (!rates.has(period.periodCode)) rates.set(period.periodCode, period.energyRatePerKWh);
  }
  return rates;
}

/**
 * 估算电费: the period's metered electricity priced by the Site's time-of-use Tariff, against the same span
 * before, and split peak to valley so the reader sees which hours the money went to.
 */
export function CostPanel({ tariff, pricing, previousLabel, timeZone, onRetry }: {
  readonly tariff: { readonly data?: SiteTariff | null; readonly isError: boolean; readonly isPending: boolean };
  readonly pricing: Pricing | null;
  readonly previousLabel: string;
  readonly timeZone: string;
  readonly onRetry: () => void;
}) {
  const header = (
    <PanelHeader
      title={<span className="flex items-center gap-1.5">估算电费<InfoTip>按站点电价估算，正式电费以结算为准；各时段与合计分别取整，可能存在 1 元尾差</InfoTip></span>}
      caption={tariff.data?.displayName}
    />
  );
  if (tariff.isPending) {
    return <Panel role="region" aria-label="估算电费">{header}<div className="flex flex-col gap-3 p-4"><Skeleton className="h-7 w-32 rounded-md" /><Skeleton className="h-2.5 rounded-full" /><Skeleton className="h-14 rounded-md" /></div></Panel>;
  }
  if (tariff.data === null) {
    return (
      <Panel role="region" aria-label="估算电费">
        {header}
        <div className="flex items-start gap-3 p-4">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground"><ReceiptText className="size-4" aria-hidden="true" /></span>
          <div className="flex flex-col gap-0.5">
            <p className="text-sm font-medium">站点未配置电价</p>
            <p className="text-xs text-muted-foreground">为电网进线发布电价后，这里按峰平谷估算电费</p>
          </div>
        </div>
      </Panel>
    );
  }
  if (tariff.isError || !tariff.data || !pricing) {
    return (
      <Panel role="region" aria-label="估算电费">
        {header}
        <div className="flex items-center justify-between gap-3 p-4 text-sm text-muted-foreground">暂时无法获取电价<Button variant="outline" size="sm" onClick={onRetry}>重试</Button></div>
      </Panel>
    );
  }

  const { current, previous } = pricing;
  const priced = current.energyKWh - current.unpricedKWh;
  const previousPriced = previous.energyKWh - previous.unpricedKWh;
  const rates = ratesOn(tariff.data, timeZone);
  const delta = priced > 0 && previousPriced > 0 ? relativeChange(current.total, previous.total) : null;
  return (
    <Panel role="region" aria-label="估算电费">
      {header}
      <div className="flex flex-col gap-3 p-4">
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
          <span className="text-metric-lg font-semibold tabular-nums">{priced > 0 ? `¥${formatDecimal(current.total, 0)}` : '—'}</span>
          {delta !== null ? <><DeltaBadge delta={delta} invert /><span className="text-xs text-muted-foreground">比{previousLabel}</span></> : null}
        </div>
        {current.byPeriod.length > 0 ? (
          <>
            <div className="flex h-2.5 gap-0.5 overflow-hidden rounded-full" aria-hidden="true">
              {current.byPeriod.map((usage) => <span key={usage.code} style={{ flex: usage.energyKWh, background: PERIOD_COLOR[usage.code] }} />)}
            </div>
            <table aria-label="分时段电费" className="w-full text-xs tabular-nums">
              <tbody>
                {current.byPeriod.map((usage) => (
                  <tr key={usage.code}>
                    <td className="py-1">
                      <span className="flex items-center gap-1.5">
                        <span className="size-2 shrink-0 rounded-xs" style={{ background: PERIOD_COLOR[usage.code] }} aria-hidden="true" />
                        <span className="font-medium">{PERIOD_LABEL[usage.code]}</span>
                        <span className="text-muted-foreground">{rates.has(usage.code) ? `${formatDecimal(rates.get(usage.code)!, 2)} 元` : ''}</span>
                      </span>
                    </td>
                    <td className="py-1 pl-3 text-right whitespace-nowrap text-muted-foreground">{formatDecimal(usage.energyKWh, 0)} kWh</td>
                    <td className="py-1 pl-3 text-right whitespace-nowrap font-semibold">¥{formatDecimal(usage.cost, 0)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        ) : null}
        {current.unpricedKWh > 0.5 ? (
          <p className="text-xs text-muted-foreground">有 {formatDecimal(current.unpricedKWh, 0)} kWh 落在电价未覆盖的时段，未计入电费</p>
        ) : null}
        <p className="flex justify-between gap-3 border-t border-divider pt-2.5 text-xs text-muted-foreground tabular-nums">
          <span>均价</span>
          <span className="font-medium text-foreground">{priced > 0 ? `${formatDecimal(current.total / priced, 3)} 元/kWh` : '暂无计量数据'}</span>
        </p>
      </div>
    </Panel>
  );
}
