import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { getRouteApi, useNavigate } from '@tanstack/react-router';
import { ChevronLeft, ChevronRight, Pencil, Plus, RotateCcw } from 'lucide-react';
import type { UtilityBill, UtilityBillMeterScope, UtilityBillStatus } from '@/api/generated/platformGateway.gen';
import { PageHeader, PageMeta } from '@/blocks/page-header';
import { StateCard } from '@/blocks/state/state-card';
import { PageSkeleton, type BigNumber } from '@/components/hvac/page-skeleton';
import { Main } from '@/components/layout/Main';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { siteDayKey } from '@/features/energy-analysis/consumption/model';
import { useNow } from '@/hooks/use-now';
import {
  billingStatusTone,
  buildBillingAttention,
  holidayYearsToCheck,
  invalidReadingDayKeys,
  nonWorkdayKeys,
  pickPrimaryMonthBill,
  summarizeBillCheck,
  summarizeReadingAnomalies,
  type AttentionAction,
  type RatioChange,
} from '../billing-check-model';
import {
  billingMonthOptions,
  currentSiteBillingMonth,
  describeBillingApiError,
  formatBillingMonthLabel,
  normalizeBillingMonth,
  reconcileUtilityBill,
  shiftBillingMonth,
  summarizeMonthlyBudgetProgress,
} from '../billing-model';
import {
  billingKeys,
  siteAccountingHolidaysQuery,
  siteAccountingRecalcJobsQuery,
  siteBillingMonthElectricityQuery,
  siteCounterAuditQuery,
  siteMeterRatioVersionsQuery,
  siteMonthlyBudgetQuery,
  siteReadingWindowElectricityQuery,
  siteUtilityBillsQuery,
  type AccountingRecalcJob,
} from '../query';
import { AccountingConfigTab } from './AccountingConfigTab';
import { AccountingRecalcStatusStrip } from './AccountingRecalcStatusStrip';
import { BillingAttentionPanel } from './BillingAttentionPanel';
import { billMetric, checkMetric, costMetric, readingsMetric } from './billing-metrics';
import { BillReconciliationSheet } from './BillReconciliationSheet';
import { BudgetEditorDialog } from './BudgetEditorDialog';
import { DailyCostPanel } from './DailyCostPanel';
import { RecalculateDialog } from './RecalculateDialog';
import { UtilityBillDialog } from './UtilityBillDialog';
import { UtilityBillsTab } from './UtilityBillsTab';

const siteRoute = getRouteApi('/_app/_site');
const pageRoute = getRouteApi('/_app/_site/energy-analysis/billing');

const MONTH_STATE_LABEL = { PAST: '已结束', CURRENT: '进行中', FUTURE: '尚未开始' } as const;
const AUDIT_BUCKET_MS = 15 * 60_000;

