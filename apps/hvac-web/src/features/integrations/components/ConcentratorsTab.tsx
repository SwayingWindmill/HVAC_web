import { useEffect, useId, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Radio, RefreshCw, ShieldAlert } from 'lucide-react';
import { notifySuccess } from '@/lib/toast';
import type {
  ConcentratorEidSlot,
  ConcentratorParamsPatch,
  Device,
} from '@/api/generated/platformGateway.gen';
import { Panel } from '@/blocks/panel';
import { StateCard } from '@/blocks/state/state-card';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  gatewayConcentratorApi,
  gatewayConcentratorEidsKey,
  gatewayConcentratorStatusKey,
  gatewayConfigShadowKey,
} from '@/features/connectivity/gateway-credentials';
import {
  buildConcentratorChannelRow,
  buildConcentratorSummary,
  describeConcentratorError,
  describeProtectedConcentratorUid,
  inferDefaultConcentratorUid,
  isProtectedConcentratorUid,
  mergeConcentratorAudits,
  type ConcentratorChannelRow,
} from '../concentrator-model';
import { ConcentratorChannelDetailSheet, ConcentratorChannelsSection } from './ConcentratorChannelsSection';
import { ConcentratorEidSection } from './ConcentratorEidSection';
import { ConcentratorAuditPanel } from './ConcentratorEidSubsections';
import { ConcentratorParamsSection } from './ConcentratorParamsSection';
import { ConcentratorSummaryStrip } from './ConcentratorSummaryStrip';

export interface ConcentratorsTabProps {
  readonly siteName: string;
  readonly allDevices: readonly Device[];
  readonly devicesPending: boolean;
  readonly devicesError: boolean;
  readonly canReadDevices: boolean;
  readonly canWrite: boolean;
  readonly csrfToken: string;
}

