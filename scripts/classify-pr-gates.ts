import { spawnSync } from 'node:child_process';
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

import { gateProfileSets } from './domain-task-matrix.ts';

interface ClassificationReason {
  file: string;
  reason: string;
}

interface FlagOptions {
  integration?: boolean;
}

const root = resolve(process.cwd());
const argumentsMap = new Map(
  process.argv.slice(2).map((argument) => {
    const separator = argument.indexOf('=');
    return separator === -1 ? [argument, 'true'] : [argument.slice(0, separator), argument.slice(separator + 1)];
  }),
);

const normalize = (value: string): string => value.replaceAll('\\', '/').replace(/^\.\//, '').trim();
const sorted = (values: Iterable<string>): string[] => [...values].sort();

async function changedFiles(): Promise<string[]> {
  const filesFile = argumentsMap.get('--files-file');
  if (filesFile) {
    return (await readFile(resolve(root, filesFile), 'utf8'))
      .split(/\r?\n/u)
      .map(normalize)
      .filter(Boolean);
  }

  const explicitFiles = argumentsMap.get('--files');
  if (explicitFiles) return explicitFiles.split(',').map(normalize).filter(Boolean);

  const base = argumentsMap.get('--base') || process.env.GITHUB_BASE_SHA || 'origin/main';
  const head = argumentsMap.get('--head') || process.env.GITHUB_HEAD_SHA || 'HEAD';
  const gitEnvironment = { ...process.env };
  delete gitEnvironment.GIT_DIR;
  delete gitEnvironment.GIT_WORK_TREE;
  if (process.env.GIT_DIR === '(NULL)' || process.env.GIT_WORK_TREE === '(NULL)') {
    const worktreePointer = (await readFile(resolve(root, '.git'), 'utf8')).trim();
    if (worktreePointer.startsWith('gitdir: ')) {
      gitEnvironment.GIT_DIR = worktreePointer.slice('gitdir: '.length).trim();
      gitEnvironment.GIT_WORK_TREE = root;
    }
  }
  const result = spawnSync('git', ['diff', '--name-only', '--diff-filter=ACDMRTUXB', `${base}...${head}`], {
    cwd: root,
    encoding: 'utf8',
    windowsHide: true,
    env: gitEnvironment,
  });
  if (result.error || result.status !== 0) {
    const detail = result.error?.message || result.stderr?.trim() || String(result.status);
    throw new Error(`Unable to classify PR paths: ${detail}`);
  }
  return result.stdout.split(/\r?\n/u).map(normalize).filter(Boolean);
}

const files = [...new Set(await changedFiles())];
const isGoCheckInput = (file: string): boolean => file.endsWith('.go')
  || /(?:^|\/)go\.(?:mod|sum)$/u.test(file)
  || ['go.work', 'go.work.sum', '.golangci.yml', 'scripts/run-go.ts', 'scripts/run-go-lint.ts', 'scripts/run-go-vulnerability-scan.ts', 'scripts/lib/go-workspace.ts'].includes(file);

// Every Phase 1 migration is listed here; a change to one reruns the migration integration test.
const phase1Migrations = new Set(
  (await readFile(resolve(root, 'deploy/platform/phase1/migrations/migration-list.tsv'), 'utf8'))
    .split(/\r?\n/u)
    .filter(Boolean)
    .map((line) => line.split('|')[1]),
);
const contractProfiles = new Set<string>();
const unitProfiles = new Set<string>();
const integrationProfiles = new Set<string>();
const reasons: ClassificationReason[] = [];
let broad = false;
let unknown = false;

const add = (set: Set<string>, values: readonly string[]): void => values.forEach((value) => set.add(value));
const addReason = (file: string, reason: string): void => {
  reasons.push({ file, reason });
};
const selectBroad = (file: string, reason: string): void => {
  broad = true;
  add(contractProfiles, gateProfileSets.all.contracts);
  add(unitProfiles, gateProfileSets.all.unit);
  addReason(file, reason);
};

const selectWeb = (file: string, reason: string): void => {
  add(unitProfiles, ['web']);
  addReason(file, reason);
};

const selectPlatform = (file: string, reason: string, { integration = false }: FlagOptions = {}): void => {
  add(contractProfiles, ['core']);
  add(unitProfiles, ['platform']);
  if (integration) add(integrationProfiles, ['platform']);
  addReason(file, reason);
};

const selectRegistry = (file: string, reason: string, { integration = false }: FlagOptions = {}): void => {
  add(contractProfiles, ['core', 'registry']);
  add(unitProfiles, ['registry']);
  if (integration) add(integrationProfiles, ['registry']);
  addReason(file, reason);
};

const selectTelemetry = (file: string, reason: string, { integration = false }: FlagOptions = {}): void => {
  add(contractProfiles, ['core', 'telemetry']);
  add(unitProfiles, ['telemetry']);
  if (integration) add(integrationProfiles, ['telemetry']);
  addReason(file, reason);
};

const selectCommand = (file: string, reason: string, { integration = false }: FlagOptions = {}): void => {
  add(contractProfiles, ['core', 'command']);
  add(unitProfiles, ['command']);
  if (integration) add(integrationProfiles, ['command']);
  addReason(file, reason);
};

const selectAlarm = (file: string, reason: string, { integration = false }: FlagOptions = {}): void => {
  add(contractProfiles, ['core']);
  add(unitProfiles, ['alarm']);
  if (integration) add(integrationProfiles, ['alarm']);
  addReason(file, reason);
};

const selectWorkOrder = (file: string, reason: string, { integration = false }: FlagOptions = {}): void => {
  add(contractProfiles, ['core']);
  add(unitProfiles, ['workorder']);
  if (integration) add(integrationProfiles, ['workorder']);
  addReason(file, reason);
};

const selectAnalytics = (file: string, reason: string, { integration = false }: FlagOptions = {}): void => {
  add(contractProfiles, ['core']);
  add(unitProfiles, ['analytics']);
  if (integration) add(integrationProfiles, ['analytics']);
  addReason(file, reason);
};

const selectOperationsAgent = (file: string, reason: string, { integration = false }: FlagOptions = {}): void => {
  add(contractProfiles, ['core']);
  add(unitProfiles, ['operations-agent']);
  if (integration) add(integrationProfiles, ['operations-agent']);
  addReason(file, reason);
};

for (const file of files) {
  let matched = false;
  const match = (condition: boolean, callback: () => void): void => {
    if (!condition) return;
    matched = true;
    callback();
  };

  match(file === 'package.json' || file === 'tsconfig.scripts.json', () => selectBroad(file, 'root package scripts, dependency declarations or script tsconfig changed'));
  match(file === 'package-lock.json', () => {
    add(unitProfiles, ['web']);
    addReason(file, 'dependency lock changed; compile and unit checks run, database gates stay selective');
  });
  match(file === 'go.mod' || file === 'go.sum' || file === 'go.work' || file === 'go.work.sum', () => {
    add(unitProfiles, ['platform', 'registry', 'telemetry', 'command', 'alarm', 'workorder', 'analytics']);
    addReason(file, 'Go workspace or root module graph changed');
  });
  if (isGoCheckInput(file)) {
    add(unitProfiles, ['go']);
    addReason(file, 'Go code, dependencies or Go check rules changed; lint and vulnerability-scan every Go module');
  }
  match(file === '.golangci.yml', () => {});
  match(
    [
      'AGENTS.md',
      'CLAUDE.md',
      'DESIGN.md',
      'PRODUCT.md',
      'README.md',
      'LICENSE',
      'GLOSSARY.md',
      '.mcp.json',
      '.mwgrc',
      '.gitattributes',
      '.gitleaksignore',
      '.dockerignore',
      'codegraph.json',
      'skills-lock.json',
      'cmd/README.md',
      'modules/README.md',
      'modules/telemetry/README.md',
      'services/identity-service/README.md',
    ].includes(file) ||
      file.startsWith('.github/ISSUE_TEMPLATE/') ||
      file.startsWith('.codex/') ||
      file.startsWith('.impeccable/'),
    () => {
      addReason(file, 'repository documentation or metadata only');
    },
  );
  match(file === '.gitignore', () => {
    add(contractProfiles, ['core']);
    addReason(file, 'gitignore rules changed; verify secret and runtime exclusions in contracts core');
  });
  match(file === 'tsr.config.json', () => selectWeb(file, 'TanStack Router configuration changed'));
  match(file === 'CHANGELOG.md', () => {
    add(contractProfiles, ['core']);
    addReason(file, 'CHANGELOG.md changed; verify rollup policy in contracts core');
  });
  match(file.startsWith('changelog.d/'), () => {
    addReason(file, 'changelog fragment changed (validated in static gate)');
  });
  match(file.startsWith('.github/workflows/'), () => selectBroad(file, 'workflow behavior changed'));
  match(file.startsWith('deploy/platform/phase1/migrations/'), () => {
    add(contractProfiles, ['core']);
    add(integrationProfiles, ['platform']);
    addReason(file, 'Phase 1 migration set changed');
  });
  match(file.startsWith('deploy/platform/phase1/cd/'), () => {
    selectPlatform(file, 'Phase 1 CD script or test changed');
  });
  match(
    file.startsWith('deploy/platform/phase1/')
      && !file.startsWith('deploy/platform/phase1/migrations/')
      && !file.startsWith('deploy/platform/phase1/clickhouse-migrations/')
      && !file.startsWith('deploy/platform/phase1/cd/'),
    () => {
      add(contractProfiles, ['core']);
      if (file.startsWith('deploy/platform/phase1/backup/') || file === 'deploy/platform/phase1/observability/host-textfile.sh') {
        add(unitProfiles, ['platform']);
      }
      if (file.includes('compose') || file.includes('postgres') || file.includes('backup') || file.includes('clickhouse')) {
        add(integrationProfiles, ['platform']);
      }
      addReason(file, 'Phase 1 deployment config changed');
    },
  );
  match(file.startsWith('tools/promo-video/'), () => {
    addReason(file, 'standalone promo-video tooling changed');
  });
  match(file.startsWith('deploy/platform/phase1/clickhouse-migrations/'), () => {
    selectBroad(file, 'Phase 1 ClickHouse migration set changed');
    add(integrationProfiles, ['platform', 'analytics']);
  });
  match(file.startsWith('deploy/observability/') || file.startsWith('infra/observability/'), () => {
    add(contractProfiles, ['core']);
    addReason(file, 'observability alerts, metric catalog or dashboards changed');
  });
  match(file === 'deploy/platform/production-rollout.v1.json' || file.startsWith('deploy/acceptance/'), () => {
    add(contractProfiles, ['core']);
    addReason(file, 'deployment rollout or acceptance contract changed');
  });
  if (phase1Migrations.has(file)) {
    add(integrationProfiles, ['platform']);
    addReason(file, 'Phase 1 migration changed');
  }
  match([
    'scripts/check-repository-governance.ts',
    'scripts/classify-pr-gates.ts',
    'scripts/domain-task-matrix.ts',
    'scripts/run-domain-task.ts',
    'scripts/run-pr-gate.ts',
    'scripts/test-domain-task-matrix.ts',
    'scripts/test-pr-gate-classifier.ts',
  ].includes(file), () => selectBroad(file, 'PR gate or domain task matrix implementation changed'));

  match(file.startsWith('apps/hvac-web/'), () => selectWeb(file, 'HVAC Web runtime changed'));
  match(file.startsWith('apps/hvac-miniprogram/'), () => selectWeb(file, 'WeChat mini program changed'));
  // The Agent's semantic query whitelist is generated from the Cube model (#573).
  match(file.startsWith('semantic/cube/') || file === 'libs/analyticsmodel/semantic_catalog.json' || file === 'scripts/generate-semantic-catalog.ts', () => add(contractProfiles, ['core']));
  // The Cube model and the ClickHouse schema only run against each other in the analytics
  // integration profile (run-analytics-history-tests.ts, run-analytics-cube-tests.ts).
  match(file.startsWith('semantic/cube/') || file.startsWith('infra/telemetry/clickhouse/'), () => selectAnalytics(file, 'analytics ClickHouse schema or Cube model changed', { integration: true }));
  match(file.startsWith('contracts/'), () => {
    add(contractProfiles, ['core']);
    if (file.includes('operations-agent') || file.includes('operations-investigation')) {
      selectOperationsAgent(file, 'Operations Investigation contract changed', { integration: false });
    } else if (file.includes('coupled-mpc') || file.includes('ai-solver')) selectAnalytics(file, 'AI solver or optimization parity contract changed', { integration: false });
    else if (file.includes('telemetry') || file.includes('s2-')) selectTelemetry(file, 'telemetry contract changed');
    else if (file.includes('command') || file.includes('s3-')) selectCommand(file, 'command contract changed');
    else if (file.includes('alarm') || file.includes('s4-')) selectAlarm(file, 'Alarm contract changed');
    else if (file.includes('work-order') || file.includes('workorder') || file.includes('s5-')) selectWorkOrder(file, 'Work Order contract changed');
    else selectBroad(file, 'shared contract changed');
  });

  // libs/uuidv7 is imported across Go domains for ID generation and validation.
  match(file.startsWith('libs/uuidv7/'), () => {
    selectPlatform(file, 'shared UUIDv7 library changed');
    selectRegistry(file, 'shared UUIDv7 library changed');
    selectTelemetry(file, 'shared UUIDv7 library changed');
    selectCommand(file, 'shared UUIDv7 library changed');
    selectAlarm(file, 'shared UUIDv7 library changed');
    selectWorkOrder(file, 'shared UUIDv7 library changed');
    selectAnalytics(file, 'shared UUIDv7 library changed');
  });

  // libs/grant signs and verifies every registry, telemetry, command and delegation grant.
  match(file.startsWith('libs/grant/'), () => {
    selectPlatform(file, 'shared grant signing changed');
    selectRegistry(file, 'shared grant signing changed');
    selectTelemetry(file, 'shared grant signing changed', { integration: true });
    selectCommand(file, 'shared grant signing changed', { integration: true });
  });
  match(file.startsWith('libs/planttwin/'), () => {
    selectRegistry(file, 'semantic plant twin library changed', { integration: true });
    selectCommand(file, 'semantic plant twin library changed', { integration: true });
    selectAnalytics(file, 'semantic plant twin library changed', { integration: true });
  });
  match(
    file.startsWith('libs/identitycontext/') ||
      file.startsWith('libs/sessionevent/') ||
      file.startsWith('libs/sessionstore/') ||
      file.startsWith('libs/observability/') ||
      file.startsWith('libs/operationsauditevent/') ||
      file.startsWith('libs/testpki/') ||
      file.startsWith('modules/audit/') ||
      file.startsWith('modules/registry/') ||
      file.startsWith('infra/durability/') ||
      file.startsWith('tools/s0-auth-fixture/') ||
      file.startsWith('tools/container-healthcheck/'),
    () => selectPlatform(file, 'platform identity, durability, or observability code changed', { integration: file.includes('session') || file.includes('outbox') || file.startsWith('infra/durability/') }),
  );
  match(file.startsWith('services/identity-service/') || file.startsWith('infra/identity/') || file.startsWith('services/notification-service/'), () => selectPlatform(file, 'identity or notification service capability changed', { integration: true }));
  match(file.startsWith('modules/maintenance/') || file.startsWith('cmd/maintenance-worker/'), () => selectPlatform(file, 'maintenance capability changed'));
  match(file.startsWith('libs/fixedpoint/'), () => {
    selectRegistry(file, 'fixed-point arithmetic library changed');
    selectAnalytics(file, 'fixed-point arithmetic library changed');
  });
  match(file.startsWith('libs/limitpolicy/'), () => {
    selectPlatform(file, 'shared rate-limit policy library changed');
    selectTelemetry(file, 'shared rate-limit policy library changed');
  });
  match(file.startsWith('libs/mqttclient/'), () => {
    selectTelemetry(file, 'shared MQTT client library changed');
    selectCommand(file, 'shared MQTT client library changed');
  });
  match(file.startsWith('libs/schemagate/'), () => {
    selectPlatform(file, 'shared schema gate library changed');
    selectRegistry(file, 'shared schema gate library changed');
    selectTelemetry(file, 'shared schema gate library changed');
    selectAnalytics(file, 'shared schema gate library changed');
  });
  match(file.startsWith('libs/clickhousehttp/'), () => {
    selectTelemetry(file, 'shared ClickHouse HTTP client library changed', { integration: true });
    selectAnalytics(file, 'shared ClickHouse HTTP client library changed', { integration: true });
  });
  match(file.startsWith('libs/workloadtls/'), () => {
    selectPlatform(file, 'shared workload mTLS library changed');
    selectTelemetry(file, 'shared workload mTLS library changed');
    selectCommand(file, 'shared workload mTLS library changed');
    selectAnalytics(file, 'shared workload mTLS library changed');
  });
  match(file.startsWith('libs/ownershipregistry/') || file.startsWith('libs/registryauth/') || file.startsWith('infra/s1-') || file.startsWith('infra/registry/'), () => selectRegistry(file, 'registry capability changed', { integration: true }));
  match(file.startsWith('infra/connectivity/'), () => {
    selectTelemetry(file, 'Connectivity database schema changed', { integration: true });
    selectRegistry(file, 'Connectivity database schema changed', { integration: true });
  });
  match(file.startsWith('libs/measurement/') || file.startsWith('libs/nameplate/') || file.startsWith('libs/telemetryauth/') || file.startsWith('libs/telemetryhistorymodel/') || file.startsWith('modules/connectivity/') || file.startsWith('cmd/connectivity/') || file.startsWith('cmd/telemetry-worker/') || file.startsWith('modules/telemetry/pkg/telemetry/') || file.startsWith('modules/telemetry/pkg/telemetryapi/') || file.startsWith('infra/telemetry/'), () => {
    selectTelemetry(file, 'telemetry capability changed', { integration: true });
  });
  match(file.startsWith('libs/commandauth/') || file.startsWith('libs/commandmodel/') || file.startsWith('modules/command/') || file.startsWith('infra/command/'), () => selectCommand(file, 'command capability changed', { integration: true }));
  match(file === 'modules/connectivity/pkg/connectivity/store.go' || file === 'modules/connectivity/pkg/connectivity/command_route.go' || file.startsWith('cmd/connectivity/command_runtime.go'), () => selectCommand(file, 'connectivity command correlation or runtime changed'));
  match(file.startsWith('libs/edgetunnel/'), () => {
    selectTelemetry(file, 'shared gateway reverse tunnel library changed');
    selectCommand(file, 'shared gateway reverse tunnel library changed');
  });
  match(file.startsWith('libs/edgepop/'), () => {
    selectTelemetry(file, 'gateway PoP signing library changed');
    selectCommand(file, 'gateway PoP signing library changed');
  });
  match(file.startsWith('libs/edgelifeline/') || file.startsWith('cmd/edge-tunnel/') || file.startsWith('deploy/edge-tunnel/'), () =>
    selectCommand(file, 'Edge lifeline daemon or reverse tunnel packaging changed'),
  );
  match(file.startsWith('libs/edgecontrol/') || file.startsWith('libs/measurement/') || file.startsWith('tools/eg8200-simulator/') || file.startsWith('cmd/edge-gateway/') || file.startsWith('deploy/edge-gateway/'), () => selectCommand(file, 'Edge control, daemon, or plant simulator changed'));
  match(file.startsWith('deploy/sites/') || file.startsWith('deploy/templates/'), () => {
    selectRegistry(file, 'site onboarding manifest or device template changed');
    selectTelemetry(file, 'site onboarding manifest or device template changed');
    selectCommand(file, 'site onboarding manifest or device template changed');
    selectAlarm(file, 'site onboarding manifest or device template changed');
  });
  match(file.startsWith('libs/alarmexpr/'), () => {
    selectAlarm(file, 'Shared alarm expression evaluator changed', { integration: true });
    selectCommand(file, 'Shared alarm expression evaluator changed');
  });
  match(file.startsWith('libs/alarmmodel/') || file.startsWith('modules/alarm/') || file.startsWith('infra/alarm/') || file.startsWith('cmd/wecom-alert-adapter/'), () => selectAlarm(file, 'Alarm or WeCom adapter capability changed', { integration: file.startsWith('cmd/wecom-alert-adapter/') ? false : true }));
  match(file.startsWith('libs/workordermodel/') || file.startsWith('modules/workorder/') || file.startsWith('infra/workorder/'), () => selectWorkOrder(file, 'Work Order capability changed', { integration: true }));
  match(file.startsWith('libs/measurement/') || file.startsWith('libs/nameplate/') || file.startsWith('libs/analyticsmodel/') || file.startsWith('libs/energyseries/') || file.startsWith('modules/telemetry/internal/analytics/') || file.startsWith('modules/telemetry/internal/cube/') || file.startsWith('modules/telemetry/internal/history/') || file.startsWith('modules/telemetry/internal/query/') || file.startsWith('modules/telemetry/pkg/queryservice/') || file.startsWith('modules/energy/') || file.startsWith('libs/intelligencemodel/') || file.startsWith('modules/metric/') || file.startsWith('modules/scheduler/') || file.startsWith('cmd/scheduler/') || file.startsWith('cmd/metric-worker/') || file.startsWith('services/forecast-service/') || file.startsWith('services/optimization-service/') || file.startsWith('services/fdd-service/') || file.startsWith('services/mv-service/') || file.startsWith('services/report-service/') || file.startsWith('libs/schedulerjob/') || file.startsWith('libs/servicehost/') || file.startsWith('libs/tariffmodel/'), () => selectAnalytics(file, 'analytics capability changed', { integration: !file.startsWith('cmd/scheduler/') }));
  match(file.startsWith('services/ai-solver-service/'), () => selectAnalytics(file, 'Python AI solver service changed', { integration: false }));
  match(file.startsWith('services/operations-agent-service/') || file.startsWith('infra/operations-agent/'), () => selectOperationsAgent(file, 'Operations Agent capability changed', { integration: true }));

  match(file.startsWith('modules/iam/') || file.startsWith('cmd/energy-api/'), () => {
    selectPlatform(file, 'shared IAM or Gateway boundary changed');
    selectRegistry(file, 'shared IAM or Gateway boundary changed');
    selectTelemetry(file, 'shared IAM or Gateway boundary changed', { integration: true });
    selectCommand(file, 'shared IAM or Gateway boundary changed');
  });
  match(
    file.startsWith('cmd/energy-api/internal/gateway/operations_agent'),
    () => selectOperationsAgent(file, 'Operations Gateway boundary changed', { integration: false }),
  );

  match(file.startsWith('scripts/'), () => {
    const lower = file.toLowerCase();
    let scriptMatched = false;
    const scriptMatch = (condition: boolean, callback: () => void): void => {
      if (!condition) return;
      scriptMatched = true;
      callback();
    };
    scriptMatch([
      'scripts/check-repository-governance.ts',
      'scripts/classify-pr-gates.ts',
      'scripts/domain-task-matrix.ts',
      'scripts/run-domain-task.ts',
      'scripts/run-pr-gate.ts',
      'scripts/test-domain-task-matrix.ts',
      'scripts/test-pr-gate-classifier.ts',
    ].includes(file), () => {});
    scriptMatch(file === 'scripts/README.md', () => addReason(file, 'scripts guide documentation changed'));
    scriptMatch(
      ['scripts/run-go.ts', 'scripts/run-go-lint.ts', 'scripts/run-go-vulnerability-scan.ts', 'scripts/run-isolated-go.ts', 'scripts/lib/go-workspace.ts'].includes(file),
      () => {
        if (file === 'scripts/run-isolated-go.ts') add(unitProfiles, ['go']);
        addReason(file, 'Go execution tooling changed');
      },
    );
    scriptMatch([
      'scripts/coverage-baseline.json',
      'scripts/check-coverage-regression.ts',
      'scripts/test-coverage-regression.ts',
      'scripts/javascript-tooling-baseline.json',
      'scripts/hooks/pre-tool-guard.ts',
      'scripts/test-pre-tool-guard.ts',
      'scripts/check-go-test-hygiene.ts',
      'scripts/go-test-sleep-baseline.json',
      'scripts/test-go-test-hygiene.ts',
      'scripts/check-go-file-lines.ts',
      'scripts/go-file-lines-baseline.json',
      'scripts/test-go-file-lines.ts',
      'scripts/test-local-runtime-env.ts',
      'scripts/run-preflight.ts',
      'scripts/js-yaml.d.ts',
      'scripts/lib/docker-cli.ts',
      'scripts/clean-local-workspace.ts',
    ].includes(file), () => addReason(file, 'repository governance baseline or script runtime utility changed (verified in static gate)'));
    scriptMatch(
      file === 'scripts/web-as-cast-baseline.json' ||
        file === 'scripts/web-file-lines-baseline.json' ||
        file === 'scripts/web-arbitrary-style-baseline.json' ||
        file === 'scripts/shadcn-cli.ts' ||
        file === 'scripts/check-web-js-runtime.mjs' ||
        file === 'scripts/lib/browser-runtime.mjs',
      () => selectWeb(file, 'web static guardrail or runtime script changed'),
    );
    scriptMatch(lower.includes('rms') || lower.includes('browser-audit') || lower.includes('design-system') || lower.includes('verify-runtime') || lower.includes('verify-live') || lower.includes('local-administrator-browser') || lower.startsWith('scripts/test-real-'), () => selectWeb(file, 'browser, RMS or Web model test automation changed'));
    scriptMatch(lower.includes('s0-') || lower.includes('durable'), () => selectPlatform(file, 'platform automation changed', { integration: lower.includes('postgres') }));
    scriptMatch(lower.includes('s1-') || lower.includes('registry') || file === 'scripts/lib/site-building-plan.ts', () => selectRegistry(file, 'registry or spatial model automation changed', { integration: lower.includes('postgres') }));
    scriptMatch(file === 'scripts/central-plant-spatial-model.mjs', () => {
      selectRegistry(file, 'central plant spatial model changed');
      selectCommand(file, 'central plant spatial model changed');
    });
    scriptMatch(lower.includes('s2-') || lower.includes('telemetry') || file === 'scripts/local-history-replay.mjs' || file === 'scripts/thingsboard-history-import.mjs', () => {
      const integration = lower.includes('realtime') || lower.includes('history') || lower.includes('ingest') || lower.includes('postgres');
      selectTelemetry(file, 'telemetry automation changed', { integration: file === 'scripts/local-history-replay.mjs' || file === 'scripts/thingsboard-history-import.mjs' ? false : integration });
    });
    scriptMatch(lower.includes('s3-') || lower.includes('command') || file === 'scripts/generate-eg8200-central-plant-config.mjs' || file === 'scripts/run-atv630-protocol-acceptance.mjs', () => selectCommand(file, 'command or edge automation changed', { integration: lower.includes('postgres') }));
    scriptMatch(file === 'scripts/phase1-central-plant-simulator.mjs' || file === 'scripts/lib/acceptance-rig.mjs', () => {
      selectTelemetry(file, 'central plant simulator rig helper changed');
      selectCommand(file, 'central plant simulator rig helper changed');
    });
    scriptMatch(file === 'scripts/run-mqtt-e2e-tests.ts', () => {
      selectTelemetry(file, 'MQTT end-to-end test runner changed', { integration: true });
      selectCommand(file, 'MQTT end-to-end test runner changed');
    });
    scriptMatch(lower.includes('site-onboarding'), () => {
      selectRegistry(file, 'site onboarding automation changed');
      selectTelemetry(file, 'site onboarding automation changed');
      selectCommand(file, 'site onboarding automation changed');
    });
    scriptMatch(lower.includes('s4-') || lower.includes('alarm'), () => selectAlarm(file, 'Alarm automation changed', { integration: lower.includes('postgres') }));
    scriptMatch(lower.includes('s5-') || lower.includes('work-order') || lower.includes('workorder'), () => selectWorkOrder(file, 'Work Order automation changed', { integration: lower.includes('postgres') }));
    scriptMatch(lower.includes('analytics') || file === 'scripts/publish-fdd-rule-revision.mjs' || file === 'scripts/site-metric-recalc.mjs', () => selectAnalytics(file, 'analytics or metric automation changed', { integration: lower.includes('history') || lower.includes('cube') }));
    scriptMatch(file === 'scripts/site-commissioning-doctor.ts', () => {
      selectAnalytics(file, 'site commissioning doctor CLI changed');
      selectWeb(file, 'site commissioning doctor CLI changed');
    });
    scriptMatch(lower.includes('operations-agent'), () => selectOperationsAgent(file, 'Operations Agent automation changed', { integration: lower.includes('postgres') || lower.includes('migration') }));
    scriptMatch(lower.includes('concentrator') || lower.includes('mqtt-broker-acl') || lower.includes('mqtt-broker-crl'), () => selectTelemetry(file, 'Connectivity or MQTT automation changed', { integration: lower.includes('mqtt-broker-crl') }));
    // The migration freeze and convention checks run in the contracts core; their tests run in every static gate.
    scriptMatch(
      lower.includes('ownership') ||
        lower.includes('contract') ||
        lower.includes('production-rollout') ||
        lower.includes('migration-freeze') ||
        lower.includes('migration-conventions') ||
        lower.includes('sync-phase1-migrations') ||
        lower.includes('clickhouse-sql') ||
        file === 'scripts/check-clickhouse-migrations.ts' ||
        file === 'scripts/test-clickhouse-migrations.ts' ||
        file === 'scripts/changelog-fragments.ts' ||
        file === 'scripts/test-changelog-fragments.ts' ||
        file === 'scripts/check-backend-architecture-v2.ts' ||
        file === 'scripts/check-data-architecture-v2.ts' ||
        file === 'scripts/check-observability-phase1.ts' ||
        file === 'scripts/check-phase1-architecture-alignment.ts' ||
        file === 'scripts/check-phase1-deployment.mjs' ||
        file === 'scripts/check-phase1-recovery-attainment.ts' ||
        file === 'scripts/check-phase1-simulator-acceptance.ts' ||
        file === 'scripts/check-s16-notification.ts' ||
        file === 'scripts/generate-semantic-catalog.ts',
      () => {
        add(contractProfiles, ['core']);
        addReason(file, 'contract, schema, or architecture checker script changed');
      },
    );
    scriptMatch(
      [
        'scripts/run-phase1-clickhouse-restore-test.ts',
        'scripts/run-phase1-postgres-restore-test.ts',
        'scripts/run-phase1-migration-integration.mjs',
        'scripts/run-identity-postgres-tests.ts',
        'scripts/run-notification-postgres-tests.ts',
        'scripts/lib/phase1-postgres-fixture.ts',
        'scripts/lib/postgres-compose-harness.ts',
      ].includes(file),
      () => selectPlatform(file, 'Phase 1 platform database restore or integration script changed', { integration: true }),
    );
    scriptMatch(
      [
        'scripts/check-npm-production-audit.ts',
        'scripts/check-production-licenses.ts',
        'scripts/test-npm-production-audit-retry.ts',
        'scripts/run-phase1-process-failure-drill.ts',
        'scripts/run-phase1-simulator-acceptance.ts',
        'scripts/verify-phase1-recovery-drill.mjs',
        'scripts/issue-workload-identities.mjs',
        'scripts/local-environment.mjs',
        'scripts/lib/local-environment.mjs',
        'scripts/lib/local-runtime-env.ts',
        'scripts/lib/workload-identity.mjs',
        'scripts/phase1-bootstrap-local-foundation.mjs',
        'scripts/phase1-compose.ts',
        'scripts/phase1-deployment-tier.ts',
        'scripts/phase1-process-failure-plan.ts',
        'scripts/phase1-recovery-attainment.ts',
        'scripts/phase1-reset-local-identity-password.mjs',
        'scripts/phase1-wsl-compose.mjs',
      ].includes(file),
      () => selectPlatform(file, 'Phase 1 platform tooling, identity, or compliance script changed'),
    );
    if (!scriptMatched) {
      unknown = true;
      selectBroad(file, 'unknown automation script selected the broad fail-closed suite');
    }
  });

  match(file.startsWith('docs/operations/'), () => {
    const lower = file.toLowerCase();
    if (lower.includes('rms') || lower.includes('web')) add(contractProfiles, ['web']);
    if (lower.includes('s1-') || lower.includes('registry')) add(contractProfiles, ['registry']);
    if (lower.includes('s2-') || lower.includes('telemetry')) add(contractProfiles, ['telemetry']);
    if (lower.includes('s3-') || lower.includes('command')) add(contractProfiles, ['command']);
    addReason(file, 'operations contract or runbook changed');
  });

  match(file.startsWith('docs/') || file.startsWith('.github/') || file.startsWith('.agents/') || file.startsWith('.claude/') || file.startsWith('.opencodereview/') || file.startsWith('.scratch/'), () => addReason(file, 'documentation or local tooling changed'));

  if (!matched) {
    unknown = true;
    selectBroad(file, 'unknown path selected the broad fail-closed suite');
  }
}

const unitProfileList = sorted(unitProfiles);
const unitGoLint = unitProfiles.has('go');
const unitWeb = unitProfiles.has('web');
const unitDomainProfiles = unitProfileList.filter((profile) => profile !== 'go' && profile !== 'web');
const unitDomain = unitDomainProfiles.length > 0;

const classification = {
  schemaVersion: 1,
  changedFiles: sorted(files),
  broad,
  unknown,
  contracts: contractProfiles.size > 0,
  units: unitProfiles.size > 0,
  unitGoLint,
  unitWeb,
  unitDomain,
  integrations: integrationProfiles.size > 0,
  contractProfiles: sorted(contractProfiles),
  unitProfiles: unitProfileList,
  unitDomainProfiles,
  integrationProfiles: sorted(integrationProfiles),
  reasons,
};

const reportPath = resolve(root, 'out/pr-gates/classification.json');
await mkdir(dirname(reportPath), { recursive: true });
await writeFile(reportPath, `${JSON.stringify(classification, null, 2)}\n`);

if (process.env.GITHUB_OUTPUT) {
  const outputs = [
    `contracts=${classification.contracts}`,
    `units=${classification.units}`,
    `unit_go_lint=${classification.unitGoLint}`,
    `unit_web=${classification.unitWeb}`,
    `unit_domain=${classification.unitDomain}`,
    `integrations=${classification.integrations}`,
    `contract_profiles=${classification.contractProfiles.join(',')}`,
    `unit_profiles=${classification.unitProfiles.join(',')}`,
    `unit_domain_profiles=${classification.unitDomainProfiles.join(',')}`,
    `integration_profiles=${classification.integrationProfiles.join(',')}`,
  ];
  await appendFile(process.env.GITHUB_OUTPUT, `${outputs.join('\n')}\n`);
}

if (process.env.GITHUB_STEP_SUMMARY) {
  const rows = [
    ['Contracts', classification.contractProfiles.join(', ') || 'none'],
    ['Unit', classification.unitProfiles.join(', ') || 'none'],
    ['Integration', classification.integrationProfiles.join(', ') || 'none'],
    ['Fail closed', classification.broad ? 'yes' : 'no'],
  ];
  await appendFile(process.env.GITHUB_STEP_SUMMARY, `## PR gate classification\n\n| Gate | Profiles |\n|---|---|\n${rows.map(([gate, profiles]) => `| ${gate} | ${profiles} |`).join('\n')}\n`);
}

process.stdout.write(`${JSON.stringify(classification)}\n`);
