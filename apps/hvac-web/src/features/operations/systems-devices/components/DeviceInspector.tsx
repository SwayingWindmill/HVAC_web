import { useState } from 'react';
import { Plus } from 'lucide-react';
import { BrandMark } from '@/components/brand-mark';
import { getRouteApi, Link } from '@tanstack/react-router';
import { StatusBadge } from '@/components/status-badge';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { useAssistantPanel } from '@/features/assistant/assistant-panel-store';
import { formatTime } from '@/lib/operator-format';
import { cn } from '@/lib/utils';
import { pointIsTrusted } from '@/features/assets/operational-projection';
import { assetsDeviceTypeLabel } from '@/features/assets/model';
import { deviceStatus } from '../../realtime/device-presentation';
import { unitPoints, type PlantUnit } from '../../realtime/plant-model';
import { boundAssetId, deviceLocation } from '../device-ledger';
import {
  CONNECTION_LABELS,
  ControlLockSummary,
  CreateDeviceWorkOrderDialog,
  DayTrend,
  DeviceWorkOrderList,
  explainDeviceQuestion,
} from './DeviceSections';

const siteRoute = getRouteApi('/_app/_site');

/** The realtime page's quick look at one device; the device's full file is the devices page. */
export function DeviceInspector({ device, categoryLabel, onClose }: {
  readonly device: PlantUnit | undefined;
  readonly categoryLabel: string;
  readonly onClose: () => void;
}) {
  return (
    <Sheet modal={false} open={Boolean(device)} onOpenChange={(open) => { if (!open) onClose(); }}>
      <SheetContent showOverlay={false} className="overflow-y-auto">
        {device ? <DeviceDetail key={device.unitId} device={device} categoryLabel={categoryLabel} /> : null}
      </SheetContent>
    </Sheet>
  );
}

function DeviceDetail({ device, categoryLabel }: { readonly device: PlantUnit; readonly categoryLabel: string }) {
  const { site, principal } = siteRoute.useRouteContext();
  const explain = useAssistantPanel((state) => state.explain);
  const [creatingWorkOrder, setCreatingWorkOrder] = useState(false);
  const capabilities = principal.authorization.capabilities;
  const status = deviceStatus(device);
  const assetId = boundAssetId(device);
  const points = unitPoints(device);

  return (
    <>
      <SheetHeader className="gap-1.5 border-b border-divider px-5 pt-4 pr-12 pb-3.5">
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          {categoryLabel} · {deviceLocation(device)}
          <StatusBadge tone={status.tone} label={status.label} />
          <Link to="/operations/systems-devices" search={{ site: site.id, inspect: device.deviceId }} className="ml-auto font-medium text-primary hover:underline">
            设备档案 ›
          </Link>
        </div>
        <div className="flex items-start justify-between gap-3">
          <SheetTitle className="text-lg leading-[26px] font-semibold tracking-[-0.01em]">{device.name}</SheetTitle>
          <Button size="sm" variant="outline" className="shrink-0" onClick={() => explain(explainDeviceQuestion(device.name))}>
            <BrandMark data-icon="inline-start" className="size-3.5 text-primary" />分析原因
          </Button>
        </div>
        <SheetDescription className="sr-only">{categoryLabel}，{deviceLocation(device)}</SheetDescription>
      </SheetHeader>

      <div className="flex flex-col gap-5 px-5 py-4">
        <dl className="grid grid-cols-2 divide-x divide-divider rounded-lg border border-divider bg-muted py-2.5">
          {([
            ['通信', device.offlineMemberCount > 0 && device.connection !== 'OFFLINE' ? `部分离线（${device.offlineMemberCount}/${device.members.length}）` : CONNECTION_LABELS[device.connection]],
            ['最近数据', formatTime(device.latestSampleAt ?? undefined, site.timezone)],
          ] as const).map(([label, value]) => (
            <div key={label} className="flex flex-col gap-1 px-4">
              <dt className="text-xs text-muted-foreground">{label}</dt>
              <dd className="font-mono text-xs font-medium">{value}</dd>
            </div>
          ))}
        </dl>

        {assetId ? <ControlLockSummary assetId={assetId} /> : null}

        {device.members.length > 1 ? (
          <section aria-label="接入设备" className="flex flex-col gap-2">
            <h3 className="text-sm font-semibold">接入设备<span className="ml-2 text-xs font-normal text-muted-foreground">{device.members.length} 台合并展示</span></h3>
            <ul className="divide-y divide-divider rounded-lg border border-divider bg-muted/40">
              {device.members.map((member) => {
                const memberStatus = deviceStatus(member);
                return (
                  <li key={member.deviceId} className="flex items-center justify-between gap-2 px-3 py-2 text-xs">
                    <div className="min-w-0">
                      <p className="truncate font-medium text-foreground">{member.row.device.displayName}</p>
                      <p className="truncate text-muted-foreground">
                        {assetsDeviceTypeLabel(member.row.device.deviceType)} · {member.row.operational.points.length} 个点位
                      </p>
                    </div>
                    <StatusBadge tone={memberStatus.tone} label={memberStatus.label} />
                  </li>
                );
              })}
            </ul>
          </section>
        ) : null}

        <section className="flex flex-col gap-2.5">
          <h3 className="text-sm font-semibold">当前读数<span className="ml-2 text-xs font-normal text-muted-foreground">{points.length} 个点位</span></h3>
          {points.length === 0 ? (
            <p className="text-sm text-muted-foreground">该设备还没有登记点位</p>
          ) : (
            <dl className="grid grid-cols-2 gap-2">
              {points.map(({ device: member, point }) => {
                const current = pointIsTrusted(point);
                return (
                  <div key={`${member.deviceId}:${point.key}`} className="flex min-w-0 flex-col gap-0.5 rounded-lg border border-divider bg-muted px-3 py-2">
                    <dt className="truncate text-xs text-muted-foreground">{point.label}</dt>
                    <dd className={cn('text-base leading-[22px] font-semibold tracking-[-0.02em] tabular-nums', !current && 'text-muted-foreground')} title={current ? undefined : '数据过期或不可靠'}>
                      {point.state === 'PRESENT' ? point.displayValue : '—'}
                      {point.state === 'PRESENT' && point.unit ? <span className="ml-1 text-xs font-medium text-subtle-foreground">{point.unit}</span> : null}
                    </dd>
                  </div>
                );
              })}
            </dl>
          )}
        </section>

        <section className="flex flex-col gap-2">
          <h3 className="text-sm font-semibold">最近 24 小时<span className="ml-2 text-xs font-normal text-muted-foreground">每小时平均值与范围</span></h3>
          <DayTrend device={device} />
        </section>

        {assetId ? (
          <section className="flex flex-col gap-2">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">设备工单</h3>
              {capabilities.includes('work-order.create') ? (
                <Button size="sm" variant="outline" onClick={() => setCreatingWorkOrder(true)}><Plus data-icon="inline-start" />创建工单</Button>
              ) : null}
            </div>
            {capabilities.includes('work-order.list') ? <DeviceWorkOrderList assetId={assetId} /> : null}
            <CreateDeviceWorkOrderDialog device={device} assetId={assetId} open={creatingWorkOrder} onOpenChange={setCreatingWorkOrder} />
          </section>
        ) : null}
      </div>
    </>
  );
}
