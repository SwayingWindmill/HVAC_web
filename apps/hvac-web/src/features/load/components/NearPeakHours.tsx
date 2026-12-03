import type { ReactNode } from 'react';
import { SeverityMark } from '@/components/severity-mark';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { PERIOD_COLOR } from '@/features/tariff/period-presentation';
import { PERIOD_LABEL } from '@/features/tariff/tariff-model';
import { formatDecimal } from '@/lib/operator-format';
import { cn } from '@/lib/utils';
import type { OutlookHour } from '../load-model';

const DAY_LABEL = { today: '今天', tomorrow: '明天' } as const;

/**
 * The forecast hours that come close to the month's highest load, each read at its highest quarter-hour:
 * when, the price period, the forecast with its band, how far it sits from the line and the day before.
 * The hour that would set a new highest carries the way onward.
 */
export function NearPeakHours({ hours, monthPeakKW, over, action }: {
  readonly hours: readonly OutlookHour[];
  readonly monthPeakKW: number;
  /** The hour forecast to set a new highest; only it is marked. */
  readonly over: OutlookHour | null;
  /** The way onward beside the marked hour. */
  readonly action: ReactNode;
}) {
  return (
    <Table aria-label="接近本月最高的时段" className="[&_td]:whitespace-nowrap [&_th]:whitespace-nowrap">
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          <TableHead className="pl-5">时段</TableHead>
          <TableHead>电价</TableHead>
          <TableHead className="text-right">预测最高</TableHead>
          <TableHead className="text-right">可能范围</TableHead>
          <TableHead className="text-right">距本月最高</TableHead>
          <TableHead className="text-right">前一天同时段</TableHead>
          <TableHead className="pr-5"><span className="sr-only">操作</span></TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {hours.map((hour) => {
          const marked = hour === over;
          const gap = hour.loadKW - monthPeakKW;
          return (
            <TableRow key={hour.at}>
              <TableCell className={cn('pl-5', marked && 'font-semibold')}>
                {DAY_LABEL[hour.day]} <span className="font-mono text-xs">{hour.span}</span>
              </TableCell>
              <TableCell>
                {hour.period ? (
                  <span className="flex items-center gap-1.5 text-xs">
                    <span className="size-2 rounded-xs" style={{ background: PERIOD_COLOR[hour.period] }} aria-hidden="true" />
                    {PERIOD_LABEL[hour.period]}
                    {hour.billed ? <span className="text-muted-foreground">· 计需量</span> : null}
                  </span>
                ) : <span className="text-muted-foreground">—</span>}
              </TableCell>
              <TableCell className={cn('text-right tabular-nums', marked && 'font-semibold')}>
                {formatDecimal(hour.loadKW, 1)}<span className="ml-1 text-xs font-normal text-subtle-foreground">kW</span>
              </TableCell>
              <TableCell className="text-right text-muted-foreground tabular-nums">
                {hour.lowerKW !== null && hour.upperKW !== null ? `${formatDecimal(hour.lowerKW, 0)}–${formatDecimal(hour.upperKW, 0)}` : '—'}
              </TableCell>
              <TableCell className="text-right tabular-nums">
                {marked ? (
                  <span className="inline-flex items-center gap-1 font-medium text-warning-text">
                    <SeverityMark level="minor" label="" />高 {formatDecimal(gap, 1)} kW
                  </span>
                ) : gap >= 0.05 ? (
                  <span>高 {formatDecimal(gap, 1)} kW</span>
                ) : gap < -0.05 ? (
                  <span className="text-muted-foreground">低 {formatDecimal(-gap, 1)} kW</span>
                ) : (
                  <span className="text-muted-foreground">持平</span>
                )}
              </TableCell>
              <TableCell className="text-right text-muted-foreground tabular-nums">
                {hour.previousKW === null ? '—' : `${formatDecimal(hour.previousKW, 1)} kW`}
              </TableCell>
              <TableCell className="pr-5 text-right">{marked ? action : null}</TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}
