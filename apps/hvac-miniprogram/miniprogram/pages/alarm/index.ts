import { acknowledgeAlarm, claimAlarm, getAlarm } from '../../lib/alarm-api';
import { alarmPermissions, presentAlarm, presentAlarmHero, type Alarm } from '../../lib/alarms';
import { siteTodayStart } from '../../lib/energy';
import { GatewayError, NETWORK_TEXT } from '../../lib/gateway';
import { siteDeviceName } from '../../lib/plant-load';
import { gateway } from '../../lib/platform';
import { siteById } from '../../lib/site';
import { alarmWorkOrders, createAlarmWorkOrder } from '../../lib/work-order-api';
import { alarmWorkOrderDraft, draftProblem, presentWorkOrders, PRIORITY_OPTIONS, type WorkOrderDraft, type WorkOrderPriority } from '../../lib/work-orders';

// The alarm this page shows, from the page query; not displayed, so kept out of setData.
let alarmId = '';
// The same key for retries of the same acknowledgement; a new one once the note changes or the platform answers.
let acknowledgementKey = '';
// The same for 由我处理 and for the work order being written (a new one once its draft changes).
let claimKey = '';
let workOrderKey = '';
// The alarm as last read, whose version 由我处理 names; its device's registered name for a work order's title; and the reader.
let shown: Alarm | null = null;
let deviceName: string | null = null;
let me = '';

