import assert from 'node:assert/strict';
import test from 'node:test';
import { createSiteSelector, resolveSiteChoice, type Site } from '../miniprogram/lib/site-resolver.ts';
import { readDefaultSiteId } from '../miniprogram/lib/tenant.ts';

const SITE_A: Site = {
  id: '018f3e00-1000-7000-8000-000000000001',
  tenantId: '018f3d00-0000-7000-8000-000000000001',
  displayName: '中央机房',
  timezone: 'Asia/Shanghai',
};

const SITE_B: Site = {
  id: '01a14000-1000-7000-8000-000000000001',
  tenantId: '018f3d00-0000-7000-8000-000000000001',
  displayName: '松雅轩',
  timezone: 'Asia/Shanghai',
};

test('readDefaultSiteId extracts trimmed defaultSiteId and ignores blank values', () => {
  assert.equal(readDefaultSiteId({ context: { tenantId: 't1', defaultSiteId: `  ${SITE_B.id}  ` } }), SITE_B.id);
  assert.equal(readDefaultSiteId({ context: { tenantId: 't1', defaultSiteId: '   ' } }), null);
  assert.equal(readDefaultSiteId({ context: { tenantId: 't1' } }), null);
});

test('resolveSiteChoice prioritizes remembered site, then default site, then first site', () => {
  assert.equal(resolveSiteChoice([SITE_A, SITE_B], SITE_A.id, SITE_B.id)?.id, SITE_A.id);
  assert.equal(resolveSiteChoice([SITE_A, SITE_B], null, SITE_B.id)?.id, SITE_B.id);
  assert.equal(resolveSiteChoice([SITE_A, SITE_B], 'unknown', SITE_B.id)?.id, SITE_B.id);
  assert.equal(resolveSiteChoice([SITE_A, SITE_B], null, 'unauthorized')?.id, SITE_A.id);
  assert.equal(resolveSiteChoice([], null, SITE_B.id), null);
});

test('createSiteSelector resolves tenant defaultSiteId on fresh login, honors remembered site, and handles errors', async () => {
  let token = 'session-1';
  let remembered: string | null = null;
  let principalDefaultSiteId: string | undefined = SITE_B.id;
  let failPrincipal = false;
  const requestedPaths: string[] = [];

  const selector = createSiteSelector({
    sessionToken: () => token,
    rememberedSiteId: () => remembered,
    gateway: {
      async get<T>(path: string): Promise<T> {
        requestedPaths.push(path);
        if (path.startsWith('/api/v1/sites')) {
          return { items: [SITE_A, SITE_B] } as T;
        }
        if (path === '/api/v1/principal') {
          if (failPrincipal) throw new Error('network error');
          return {
            context: {
              tenantId: SITE_A.tenantId,
              ...(principalDefaultSiteId ? { defaultSiteId: principalDefaultSiteId } : {}),
            },
          } as T;
        }
        throw new Error(`unexpected path: ${path}`);
      },
    },
  });

  const initial = await selector.currentSite();
  assert.equal(initial?.id, SITE_B.id);
  assert.deepEqual(requestedPaths, ['/api/v1/sites?limit=50', '/api/v1/principal']);

  remembered = SITE_A.id;
  requestedPaths.length = 0;
  const picked = await selector.currentSite();
  assert.equal(picked?.id, SITE_A.id);
  assert.deepEqual(requestedPaths, []);

  remembered = null;
  selector.clearCache();
  token = 'session-2';
  principalDefaultSiteId = '01900000-9999-7000-8000-999999999999';
  const unauthorizedDefault = await selector.currentSite();
  assert.equal(unauthorizedDefault?.id, SITE_A.id);

  selector.clearCache();
  failPrincipal = true;
  const onPrincipalError = await selector.currentSite();
  assert.equal(onPrincipalError?.id, SITE_A.id);
  assert.equal(await selector.defaultSiteId(), null);

  failPrincipal = false;
  principalDefaultSiteId = SITE_B.id;
  await selector.listSites();
  assert.equal(await selector.defaultSiteId(true), SITE_B.id);
});
