import { useQueries, useQuery } from '@tanstack/react-query';
import { getRouteApi, Link } from '@tanstack/react-router';
import { Leaf, RefreshCw } from 'lucide-react';
import { useMemo, type ReactNode } from 'react';
import { FactTile } from '@/blocks/fact-list';
import { PageHeader } from '@/blocks/page-header';
import { Panel, PanelHeader } from '@/blocks/panel';
import { MainWithAside } from '@/components/hvac/page-skeleton';
import { Main } from '@/components/layout/Main';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { TabsContent } from '@/components/ui/tabs';
import { formatDecimal, formatTime } from '@/lib/operator-format';
import { MeasureStatusBadge } from '@/features/savings/components/measure-presentation';
import { MonthSummary, type Share } from '@/features/savings/components/MonthSummary';
import { measureColors, money } from '@/features/savings/components/savings-presentation';
import { measureQuery, SavingsRequestError, summaryQuery } from '@/features/savings/query';
import {
  boundaryLabel, expectationRatio, hasDemandSavings, KIND_LABEL, monthToDate, payback, REASON_TEXT, savedBetween, savingsRate, sortMeasures,
  type Measure,
} from '@/features/savings/savings-model';
import { measureSteps, measuresIn, STAGE_LABEL, type MeasureStage } from '../conservation-model';
import { StepList } from './StepList';

const siteRoute = getRouteApi('/_app/_site');

const percent = (value: number) => `${formatDecimal(value * 100, value >= 10 ? 0 : 1)}%`;

const EMPTY: Readonly<Record<MeasureStage, string>> = {
  approved: '没有待实施的措施。登记的措施先放在这里，确认实施后进入「执行中」。',
  executing: '没有等待核实的措施。确认实施后，措施在这里等第一天的核实结果。',
  verified: '还没有核实过节电的措施。实施满 24 小时的次日 02:00 统计出第一天结果。',
};

