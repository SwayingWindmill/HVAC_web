import { useCallback, useMemo } from 'react';
import { getRouteApi, useLocation, useRouter } from '@tanstack/react-router';
import type { Site } from '@/api/generated/platformGateway.gen';
import { siteIdFromLocation, workspaceLocationForSite } from '@/app/router-paths';
import { useShellSnapshot } from '@/app/ShellRuntimeContext';
import { APP_NAVIGATION_CONFIG, isNavActive } from '@/components/layout/app-navigation';

export interface ScopeItem {
  /** Stable query-key scope for the Site, `site:<siteId>`. */
  readonly id: string;
  readonly type: 'site';
  readonly siteId: string;
  readonly name: string;
  readonly timezone: string;
}

const NO_SITES: readonly Readonly<Site>[] = [];

function siteScope(site: Readonly<Site>): ScopeItem {
  return {
    id: `site:${site.id}`,
    type: 'site',
    siteId: site.id,
    name: site.displayName,
    timezone: site.timezone,
  };
}

const PLATFORM_PATHS = APP_NAVIGATION_CONFIG.flatMap((group) => group.items)
  .filter((item) => item.scope === 'platform')
  .map((item) => item.path);

/** Registry Sites visible to the principal and the Site the current location is scoped to. */
export function useScope() {
  const router = useRouter();
  const snapshot = useShellSnapshot();
  const location = useLocation();
  const sites = snapshot.sites?.items ?? NO_SITES;
  const siteId = siteIdFromLocation(location.searchStr) ?? snapshot.protectedScope?.siteId;
  const availableScopes = useMemo(() => sites.map(siteScope), [sites]);
  const currentScope = availableScopes.find((scope) => scope.siteId === siteId) ?? null;

  const setScope = useCallback((nextSiteId: string) => {
    if (nextSiteId === currentScope?.siteId) return;
    const onPlatformRoute = PLATFORM_PATHS.some((path) => isNavActive(path, location.pathname));
    const targetPath = onPlatformRoute ? '/overview' : location.pathname;
    void router.navigate({ href: workspaceLocationForSite(targetPath, nextSiteId) });
  }, [currentScope?.siteId, location.pathname, router]);

  return {
    currentScope,
    availableScopes,
    defaultSiteId: snapshot.principal?.context.defaultSiteId,
    setScope,
  };
}

const workspaceSiteRoute = getRouteApi('/_app/_site');

/** The Site of a global workspace page, resolved and authorized by the `_site` layout route. */
export function useWorkspaceScope() {
  const { site } = workspaceSiteRoute.useRouteContext();
  const currentScope = useMemo(() => siteScope(site), [site]);
  return { currentScope, site };
}
