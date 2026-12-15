// The Site the mini program shows: the one the person picked last, else the tenant's default site,
// else the first they can see.

import { gateway, registerSignOutHandler, sessionToken } from './platform';
import { createSiteSelector, resolveSiteChoice, type Site } from './site-resolver';

export { resolveSiteChoice, type Site };

const SITE_KEY = 'hvac.site';
let selectionVersion = 0;

export const siteSelectionVersion = () => selectionVersion;

export const rememberedSiteId = () => {
  try {
    return (wx.getStorageSync(SITE_KEY) as string) || null;
  } catch {
    return null;
  }
};

export const rememberSite = (siteId: string) => {
  if (siteId !== rememberedSiteId()) {
    selectionVersion += 1;
  }
  try {
    wx.setStorageSync(SITE_KEY, siteId);
  } catch {
    // Ignore storage quota or restricted context errors.
  }
};

const selector = createSiteSelector({
  gateway,
  sessionToken,
  rememberedSiteId,
});

/** The Sites this person can see, read now; the pages after it use this list. */
export const listSites = (): Promise<readonly Site[]> => selector.listSites();

export const defaultSiteId = (fresh = false): Promise<string | null> => selector.defaultSiteId(fresh);

export function clearSites(): void {
  selector.clearCache();
  selectionVersion += 1;
  try {
    wx.removeStorageSync(SITE_KEY);
  } catch {
    // Ignore missing key cleanup errors.
  }
}

registerSignOutHandler(clearSites);

export const currentSite = (fresh = false): Promise<Site | null> => selector.currentSite(fresh);

/** A Site this person can see, by id, from the list read for this Session; null when it is not among them. */
export const siteById = (siteId: string): Promise<Site | null> => selector.siteById(siteId);
