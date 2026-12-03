import { useCallback, useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { getRouteApi, useNavigate } from '@tanstack/react-router';
import { AlertCircle, PackageOpen, RefreshCw, SearchX } from 'lucide-react';
import { PageHeader } from '@/blocks/page-header';
import { Panel } from '@/blocks/panel';
import { StateCard } from '@/blocks/state/state-card';
import { DataFreshness } from '@/components/hvac/data-freshness';
import { Main } from '@/components/layout/Main';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { activeLocks, siteControlStateQuery } from '@/features/control/control-state';
import { LiveIndicator } from '../../realtime/device-presentation';
import { plantUnits } from '../../realtime/plant-model';
import { useRealtimePlant } from '../../realtime/use-realtime-plant';
import { buildDeviceDirectory, defaultDeviceId } from '../device-ledger';
import { DeviceDirectory } from './DeviceDirectory';
import { DeviceDossier } from './DeviceDossier';

const pageRoute = getRouteApi('/_app/_site/operations/systems-devices');
const REFRESH_INTERVAL_MS = 30_000;
const LAYOUT = 'grid grid-cols-1 items-start gap-4 @4xl/main:grid-cols-[17.5rem_minmax(0,1fr)]';

/**
 * The devices page answers one question: how is this device doing, and what should be done about it. The
 * directory on the left only picks the device; the page opens on the worst problem when the URL names none.
 */
export function SystemsDevicesWorkspace() {
  const search = pageRoute.useSearch();
  const navigate = useNavigate({ from: '/operations/systems-devices' });
  const { site, plant, mode, registry, current, currentUnavailable, refresh } = useRealtimePlant();
  const loading = registry.isPending || (current.isPending && current.fetchStatus !== 'idle');
  const controlState = useQuery(siteControlStateQuery(site.id));
  const lockedAssetIds = useMemo(() => new Set(activeLocks(controlState.data).keys()), [controlState.data]);

  const units = useMemo(() => plantUnits(plant), [plant]);
  const query = search.q ?? '';
  const directory = useMemo(() => buildDeviceDirectory(units, { query, lockedAssetIds }), [units, query, lockedAssetIds]);
  const everyDevice = useMemo(() => (query ? buildDeviceDirectory(units, { lockedAssetIds }) : directory), [query, units, lockedAssetIds, directory]);
  const selectedId = search.inspect ?? defaultDeviceId(everyDevice);
  const selected = everyDevice.groups
    .flatMap((group) => group.entries)
    .find((entry) => entry.unit.deviceId === selectedId || entry.unit.deviceIds.includes(selectedId ?? ''));

  const handleQueryChange = useCallback(
    (value: string) => void navigate({ search: (previous) => ({ ...previous, q: value || undefined }), replace: true }),
    [navigate],
  );

  const ready = !loading && registry.isSuccess && plant.devices.length > 0;

  return (
    <Main>
      <PageHeader
        title="设备"
        description={<DataFreshness observedAt={plant.latestSampleAt} refreshIntervalMs={REFRESH_INTERVAL_MS} timeZone={site.timezone} />}
        meta={<LiveIndicator mode={mode} />}
        actions={(
          <Button variant="outline" size="icon" aria-label="刷新" title="刷新" onClick={refresh}>
            <RefreshCw aria-hidden="true" />
          </Button>
        )}
      />

      {registry.isError ? (
        <Panel>
          <StateCard
            icon={AlertCircle}
            tone="danger"
            title={<h2 className="text-title font-semibold">设备清单暂时无法读取</h2>}
            description={registry.error.message}
          >
            <Button variant="outline" size="sm" onClick={() => void registry.refetch()}>重试</Button>
          </StateCard>
        </Panel>
      ) : null}
      {currentUnavailable ? (
        <p className="rounded-lg border border-warning-soft bg-warning-soft/50 px-4 py-3 text-sm text-warning-text">当前读数暂时无法读取；设备清单已加载，运行状态和读数暂不显示。</p>
      ) : null}

      {loading ? (
        <div className={LAYOUT} aria-busy="true" aria-label="正在加载设备">
          <Skeleton className="h-[480px] rounded-xl" />
          <div className="flex flex-col gap-4">
            <Skeleton className="h-[86px] rounded-xl" />
            <div className="grid grid-cols-2 gap-3 @4xl/main:grid-cols-4">
              {[0, 1, 2, 3].map((index) => <Skeleton key={index} className="h-[92px] rounded-xl" />)}
            </div>
            <Skeleton className="h-[330px] rounded-xl" />
          </div>
        </div>
      ) : null}

      {!loading && registry.isSuccess && plant.devices.length === 0 ? (
        <Panel>
          <StateCard
            icon={PackageOpen}
            title={<h2 className="text-title font-semibold">该站点还没有登记设备</h2>}
            description="在 系统管理 → 设备与点位登记 登记设备和点位后，这里会显示每台设备的读数、点位和工单"
          />
        </Panel>
      ) : null}

      {ready ? (
        <div className={LAYOUT}>
          <DeviceDirectory
            siteId={site.id}
            directory={directory}
            selectedId={selected?.unit.deviceId}
            query={query}
            onQueryChange={handleQueryChange}
          />
          {selected ? (
            <DeviceDossier key={selected.unit.unitId} entry={selected} />
          ) : (
            <Panel>
              <StateCard
                icon={SearchX}
                title={<h2 className="text-title font-semibold">没有找到这台设备</h2>}
                description="它可能已经停用或从登记中删除，请在左侧重新选择"
              />
            </Panel>
          )}
        </div>
      ) : null}
    </Main>
  );
}
