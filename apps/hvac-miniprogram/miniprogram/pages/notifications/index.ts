import { navTop } from '../../lib/chrome';
import { activeAlarms, clearedAlarms } from '../../lib/alarm-api';
import { presentFeed, type Alarm } from '../../lib/alarms';
import { siteTodayStart } from '../../lib/energy';
import { GatewayError, NETWORK_TEXT } from '../../lib/gateway';
import { askWeChat, gateway, registerSignOutHandler, requireSession } from '../../lib/platform';
import { whileShown } from '../../lib/refresh';
import { addAlarmReminder, readAlarmReminders, type ReminderRow } from '../../lib/reminders';
import { currentSite, siteSelectionVersion } from '../../lib/site';
import { selectTab, showAttention } from '../../lib/tab';

// The Alarm owner has no stream yet; like the web, the page follows it on a short interval while shown.
const refresher = whileShown(30_000);

let read: { active: Alarm[]; cleared: Alarm[]; complete: boolean; todayStart: string | null } | null = null;
let lastSiteId: string | null = null;
let lastSiteVersion = -1;
registerSignOutHandler(() => {
  lastSiteId = null;
  lastSiteVersion = -1;
  read = null;
});

Page({
  data: {
    navTop: navTop(),
    /** The most urgent alarm happening, shown large on top; null when none is. */
    focus: null as ReturnType<typeof presentFeed>['sections'][number]['groups'][number]['rows'][number] | null,
    /** Nothing happening at all: the page leads with a big check. */
    calm: false,
    loading: true,
    noSite: false,
    failed: '',
    refreshError: '',
    siteName: '',
    unacknowledgedOnly: false,
    feed: null as ReturnType<typeof presentFeed> | null,
    /** There were more active alarms than were read. */
    partial: false,
    reminder: null as ReminderRow | null,
    addingReminder: false,
  },

  onShow() {
    if (!requireSession()) return;
    selectTab(this);
    this.refresh();
    this.readReminders();
    refresher.start(() => this.refresh());
  },

  onHide: refresher.stop,

  onUnload: refresher.stop,

  async onPullDownRefresh() {
    await this.refresh(true);
    wx.stopPullDownRefresh();
  },

  async refresh(rereadSites = false) {
    const version = siteSelectionVersion();
    if (lastSiteId !== null && version !== lastSiteVersion) {
      lastSiteId = null;
      read = null;
      this.setData({ loading: true, noSite: false, failed: '', refreshError: '', siteName: '', feed: null, partial: false });
    }
    try {
      const site = await currentSite(rereadSites);
      lastSiteVersion = siteSelectionVersion();
      if (site === null) {
        lastSiteId = null;
        read = null;
        this.setData({ loading: false, noSite: true, failed: '', refreshError: '', siteName: '', feed: null, partial: false });
        return;
      }
      if (site.id !== lastSiteId) {
        lastSiteId = site.id;
        read = null;
        this.setData({ loading: true, noSite: false, failed: '', refreshError: '', siteName: site.displayName, feed: null, partial: false });
      }
      const [active, cleared, todayStart] = await Promise.all([
        activeAlarms(gateway, site.id),
        clearedAlarms(gateway, site.id),
        // The Site's midnight only dates the alarms; without it they list without times.
        siteTodayStart(site, new Date()).catch(() => null),
      ]);
      read = { active: active.alarms, cleared: cleared.alarms, complete: active.complete, todayStart };
      this.setData({ loading: false, noSite: false, failed: '', refreshError: '', siteName: site.displayName });
      this.render();
    } catch (error) {
      if (this.data.feed !== null) {
        this.setData({ loading: false, refreshError: '上次刷新失败，当前显示稍早数据，下拉可重试' });
        return;
      }
      this.setData({
        loading: false,
        refreshError: '',
        failed: error instanceof GatewayError && error.code === 'NETWORK_UNAVAILABLE' ? NETWORK_TEXT : '告警暂时读不到，下拉刷新再试。',
      });
    }
  },

  render() {
    if (read === null) return;
    const feed = presentFeed(read.active, read.cleared, read.todayStart, { unacknowledgedOnly: this.data.unacknowledgedOnly });
    this.setData({ feed, partial: !read.complete, focus: feed.sections[0].groups[0]?.rows[0] ?? null, calm: read.active.length === 0 });
    showAttention(this, feed.needsAttention);
  },

  async readReminders() {
    this.setData({ reminder: await readAlarmReminders(gateway) });
  },

  async addReminder() {
    if (this.data.addingReminder) return;
    this.setData({ addingReminder: true });
    const change = await addAlarmReminder(gateway, askWeChat);
    this.setData({ addingReminder: false });
    wx.showToast({ title: change.message, icon: change.added ? 'success' : 'none' });
    if (change.added) this.readReminders();
  },

  toggleUnacknowledged(event: WechatMiniprogram.SwitchChange) {
    this.setData({ unacknowledgedOnly: event.detail.value });
    this.render();
  },

  open(event: WechatMiniprogram.TouchEvent<Record<string, never>, Record<string, never>, { id: string }>) {
    wx.navigateTo({ url: `/pages/alarm/index?id=${event.currentTarget.dataset.id}` });
  },
});
