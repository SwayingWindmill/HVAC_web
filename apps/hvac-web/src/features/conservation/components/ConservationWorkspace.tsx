import { useQuery, useQueryClient } from '@tanstack/react-query';
import { getRouteApi, useNavigate } from '@tanstack/react-router';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import { notifySuccess } from '@/lib/toast';
import { Button } from '@/components/ui/button';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { changesSupply } from '@/features/optimization/optimization-model';
import { latestRecommendationQuery, latestStagingQuery } from '@/features/optimization/query';
import { MeasureSheet } from '@/features/savings/components/MeasureSheet';
import { RegisterMeasureDialog, type MeasurePrefill } from '@/features/savings/components/RegisterMeasureDialog';
import { measuresQuery, savingsKeys } from '@/features/savings/query';
import { usePlantMachines } from '@/features/savings/use-plant-machines';
import { isOneOf } from '@/lib/typed';
import { measureStage, measuresIn, STAGE_LABEL, STAGES, type Stage } from '../conservation-model';
import { CandidatesView } from './CandidatesView';
import { MeasuresView } from './MeasuresView';

const siteRoute = getRouteApi('/_app/_site');
const pageRoute = getRouteApi('/_app/_site/energy-analysis/conservation');

/**
 * 节能 answers where each energy conservation measure stands: 候选建议 (the optimization service's proposals),
 * 已批准, 执行中 and 已核实 (the Site's measures, by their own status and verified days). The tab and the selected
 * candidate or measure live in the URL; the right column shows the selection's four steps and its evidence.
 */
export function ConservationWorkspace() {
  const { site, principal } = siteRoute.useRouteContext();
  const search = pageRoute.useSearch();
  const navigate = useNavigate({ from: '/energy-analysis/conservation' });
  const queryClient = useQueryClient();
  const measures = useQuery(measuresQuery(site.id));
  const latest = useQuery(latestRecommendationQuery(site.id, null));
  const staging = useQuery(latestStagingQuery(site.id));
  const { machines, names } = usePlantMachines();
  const canManage = principal.authorization.capabilities.includes('savings.manage');
  const [registering, setRegistering] = useState<{ readonly prefill: MeasurePrefill | null } | null>(null);

  const go = (next: Partial<{ tab: Stage; view: 'analysis'; candidate: string; measure: string; inspect: string }>) => void navigate({ search: (previous) => ({ ...previous, ...next }), replace: true });
  const focused = search.measure ? measures.data?.find((measure) => measure.id === search.measure) : undefined;
  const tab: Stage = search.tab ?? (focused ? measureStage(focused) : 'candidates');

  const counts: Readonly<Record<Stage, number | undefined>> = {
    candidates: latest.isPending || staging.isPending
      ? undefined
      : (latest.data && changesSupply(latest.data) ? 1 : 0) + (staging.data?.recommendations.length ?? 0),
    approved: measures.data ? measuresIn(measures.data, 'approved').length : undefined,
    executing: measures.data ? measuresIn(measures.data, 'executing').length : undefined,
    verified: measures.data ? measuresIn(measures.data, 'verified').length : undefined,
  };

  const tabs = (
    <TabsList aria-label="措施状态">
      {STAGES.map((stage) => (
        <TabsTrigger key={stage} value={stage}>
          {STAGE_LABEL[stage]}
          {counts[stage] !== undefined ? <span className="text-xs text-muted-foreground tabular-nums">{counts[stage]}</span> : null}
        </TabsTrigger>
      ))}
    </TabsList>
  );
  const registerButton = canManage ? (
    <Button size="sm" onClick={() => setRegistering({ prefill: null })}>
      <Plus data-icon="inline-start" />
      登记措施
    </Button>
  ) : null;
  const openMeasure = (measureId: string) => {
    const measure = measures.data?.find((candidate) => candidate.id === measureId);
    go({ tab: measure ? measureStage(measure) : undefined, measure: measureId, candidate: undefined, view: undefined });
  };

  return (
    <Tabs
      value={tab}
      onValueChange={(next) => { if (isOneOf(STAGES, next)) void navigate({ search: (previous) => ({ site: previous.site, tab: next }) }); }}
      className="contents"
    >
      {tab === 'candidates' ? (
        <CandidatesView
          tabs={tabs}
          registerButton={registerButton}
          measures={measures.data ?? []}
          analysis={search.view === 'analysis'}
          selectedId={search.candidate}
          canManage={canManage}
          onSelect={(candidate) => go({ candidate })}
          onAnalysis={(open) => go({ view: open ? 'analysis' : undefined })}
          onRegister={(prefill) => setRegistering({ prefill })}
          onOpenMeasure={openMeasure}
        />
      ) : (
        <MeasuresView
          stage={tab}
          tabs={tabs}
          registerButton={registerButton}
          measures={{ data: measures.data, isPending: measures.isPending, error: measures.error, refetch: () => void measures.refetch() }}
          selectedId={search.measure}
          names={names}
          canManage={canManage}
          onSelect={(measure) => go({ measure })}
          onInspect={(inspect) => go({ inspect })}
        />
      )}
      <RegisterMeasureDialog
        open={registering !== null}
        prefill={registering?.prefill}
        machines={machines}
        onOpenChange={(open) => { if (!open) setRegistering(null); }}
        onRegistered={(measure) => {
          notifySuccess('措施已登记');
          void queryClient.invalidateQueries({ queryKey: savingsKeys.all(site.id) });
          go({ tab: 'approved', measure: measure.id, inspect: measure.id, candidate: undefined, view: undefined });
        }}
      />
      <MeasureSheet measureId={search.inspect} names={names} canManage={canManage} onClose={() => go({ inspect: undefined })} />
    </Tabs>
  );
}
