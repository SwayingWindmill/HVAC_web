import { readDefaultSiteId, type PrincipalTenantResponse } from './tenant';

export interface Site {
  readonly id: string;
  readonly tenantId: string;
  readonly displayName: string;
  readonly timezone: string;
}

export function resolveSiteChoice(
  sites: readonly Site[],
  remembered: string | null,
  preferredDefault: string | null,
): Site | null {
  if (remembered) {
    const rememberedSite = sites.find((site) => site.id === remembered);
    if (rememberedSite) return rememberedSite;
  }
  if (preferredDefault) {
    const defaultSite = sites.find((site) => site.id === preferredDefault);
    if (defaultSite) return defaultSite;
  }
  return sites[0] ?? null;
}

export interface SiteSelectionGateway {
  get<T>(path: string): Promise<T>;
}

export function createSiteSelector(deps: {
  readonly gateway: SiteSelectionGateway;
  readonly sessionToken: () => string | null;
  readonly rememberedSiteId: () => string | null;
}) {
  let known: { readonly session: string | null; readonly sites: readonly Site[] } | null = null;
  let cachedDefaultSite: { readonly session: string | null; readonly siteId: string | null } | null = null;

  async function listSites(): Promise<readonly Site[]> {
    const session = deps.sessionToken();
    const page = await deps.gateway.get<{ items: Site[] }>('/api/v1/sites?limit=50');
    known = { session, sites: page.items };
    return page.items;
  }

  async function visibleSites(fresh: boolean): Promise<readonly Site[]> {
    if (!fresh && known !== null && known.session === deps.sessionToken()) {
      return known.sites;
    }
    return listSites();
  }

  async function defaultSiteId(fresh = false): Promise<string | null> {
    const session = deps.sessionToken();
    if (!fresh && cachedDefaultSite !== null && cachedDefaultSite.session === session) {
      return cachedDefaultSite.siteId;
    }
    try {
      const principal = await deps.gateway.get<PrincipalTenantResponse>('/api/v1/principal');
      const siteId = readDefaultSiteId(principal);
      cachedDefaultSite = { session, siteId };
      return siteId;
    } catch {
      return null;
    }
  }

  async function currentSite(fresh = false): Promise<Site | null> {
    const sites = await visibleSites(fresh);
    const remembered = deps.rememberedSiteId();
    if (remembered) {
      const matched = sites.find((site) => site.id === remembered);
      if (matched) return matched;
    }
    const preferredDefault = await defaultSiteId(fresh);
    return resolveSiteChoice(sites, remembered, preferredDefault);
  }

  async function siteById(siteId: string): Promise<Site | null> {
    return (await visibleSites(false)).find((site) => site.id === siteId) ?? null;
  }

  function clearCache(): void {
    known = null;
    cachedDefaultSite = null;
  }

  return {
    listSites,
    defaultSiteId,
    currentSite,
    siteById,
    clearCache,
  };
}