export function ConcentratorsTab({
  siteName,
  allDevices,
  devicesPending,
  devicesError,
  canReadDevices,
  canWrite,
  csrfToken,
}: ConcentratorsTabProps) {
  const gatewaySelectId = useId();
  const unitIdInputId = useId();
  const queryClient = useQueryClient();

  const gateways = useMemo(
    () => allDevices.filter((device) => device.deviceType === 'GATEWAY'),
    [allDevices],
  );
  const defaultUnitId = useMemo(() => inferDefaultConcentratorUid(allDevices), [allDevices]);

  const [selectedGatewayId, setSelectedGatewayId] = useState<string>('');
  const [unitIdRaw, setUnitIdRaw] = useState<string>(() => String(defaultUnitId));
  const [unitIdCustomized, setUnitIdCustomized] = useState<boolean>(false);
  const [inspectedChannelNum, setInspectedChannelNum] = useState<number | null>(null);
  const [activeSection, setActiveSection] = useState<'channels' | 'params' | 'eids' | 'audits'>('channels');

  useEffect(() => {
    if (unitIdCustomized) return;
    const nextDefault = String(defaultUnitId);
    setUnitIdRaw((prev) => (prev === nextDefault ? prev : nextDefault));
  }, [defaultUnitId, unitIdCustomized]);

  useEffect(() => {
    if (gateways.length === 0) {
      if (selectedGatewayId !== '') setSelectedGatewayId('');
      return;
    }
    if (!gateways.some((gw) => gw.id === selectedGatewayId)) {
      setSelectedGatewayId(gateways[0]!.id);
    }
  }, [gateways, selectedGatewayId]);

  const parsedUnitId = useMemo(() => {
    const trimmed = unitIdRaw.trim();
    if (!trimmed) return null;
    const num = Number(trimmed);
    if (!Number.isInteger(num) || num < 1 || num > 247) return null;
    return num;
  }, [unitIdRaw]);

  const isUnitProtected = parsedUnitId !== null && isProtectedConcentratorUid(parsedUnitId);
  const queryEnabled =
    canReadDevices &&
    Boolean(selectedGatewayId) &&
    parsedUnitId !== null &&
    !isUnitProtected;

  const statusQuery = useQuery({
    queryKey: gatewayConcentratorStatusKey(selectedGatewayId, parsedUnitId ?? 1),
    queryFn: ({ signal }) =>
      gatewayConcentratorApi.status(selectedGatewayId, parsedUnitId ?? 1, signal),
    enabled: queryEnabled,
    retry: false,
  });

  const eidsQuery = useQuery({
    queryKey: gatewayConcentratorEidsKey(selectedGatewayId, parsedUnitId ?? 1),
    queryFn: ({ signal }) =>
      gatewayConcentratorApi.eids(selectedGatewayId, parsedUnitId ?? 1, signal),
    enabled: queryEnabled,
    retry: false,
  });

  const paramsMutation = useMutation({
    mutationFn: async (payload: {
      readonly patch: ConcentratorParamsPatch;
      readonly reason: string;
      readonly stageIfOffline: boolean;
    }) => {
      if (!selectedGatewayId || parsedUnitId === null) {
        throw new Error('缺少网关或集中器从站地址');
      }
      return gatewayConcentratorApi.updateParams(
        selectedGatewayId,
        parsedUnitId,
        {
          params: payload.patch,
          reason: payload.reason,
          ...(payload.stageIfOffline ? { stageIfOffline: true } : {}),
        },
        csrfToken,
      );
    },
    onSuccess: (result) => {
      if (!selectedGatewayId || parsedUnitId === null) return;
      void queryClient.invalidateQueries({
        queryKey: gatewayConfigShadowKey(selectedGatewayId),
      });
      if (result.staged) {
        queryClient.setQueryData(
          gatewayConcentratorStatusKey(selectedGatewayId, parsedUnitId),
          (current: typeof statusQuery.data) =>
            current
              ? {
                  ...current,
                  recentAudits: [result.audit, ...current.recentAudits],
                }
              : current,
        );
        notifySuccess(
          `网关当前离线，参数变更已暂存至目标配置（目标配置版本 v${result.desiredRevision ?? '?'}），待重连后自动下发`,
        );
        return;
      }
      const nextUnitId = result.params.modbusId;
      if (nextUnitId !== parsedUnitId) {
        setUnitIdRaw(String(nextUnitId));
      }
      queryClient.setQueryData(
        gatewayConcentratorStatusKey(selectedGatewayId, nextUnitId),
        (current: typeof statusQuery.data) =>
          current
            ? {
                ...current,
                unitId: nextUnitId,
                params: result.params,
                recentAudits: [result.audit, ...current.recentAudits],
              }
            : current,
      );
      void queryClient.invalidateQueries({
        queryKey: gatewayConcentratorStatusKey(selectedGatewayId, nextUnitId),
      });
      void queryClient.invalidateQueries({
        queryKey: gatewayConcentratorEidsKey(selectedGatewayId, nextUnitId),
      });
      notifySuccess(`已将 ${result.writtenCount} 项参数写入集中器 Flash`);
    },
  });

  const eidsMutation = useMutation({
    mutationFn: async (payload: {
      readonly slots: readonly ConcentratorEidSlot[];
      readonly reason: string;
      readonly stageIfOffline: boolean;
    }) => {
      if (!selectedGatewayId || parsedUnitId === null) {
        throw new Error('缺少网关或集中器从站地址');
      }
      return gatewayConcentratorApi.updateEids(
        selectedGatewayId,
        parsedUnitId,
        {
          slots: [...payload.slots],
          reason: payload.reason,
          ...(payload.stageIfOffline ? { stageIfOffline: true } : {}),
        },
        csrfToken,
      );
    },
    onSuccess: (result) => {
      if (!selectedGatewayId || parsedUnitId === null) return;
      void queryClient.invalidateQueries({
        queryKey: gatewayConfigShadowKey(selectedGatewayId),
      });
      if (result.staged) {
        queryClient.setQueryData(
          gatewayConcentratorEidsKey(selectedGatewayId, parsedUnitId),
          (current: typeof eidsQuery.data) =>
            current
              ? {
                  ...current,
                  recentAudits: [result.audit, ...current.recentAudits],
                }
              : current,
        );
        notifySuccess(
          `网关当前离线，EID 映射变更已暂存至目标配置（目标配置版本 v${result.desiredRevision ?? '?'}），待重连后自动下发`,
        );
        return;
      }
      queryClient.setQueryData(
        gatewayConcentratorEidsKey(selectedGatewayId, parsedUnitId),
        (current: typeof eidsQuery.data) =>
          current
            ? {
                ...current,
                slots: result.slots,
                recentAudits: [result.audit, ...current.recentAudits],
              }
            : current,
      );
      void queryClient.invalidateQueries({
        queryKey: gatewayConcentratorStatusKey(selectedGatewayId, parsedUnitId),
      });
      void queryClient.invalidateQueries({
        queryKey: gatewayConcentratorEidsKey(selectedGatewayId, parsedUnitId),
      });
      notifySuccess(
        `已分 ${result.chunkCount} 段更新 ${result.updatedSlots} 个槽位并写入 Flash`,
      );
    },
  });

  const channelRows = useMemo<readonly ConcentratorChannelRow[]>(
    () => (statusQuery.data?.channels ?? []).map(buildConcentratorChannelRow),
    [statusQuery.data?.channels],
  );

  const summary = useMemo(
    () => (statusQuery.data ? buildConcentratorSummary(channelRows) : null),
    [statusQuery.data, channelRows],
  );

  const mergedAudits = useMemo(
    () => mergeConcentratorAudits(statusQuery.data?.recentAudits, eidsQuery.data?.recentAudits),
    [statusQuery.data?.recentAudits, eidsQuery.data?.recentAudits],
  );

  const inspectedChannel = useMemo(
    () => channelRows.find((row) => row.channel === inspectedChannelNum) ?? null,
    [channelRows, inspectedChannelNum],
  );

  const inspectedSlot = useMemo(
    () =>
      inspectedChannelNum !== null
        ? eidsQuery.data?.slots.find((slot) => slot.slot === inspectedChannelNum) ?? null
        : null,
    [eidsQuery.data?.slots, inspectedChannelNum],
  );

  if (!canReadDevices) {
    return (
      <StateCard
        tone="warning"
        icon={ShieldAlert}
        title={<h2 className="text-base font-semibold">当前账号无权读取无线集中器</h2>}
        description="查看现场无线集中器实时通道、串口射频参数与 200 槽 EID 映射需要相应权限，请联系管理员分配角色。"
      />
    );
  }

  if (devicesPending && gateways.length === 0) {
    return (
      <div className="flex flex-col gap-4">
        <Skeleton className="h-20 w-full rounded-xl" />
        <Skeleton className="h-56 w-full rounded-xl" />
      </div>
    );
  }

  if (devicesError) {
    return (
      <StateCard
        tone="danger"
        title={<h2 className="text-base font-semibold">无法读取站点网关登记信息</h2>}
        description="请稍后刷新页面或确认平台服务状态后重试。"
      />
    );
  }

  if (gateways.length === 0) {
    return (
      <StateCard
        icon={Radio}
        title={<h2 className="text-base font-semibold">当前站点尚未登记现场网关</h2>}
        description="请先在「现场网关」页签登记网关设备并完成接入，随后可在此管理所挂接的无线温度集中器。"
      />
    );
  }

  const readError = statusQuery.error ?? eidsQuery.error;
  const activeGateway = gateways.find((gw) => gw.id === selectedGatewayId) ?? gateways[0]!;

  return (
    <div className="flex flex-col gap-6">
      {!canWrite ? (
        <Alert>
          <AlertDescription>
            当前账号仅有查看权限，无法修改集中器参数或映射；可浏览无线探头通道读数、串口射频参数与
            200 槽 EID 映射。
          </AlertDescription>
        </Alert>
      ) : null}

      <Panel aria-label="集中器选择与通信控制">
        <div className="flex flex-wrap items-end justify-between gap-4 px-5 py-4">
          <div className="flex flex-wrap items-end gap-4">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={gatewaySelectId} className="text-xs font-medium">
                所属现场网关
              </Label>
              <Select
                value={selectedGatewayId}
                onValueChange={(next) => {
                  setSelectedGatewayId(next);
                  setInspectedChannelNum(null);
                }}
              >
                <SelectTrigger id={gatewaySelectId} className="min-w-64">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {gateways.map((gw) => (
                    <SelectItem key={gw.id} value={gw.id}>
                      {gw.displayName}（{gw.code}）
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor={unitIdInputId} className="text-xs font-medium">
                RS485 从站地址 (Unit ID, 1–247)
              </Label>
              <div className="flex items-center gap-2">
                <Input
                  id={unitIdInputId}
                  type="number"
                  min={1}
                  max={247}
                  value={unitIdRaw}
                  aria-invalid={parsedUnitId === null || isUnitProtected}
                  onChange={(event) => {
                    setUnitIdRaw(event.currentTarget.value);
                    setUnitIdCustomized(event.currentTarget.value.trim() !== String(defaultUnitId));
                    setInspectedChannelNum(null);
                  }}
                  className="h-8 w-28 font-mono text-sm tabular-nums"
                />
                {unitIdRaw !== String(defaultUnitId) ? (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setUnitIdRaw(String(defaultUnitId));
                      setUnitIdCustomized(false);
                      setInspectedChannelNum(null);
                    }}
                  >
                    恢复 UID {defaultUnitId}
                  </Button>
                ) : null}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={!queryEnabled || statusQuery.isFetching || eidsQuery.isFetching}
              onClick={() => {
                void statusQuery.refetch();
                void eidsQuery.refetch();
              }}
            >
              <RefreshCw
                data-icon="inline-start"
                className={statusQuery.isFetching || eidsQuery.isFetching ? 'motion-safe:animate-spin' : undefined}
              />
              刷新集中器读数
            </Button>
          </div>
        </div>
      </Panel>

      {parsedUnitId === null ? (
        <Alert variant="destructive">
          <AlertDescription>请输入 1 到 247 之间的整数作为集中器 RS485 从站地址。</AlertDescription>
        </Alert>
      ) : null}

      {isUnitProtected && parsedUnitId !== null ? (
        <Alert variant="destructive">
          <AlertDescription>{describeProtectedConcentratorUid(parsedUnitId)}</AlertDescription>
        </Alert>
      ) : null}

      {queryEnabled && readError ? (
        <StateCard
          tone="danger"
          title={<h2 className="text-base font-semibold">无法读取集中器实时状态或 EID 映射</h2>}
          description={describeConcentratorError(readError)}
        >
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              void statusQuery.refetch();
              void eidsQuery.refetch();
            }}
          >
            重试读取
          </Button>
        </StateCard>
      ) : null}

      {!isUnitProtected && parsedUnitId !== null && !readError ? (
        <>
          <ConcentratorSummaryStrip
            summary={summary}
            params={statusQuery.data?.params ?? null}
            respondedAt={statusQuery.data?.respondedAt ?? null}
            loading={statusQuery.isPending}
          />

          <Tabs
            value={activeSection}
            onValueChange={(next) => {
              if (next === 'channels' || next === 'params' || next === 'eids' || next === 'audits') {
                setActiveSection(next);
              }
            }}
            className="gap-4"
          >
            <TabsList aria-label="无线集中器分区">
              <TabsTrigger value="channels">无线探头通道</TabsTrigger>
              <TabsTrigger value="params">串口与射频参数</TabsTrigger>
              <TabsTrigger value="eids">200 槽 EID 映射</TabsTrigger>
              <TabsTrigger value="audits">近期变更记录</TabsTrigger>
            </TabsList>

            <TabsContent value="channels" className="mt-0">
              <ConcentratorChannelsSection
                rows={channelRows}
                loading={statusQuery.isPending}
                onInspectChannel={setInspectedChannelNum}
              />
            </TabsContent>

            <TabsContent value="params" className="mt-0">
              <ConcentratorParamsSection
                params={statusQuery.data?.params ?? null}
                loading={statusQuery.isPending}
                canWrite={canWrite}
                submitting={paramsMutation.isPending}
                submitError={paramsMutation.error}
                onResetError={() => paramsMutation.reset()}
                onSubmitParams={async (patch, reason, stageIfOffline) => {
                  await paramsMutation.mutateAsync({ patch, reason, stageIfOffline });
                }}
              />
            </TabsContent>

            <TabsContent value="eids" className="mt-0">
              <ConcentratorEidSection
                slots={eidsQuery.data?.slots ?? null}
                channelRows={channelRows}
                loading={eidsQuery.isPending}
                canWrite={canWrite}
                submitting={eidsMutation.isPending}
                submitError={eidsMutation.error}
                onResetError={() => eidsMutation.reset()}
                onSubmitEids={async (slots, reason, stageIfOffline) => {
                  await eidsMutation.mutateAsync({ slots, reason, stageIfOffline });
                }}
              />
            </TabsContent>

            <TabsContent value="audits" className="mt-0">
              <ConcentratorAuditPanel
                loading={statusQuery.isPending || eidsQuery.isPending}
                audits={mergedAudits}
              />
            </TabsContent>
          </Tabs>
        </>
      ) : null}

      <ConcentratorChannelDetailSheet
        channel={inspectedChannel}
        slot={inspectedSlot}
        siteName={siteName}
        gatewayName={activeGateway.displayName}
        unitId={parsedUnitId ?? 1}
        onOpenChange={(open) => {
          if (!open) setInspectedChannelNum(null);
        }}
      />
    </div>
  );
}
