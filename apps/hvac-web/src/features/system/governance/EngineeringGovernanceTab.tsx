import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { Site } from '@/api/generated/platformGateway.gen';
import { siteAssetModelQuery } from '@/api/site-asset-model';
import { resolveDefaultOrFirstSiteId } from '@/app/shell-runtime-helpers';
import { PanelLink } from '@/blocks/panel';
import { StateCard } from '@/blocks/state/state-card';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { AlarmRoutingPanel } from '@/features/alarms/components/AlarmRoutingPanel';
import { RuleActionDeadLettersPanel } from '@/features/alarms/components/RuleActionDeadLettersPanel';
import { ControlAlarmDeadLettersPanel } from '@/features/control/components/ControlAlarmDeadLettersPanel';
import { EdgeModelsGovernancePanel } from './EdgeModelsGovernancePanel';

export type GovernanceSection = 'control' | 'alarms' | 'edge-models';

const GOVERNANCE_SECTIONS: readonly { readonly value: GovernanceSection; readonly label: string }[] = [
  { value: 'control', label: '发送失败的控制告警' },
  { value: 'alarms', label: '告警通道与发送失败记录' },
  { value: 'edge-models', label: '网关模型与参数' },
];

export function EngineeringGovernanceTab({
  sites,
  selectedSiteId,
  defaultSiteId,
  section,
  active,
  canManage,
  csrfToken,
  onSiteChange,
  onSectionChange,
}: {
  readonly sites: readonly Site[];
  readonly selectedSiteId: string | undefined;
  readonly defaultSiteId?: string;
  readonly section: GovernanceSection;
  readonly active: boolean;
  readonly canManage: boolean;
  readonly csrfToken: string;
  readonly onSiteChange: (siteId: string) => void;
  readonly onSectionChange: (section: GovernanceSection) => void;
}) {
  const site = useMemo(() => {
    const fallbackId = resolveDefaultOrFirstSiteId(sites, defaultSiteId);
    return sites.find((candidate) => candidate.id === (selectedSiteId ?? fallbackId)) ?? sites[0] ?? null;
  }, [sites, selectedSiteId, defaultSiteId]);

  const assetModelQuery = useQuery(
    siteAssetModelQuery(site?.id ?? null, {
      enabled: active && (section === 'control' || section === 'edge-models') && Boolean(site),
    }),
  );

  const deviceNames = useMemo(
    () => new Map((assetModelQuery.data?.devices ?? []).map((device) => [device.id, device.displayName])),
    [assetModelQuery.data?.devices],
  );
  const activeGateways = useMemo(
    () => (assetModelQuery.data?.devices ?? []).filter((d) => d.deviceType === 'GATEWAY' && d.status === 'ACTIVE').map((d) => ({ id: d.id, name: d.displayName || d.code })),
    [assetModelQuery.data?.devices],
  );

  if (!site) {
    return (
      <StateCard
        title={<h2 className="text-base font-semibold">没有可治理的站点</h2>}
        description="当前账号没有授权站点，暂无工程治理对象。"
      />
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card px-4 py-3 shadow-xs">
        <div className="flex items-center gap-2.5">
          <span className="text-xs font-medium text-muted-foreground">站点</span>
          <Select value={site.id} onValueChange={onSiteChange}>
            <SelectTrigger aria-label="治理站点" className="h-8 w-52">
              <SelectValue placeholder="选择站点" />
            </SelectTrigger>
            <SelectContent>
              {sites.map((candidate) => (
                <SelectItem key={candidate.id} value={candidate.id}>
                  {candidate.displayName}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <ToggleGroup
          type="single"
          value={section}
          onValueChange={(value) => {
            const matched = GOVERNANCE_SECTIONS.find((option) => option.value === value);
            if (matched) onSectionChange(matched.value);
          }}
          aria-label="工程治理分类"
          className="rounded-lg border border-divider bg-muted p-0.5"
        >
          {GOVERNANCE_SECTIONS.map((option) => (
            <ToggleGroupItem
              key={option.value}
              value={option.value}
              className="h-7 rounded-md px-3 text-xs font-medium text-muted-foreground data-[state=on]:bg-card data-[state=on]:text-foreground data-[state=on]:shadow-xs"
            >
              {option.label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        <PanelLink to="/settings/rules" search={{ site: site.id, section: 'optimization' }}>告警规则模板和求解器设置已移到 规则与策略</PanelLink>
      </div>

      {section === 'control' ? (
        <ControlAlarmDeadLettersPanel
          siteId={site.id}
          canManage={canManage}
          csrfToken={csrfToken}
          deviceNames={deviceNames}
          timeZone={site.timezone}
        />
      ) : section === 'alarms' ? (
        <div className="flex flex-col gap-4">
          <RuleActionDeadLettersPanel
            siteId={site.id}
            canManage={canManage}
            csrfToken={csrfToken}
            timeZone={site.timezone}
          />
          <AlarmRoutingPanel
            siteId={site.id}
            canManage={canManage}
            csrfToken={csrfToken}
            timeZone={site.timezone}
          />
        </div>
      ) : (
        <EdgeModelsGovernancePanel
          siteId={site.id}
          timeZone={site.timezone}
          gateways={activeGateways}
          active={active && section === 'edge-models'}
          canManage={canManage}
          csrfToken={csrfToken}
        />
      )}
    </div>
  );
}
