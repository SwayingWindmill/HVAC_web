export interface CommandSpec {
  command: string;
  args: string[];
  label: string;
  shell?: boolean;
}

export type GateName = 'static' | 'contracts' | 'unit' | 'integration';
export type DomainName =
  | 'web'
  | 'platform'
  | 'registry'
  | 'telemetry'
  | 'command'
  | 'alarm'
  | 'workorder'
  | 'analytics'
  | 'operations-agent';

const npmCommand = (args: string[], label: string): CommandSpec => ({ command: 'npm', args, label });

export const npmRun = (script: string): CommandSpec => npmCommand(['run', '--silent', script], `npm run ${script}`);
export const npmCi = (prefix: string): CommandSpec => npmCommand(['--prefix', prefix, 'ci'], `npm --prefix ${prefix} ci`);
export const nodeRun = (...args: string[]): CommandSpec => ({ command: process.execPath, args, label: `node ${args.join(' ')}` });

export const gateCommandMatrix: Readonly<Record<GateName, Readonly<Record<string, readonly CommandSpec[]>>>> = Object.freeze({
  static: Object.freeze({
    default: Object.freeze([
      npmRun('repo:check'),
      npmRun('typecheck:scripts'),
      npmRun('design:check'),
      npmRun('lint'),
      npmRun('build'),
      npmRun('miniprogram:check'),
    ]),
  }),
  contracts: Object.freeze({
    core: Object.freeze([
      npmRun('contracts:check'),
      npmRun('changelog:check'),
      npmRun('migrations:sync:check'),
      npmRun('clickhouse:sql:check'),
      npmRun('operations-agent:contracts:check'),
      npmRun('semantic:catalog:check'),
      npmRun('ownership:check'),
      npmRun('events:check'),
      npmRun('deployment:phase1:check'),
      npmRun('migrations:freeze:check'),
      npmRun('migrations:conventions:check'),
      npmRun('migrations:clickhouse:check'),
      npmRun('acceptance:phase1:check'),
      npmRun('architecture:phase1:check'),
      npmRun('backend:architecture:check'),
      npmRun('data:architecture:check'),
      npmRun('observability:phase1:check'),
      npmRun('notification:check'),
      npmRun('analytics:history:check'),
    ]),
    web: Object.freeze([npmRun('web:principal:contract')]),
    registry: Object.freeze([nodeRun('--experimental-strip-types', 'scripts/check-s1-registry-baseline.ts')]),
    telemetry: Object.freeze([
      nodeRun('--experimental-strip-types', 'scripts/generate-s2-telemetry-contracts.ts', '--check'),
      nodeRun('--experimental-strip-types', 'scripts/check-s2-telemetry-public-contract.ts'),
    ]),
    command: Object.freeze([nodeRun('--experimental-strip-types', 'scripts/check-s3-command-gateway.ts')]),
  }),
  unit: Object.freeze({
    // Every Go module, whatever the domain: selected by the classifier for any Go code, dependency or lint-rule change.
    go: Object.freeze([npmRun('go:lint'), npmRun('security:go-vuln')]),
    web: Object.freeze([npmRun('web:shell:test'), npmRun('web:model:test'), npmRun('web:e2e')]),
    platform: Object.freeze([
      npmRun('test:identity'),
      npmRun('test:durable-unit'),
      npmRun('test:phase1-scripts'),
      nodeRun(
        '--experimental-strip-types',
        'scripts/run-go.ts',
        'test',
        './libs/limitpolicy/...',
        './libs/schemagate/...',
        './libs/workloadtls/...',
        './modules/maintenance/...',
        './cmd/maintenance-worker/...',
      ),
    ]),
    registry: Object.freeze([
      nodeRun('--experimental-strip-types', 'scripts/run-go.ts', 'test', './libs/fixedpoint/...', './libs/planttwin/...', './libs/registryauth/...', './libs/schemagate/...', './modules/registry/...'),
      npmRun('test:registry-routing'),
    ]),
    telemetry: Object.freeze([
      nodeRun(
        '--experimental-strip-types',
        'scripts/run-go.ts',
        'test',
        './libs/clickhousehttp/...',
        './libs/edgepop/...',
        './libs/edgetunnel/...',
        './libs/limitpolicy/...',
        './libs/mqttclient/...',
        './libs/schemagate/...',
        './libs/telemetryauth/...',
        './libs/telemetryhistorymodel/...',
        './libs/measurement/...',
        './libs/nameplate/...',
        './modules/telemetry/...',
        './modules/connectivity/...',
        './cmd/connectivity/...',
        './cmd/telemetry-worker/...',
        './cmd/energy-api/...',
      ),
    ]),
    command: Object.freeze([
      nodeRun(
        '--experimental-strip-types',
        'scripts/run-go.ts',
        'test',
        './libs/commandauth/...',
        './libs/alarmexpr/...',
        './libs/commandmodel/...',
        './libs/edgepop/...',
        './libs/edgetunnel/...',
        './libs/edgelifeline/...',
        './libs/mqttclient/...',
        './libs/planttwin/...',
        './modules/command/...',
        './libs/edgecontrol/...',
        './cmd/edge-tunnel/...',
        './cmd/edge-gateway/...',
        './tools/eg8200-simulator/...',
      ),
      npmRun('command:formal'),
    ]),
    alarm: Object.freeze([
      nodeRun('--experimental-strip-types', 'scripts/run-go.ts', 'test', './libs/alarmexpr/...', './libs/alarmmodel/...', './modules/alarm/...', './cmd/wecom-alert-adapter/...'),
      npmRun('alarm:test'),
    ]),
    workorder: Object.freeze([
      nodeRun(
        '--experimental-strip-types',
        'scripts/run-go.ts',
        'test',
        './libs/workordermodel/...',
        './modules/iam/...',
        './modules/workorder/...',
        './cmd/energy-api/...',
      ),
    ]),
    analytics: Object.freeze([
      npmRun('test:analytics'),
      npmRun('test:analytics-gateway'),
      nodeRun('--experimental-strip-types', 'scripts/run-go.ts', 'test', './libs/planttwin/...'),
      npmRun('ai-solver:test'),
    ]),
    'operations-agent': Object.freeze([
      npmCi('services/operations-agent-service'),
      npmRun('operations-agent-service:check'),
      npmRun('test:gateway'),
    ]),
  }),
  integration: Object.freeze({
    platform: Object.freeze([npmRun('test:durable-postgres'), npmRun('test:identity-postgres'), npmRun('test:notification-postgres'), npmRun('deployment:phase1:migration:test'), npmRun('deployment:phase1:clickhouse:restore:test')]),
    registry: Object.freeze([nodeRun('--experimental-strip-types', 'scripts/run-s1-registry-postgres-tests.ts')]),
    telemetry: Object.freeze([
      nodeRun('--experimental-strip-types', 'scripts/run-s2-telemetry-postgres-tests.ts'),
      nodeRun('--experimental-strip-types', 'scripts/run-s2-telemetry-ingest-postgres-tests.ts'),
      nodeRun('--experimental-strip-types', 'scripts/run-s2-realtime-postgres-tests.ts'),
      nodeRun('--experimental-strip-types', 'scripts/run-s2-telemetry-history-tests.ts'),
      npmRun('mqtt:crl:integration'),
    ]),
    command: Object.freeze([nodeRun('--experimental-strip-types', 'scripts/run-s3-command-postgres-tests.ts')]),
    alarm: Object.freeze([nodeRun('--experimental-strip-types', 'scripts/run-s4-alarm-postgres-tests.ts')]),
    workorder: Object.freeze([nodeRun('--experimental-strip-types', 'scripts/run-s5-work-order-postgres-tests.ts')]),
    analytics: Object.freeze([
      nodeRun('--experimental-strip-types', 'scripts/run-analytics-history-tests.ts'),
      nodeRun('--experimental-strip-types', 'scripts/run-analytics-cube-tests.ts'),
    ]),
    'operations-agent': Object.freeze([
      npmCi('services/operations-agent-service'),
      npmRun('operations-agent-service:postgres'),
    ]),
  }),
});

