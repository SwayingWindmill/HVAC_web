import { defaultSiteId, listSites, rememberedSiteId, rememberSite, resolveSiteChoice } from '../../lib/site';
import { clearTabBadge } from '../../lib/tab';

Page({
  data: {
    loading: true,
    failed: false,
    sites: [] as { id: string; name: string; current: boolean }[],
  },

  async onLoad() {
    try {
      const sites = await listSites();
      const preferredDefault = await defaultSiteId(true);
      const current = resolveSiteChoice(sites, rememberedSiteId(), preferredDefault)?.id ?? null;
      this.setData({ loading: false, sites: sites.map((site) => ({ id: site.id, name: site.displayName, current: site.id === current })) });
    } catch {
      this.setData({ loading: false, failed: true });
    }
  },

  choose(event: WechatMiniprogram.TouchEvent<Record<string, never>, Record<string, never>, { id: string }>) {
    const nextSiteId = event.currentTarget.dataset.id;
    if (nextSiteId !== rememberedSiteId()) {
      clearTabBadge();
    }
    rememberSite(nextSiteId);
    wx.navigateBack();
  },
});