const newKey = (kind = 'ack') => `${kind}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

/**
 * The device's name from the Site's registered equipment (`name`), and what the 设备 line shows
 * (`shown`), which also says when the name could not be read. An alarm about the whole Site has neither.
 */
async function deviceOf(alarm: Alarm, site: Parameters<typeof siteDeviceName>[0]): Promise<{ name: string | null; shown: string | null }> {
  if (alarm.deviceId === undefined) return { name: null, shown: null };
  try {
    const name = await siteDeviceName(site, alarm.deviceId);
    return { name, shown: name ?? '没有登记的设备' };
  } catch {
    return { name: null, shown: '设备名称暂时读不到' };
  }
}

Page({
  data: {
    loading: true,
    failed: '',
    view: null as ReturnType<typeof presentAlarm> | null,
    hero: null as ReturnType<typeof presentAlarmHero> | null,
    comment: '',
    acknowledging: false,
    claiming: false,
    error: '',
    /** The alarm's work orders; null when they could not be read or the reader may not list them. */
    workOrders: null as ReturnType<typeof presentWorkOrders> | null,
    /** The 建工单 sheet's draft while it is open. */
    draft: null as WorkOrderDraft | null,
    priorities: PRIORITY_OPTIONS,
    creating: false,
    draftError: '',
    /** Whether the explanation runs past three lines, and whether it is shown whole. */
    summaryLong: false,
    summaryOpen: false,
  },

  toggleSummary() {
    this.setData({ summaryOpen: !this.data.summaryOpen });
  },

  onLoad(query: Record<string, string | undefined>) {
    alarmId = query.id ?? '';
    acknowledgementKey = newKey();
    claimKey = newKey('claim');
    this.load();
  },

  async onPullDownRefresh() {
    await this.load();
    wx.stopPullDownRefresh();
  },

  async load() {
    try {
      const [alarm, principal] = await Promise.all([
        getAlarm(gateway, alarmId),
        gateway.get<{ principalId: string; authorization?: { capabilities?: readonly string[] } }>('/api/v1/principal'),
      ]);
      me = principal.principalId;
      // The alarm's own Site dates it and names its device, whichever Site the mini program shows.
      const site = await siteById(alarm.siteId);
      const [device, todayStart, workOrders] = site === null ? [{ name: null, shown: null }, null, null] : await Promise.all([
        deviceOf(alarm, site),
        // The Site's midnight only dates the alarm; without it its times are left out.
        siteTodayStart(site, new Date()).catch(() => null),
        // Work orders only add to the alarm: without them the page still shows it, and 建工单 still works.
        alarmWorkOrders(gateway, alarm.siteId, alarm.alarmId).then(presentWorkOrders).catch(() => null),
      ]);
      shown = alarm;
      deviceName = device.name;
      const view = presentAlarm(alarm, { deviceName: device.shown, now: new Date(), todayStart, me, can: alarmPermissions(principal) });
      // About 22 characters a line at 14px on a narrow phone: past three lines, or with line breaks,
      // it folds behind 展开; shorter ones are shown whole.
      this.setData({ loading: false, failed: '', view, hero: presentAlarmHero(alarm, { now: new Date(), todayStart, me }), workOrders, summaryLong: view.summary.length > 60 || view.summary.includes('\n') });
    } catch (error) {
      this.setData({
        loading: false,
        failed: error instanceof GatewayError && error.status === 404 ? '这条告警找不到了。' : '这条告警暂时读不到，下拉刷新再试。',
      });
    }
  },

  onComment(event: WechatMiniprogram.Input) {
    acknowledgementKey = newKey();
    this.setData({ comment: event.detail.value });
  },

  async acknowledge() {
    if (this.data.acknowledging) return;
    this.setData({ acknowledging: true, error: '' });
    try {
      await acknowledgeAlarm(gateway, alarmId, this.data.comment, acknowledgementKey);
      acknowledgementKey = newKey();
      this.setData({ comment: '', acknowledging: false });
      wx.showToast({ title: '已确认', icon: 'success' });
      await this.load();
    } catch (error) {
      const code = error instanceof GatewayError ? error.code : '';
      const status = error instanceof GatewayError ? error.status : 0;
      // A retry after a network failure keeps the key, so it counts once; anything the platform answered starts afresh.
      if (code !== 'NETWORK_UNAVAILABLE') acknowledgementKey = newKey();
      if (status === 409) {
        // Someone acknowledged it first, or it changed meanwhile: show it as it stands now.
        this.setData({ acknowledging: false });
        await this.load();
        this.setData({ error: '这条告警刚刚有了变化，已重新读取。' });
        return;
      }
      this.setData({
        acknowledging: false,
        error: code === 'NETWORK_UNAVAILABLE' ? NETWORK_TEXT : code === 'FORBIDDEN' ? '这个账号不能确认告警，请找管理员开通。' : '这次没能确认，请稍后再试。',
      });
    }
  },

  /** 由我处理: the reader becomes the one handling it, as on the web; no note to write, so no sheet. */
  async claim() {
    if (this.data.claiming || shown === null) return;
    this.setData({ claiming: true, error: '' });
    try {
      await claimAlarm(gateway, shown, me, claimKey);
      claimKey = newKey('claim');
      this.setData({ claiming: false });
      wx.showToast({ title: '已由你处理', icon: 'success' });
      await this.load();
    } catch (error) {
      const code = error instanceof GatewayError ? error.code : '';
      const status = error instanceof GatewayError ? error.status : 0;
      if (code !== 'NETWORK_UNAVAILABLE') claimKey = newKey('claim');
      if (status === 409) {
        this.setData({ claiming: false });
        await this.load();
        this.setData({ error: '这条告警刚刚有了变化，已重新读取，请看清后再点。' });
        return;
      }
      this.setData({
        claiming: false,
        error: code === 'NETWORK_UNAVAILABLE' ? NETWORK_TEXT : status === 403 ? '这个账号不能接手告警，请找管理员开通。' : '这次没能接手，请稍后再试。',
      });
    }
  },

  /** 建工单 opens a sheet with the draft the web's dialog opens with. */
  openWorkOrder() {
    if (shown === null) return;
    workOrderKey = newKey('work-order');
    this.setData({ draft: alarmWorkOrderDraft(shown, deviceName), draftError: '', error: '' });
  },

  closeWorkOrder() {
    if (this.data.creating) return;
    this.setData({ draft: null, draftError: '' });
  },

  /** Keeps a tap inside the sheet from reaching the mask behind it. */
  noop() {},

  onDraftTitle(event: WechatMiniprogram.Input) {
    this.editDraft({ title: event.detail.value });
  },

  onDraftDescription(event: WechatMiniprogram.Input) {
    this.editDraft({ description: event.detail.value });
  },

  choosePriority(event: WechatMiniprogram.BaseEvent) {
    this.editDraft({ priority: event.currentTarget.dataset.priority as WorkOrderPriority });
  },

  editDraft(change: Partial<WorkOrderDraft>) {
    if (this.data.draft === null) return;
    // A changed draft is a different work order: a retry of the old one must not stand for it.
    workOrderKey = newKey('work-order');
    this.setData({ draft: { ...this.data.draft, ...change }, draftError: '' });
  },

  async createWorkOrder() {
    const draft = this.data.draft;
    if (this.data.creating || draft === null || shown === null) return;
    const problem = draftProblem(draft);
    if (problem !== '') {
      this.setData({ draftError: problem });
      return;
    }
    this.setData({ creating: true, draftError: '' });
    try {
      await createAlarmWorkOrder(gateway, shown.siteId, shown.alarmId, draft, workOrderKey);
      this.setData({ creating: false, draft: null });
      wx.showToast({ title: '工单已创建', icon: 'success' });
      await this.load();
    } catch (error) {
      const code = error instanceof GatewayError ? error.code : '';
      const status = error instanceof GatewayError ? error.status : 0;
      if (code !== 'NETWORK_UNAVAILABLE') workOrderKey = newKey('work-order');
      this.setData({
        creating: false,
        draftError: code === 'NETWORK_UNAVAILABLE' ? NETWORK_TEXT
          : status === 403 ? '这个账号不能创建工单，请找管理员开通。'
            : status === 400 || status === 422 ? '填写的内容不符合要求，请检查后再试。'
              : '这次没能创建工单，请稍后再试。',
      });
    }
  },
});
