import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { getRouteApi, useNavigate } from '@tanstack/react-router';
import { Plus, RefreshCw } from 'lucide-react';
import type { WorkOrder, WorkOrderStatus } from '@/api/work-orders';
import { PageSkeleton } from '@/components/hvac/page-skeleton';
import { Button } from '@/components/ui/button';
import { useSiteEquipment } from '@/features/assets/use-device-names';
import { isOptimizationRecommendationSource } from '@/features/optimization/optimization-model';
import { personLabel } from '@/lib/operator-format';
import { CreateWorkOrderDialog } from '../CreateWorkOrderDialog';
import { listView, openWorkOrdersQuery, workOrderKeys } from '../work-order-queries';
import { inOpenView, sortQueue, type WorkCenterView } from '../work-order-queue';
import { WorkOrderDetail } from './WorkOrderDetail';
import { WorkOrderQueue, type QueueRow } from './WorkOrderQueue';

const REFRESH_MS = 15_000;
const CLOSED_VIEW_STATUSES: Readonly<Record<'done' | 'all', readonly WorkOrderStatus[]>> = { done: ['COMPLETED', 'CANCELLED'], all: [] };
const OPEN_VIEWS = ['open', 'mine', 'overdue', 'unassigned', 'blocked'] as const;

const siteRoute = getRouteApi('/_app/_site');
const pageRoute = getRouteApi('/_app/_site/operations/work-center');

/**
 * The work-order page answers one question (DESIGN.md §5.3, 工作队列): which orders wait, and which one first?
 * View chips carry the counts; the list groups the orders by when they are due, overdue on top; the selected order
 * stays open in the right column, so the operator works down the list without a sheet covering it.
 */
export function WorkCenterWorkspace() {
  const { site, principal } = siteRoute.useRouteContext();
  const search = pageRoute.useSearch();
  const navigate = useNavigate({ from: '/operations/work-center' });
  const queryClient = useQueryClient();
  const [creating, setCreating] = useState(false);
  const equipment = useSiteEquipment(site.id);
  const view = search.view ?? 'open';
  const myId = principal.principalId;
  const canCreate = principal.authorization.capabilities.includes('work-order.create');
  const closedView = view === 'done' || view === 'all' ? view : null;
  const openView = view === 'done' || view === 'all' ? null : view;

  const open = useQuery({ ...openWorkOrdersQuery(site.id), refetchInterval: REFRESH_MS });
  const closed = useQuery({
    queryKey: workOrderKeys.view(site.id, CLOSED_VIEW_STATUSES[closedView ?? 'done']),
    queryFn: ({ signal }) => listView(site.id, CLOSED_VIEW_STATUSES[closedView ?? 'done'], undefined, signal),
    refetchInterval: REFRESH_MS,
    enabled: closedView !== null,
  });
  const source = closedView ? closed : open;
  const setSearch = (patch: { view?: WorkCenterView; inspect?: string; page?: number }) =>
    void navigate({ search: (previous) => ({ ...previous, ...patch }) });

  const now = Date.now();
  const sourceOf = (order: WorkOrder): string => {
    if (order.sourceReferences.some((reference) => reference.domain === 'ALARM')) return '来自告警';
    const asset = order.sourceReferences.find((reference) => reference.domain === 'ASSET');
    if (asset) return `来自设备 ${equipment.deviceByAsset.get(asset.resourceId)?.name ?? '—'}`;
    if (order.sourceReferences.some(isOptimizationRecommendationSource)) return '来自优化建议';
    return '人工创建';
  };
  const inView = (order: WorkOrder) => (openView ? inOpenView(openView, order, myId, now) : true);
  const rows: QueueRow[] = sortQueue((source.data ?? []).filter(inView), now, site.timezone).map((order) => ({
    order,
    source: sourceOf(order),
    owner: order.assigneeId ? personLabel(order.assigneeId, myId) : '未指派',
  }));

  const counts: Partial<Record<WorkCenterView, number>> = open.data
    ? Object.fromEntries(OPEN_VIEWS.map((key) => [key, open.data.filter((order) => inOpenView(key, order, myId, now)).length]))
    : {};
  // With nothing chosen, the most pressing order in the view is open beside the list.
  const selectedId = search.inspect ?? rows[0]?.order.workOrderId;
  const refresh = () => void queryClient.invalidateQueries({ queryKey: workOrderKeys.all(site.id) });

  return (
    <PageSkeleton
      header={{
        title: '工单',
        description: counts.open !== undefined ? `${site.displayName} · ${counts.open} 张未完成` : site.displayName,
        actions: (
          <>
            <Button variant="outline" onClick={refresh}>
              <RefreshCw aria-hidden="true" data-icon="inline-start" />刷新
            </Button>
            {canCreate ? (
              <Button onClick={() => setCreating(true)}>
                <Plus aria-hidden="true" data-icon="inline-start" />新建工单
              </Button>
            ) : null}
          </>
        ),
      }}
      asideFrom="5xl"
      main={(
        <>
          <WorkOrderQueue
            view={view}
            counts={counts}
            rows={rows}
            state={source.isPending ? 'pending' : source.isError ? 'error' : 'ready'}
            page={search.page ?? 1}
            selectedId={selectedId}
            now={now}
            timeZone={site.timezone}
            onViewChange={(next) => setSearch({ view: next, page: undefined, inspect: undefined })}
            onPageChange={(next) => setSearch({ page: next })}
            onOpen={(workOrderId) => setSearch({ inspect: workOrderId })}
            onRetry={() => void source.refetch()}
          />
          {canCreate ? (
            <CreateWorkOrderDialog
              open={creating}
              onOpenChange={setCreating}
              title="新建工单"
              initial={{ title: '', priority: 'MEDIUM', description: '' }}
              sourceReferences={[{ domain: 'MANUAL', resourceId: myId, relationship: 'ORIGIN' }]}
              onCreated={(workOrder) => {
                refresh();
                setSearch({ inspect: workOrder.workOrderId });
              }}
            />
          ) : null}
        </>
      )}
      aside={(
        // The column grows with a long list; the detail rides along at the top of the view while the list scrolls.
        <div className="min-w-0">
          <div className="sticky top-4 flex flex-col">
            <WorkOrderDetail workOrderId={selectedId} listed={rows.find((row) => row.order.workOrderId === selectedId)?.order} />
          </div>
        </div>
      )}
    />
  );
}
