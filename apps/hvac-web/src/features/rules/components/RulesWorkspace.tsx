import { useQuery } from '@tanstack/react-query';
import { getRouteApi, Link } from '@tanstack/react-router';
import { siteAssetModelQuery } from '@/api/site-asset-model';
import { useShellSnapshot } from '@/app/ShellRuntimeContext';
import { PageHeader } from '@/blocks/page-header';
import { PanelLink } from '@/blocks/panel';
import { Main } from '@/components/layout/Main';
import { AlarmRulesTable } from '@/features/alarms/components/AlarmRulesTable';
import { AlarmTemplatesWorkbench } from '@/features/alarms/components/AlarmTemplatesWorkbench';
import { siteAlarmRulesBundleQuery } from '@/features/alarms/alarm-rules';
import { alarmRuleTemplatesQuery } from '@/features/alarms/alarm-templates-api';
import { WaveformCapturePanel } from '@/features/diagnostics/components/WaveformCapturePanel';
import { siteAutoControlLeaseQuery } from '@/features/optimization/auto-control-api';
import { AutoControlPanel } from '@/features/optimization/components/AutoControlPanel';
import { OptimizationGovernancePanel } from '@/features/optimization/components/OptimizationGovernancePanel';
import { cn } from '@/lib/utils';
import { canManageEngineering, RULES_SECTION_LABEL, visibleRulesSections, type RulesSection } from '../rules-sections';

const siteRoute = getRouteApi('/_app/_site');
const pageRoute = getRouteApi('/_app/_site/settings/rules');

/**
 * 规则与策略 answers "are the rules and limits set right?" (DESIGN.md §5.3, 配置). Every rule that decides when an
 * alarm is raised, when a waveform is captured and how far automatic control may go is edited here and nowhere else;
 * the duty pages only show what those rules produce. The index on the left says where each section stands.
 */
export function RulesWorkspace() {
  const { site, principal } = siteRoute.useRouteContext();
  const search = pageRoute.useSearch();
  const snapshot = useShellSnapshot();
  const capabilities = principal.authorization.capabilities;
  const csrfToken = principal.session.csrfToken;
  const canManage = capabilities.includes('schedule.manage');
  const engineering = canManageEngineering(capabilities);
  const sections = visibleRulesSections(capabilities);
  const section: RulesSection = search.section && sections.includes(search.section) ? search.section : sections[0]!;

  const rules = useQuery(siteAlarmRulesBundleQuery(site.id));
  const templates = useQuery(alarmRuleTemplatesQuery(engineering));
  const lease = useQuery({ ...siteAutoControlLeaseQuery(site.id), enabled: capabilities.includes('site.read') });
  const assetModel = useQuery(siteAssetModelQuery(site.id, { enabled: section === 'waveforms' }));

  const leaseActive = lease.data?.confirmationMode === 'AUTO_WITH_LEASE' && lease.data.activeLease !== null;
  const status: Readonly<Record<RulesSection, string>> = {
    'alarm-rules': rules.data ? `${rules.data.items.length} 条规则生效` : rules.isError ? '规则暂时无法读取' : '—',
    'alarm-templates': templates.data ? `${templates.data.length} 个跨站点模板` : templates.isError ? '模板暂时无法读取' : '—',
    waveforms: '按网关设置抓拍条件',
    optimization: lease.data ? (leaseActive ? '限时自动控制生效中' : '人工确认下发') : '—',
  };

  return (
    <Main className="gap-4">
      <PageHeader title="规则与策略" description={`${site.displayName} · 保存或发布后才生效`} />
      <div className="grid grid-cols-1 gap-5 @4xl/main:grid-cols-[248px_minmax(0,1fr)]">
        <nav aria-label="规则与策略分区" className="flex flex-col gap-1 self-start">
          {sections.map((item) => (
            <Link
              key={item}
              to="/settings/rules"
              search={(previous) => ({ ...previous, section: item === sections[0] ? undefined : item })}
              replace
              aria-current={item === section ? 'page' : undefined}
              className={cn(
                'flex flex-col gap-0.5 rounded-lg border border-transparent px-3 py-2.5 outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring-soft',
                item === section && 'border-border bg-card shadow-xs hover:bg-card',
              )}
            >
              <span className={cn('text-sm font-semibold', item === section ? 'text-primary' : 'text-foreground')}>{RULES_SECTION_LABEL[item]}</span>
              <span className="text-xs text-muted-foreground">{status[item]}</span>
            </Link>
          ))}
        </nav>

        <div className="flex min-w-0 flex-col gap-4">
          {section === 'alarm-rules' ? (
            <>
              {canManage ? (
                <div className="flex justify-end">
                  <PanelLink to="/system" search={{ tab: 'governance', site: site.id, section: 'alarms' }}>告警通知与发送失败记录</PanelLink>
                </div>
              ) : null}
              <AlarmRulesTable
                key={site.id}
                siteId={site.id}
                canManage={canManage}
                canReadGatewayShadow={capabilities.includes('device.read')}
                canManageGatewayShadow={capabilities.includes('device.write')}
                csrfToken={csrfToken}
                timeZone={site.timezone}
              />
            </>
          ) : section === 'alarm-templates' ? (
            <AlarmTemplatesWorkbench
              sites={snapshot.sites?.items ?? []}
              timeZone={site.timezone}
              active
              canManage={canManage}
              csrfToken={csrfToken}
            />
          ) : section === 'waveforms' ? (
            <WaveformCapturePanel
              devices={assetModel.data?.devices ?? []}
              telemetryPoints={assetModel.data?.telemetryPoints ?? []}
              canRead={capabilities.includes('device.read')}
              canWrite={capabilities.includes('device.write')}
              csrfToken={csrfToken}
              timeZone={site.timezone}
            />
          ) : (
            <>
              {engineering ? (
                <OptimizationGovernancePanel siteId={site.id} timeZone={site.timezone} active canManage={canManage} csrfToken={csrfToken} />
              ) : null}
              <AutoControlPanel
                siteId={site.id}
                timeZone={site.timezone}
                csrfToken={csrfToken}
                canRead={capabilities.includes('site.read')}
                canManage={canManage}
              />
            </>
          )}
        </div>
      </div>
    </Main>
  );
}
