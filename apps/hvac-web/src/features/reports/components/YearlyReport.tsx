import { useQuery } from '@tanstack/react-query';
import { getRouteApi } from '@tanstack/react-router';
import { Archive, RefreshCw } from 'lucide-react';
import { useMemo } from 'react';
import { Panel, PanelHeader } from '@/blocks/panel';
import { PageMeta } from '@/blocks/page-header';
import { PageSkeleton } from '@/components/hvac/page-skeleton';
import { Button } from '@/components/ui/button';
import { formatDecimal } from '@/lib/operator-format';
import { wallTime } from '@/lib/site-time';
import { cn } from '@/lib/utils';
import { useYearLive, yearSnapshotsQuery } from '../query';
import { summarySentence, yearMonths, yearRows, yearTotals, type YearRow } from '../report-model';
import { MonthLoading } from './MonthlyReport';
import { energyFigure, energyText, ReportFootnote, TrendPanel, type ReportHeader } from './ReportParts';
import { HeroFact, SummaryHero, type HeroFigure } from './SummaryHero';

const siteRoute = getRouteApi('/_app/_site');

const SOURCE_LABEL: Record<YearRow['source'], string> = { snapshot: '已存档', live: '按当前记录计算', none: '无数据' };
const CROSS_GAP_INFO = '累计读数间隔超过 1 小时的恢复电量：已计入对应月份与全年空调用电及电度电费';

const headCell = 'h-9 border-b border-divider px-4 text-xs font-medium whitespace-nowrap text-muted-foreground';
const bodyCell = 'border-b border-divider px-4 py-2.5 whitespace-nowrap';