export const gateProfileSets: Readonly<Record<string, Readonly<Record<'contracts' | 'unit' | 'integration', readonly string[]>>>> = Object.freeze({
  all: Object.freeze({
    contracts: Object.freeze(['command', 'core', 'registry', 'telemetry', 'web']),
    unit: Object.freeze([
      'alarm',
      'analytics',
      'command',
      'go',
      'operations-agent',
      'platform',
      'registry',
      'telemetry',
      'web',
      'workorder',
    ]),
    integration: Object.freeze([
      'alarm',
      'analytics',
      'command',
      'operations-agent',
      'platform',
      'registry',
      'telemetry',
      'workorder',
    ]),
  }),
});

export const isGateName = (value: string): value is GateName =>
  value === 'static' || value === 'contracts' || value === 'unit' || value === 'integration';

const assertExactProfiles = (label: string, actual: readonly string[], expected: readonly string[]): void => {
  const normalizedActual = [...actual].sort();
  const normalizedExpected = [...expected].sort();
  if (new Set(actual).size !== actual.length
    || normalizedActual.length !== normalizedExpected.length
    || normalizedActual.some((profile, index) => profile !== normalizedExpected[index])) {
    throw new Error(`${label} must contain every supported profile exactly once.`);
  }
};

for (const gate of ['contracts', 'unit', 'integration'] as const) {
  assertExactProfiles(
    `Profile set all.${gate}`,
    gateProfileSets.all[gate],
    Object.keys(gateCommandMatrix[gate]),
  );
}