function MeasureTable({ stage, measures, selectedId, timeZone, names, monthCost, onSelect }: {
  readonly stage: MeasureStage;
  readonly measures: readonly Measure[];
  readonly selectedId: string | undefined;
  readonly timeZone: string;
  readonly names: ReadonlyMap<string, string> | null;
  readonly monthCost: (measure: Measure) => number | null;
  readonly onSelect: (measureId: string) => void;
}) {
  return (
    <Table aria-label={`${STAGE_LABEL[stage]}的措施`}>
      <TableHeader>
        <TableRow>
          <TableHead>措施</TableHead>
          {stage === 'approved' ? (
            <><TableHead>计划实施</TableHead><TableHead className="text-right">预期年节电</TableHead></>
          ) : stage === 'executing' ? (
            <><TableHead>实施时间</TableHead><TableHead>对比基线</TableHead></>
          ) : (
            <><TableHead className="text-right">已核实</TableHead><TableHead className="text-right">本月节省</TableHead><TableHead className="text-right">累计节电</TableHead><TableHead className="text-right">节电率</TableHead></>
          )}
          <TableHead>状态</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {measures.map((measure) => {
          const rate = savingsRate(measure.totals);
          const month = monthCost(measure);
          return (
            <TableRow key={measure.id} data-state={measure.id === selectedId ? 'selected' : undefined} className="cursor-pointer" onClick={() => onSelect(measure.id)}>
              <TableCell className="max-w-0 min-w-56">
                <button type="button" aria-pressed={measure.id === selectedId} onClick={(event) => { event.stopPropagation(); onSelect(measure.id); }} className="block max-w-full truncate text-left font-semibold outline-none focus-visible:underline">
                  {measure.name}
                </button>
                <span className="block truncate text-xs text-muted-foreground">{KIND_LABEL[measure.kind]} · {boundaryLabel(measure.boundaryDeviceId, names)}</span>
              </TableCell>
              {stage === 'approved' ? (
                <>
                  <TableCell className="font-mono text-xs">{formatTime(measure.plannedAt, timeZone)}</TableCell>
                  <TableCell className="text-right tabular-nums">{measure.expectedAnnualKWh !== null ? `${money(measure.expectedAnnualKWh)} kWh` : '—'}</TableCell>
                </>
              ) : stage === 'executing' ? (
                <>
                  <TableCell className="font-mono text-xs">{measure.implementedAt ? formatTime(measure.implementedAt, timeZone) : '—'}</TableCell>
                  <TableCell className="text-xs">
                    {measure.status === 'ENDED' ? <span className="text-muted-foreground">已结束，没有核实结果</span>
                      : measure.baseline?.trusted ? <span className="text-muted-foreground">检验通过，等第一天结果</span>
                        : <span className="text-warning-text">{measure.baseline?.reason ? REASON_TEXT[measure.baseline.reason] : '检验未通过'}</span>}
                  </TableCell>
                </>
              ) : (
                <>
                  <TableCell className="text-right tabular-nums">{measure.totals.days} 天</TableCell>
                  <TableCell className="text-right tabular-nums">{month !== null ? `¥${money(month)}` : '—'}</TableCell>
                  <TableCell className="text-right tabular-nums">{money(measure.totals.avoidedKWh)} kWh</TableCell>
                  <TableCell className="text-right tabular-nums">{rate === null ? '—' : percent(rate)}</TableCell>
                </>
              )}
              <TableCell><MeasureStatusBadge measure={measure} /></TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}

/** The selected measure: where it has got to, what it saved when verified, and the way into its baseline and days. */
function MeasureRail({ measure, siteId, timeZone, canManage, onInspect }: {
  readonly measure: Measure;
  readonly siteId: string;
  readonly timeZone: string;
  readonly canManage: boolean;
  readonly onInspect: () => void;
}) {
  const counted = measure.totals.days > 0;
  const rate = savingsRate(measure.totals);
  const expected = expectationRatio(measure);
  const paid = payback(measure);
  const untrusted = measure.status === 'IMPLEMENTED' && measure.baseline !== null && !measure.baseline.trusted;
  return (
    <Panel aria-label="选中措施">
      <PanelHeader
        title={<span className="block max-w-56 line-clamp-2 whitespace-normal" title={measure.name}>{measure.name}</span>}
        badge={<MeasureStatusBadge measure={measure} />}
        wrap
      />
      <StepList steps={measureSteps(measure)} timeZone={timeZone} />
      {counted ? (
        <dl className="grid grid-cols-2 gap-3 border-t border-divider px-4 py-3 text-sm">
          <FactTile label="累计节电">{`${money(measure.totals.avoidedKWh)} kWh`}</FactTile>
          <FactTile label="节省电费">{`¥${money(measure.totals.avoidedCost)}`}</FactTile>
          <FactTile label="节电率">{rate === null ? '—' : percent(rate)}</FactTile>
          {expected !== null ? <FactTile label="达成预期">{percent(expected)}</FactTile> : <FactTile label="已核实">{`${measure.totals.days} 天`}</FactTile>}
          {paid ? <FactTile label="投资回本">{`${formatDecimal(paid.share * 100, 0)}% · ${paid.monthsLeft === 0 ? '已回本' : paid.monthsLeft === null ? '尚未产生节省' : `约 ${paid.monthsLeft} 个月`}`}</FactTile> : null}
        </dl>
      ) : null}
      <div className="flex flex-col items-start gap-2 border-t border-divider px-4 py-3 text-sm">
        <span className="text-xs font-medium text-muted-foreground">依据</span>
        {measure.evidenceCommandId !== null ? (
          <Link to="/operations/control" search={{ site: siteId, inspect: measure.evidenceCommandId }} className="font-medium text-primary hover:underline">依据指令（运行控制） ›</Link>
        ) : (
          <span className="text-xs text-secondary-foreground">{measure.evidence || '没有关联指令'}</span>
        )}
        <Button variant="link" size="sm" className="h-auto px-0" onClick={onInspect}>
          {measure.baseline ? '对比基线与每天结果 ›' : '措施详情 ›'}
        </Button>
        {canManage && measure.status === 'PLANNED' ? <Button size="sm" variant="outline" onClick={onInspect}>确认实施…</Button> : null}
        {canManage && untrusted && measure.totals.days === 0 ? <Button size="sm" variant="outline" onClick={onInspect}>换基线期重新计算…</Button> : null}
      </div>
    </Panel>
  );
}

/**
 * 已批准 / 执行中 / 已核实: the Site's measures from mv-service, each tab one stage. Only 已核实 carries saved energy,
 * with the month's total from the Site summary on top.
 */
export function MeasuresView({ stage, tabs, registerButton, measures, selectedId, names, canManage, onSelect, onInspect }: {
  readonly stage: MeasureStage;
  readonly tabs: ReactNode;
  readonly registerButton: ReactNode;
  readonly measures: { readonly data: readonly Measure[] | undefined; readonly isPending: boolean; readonly error: unknown; readonly refetch: () => void };
  readonly selectedId: string | undefined;
  readonly names: ReadonlyMap<string, string> | null;
  readonly canManage: boolean;
  readonly onSelect: (measureId: string) => void;
  readonly onInspect: (measureId: string) => void;
}) {
  const { site } = siteRoute.useRouteContext();
  const month = useMemo(() => monthToDate(new Date(), site.timezone), [site.timezone]);
  const list = useMemo(() => sortMeasures(measuresIn(measures.data ?? [], stage)), [measures.data, stage]);
  const verified = stage === 'verified';
  const summary = useQuery({ ...summaryQuery(site.id, month.from, month.to), enabled: verified });
  // Each verified measure is read once with its days: what it saved this month comes from them.
  const detailQueries = useQueries({ queries: verified ? list.map((measure) => measureQuery(site.id, measure.id)) : [] });
  const details = useMemo(() => new Map(detailQueries.flatMap((query) => (query.data ? [[query.data.id, query.data] as const] : []))), [detailQueries]);
  const colors = useMemo(() => measureColors(list.map((measure) => measure.id)), [list]);
  const monthCost = (measure: Measure): number | null => {
    const days = details.get(measure.id)?.days;
    if (!days) return null;
    const saved = savedBetween(days, month.from, month.to);
    return saved.days > 0 ? saved.cost : null;
  };
  const shares: Share[] = verified ? list.flatMap((measure) => {
    const cost = monthCost(measure);
    return cost === null ? [] : [{ id: measure.id, name: measure.name, cost, color: colors.get(measure.id) }];
  }) : [];
  const lifetime = list.length > 0
    ? list.reduce((sum, measure) => ({ cost: sum.cost + measure.totals.avoidedCost, kwh: sum.kwh + measure.totals.avoidedKWh }), { cost: 0, kwh: 0 })
    : null;
  const since = list.flatMap((measure) => (measure.implementedAt ? [measure.implementedAt] : [])).sort()[0];
  const selected = list.find((measure) => measure.id === selectedId) ?? list[0];

  const body = measures.isPending ? (
    <Skeleton className="h-64 rounded-xl" />
  ) : measures.error ? (
    <Panel className="items-center gap-3 px-6 py-14 text-center text-sm text-muted-foreground">
      {measures.error instanceof SavingsRequestError ? measures.error.message : '节能统计服务暂时不可用'}
      <Button variant="outline" size="sm" onClick={() => measures.refetch()}><RefreshCw data-icon="inline-start" aria-hidden="true" />重试</Button>
    </Panel>
  ) : list.length === 0 ? (
    <Panel aria-label={`${STAGE_LABEL[stage]}的措施`} className="items-center gap-2 px-6 py-16 text-center">
      <span className="flex size-9 items-center justify-center rounded-xl bg-success-soft text-success-text"><Leaf className="size-4.5" aria-hidden="true" /></span>
      <p className="max-w-md text-sm text-muted-foreground">{EMPTY[stage]}</p>
    </Panel>
  ) : (
    <Panel>
      <MeasureTable stage={stage} measures={list} selectedId={selected?.id} timeZone={site.timezone} names={names} monthCost={monthCost} onSelect={onSelect} />
    </Panel>
  );

  return (
    <Main>
      <PageHeader
        title="节能"
        description={verified ? `${site.displayName} · 本月 · ${Number(month.from.slice(5, 7))} 月 1 日至 ${Number(month.to.slice(8, 10))} 日` : site.displayName}
        actions={registerButton}
      />
      {tabs}
      <TabsContent value={stage} className="mt-0 flex min-w-0 flex-1 flex-col gap-4">
        {verified && (list.length > 0 || hasDemandSavings(summary.data)) ? (
          <MonthSummary
            totals={summary.data?.totals}
            demandSavings={summary.data?.demandSavings ?? null}
            pending={summary.isPending}
            failed={summary.isError}
            shares={shares}
            lifetime={lifetime}
            since={since ? formatTime(since, site.timezone).slice(0, 5) : null}
          />
        ) : null}
        <div data-slot="page-main" className="min-w-0">
          {selected ? (
            <MainWithAside main={body} aside={<MeasureRail measure={selected} siteId={site.id} timeZone={site.timezone} canManage={canManage} onInspect={() => onInspect(selected.id)} />} />
          ) : body}
        </div>
      </TabsContent>
    </Main>
  );
}