/** A year month by month: closed months from their snapshots, the rest from the live series. */
export function YearlyReport({ year, now, header }: { readonly year: number; readonly now: Date; readonly header: ReportHeader }) {
  const { site } = siteRoute.useRouteContext();
  const months = useMemo(() => yearMonths(year, now, site.timezone), [year, now, site.timezone]);
  const snapshots = useQuery(yearSnapshotsQuery(site.id, year));
  const live = useYearLive(year, now);

  if (snapshots.isPending || live.isPending) return <MonthLoading header={header} />;
  if (snapshots.isError || live.isError) {
    return (
      <PageSkeleton
        header={header}
        main={(
          <Panel role="region" aria-label="逐月用电与能效">
            <PanelHeader title="逐月用电与能效" />
            <div className="flex h-80 flex-col items-center justify-center gap-3 text-sm text-muted-foreground">
              年度报告所需的数据暂时无法读取
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  if (snapshots.isError) void snapshots.refetch();
                  if (live.isError) void live.refetch();
                }}
              >
                <RefreshCw data-icon="inline-start" aria-hidden="true" />
                重试
              </Button>
            </div>
          </Panel>
        )}
      />
    );
  }

  const rows = yearRows(months, snapshots.data, live.data);
  const totals = yearTotals(rows);
  const archived = snapshots.data.filter((stored) => months.includes(stored.month));
  const savings = archived.reduce((sum, stored) => ({
    days: sum.days + stored.report.savings.days,
    avoidedKWh: sum.avoidedKWh + stored.report.savings.avoidedKWh,
    avoidedCost: sum.avoidedCost + stored.report.savings.avoidedCost,
  }), { days: 0, avoidedKWh: 0, avoidedCost: 0 });
  const findings = archived.reduce((sum, stored) => sum + stored.report.findings.count, 0);
  const liveMonths = rows.filter((row) => row.source === 'live').length;
  const monthsWithData = rows.filter((row) => row.source !== 'none').length;
  const monthly = (value: number | null) => {
    if (value === null || monthsWithData === 0) return undefined;
    const average = energyFigure(value / monthsWithData);
    return `月均 ${average.value} ${average.unit}`;
  };
  const monthlyCost = (value: number | null) => (value === null || monthsWithData === 0 ? undefined : `月均 ¥${formatDecimal(value / monthsWithData, 0)}`);
  const lastMonth = months.length;
  const today = wallTime(now, site.timezone);
  const running = lastMonth > 0 && months[lastMonth - 1] === `${today.year}-${String(today.month).padStart(2, '0')}`;
  const peak = rows.reduce<YearRow | null>((best, row) => (row.electricityKWh !== null && (best === null || row.electricityKWh > (best.electricityKWh ?? 0)) ? row : best), null);

  const sentence = summarySentence({
    costCNY: { current: totals.energyCost, previous: null },
    electricityKWh: { current: totals.electricityKWh, previous: null },
    coolingKWh: { current: totals.coolingKWh, previous: null },
    cop: { current: totals.cop, previous: null },
    previousLabel: null,
  });
  if (peak?.electricityKWh) sentence.splice(sentence.length - 1, 0, { text: `；用电最多的是 ${Number(peak.month.slice(5, 7))} 月` });
  const figures: HeroFigure[] = [
    { key: 'cost', label: '电度电费', value: totals.energyCost === null ? null : `¥${formatDecimal(totals.energyCost, 0)}`, missingReason: '部分月份无电价，全年未计', baseline: monthlyCost(totals.energyCost), info: '各月分时电度电费合计，不含需量电费；正式电费以供电局结算为准；各月与合计分别取整，可能存在 1 元尾差' },
    { key: 'electricity', label: '空调用电', ...energyFigure(totals.electricityKWh), missingReason: '全年无计量数据', baseline: monthly(totals.electricityKWh) },
    { key: 'cop', label: '综合能效 COP', value: totals.cop === null ? null : formatDecimal(totals.cop, 2), missingReason: '供冷量或用电不全', baseline: '全年供冷量 ÷ 全年空调用电' },
  ];

  return (
    <PageSkeleton
      header={{
        ...header,
        meta: liveMonths === 0 && archived.length > 0
          ? <PageMeta icon={<Archive aria-hidden="true" />}>全年已存档</PageMeta>
          : <PageMeta dot={running ? 'live' : 'idle'}>{archived.length} 个月已存档 · {liveMonths} 个月按当前记录计算</PageMeta>,
      }}
      main={(
        <SummaryHero
          kicker={`${year} 年小结${running ? '（到本月）' : ''}`}
          sentence={sentence}
          figures={figures}
          comparisonTitle="节能与诊断 · 只合计已存档月份"
          comparisons={null}
          side={(
            <dl className="grid grid-cols-2 gap-x-6 gap-y-4 tabular-nums">
              <YearFact label="节省电费" value={savings.days > 0 ? `¥${formatDecimal(savings.avoidedCost, 0)}` : null} />
              <YearFact label="节电量" {...energyFigure(savings.days > 0 ? savings.avoidedKWh : null)} />
              <YearFact label="诊断结论" value={formatDecimal(findings, 0)} unit="条" />
              <YearFact label="已存档月份" value={String(archived.length)} unit={`/ ${lastMonth} 个月`} />
            </dl>
          )}
          footer={(
            <>
              <HeroFact label="供冷量" {...energyFigure(totals.coolingKWh)} />
              <HeroFact label="有计量的月份" value={String(monthsWithData)} unit="个月" />
            </>
          )}
        />
      )}
      breakdown={(
        <TrendPanel
          title="逐月用电与能效"
          caption={lastMonth === 0 ? '本年尚未开始' : `1 月至 ${lastMonth} 月${running ? '（本月进行中）' : ''}${peak?.electricityKWh ? ` · 最多 ${Number(peak.month.slice(5, 7))} 月 ${energyText(peak.electricityKWh)}` : ''}`}
          rows={rows.map((row) => ({ label: `${Number(row.month.slice(5, 7))}月`, electricityKWh: row.electricityKWh === null ? null : Math.round(row.electricityKWh), cop: row.cop === null ? null : Number(row.cop.toFixed(2)) }))}
          unitLabel="空调用电 · kWh（每月）"
          emptyText="该年度无用电与能效数据"
          crossGapKWh={totals.crossGapElectricityKWh}
          crossGapInfo={CROSS_GAP_INFO}
        />
      )}
      detail={(
        <div className="flex flex-col gap-3">
          <Panel role="region" aria-label="逐月明细" className="break-inside-avoid">
            <PanelHeader title="逐月明细" caption={`${monthsWithData} 个月有计量数据`} />
            <div className="overflow-x-auto">
              <table className="w-full min-w-2xl text-sm" aria-label="逐月明细">
                <thead>
                  <tr>
                    <th className={cn(headCell, 'text-left')}>月份</th>
                    <th className={cn(headCell, 'text-left')}>来源</th>
                    <th className={cn(headCell, 'text-right')}>空调用电</th>
                    <th className={cn(headCell, 'text-right')}>供冷量</th>
                    <th className={cn(headCell, 'text-right')}>综合能效</th>
                    <th className={cn(headCell, 'text-right')}>电度电费</th>
                    <th className={cn(headCell, 'text-right')}>计量覆盖</th>
                  </tr>
                </thead>
                <tbody className="tabular-nums">
                  {rows.map((row) => (
                    <tr key={row.month} className="last:*:border-b-0">
                      <td className={cn(bodyCell, 'font-medium')}>{Number(row.month.slice(5, 7))} 月</td>
                      <td className={cn(bodyCell, 'text-muted-foreground')}>{SOURCE_LABEL[row.source]}{row.version && row.version > 1 ? ` · 第 ${row.version} 版` : ''}</td>
                      <td className={cn(bodyCell, 'text-right')}>{energyText(row.electricityKWh)}</td>
                      <td className={cn(bodyCell, 'text-right')}>{energyText(row.coolingKWh)}</td>
                      <td className={cn(bodyCell, 'text-right')}>{row.cop === null ? '—' : formatDecimal(row.cop, 2)}</td>
                      <td className={cn(bodyCell, 'text-right')}>{row.energyCost === null ? '—' : `${formatDecimal(row.energyCost, 0)} 元`}</td>
                      <td className={cn(bodyCell, 'text-right text-muted-foreground')}>{row.daysWithData === null ? '—' : `${row.daysWithData} / ${row.daysInMonth} 天`}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Panel>
          <ReportFootnote>
            已存档的月份取自月结后保存的结果，其余月份按当前记录计算；电度电费按每段用电所在时段的分时电价计算，不含需量电费，正式电费以结算为准。节能与诊断只合计已存档月份。
          </ReportFootnote>
        </div>
      )}
    />
  );
}

function YearFact({ label, value, unit }: { readonly label: string; readonly value: string | null; readonly unit?: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-metric-md font-semibold">{value ?? '—'}{value !== null && unit ? <span className="ml-1 text-xs font-medium text-subtle-foreground">{unit}</span> : null}</dd>
    </div>
  );
}
