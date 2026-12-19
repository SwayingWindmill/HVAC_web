import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Settings2 } from 'lucide-react';
import { Panel, PanelHeader } from '@/blocks/panel';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { DEMAND_BILLING_MODE_LABEL } from '@/features/savings/savings-model';
import { formatDecimal } from '@/lib/operator-format';
import { siteDemandPolicyQuery } from '../query';
import { DemandPolicyDialog } from './DemandPolicyDialog';
import { MeterRatioVersionsPanel } from './MeterRatioVersionsPanel';
import { SiteHolidaysPanel } from './SiteHolidaysPanel';

function formatWarningSharePct(share: number): string {
  if (!Number.isFinite(share)) return '—';
  return `${Number((share * 100).toFixed(2))}%`;
}

export interface AccountingConfigTabProps {
  readonly siteId: string;
  readonly timezone: string;
  readonly csrfToken: string;
  readonly canManageBilling: boolean;
  readonly now: Date;
}

export function AccountingConfigTab({
  siteId,
  timezone,
  csrfToken,
  canManageBilling,
  now,
}: AccountingConfigTabProps) {
  const [configNotice, setConfigNotice] = useState<string | null>(null);
  const [demandDialogOpen, setDemandDialogOpen] = useState(false);
  const demandPolicy = useQuery(siteDemandPolicyQuery(siteId));
  const policy = demandPolicy.data;

  return (
    <div className="flex flex-col gap-4">
      {configNotice ? (
        <div
          role="status"
          aria-live="polite"
          data-testid="accounting-config-notice"
          className="flex items-center justify-between gap-3 rounded-lg border border-primary-line bg-primary-soft/60 px-4 py-2.5 text-xs text-foreground"
        >
          <span>{configNotice}</span>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={() => setConfigNotice(null)}
          >
            关闭提示
          </Button>
        </div>
      ) : null}

      <Panel role="region" aria-label="需量控制策略">
        <PanelHeader
          title="需量控制策略"
          caption={policy ? DEMAND_BILLING_MODE_LABEL[policy.billingMode] : undefined}
          badge={
            policy ? (
              <Badge variant={policy.enabled ? 'success' : 'outline'}>
                {policy.enabled ? '● 已启用' : '○ 未启用'}
              </Badge>
            ) : null
          }
          action={
            canManageBilling && policy ? (
              <Button type="button" size="sm" variant="outline" onClick={() => setDemandDialogOpen(true)}>
                <Settings2 data-icon="inline-start" aria-hidden="true" />
                配置需量策略
              </Button>
            ) : null
          }
        />
        {demandPolicy.isPending ? (
          <div className="p-5"><Skeleton className="h-14 w-full rounded-lg" /></div>
        ) : demandPolicy.isError || !policy ? (
          <div className="flex items-center justify-between gap-3 px-5 py-4 text-xs text-muted-foreground">
            <span>暂时无法读取需量控制策略</span>
            <Button type="button" size="xs" variant="outline" onClick={() => void demandPolicy.refetch()}>重试</Button>
          </div>
        ) : (
          <dl className="grid grid-cols-2 gap-4 px-5 py-4 text-sm sm:grid-cols-5">
            <div className="flex flex-col gap-0.5">
              <dt className="text-xs text-muted-foreground">计费方式</dt>
              <dd className="font-medium">{DEMAND_BILLING_MODE_LABEL[policy.billingMode]}</dd>
            </div>
            <div className="flex flex-col gap-0.5">
              <dt className="text-xs text-muted-foreground">合同需量上限</dt>
              <dd className="font-medium tabular-nums">{policy.contractDemandKW !== null ? `${formatDecimal(policy.contractDemandKW, 0)} kW` : '未设置'}</dd>
            </div>
            <div className="flex flex-col gap-0.5">
              <dt className="text-xs text-muted-foreground">目标控制上限</dt>
              <dd className="font-medium tabular-nums">{policy.targetDemandKW > 0 ? `${formatDecimal(policy.targetDemandKW, 0)} kW` : '未设置'}</dd>
            </div>
            <div className="flex flex-col gap-0.5">
              <dt className="text-xs text-muted-foreground">预警比例</dt>
              <dd className="font-medium tabular-nums">{formatWarningSharePct(policy.warningShare)}</dd>
            </div>
            <div className="flex flex-col gap-0.5">
              <dt className="text-xs text-muted-foreground">错峰启动间隔</dt>
              <dd className="font-medium tabular-nums">{policy.staggerStartIntervalMinutes} 分钟</dd>
            </div>
          </dl>
        )}
      </Panel>

      {policy ? (
        <DemandPolicyDialog
          open={demandDialogOpen}
          onOpenChange={setDemandDialogOpen}
          siteId={siteId}
          policy={policy}
          csrfToken={csrfToken}
          onRefreshPolicy={async () => {
            const result = await demandPolicy.refetch();
            return result.isSuccess && !result.isError;
          }}
          onNotice={setConfigNotice}
        />
      ) : null}

      <SiteHolidaysPanel
        siteId={siteId}
        timezone={timezone}
        csrfToken={csrfToken}
        canManageBilling={canManageBilling}
        now={now}
        onNotice={setConfigNotice}
      />

      <MeterRatioVersionsPanel
        siteId={siteId}
        timezone={timezone}
        csrfToken={csrfToken}
        canManageBilling={canManageBilling}
        now={now}
        onNotice={setConfigNotice}
      />
    </div>
  );
}
