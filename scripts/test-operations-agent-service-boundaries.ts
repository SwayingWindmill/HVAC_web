import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  OPERATIONS_AGENT_SERVICE_MODULES,
  OPERATIONS_AGENT_SERVICE_PACKAGE_NAME,
  inspectOperationsAgentServiceBoundaries,
} from './check-operations-agent-service-boundaries.ts';

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repositoryServiceRoot = resolve(repositoryRoot, 'services/operations-agent-service');

const withTemporaryService = async (run: (root: string) => Promise<void>): Promise<void> => {
  const root = await mkdtemp(join(tmpdir(), 'operations-agent-service-'));
  try {
    await mkdir(join(root, 'src'), { recursive: true });
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
};

const writeSource = async (root: string, relPath: string, source: string): Promise<void> => {
  const absolutePath = join(root, 'src', relPath);
  await mkdir(resolve(absolutePath, '..'), { recursive: true });
  await writeFile(absolutePath, source, 'utf8');
};

test('repository Operations Agent service exposes the accepted module skeleton', async () => {
  const result = await inspectOperationsAgentServiceBoundaries(repositoryServiceRoot);

  assert.equal(result.valid, true, JSON.stringify(result.errors, null, 2));
  assert.deepEqual(result.modules, OPERATIONS_AGENT_SERVICE_MODULES);
  assert.equal(result.sourceFiles > 0, true);
});

test('agent and application cannot import adapters or external packages', async () => {
  for (const moduleName of ['agent', 'application']) {
    await withTemporaryService(async (root) => {
      await writeSource(root, `${moduleName}/index.ts`, [
        "import { persistenceModule } from '../persistence/index.js';",
        "import { z } from 'zod';",
        `export const moduleValue = '${moduleName}:' + persistenceModule;`,
        'export const schema = z.string();',
        '',
      ].join('\n'));
      await writeSource(root, 'persistence/index.ts', "export const persistenceModule = 'persistence';\n");

      const result = await inspectOperationsAgentServiceBoundaries(root, {
        requireCompleteModuleSet: false,
        requirePackageExports: false,
      });
      const codes = new Set(result.errors.map(({ code }) => code));

      assert.equal(result.valid, false);
      assert(codes.has('MODULE_DEPENDENCY_FORBIDDEN'));
      assert(codes.has('EXTERNAL_IMPORT_FORBIDDEN'));
    });
  }
});

test('cross-module imports must use the target public index', async () => {
  await withTemporaryService(async (root) => {
    await writeSource(root, 'application/index.ts', "export const applicationModule = 'application';\n");
    await writeSource(root, 'application/internal/private.ts', 'export const privateValue = 1;\n');
    await writeSource(root, 'tools/index.ts', [
      "import { privateValue } from '../application/internal/private.js';",
      'export const toolsModule = privateValue;',
      '',
    ].join('\n'));

    const result = await inspectOperationsAgentServiceBoundaries(root, {
      requireCompleteModuleSet: false,
      requirePackageExports: false,
    });

    assert.equal(result.valid, false);
    assert(result.errors.some(({ code }) => code === 'CROSS_MODULE_INTERNAL_IMPORT'));
  });
});

test('application may depend on agent', async () => {
  await withTemporaryService(async (root) => {
    await writeSource(root, 'agent/index.ts', "export const agentModule = 'agent';\n");
    await writeSource(root, 'application/index.ts', [
      "import { agentModule } from '../agent/index.js';",
      'export const applicationModule = agentModule;',
      '',
    ].join('\n'));

    const result = await inspectOperationsAgentServiceBoundaries(root, {
      requireCompleteModuleSet: false,
      requirePackageExports: false,
    });

    assert.equal(result.valid, true, JSON.stringify(result.errors, null, 2));
  });
});

test('adapters cannot depend on another adapter', async () => {
  await withTemporaryService(async (root) => {
    await writeSource(root, 'persistence/index.ts', "export const persistenceModule = 'persistence';\n");
    await writeSource(root, 'tools/index.ts', [
      "import { persistenceModule } from '../persistence/index.js';",
      'export const toolsModule = persistenceModule;',
      '',
    ].join('\n'));

    const result = await inspectOperationsAgentServiceBoundaries(root, {
      requireCompleteModuleSet: false,
      requirePackageExports: false,
    });

    assert.equal(result.valid, false);
    assert(result.errors.some(({ code }) => code === 'MODULE_DEPENDENCY_FORBIDDEN'));
  });
});

test('service modules cannot bypass boundaries through a package self-import', async () => {
  await withTemporaryService(async (root) => {
    await writeSource(root, 'tools/index.ts', [
      `import { createAgentSessionService } from '${OPERATIONS_AGENT_SERVICE_PACKAGE_NAME}';`,
      'export const forbiddenSelfImport = createAgentSessionService;',
      '',
    ].join('\n'));

    const result = await inspectOperationsAgentServiceBoundaries(root, {
      requireCompleteModuleSet: false,
      requirePackageExports: false,
    });

    assert.equal(result.valid, false);
    assert(result.errors.some(({ code }) => code === 'SELF_PACKAGE_IMPORT_FORBIDDEN'));
  });
});

test('tools cannot add direct data-store, Cube, ThingsBoard, or Command API paths', async () => {
  await withTemporaryService(async (root) => {
    await writeSource(root, 'tools/index.ts', [
      "export const forbidden = ['http://clickhouse:8123', 'http://cube:4000/load',",
      "  'http://thingsboard:8080', '/internal/v1/commands'];",
      '',
    ].join('\n'));

    const result = await inspectOperationsAgentServiceBoundaries(root, {
      requireCompleteModuleSet: false,
      requirePackageExports: false,
    });

    assert.equal(result.valid, false);
    assert(result.errors.some(({ code }) => code === 'FORBIDDEN_OWNER_BYPASS_PATH'));
  });
});

test('tools may document forbidden owners without creating a bypass path', async () => {
  await withTemporaryService(async (root) => {
    await writeSource(root, 'tools/index.ts', [
      '// Operations Agent tools must never call ClickHouse, Cube, ThingsBoard, or Command APIs.',
      "export const toolsModule = 'tools';",
      '',
    ].join('\n'));

    const result = await inspectOperationsAgentServiceBoundaries(root, {
      requireCompleteModuleSet: false,
      requirePackageExports: false,
    });

    assert.equal(result.valid, true, JSON.stringify(result.errors, null, 2));
  });
});

test('persistence cannot bypass withTenantTransaction via pool.query or connect, while SELECT 1 and client.query remain valid', async () => {
  await withTemporaryService(async (root) => {
    await writeSource(root, 'persistence/internal/postgres-tenant-transaction.ts', [
      'export const withTenantTransaction = async (pool: { connect: () => Promise<void> }) => pool.connect();',
      '',
    ].join('\n'));
    await writeSource(root, 'persistence/internal/good.ts', [
      'export const ping = async (pool: { query: (sql: string) => Promise<void> }) => pool.query("SELECT 1");',
      'export const startup = async (pool: { query: (sql: string) => Promise<void> }) => pool.query("SELECT agent_operations.interrupt_orphaned_active_runs($1) AS interrupted_count");',
      'export const scoped = async (client: { query: (sql: string) => Promise<void> }) => client.query("SELECT * FROM agent_operations.sessions");',
      '',
    ].join('\n'));
    await writeSource(root, 'persistence/internal/bad.ts', [
      'export const bypassQuery = async (operationsPool: { query: (sql: string) => Promise<void> }) => operationsPool.query("SELECT * FROM agent_operations.sessions");',
      'export const bypassConnect = async (pool: { connect: () => Promise<void> }) => pool.connect();',
      '',
    ].join('\n'));

    const result = await inspectOperationsAgentServiceBoundaries(root, {
      requireCompleteModuleSet: false,
      requirePackageExports: false,
    });

    assert.equal(result.valid, false);
    const badErrors = result.errors.filter((e) => e.file === 'persistence/internal/bad.ts').map((e) => e.code);
    assert.deepEqual(badErrors, ['PERSISTENCE_BYPASSES_TENANT_RLS', 'PERSISTENCE_DIRECT_CONNECT_FORBIDDEN']);
    assert.equal(result.errors.some((e) => e.file === 'persistence/internal/good.ts'), false);
    assert.equal(result.errors.some((e) => e.file === 'persistence/internal/postgres-tenant-transaction.ts'), false);
  });
});

test('tools reject mutating HTTP methods PUT/PATCH/DELETE while allowing GET and read-only query POST', async () => {
  await withTemporaryService(async (root) => {
    await writeSource(root, 'tools/internal/good.ts', [
      "export const readReq = { method: 'GET' as const };",
      "export const queryReq = { method: 'POST' as const };",
      '',
    ].join('\n'));
    await writeSource(root, 'tools/internal/bad.ts', [
      "export const mutPut = { method: 'PUT' as const };",
      "export const mutPatch = { method: 'PATCH' };",
      "export const mutDelete = { method: 'DELETE' };",
      '',
    ].join('\n'));

    const result = await inspectOperationsAgentServiceBoundaries(root, {
      requireCompleteModuleSet: false,
      requirePackageExports: false,
    });

    assert.equal(result.valid, false);
    const badErrors = result.errors.filter((e) => e.file === 'tools/internal/bad.ts');
    assert.equal(badErrors.length, 3);
    assert.ok(badErrors.every((e) => e.code === 'FORBIDDEN_MUTATING_HTTP_METHOD'));
    assert.equal(result.errors.some((e) => e.file === 'tools/internal/good.ts'), false);
  });
});