export const resolveGateProfileSet = (gate: GateName, profileSet: string): string[] => {
  if (gate === 'static') {
    throw new Error(`Unsupported ${gate} profile set: ${profileSet ?? '<missing>'}`);
  }
  const profiles = gateProfileSets[profileSet]?.[gate];
  if (!profiles) {
    throw new Error(`Unsupported ${gate} profile set: ${profileSet ?? '<missing>'}`);
  }
  return [...profiles];
};

export const domainTaskProfiles: Readonly<Record<DomainName, Readonly<Record<'contracts' | 'unit' | 'integration', readonly string[]>>>> = Object.freeze({
  web: Object.freeze({
    contracts: Object.freeze(['web']),
    unit: Object.freeze(['web']),
    integration: Object.freeze([]),
  }),
  platform: Object.freeze({
    contracts: Object.freeze(['core']),
    unit: Object.freeze(['platform']),
    integration: Object.freeze(['platform']),
  }),
  registry: Object.freeze({
    contracts: Object.freeze(['core', 'registry']),
    unit: Object.freeze(['registry']),
    integration: Object.freeze(['registry']),
  }),
  telemetry: Object.freeze({
    contracts: Object.freeze(['core', 'telemetry']),
    unit: Object.freeze(['telemetry']),
    integration: Object.freeze(['telemetry']),
  }),
  command: Object.freeze({
    contracts: Object.freeze(['core', 'command']),
    unit: Object.freeze(['command']),
    integration: Object.freeze(['command']),
  }),
  alarm: Object.freeze({
    contracts: Object.freeze(['core']),
    unit: Object.freeze(['alarm']),
    integration: Object.freeze(['alarm']),
  }),
  workorder: Object.freeze({
    contracts: Object.freeze(['core']),
    unit: Object.freeze(['workorder']),
    integration: Object.freeze(['workorder']),
  }),
  analytics: Object.freeze({
    contracts: Object.freeze(['core']),
    unit: Object.freeze(['analytics']),
    integration: Object.freeze(['analytics']),
  }),
  'operations-agent': Object.freeze({
    contracts: Object.freeze(['core']),
    unit: Object.freeze(['operations-agent']),
    integration: Object.freeze(['operations-agent']),
  }),
});

const commandIdentity = (command: CommandSpec): string => `${command.command}\0${command.args.join('\0')}`;

export const deduplicateCommands = (commands: readonly CommandSpec[]): CommandSpec[] => {
  const deduplicated: CommandSpec[] = [];
  const seen = new Set<string>();
  for (const command of commands) {
    const key = commandIdentity(command);
    if (seen.has(key)) continue;
    seen.add(key);
    deduplicated.push(command);
  }
  return deduplicated;
};

export const resolveGateCommands = (gate: GateName, profiles: readonly string[] = []): CommandSpec[] => {
  const gateProfiles = gateCommandMatrix[gate];
  if (!gateProfiles) throw new Error(`Unsupported gate: ${gate ?? '<missing>'}`);
  const selected = gate === 'static'
    ? gateProfiles.default
    : profiles.flatMap((profile) => {
        const commands = gateProfiles[profile];
        if (!commands) throw new Error(`Unsupported ${gate} profile: ${profile}`);
        return commands;
      });
  return deduplicateCommands(selected);
};

export const isDomainName = (value: string): value is DomainName => Object.hasOwn(domainTaskProfiles, value);

export const resolveDomainCommands = (domain: string, layers: readonly string[] = ['unit']) => {
  if (!isDomainName(domain)) throw new Error(`Unsupported domain: ${domain ?? '<missing>'}`);
  const profilesByLayer = domainTaskProfiles[domain];

  const commands: CommandSpec[] = [];
  const selectedProfiles: Record<string, string[]> = {};
  for (const layer of layers) {
    if (layer !== 'contracts' && layer !== 'unit' && layer !== 'integration') {
      throw new Error(`Unsupported domain layer: ${layer}`);
    }
    const profiles = profilesByLayer[layer];
    selectedProfiles[layer] = [...profiles];
    commands.push(...resolveGateCommands(layer, profiles));
  }

  return {
    schemaVersion: 2,
    domain,
    layers: [...layers],
    profiles: selectedProfiles,
    commands: deduplicateCommands(commands),
  };
};