export function BillingWorkspace() {
  const { site, principal } = siteRoute.useRouteContext();
  const queryClient = useQueryClient();
  const search = pageRoute.useSearch();
  const navigate = useNavigate({ from: '/energy-analysis/billing' });
  const nowMs = useNow(60_000);
  const now = useMemo(() => new Date(nowMs), [nowMs]);
  const detailRef = useRef<HTMLDivElement>(null);

  const capabilities = principal.authorization.capabilities;
  const canManageBilling = capabilities.includes('billing.manage');
  const canRecalculateAccounting = canManageBilling || capabilities.includes('savings.manage');
  const canOpenIntegrations =
    capabilities.includes('site.list') && (capabilities.includes('device.read') || capabilities.includes('asset.read'));

  const detailView = search.view === 'config' ? 'config' : 'bills';
  const defaultMonth = useMemo(() => currentSiteBillingMonth(now, site.timezone), [now, site.timezone]);
  const selectedMonth = useMemo(
    () => normalizeBillingMonth(search.month, now, site.timezone),
    [search.month, now, site.timezone],
  );
  const monthOptions = useMemo(() => {
    const base = billingMonthOptions(now, site.timezone);
    return base.includes(selectedMonth) ? base : [selectedMonth, ...base].sort((a, b) => b.localeCompare(a));
  }, [now, site.timezone, selectedMonth]);

  const [budgetDialogOpen, setBudgetDialogOpen] = useState(false);
  const [billDialogOpen, setBillDialogOpen] = useState(false);
  const [recalcDialogOpen, setRecalcDialogOpen] = useState(false);
  const [editingBill, setEditingBill] = useState<UtilityBill | null>(null);

  const budgetQuery = useQuery(siteMonthlyBudgetQuery(site.id, selectedMonth));
  const monthBillsQuery = useQuery(siteUtilityBillsQuery(site.id, { billingMonth: selectedMonth }));
  const allBillsQuery = useQuery(siteUtilityBillsQuery(site.id, { meterScope: search.scope, status: search.status }));
  const electricityQuery = useQuery(
    siteBillingMonthElectricityQuery({
      tenantId: site.tenantId,
      siteId: site.id,
      timezone: site.timezone,
      billingMonth: selectedMonth,
      now,
      csrfToken: principal.session.csrfToken,
      enabled: true,
    }),
  );
  const recalcJobsQuery = useQuery(siteAccountingRecalcJobsQuery(site.id));
  const latestRecalcJob = recalcJobsQuery.data?.[0] ?? null;

  const prevRecalcJobRef = useRef<{ readonly id: string; readonly status: AccountingRecalcJob['status'] } | null>(null);
  useEffect(() => {
    const prev = prevRecalcJobRef.current;
    if (latestRecalcJob) {
      if (
        prev &&
        prev.id === latestRecalcJob.id &&
        (prev.status === 'PENDING' || prev.status === 'RUNNING') &&
        latestRecalcJob.status === 'SUCCEEDED'
      ) {
        void queryClient.invalidateQueries({ queryKey: billingKeys.monthElectricityRoot(site.id) });
        void queryClient.invalidateQueries({ queryKey: billingKeys.readingWindowElectricityRoot(site.id) });
        void queryClient.invalidateQueries({ queryKey: ['energy-series', site.id] });
      }
      prevRecalcJobRef.current = { id: latestRecalcJob.id, status: latestRecalcJob.status };
    } else {
      prevRecalcJobRef.current = null;
    }
  }, [latestRecalcJob, queryClient, site.id]);

  const summary = useMemo(
    () =>
      summarizeMonthlyBudgetProgress({
        electricity: electricityQuery.data ?? null,
        billingMonth: selectedMonth,
        budget: budgetQuery.data ?? null,
        now,
        timeZone: site.timezone,
      }),
    [electricityQuery.data, selectedMonth, budgetQuery.data, now, site.timezone],
  );
  const monthWindow = summary.window;

  // Readings thrown out during the month. The open end of a running month moves in quarter-hour steps so the
  // query is not re-keyed every minute.
  const auditTo =
    monthWindow.state === 'CURRENT'
      ? new Date(Math.floor(nowMs / AUDIT_BUCKET_MS) * AUDIT_BUCKET_MS)
      : monthWindow.queryTo;
  const auditQuery = useQuery(
    siteCounterAuditQuery(
      site.id,
      { from: monthWindow.from.toISOString(), to: auditTo.toISOString(), anomaliesOnly: true, limit: 200 },
      monthWindow.state !== 'FUTURE',
    ),
  );

  // The month's own calendar year, and from November on the next one too.
  const [monthYear, nextYear] = holidayYearsToCheck(selectedMonth);
  const monthHolidaysQuery = useQuery(siteAccountingHolidaysQuery(site.id, monthYear));
  const nextYearHolidaysQuery = useQuery(
    siteAccountingHolidaysQuery(site.id, nextYear ?? (monthYear ?? 0) + 1, nextYear !== undefined),
  );
  const ratioQuery = useQuery(siteMeterRatioVersionsQuery(site.id));

  const monthBills = useMemo(() => monthBillsQuery.data ?? [], [monthBillsQuery.data]);
  const primaryBill = useMemo(() => pickPrimaryMonthBill(monthBills), [monthBills]);
  const readingWindowQuery = useQuery(
    siteReadingWindowElectricityQuery({
      tenantId: site.tenantId,
      siteId: site.id,
      timezone: site.timezone,
      readingStartDate: primaryBill?.readingStartDate ?? '2026-01-01',
      readingEndDate: primaryBill?.readingEndDate ?? '2026-01-01',
      csrfToken: principal.session.csrfToken,
      enabled: Boolean(primaryBill),
    }),
  );
  const billCheck = useMemo(
    () =>
      summarizeBillCheck(
        primaryBill,
        primaryBill && readingWindowQuery.isSuccess ? reconcileUtilityBill(primaryBill, readingWindowQuery.data) : null,
      ),
    [primaryBill, readingWindowQuery.isSuccess, readingWindowQuery.data],
  );

  const anomalies = useMemo(
    () => (auditQuery.data ? summarizeReadingAnomalies(auditQuery.data.summary) : null),
    [auditQuery.data],
  );
  const invalidDays = useMemo(
    () =>
      auditQuery.data
        ? invalidReadingDayKeys(auditQuery.data.items, (instant) => siteDayKey(instant, site.timezone))
        : new Set<string>(),
    [auditQuery.data, site.timezone],
  );
  const monthHolidays = monthHolidaysQuery.data;
  const nonWorkdays = useMemo(
    () => nonWorkdayKeys(selectedMonth, monthWindow.daysInMonth, monthHolidays ?? []),
    [selectedMonth, monthWindow.daysInMonth, monthHolidays],
  );
  const monthYearMissing = monthHolidaysQuery.data?.length === 0;
  const nextYearMissing = nextYear !== undefined && nextYearHolidaysQuery.data?.length === 0;
  const yearsWithoutHolidays = useMemo(
    () => [
      ...(monthYearMissing && monthYear !== undefined ? [monthYear] : []),
      ...(nextYearMissing && nextYear !== undefined ? [nextYear] : []),
    ],
    [monthYearMissing, nextYearMissing, monthYear, nextYear],
  );
  const ratioChanges = useMemo<RatioChange[]>(() => {
    const fromMs = monthWindow.from.getTime();
    const endMs = monthWindow.monthEnd.getTime();
    return (ratioQuery.data ?? [])
      .filter((ratio) => {
        const effectiveMs = Date.parse(ratio.effectiveFrom);
        return ratio.status === 'RELEASED' && effectiveMs >= fromMs && effectiveMs < endMs;
      })
      .sort((left, right) => left.effectiveFrom.localeCompare(right.effectiveFrom))
      .map((ratio) => ({
        effectiveDay: siteDayKey(new Date(ratio.effectiveFrom), site.timezone).slice(5),
        ctRatio: ratio.ctRatio,
        ptRatio: ratio.ptRatio,
      }));
  }, [ratioQuery.data, monthWindow.from, monthWindow.monthEnd, site.timezone]);

  const electricityReady = electricityQuery.isSuccess;
  const attention = useMemo(
    () =>
      buildBillingAttention({
        summary,
        electricityReady,
        monthBills,
        primaryBill,
        billCheck,
        anomalies,
        ratioChanges,
        yearsWithoutHolidays,
        canManageBilling,
      }),
    [summary, electricityReady, monthBills, primaryBill, billCheck, anomalies, ratioChanges, yearsWithoutHolidays, canManageBilling],
  );
  const attentionPending = electricityQuery.isPending || monthBillsQuery.isPending;
  const statusTone = billingStatusTone(attention);

  const inspectedBill = useMemo(() => {
    if (!search.inspect) return null;
    return (
      (allBillsQuery.data ?? []).find((item) => item.id === search.inspect) ??
      monthBills.find((item) => item.id === search.inspect) ??
      null
    );
  }, [search.inspect, allBillsQuery.data, monthBills]);

  const setBillingMonth = (nextMonth: string) => {
    void navigate({
      search: (prev) => ({ ...prev, month: nextMonth === defaultMonth ? undefined : nextMonth, inspect: undefined }),
    });
  };
  const openInspectBill = (billId: string) => {
    void navigate({ search: (prev) => ({ ...prev, inspect: billId }) });
  };
  const openCreateBill = () => {
    setEditingBill(null);
    setBillDialogOpen(true);
  };

  const canRunAction = (action: AttentionAction) =>
    action.kind === 'anomalies' ? canOpenIntegrations : action.kind === 'budget' || action.kind === 'create-bill' ? canManageBilling : true;
  const runAction = (action: AttentionAction) => {
    switch (action.kind) {
      case 'inspect-bill':
        openInspectBill(action.billId);
        return;
      case 'create-bill':
        openCreateBill();
        return;
      case 'budget':
        setBudgetDialogOpen(true);
        return;
      case 'anomalies':
        void navigate({ to: '/settings/integrations', search: { site: site.id, view: 'anomalies' } });
        return;
      case 'config':
        void navigate({ search: (prev) => ({ ...prev, view: 'config' }) }).then(() => {
          detailRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' });
        });
        return;
    }
  };

  if (budgetQuery.isError && monthBillsQuery.isError) {
    return (
      <Main>
        <PageHeader title="电费账单" />
        <StateCard
          tone="danger"
          title={<h2 className="text-base font-semibold">无法读取站点电费账单数据</h2>}
          description={describeBillingApiError(budgetQuery.error, '请检查网络连接或稍后重试')}
        >
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              void budgetQuery.refetch();
              void monthBillsQuery.refetch();
            }}
          >
            重试
          </Button>
        </StateCard>
      </Main>
    );
  }

  const electricityError = electricityQuery.isError
    ? describeBillingApiError(electricityQuery.error, '读取冷站估算电费序列失败，请稍后重试')
    : null;
  const urgentCount = attention.filter((item) => item.severity !== 'info').length;

  const metrics: BigNumber[] = [
    costMetric(summary, electricityQuery.isPending, electricityQuery.isError),
    billMetric(primaryBill, monthBills.length, monthBillsQuery.isPending, monthWindow.state),
    checkMetric(billCheck),
    readingsMetric(anomalies, monthWindow.state, auditQuery.isError),
  ];

  return (
    <>
      <PageSkeleton
        header={{
          title: '电费账单',
          description: (
            <span className="flex flex-wrap items-center gap-x-1.5">
              <span>{site.displayName}</span>
              <span aria-hidden="true">·</span>
              <span>{MONTH_STATE_LABEL[monthWindow.state]}</span>
            </span>
          ),
          meta: !canManageBilling ? <PageMeta>只读查看</PageMeta> : undefined,
          actions: (
            <>
              <div className="flex items-center gap-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label="上一账期"
                  onClick={() => setBillingMonth(shiftBillingMonth(selectedMonth, -1))}
                >
                  <ChevronLeft />
                </Button>
                <Select value={selectedMonth} onValueChange={setBillingMonth}>
                  <SelectTrigger className="h-8 w-36" aria-label="账期">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {monthOptions.map((option) => (
                      <SelectItem key={option} value={option}>
                        {formatBillingMonthLabel(option)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label="下一账期"
                  onClick={() => setBillingMonth(shiftBillingMonth(selectedMonth, 1))}
                >
                  <ChevronRight />
                </Button>
              </div>
              {canRecalculateAccounting ? (
                <Button type="button" variant="outline" onClick={() => setRecalcDialogOpen(true)}>
                  <RotateCcw data-icon="inline-start" />
                  重算时段数据
                </Button>
              ) : null}
              {canManageBilling ? (
                <>
                  <Button type="button" variant="outline" onClick={() => setBudgetDialogOpen(true)}>
                    <Pencil data-icon="inline-start" />
                    {budgetQuery.data ? '调整月度预算' : '设置月度预算'}
                  </Button>
                  <Button type="button" onClick={openCreateBill}>
                    <Plus data-icon="inline-start" />
                    录入结算电费单
                  </Button>
                </>
              ) : null}
            </>
          ),
        }}
        {...(!attentionPending
          ? {
              status:
                statusTone === 'normal'
                  ? { tone: 'normal' as const, text: '本月电费没有需要处理的事项' }
                  : {
                      tone: statusTone,
                      text:
                        urgentCount > 0
                          ? `${urgentCount} 项需要处理：${attention
                              .filter((item) => item.severity !== 'info')
                              .slice(0, 2)
                              .map((item) => item.title)
                              .join('；')}${attention.length > urgentCount ? `；另有 ${attention.length - urgentCount} 项待办` : ''}`
                          : `${attention.length} 项待办：${attention[0]!.title}`,
                    },
            }
          : {})}
        metrics={metrics}
        main={
          <>
            {!recalcJobsQuery.isPending && !recalcJobsQuery.isError && latestRecalcJob ? (
              <AccountingRecalcStatusStrip job={latestRecalcJob} timeZone={site.timezone} />
            ) : null}
            <DailyCostPanel
              summary={summary}
              nonWorkdays={nonWorkdays}
              invalidReadingDays={invalidDays}
              isPending={electricityQuery.isPending}
              errorMessage={electricityError}
            />
          </>
        }
        aside={
          <BillingAttentionPanel items={attention} isPending={attentionPending} canRun={canRunAction} onAction={runAction} />
        }
        detail={
          <div ref={detailRef} className="scroll-mt-4">
            <Tabs
              value={detailView}
              onValueChange={(value) => {
                void navigate({ search: (prev) => ({ ...prev, view: value === 'config' ? 'config' : undefined }) });
              }}
              className="flex flex-col gap-4"
            >
              <div className="border-b border-divider">
                <TabsList variant="line">
                  <TabsTrigger value="bills">结算电费单</TabsTrigger>
                  <TabsTrigger value="config">计费设置</TabsTrigger>
                </TabsList>
              </div>
              <TabsContent value="bills" className="mt-0">
                <UtilityBillsTab
                  items={allBillsQuery.data ?? []}
                  isLoading={allBillsQuery.isPending}
                  isError={allBillsQuery.isError}
                  error={allBillsQuery.error}
                  scopeFilter={search.scope}
                  statusFilter={search.status}
                  canManageBilling={canManageBilling}
                  onRetry={() => void allBillsQuery.refetch()}
                  onScopeFilterChange={(next: UtilityBillMeterScope | undefined) => {
                    void navigate({ search: (prev) => ({ ...prev, scope: next }) });
                  }}
                  onStatusFilterChange={(next: UtilityBillStatus | undefined) => {
                    void navigate({ search: (prev) => ({ ...prev, status: next }) });
                  }}
                  onInspectBill={openInspectBill}
                  onEditDraft={(bill) => {
                    setEditingBill(bill);
                    setBillDialogOpen(true);
                  }}
                  onOpenCreateBillDialog={openCreateBill}
                />
              </TabsContent>
              <TabsContent value="config" className="mt-0">
                <AccountingConfigTab
                  siteId={site.id}
                  timezone={site.timezone}
                  csrfToken={principal.session.csrfToken}
                  canManageBilling={canManageBilling}
                  now={now}
                />
              </TabsContent>
            </Tabs>
          </div>
        }
      />

      <BudgetEditorDialog
        open={budgetDialogOpen}
        onOpenChange={setBudgetDialogOpen}
        siteId={site.id}
        billingMonth={selectedMonth}
        currentBudget={budgetQuery.data ?? null}
        csrfToken={principal.session.csrfToken}
        onRefreshBudget={() => budgetQuery.refetch()}
      />
      <UtilityBillDialog
        open={billDialogOpen}
        onOpenChange={setBillDialogOpen}
        siteId={site.id}
        defaultBillingMonth={selectedMonth}
        editingBill={editingBill}
        monthOptions={monthOptions}
        csrfToken={principal.session.csrfToken}
        onSaved={(saved) => openInspectBill(saved.id)}
      />
      <RecalculateDialog
        open={recalcDialogOpen}
        onOpenChange={setRecalcDialogOpen}
        siteId={site.id}
        billingMonth={selectedMonth}
        timezone={site.timezone}
        csrfToken={principal.session.csrfToken}
        now={now}
      />
      <BillReconciliationSheet
        bill={inspectedBill}
        tenantId={site.tenantId}
        siteId={site.id}
        timezone={site.timezone}
        csrfToken={principal.session.csrfToken}
        canManageBilling={canManageBilling}
        onClose={() => {
          void navigate({ search: (prev) => ({ ...prev, inspect: undefined }) });
        }}
        onEditDraft={(bill) => {
          setEditingBill(bill);
          setBillDialogOpen(true);
        }}
      />
    </>
  );
}
