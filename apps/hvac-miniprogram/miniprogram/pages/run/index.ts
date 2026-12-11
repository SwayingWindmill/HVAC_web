import {
  buildActionConfirmationIntent,
  buildSettingConfirmationIntent,
  canManageControlMode,
  canSubmitCommands,
  canSubmitHighRiskCommands,
  clampAndRoundSetting,
  CODE_PATTERN,
  createCommandSubmitMutex,
  dispatchControlCommand,
  fetchOpenSiteCommands,
  fetchSiteAutoControlLease,
  fetchSiteControlState,
  mapCommandSubmitError,
  normalizeTotpCode,
  presentAutoControlLease,
  presentCommandStatus,
  reconcileActiveCommandStatus,
  startCommandPolling,
  updateSiteControlMode,
  type AutoControlLeaseBanner,
  type AutoControlLeaseState,
  type CommandRecord,
  type PendingControlIntent,
  type PresentedCommandStatus,
  type PrincipalCapabilitiesResponse,
  type SiteControlMode,
  type SiteControlState,
} from '../../lib/control';
import { energySeries, siteTodayStart } from '../../lib/energy';
import type { Plant, PlantDevice } from '../../lib/plant';
import { loadPlant, loadSiteAssetModel, type RawSiteAssetModel } from '../../lib/plant-load';
import { gateway, registerSignOutHandler, requireSession } from '../../lib/platform';
import { whileShown } from '../../lib/refresh';
import { navTop } from '../../lib/chrome';
import { findProbes, loadLastHeard, presentProbes, type LastHeard, type Probe } from '../../lib/probes';
import { hourlyCop, presentChillers, presentDevices, presentPlantChips, presentRealtime, type DeviceFilter } from '../../lib/run';
import {
  parseSiteControlTargets,
  presentSiteControl,
  type SiteControlGroupBy,
  type SiteControlTarget,
  type SiteControlViewModel,
} from '../../lib/site-control';
import { controlCellsByDevice, presentUnitTiles, unlistedControlRows, withControls, type DeviceControlCell } from '../../lib/device-controls';
import { currentSite, siteSelectionVersion, type Site } from '../../lib/site';
import { selectTab } from '../../lib/tab';
import { siteClock } from '../../lib/today';

const refresher = whileShown(30_000);
const submitMutex = createCommandSubmitMutex();

let plant: Plant | null = null;
let rawModel: RawSiteAssetModel | null = null;
let controlTargets: readonly SiteControlTarget[] = [];
let controlState: SiteControlState | null = null;
let openCommands: readonly CommandRecord[] = [];
let leaseState: AutoControlLeaseState | null = null;
let principalCache: PrincipalCapabilitiesResponse | null = null;
let currentSiteRef: Site | null = null;
let lastSiteId: string | null = null;
let lastSiteVersion = -1;
let isVisible = false;
let pageGeneration = 0;
let activePolling: { readonly cancel: () => void } | null = null;
// 按住确认: a high-risk command is sent only after a finger stays on the button this long.
const HOLD_MS = 1000;
let holdTimer: ReturnType<typeof setTimeout> | null = null;
const stopHold = () => {
  if (holdTimer !== null) clearTimeout(holdTimer);
  holdTimer = null;
};
let controlCells: Readonly<Record<string, DeviceControlCell>> = {};
// When each quiet probe last read well: re-read only when which probes are quiet changes, or after 10 minutes.
const LAST_HEARD_TTL_MS = 600_000;
let lastHeard: { readonly key: string; readonly at: number; readonly value: LastHeard } | null = null;

function stopCommandPolling(): void {
  if (activePolling !== null) {
    activePolling.cancel();
    activePolling = null;
  }
}

registerSignOutHandler(() => {
  lastSiteId = null;
  lastSiteVersion = -1;
  plant = null;
  rawModel = null;
  controlTargets = [];
  controlState = null;
  openCommands = [];
  leaseState = null;
  principalCache = null;
  currentSiteRef = null;
  controlCells = {};
  lastHeard = null;
  stopCommandPolling();
});

type Chart = ReturnType<typeof hourlyCop>;
type Segment = 'realtime' | 'devices' | 'probes';

interface SettingSheetState {
  readonly assetId: string;
  readonly assetName: string;
  readonly deviceName: string;
  readonly pointId: string;
  readonly label: string;
  readonly unit: string | null;
  readonly minimum: number;
  readonly maximum: number;
  readonly step: number;
  readonly currentNumeric: number | null;
  readonly currentText: string;
  readonly draftValue: number;
  readonly inputText: string;
}

const REASON_PRESETS = ['现场人工调试', '设备故障检修', '恢复平台远程控制'] as const;

async function loadChart(site: Site, dayStart: PromiseSettledResult<string | null>, now: Date): Promise<{ chart: Chart | null; note: string }> {
  if (dayStart.status === 'rejected') return { chart: null, note: '今天的能效暂时读不到。' };
  const start = dayStart.value;
  if (start === null) return { chart: null, note: '这个站点今天和昨天都没有用电读数。' };
  const window = { from: start, to: now.toISOString() };
  try {
    const [electricity, cooling] = await Promise.all([energySeries(site, 'electricity', 'hour', window), energySeries(site, 'cooling', 'hour', window)]);
    if (electricity.length === 0 && cooling.length === 0) {
      return { chart: null, note: '这个站点今天还没有用电读数。' };
    }
    return { chart: hourlyCop(electricity, cooling, start, now), note: '' };
  } catch {
    return { chart: null, note: '今天的能效暂时读不到。' };
  }
}

/**
 * Every control row, all groups open: the device list carries each device's switch, and the 机组
 * tiles need every row of a group to tell whether it runs.
 */
function buildControlViewData(groupBy: SiteControlGroupBy, site: Site, now: Date): SiteControlViewModel | null {
  if (plant === null) return null;
  const present = (expandedGroupIds: readonly string[] | undefined) => presentSiteControl({
    targets: controlTargets,
    plant: plant!,
    controlState,
    commands: openCommands,
    activeLease: leaseState?.activeLease ?? null,
    canExecuteHighRisk: canSubmitHighRiskCommands(principalCache),
    canSwitchMode: canManageControlMode(principalCache),
    groupBy,
    expandedGroupIds,
    groupVisibleCounts: {},
    nowMs: now.getTime(),
    timezone: site.timezone,
  });
  const first = present(undefined);
  const ids = first.groups.map((group) => group.groupId);
  // A group shows 8 rows at first; open every page so no row is left out.
  const counts = Object.fromEntries(first.groups.map((group) => [group.groupId, group.totalCount]));
  return presentSiteControl({
    targets: controlTargets,
    plant: plant!,
    controlState,
    commands: openCommands,
    activeLease: leaseState?.activeLease ?? null,
    canExecuteHighRisk: canSubmitHighRiskCommands(principalCache),
    canSwitchMode: canManageControlMode(principalCache),
    groupBy,
    expandedGroupIds: ids,
    groupVisibleCounts: counts,
    nowMs: now.getTime(),
    timezone: site.timezone,
  });
}

function resolvePlantDeviceFor(target: SiteControlTarget): PlantDevice {
  if (plant) {
    const unit = plant.units.find((item) => item.unitId === target.assetId);
    if (unit) return unit;
    const direct = plant.devices.find((item) => item.deviceId === target.deviceId);
    if (direct) return direct;
    const bound = plant.devices.find((item) => target.telemetryDeviceIds.includes(item.deviceId));
    if (bound) return bound;
  }
  return {
    deviceId: target.deviceId,
    name: target.primaryDeviceName,
    category: 'OTHER',
    assetId: target.assetId,
    assetType: target.assetType,
    waterLoop: null,
    branchCode: target.branchCode,
    connection: 'UNKNOWN',
    runState: 'UNKNOWN',
    faultCode: null,
    latestSampleAt: null,
    hasStaleData: false,
    readings: [],
    reading: () => null,
  };
}

Page({
  data: {
    navTop: navTop(),
    siteName: '',
    updatedAt: '',
    chips: [] as ReturnType<typeof presentPlantChips>,
    chillers: [] as ReturnType<typeof presentChillers>,
    segment: 'realtime' as Segment,
    filter: 'all' as DeviceFilter,
    loading: true,
    noSite: false,
    failed: false,
    refreshError: '',
    realtime: null as ReturnType<typeof presentRealtime> | null,
    devices: null as ReturnType<typeof presentDevices> | null,
    deviceCount: 0,
    probes: null as ReturnType<typeof presentProbes> | null,
    showControlSegment: false,
    controlTargetCount: 0,
    controlView: null as SiteControlViewModel | null,
    unitTiles: [] as ReturnType<typeof presentUnitTiles>,
    deviceGroups: [] as ReturnType<typeof withControls>,
    extraControls: [] as ReturnType<typeof unlistedControlRows>,
    commandStatus: null as PresentedCommandStatus | null,
    pollingNote: '',
    pendingIntent: null as PendingControlIntent | null,
    confirmChecked: false,
    holding: false,
    totpCode: '',
    submitError: '',
    showMfaHint: false,
    submitting: false,
    settingSheet: null as SettingSheetState | null,
    modeSheetOpen: false,
    modeDraft: 'REMOTE_AUTO' as SiteControlMode,
    modeReason: '',
    modeError: '',
    modeSubmitting: false,
    reasonPresets: REASON_PRESETS,
    chart: null as Chart | null,
    chartNote: '',
    autoLeaseBanner: null as AutoControlLeaseBanner | null,
  },

  onShow() {
    isVisible = true;
    if (!requireSession()) return;
    selectTab(this);
    this.refresh();
    refresher.start(() => this.refresh());
  },

  onHide() {
    isVisible = false;
    stopHold();
    if (this.data.holding) this.setData({ holding: false });
    refresher.stop();
    stopCommandPolling();
  },

  onUnload() {
    isVisible = false;
    stopHold();
    pageGeneration += 1;
    refresher.stop();
    stopCommandPolling();
  },

  async onPullDownRefresh() {
    await this.refresh({ rereadEquipment: true });
    wx.stopPullDownRefresh();
  },

  async refresh({ rereadEquipment = false } = {}) {
    const generation = pageGeneration;
    const version = siteSelectionVersion();
    if (lastSiteId !== null && version !== lastSiteVersion) {
      lastSiteId = null;
      plant = null;
      rawModel = null;
      controlTargets = [];
      controlCells = {};
      this.setData({
        loading: true, noSite: false, failed: false, refreshError: '', siteName: '', updatedAt: '',
        realtime: null, devices: null, deviceCount: 0, probes: null, showControlSegment: false, controlTargetCount: 0,
        controlView: null, unitTiles: [], deviceGroups: [], extraControls: [], chart: null, chartNote: '', autoLeaseBanner: null,
      });
    }
    try {
      const site = await currentSite(rereadEquipment);
      if (generation !== pageGeneration) return;
      lastSiteVersion = siteSelectionVersion();
      if (site === null) {
        lastSiteId = null;
        currentSiteRef = null;
        plant = null;
        rawModel = null;
        controlTargets = [];
        this.setData({
          loading: false, noSite: true, failed: false, refreshError: '', siteName: '', updatedAt: '',
          realtime: null, devices: null, deviceCount: 0, probes: null, showControlSegment: false, controlTargetCount: 0,
          controlView: null, unitTiles: [], deviceGroups: [], extraControls: [], chart: null, chartNote: '', autoLeaseBanner: null,
        });
        return;
      }
      if (site.id !== lastSiteId) {
        lastSiteId = site.id;
        plant = null;
        rawModel = null;
        controlTargets = [];
        controlCells = {};
        this.setData({
          loading: true, noSite: false, failed: false, refreshError: '', siteName: site.displayName, updatedAt: '',
          realtime: null, devices: null, deviceCount: 0, probes: null, showControlSegment: false, controlTargetCount: 0,
          controlView: null, unitTiles: [], deviceGroups: [], extraControls: [], chart: null, chartNote: '', autoLeaseBanner: null,
        });
      }
      currentSiteRef = site;
      const now = new Date();
      const [plantRead, modelRead, dayStart, leaseRead, principalRead, stateRead, commandsRead] = await Promise.allSettled([
        loadPlant(site, rereadEquipment),
        loadSiteAssetModel(site, rereadEquipment),
        siteTodayStart(site, now),
        fetchSiteAutoControlLease(gateway, site.id),
        principalCache && !rereadEquipment
          ? Promise.resolve(principalCache)
          : gateway.get<PrincipalCapabilitiesResponse>('/api/v1/principal'),
        fetchSiteControlState(gateway, site.id),
        fetchOpenSiteCommands(gateway, site.id, 100),
      ]);
      if (generation !== pageGeneration) return;
      if (plantRead.status === 'rejected') {
        if (this.data.realtime !== null) {
          this.setData({ loading: false, refreshError: '上次刷新失败，当前显示稍早数据，下拉可重试' });
          return;
        }
        plant = null;
        this.setData({ siteName: site.displayName, loading: false, noSite: false, failed: true, refreshError: '', autoLeaseBanner: null });
        return;
      }

      plant = plantRead.value;
      if (modelRead.status === 'fulfilled') rawModel = modelRead.value;
      if (principalRead.status === 'fulfilled') principalCache = principalRead.value;
      controlState = stateRead.status === 'fulfilled' ? stateRead.value : null;
      openCommands = commandsRead.status === 'fulfilled' ? commandsRead.value : [];
      leaseState = leaseRead.status === 'fulfilled' ? leaseRead.value : null;

      controlTargets = rawModel !== null ? parseSiteControlTargets(rawModel, now) : [];
      const canControl = canSubmitCommands(principalCache);
      const showControlSegment = canControl && controlTargets.length > 0;

      const { chart, note } = await loadChart(site, dayStart, now);
      if (generation !== pageGeneration) return;
      const start = dayStart.status === 'fulfilled' ? dayStart.value : null;
      const devices = presentDevices(plant, this.data.filter);
      const controlView = showControlSegment ? buildControlViewData('type', site, now) : null;
      const chillers = presentChillers(plant);
      controlCells = controlCellsByDevice(controlView);
      const listedIds = new Set(presentDevices(plant, 'all').groups.flatMap((group) => group.devices.flatMap((device) => [device.deviceId, `asset:${device.unitId}`])));

      const activeCommand = openCommands[0] ? presentCommandStatus(openCommands[0]) : null;
      const probes = findProbes(plant);
      const quietKey = `${site.id}:${probes.filter((probe) => probe.state !== 'online').map((probe) => probe.channel).join(',')}`;
      const heard = lastHeard !== null && lastHeard.key === quietKey ? lastHeard.value : {};
      this.setData({
        siteName: site.displayName,
        updatedAt: plant.latestSampleAt !== null && start !== null ? siteClock(plant.latestSampleAt, start) : '',
        loading: false,
        noSite: false,
        failed: false,
        refreshError: '',
        realtime: presentRealtime(plant),
        chips: presentPlantChips(plant),
        chillers,
        devices,
        unitTiles: presentUnitTiles(controlView, chillers),
        deviceGroups: withControls(devices.groups, controlCells),
        extraControls: unlistedControlRows(controlView, listedIds),
        deviceCount: devices.filters[0].count,
        probes: probes.length > 0 ? presentProbes(probes, heard, now) : null,
        ...(probes.length === 0 && this.data.segment === 'probes' ? { segment: 'realtime' as Segment } : {}),
        showControlSegment,
        controlTargetCount: controlTargets.length,
        controlView,
        ...(activePolling === null
          ? { commandStatus: reconcileActiveCommandStatus(this.data.commandStatus, activeCommand, openCommands) }
          : {}),
        chart,
        chartNote: note,
        autoLeaseBanner: presentAutoControlLease(leaseState, now, site.timezone),
      });
      void this.readLastHeard(site, probes, quietKey, now, generation);
    } catch {
      if (generation !== pageGeneration) return;
      if (this.data.realtime !== null) {
        this.setData({ loading: false, refreshError: '上次刷新失败，当前显示稍早数据，下拉可重试' });
        return;
      }
      this.setData({ loading: false, failed: true, refreshError: '' });
    }
  },

  /** When the quiet probes last read well, read once per change in which are quiet (or every 10 minutes). */
  async readLastHeard(site: Site, probes: readonly Probe[], key: string, now: Date, generation: number) {
    if (!probes.some((probe) => probe.state !== 'online')) return;
    if (lastHeard !== null && lastHeard.key === key && now.getTime() - lastHeard.at < LAST_HEARD_TTL_MS) return;
    try {
      const value = await loadLastHeard(gateway, site, probes, now);
      if (generation !== pageGeneration || site.id !== lastSiteId) return;
      lastHeard = { key, at: now.getTime(), value };
      // A refresh may have landed while history was read: show its probes, not the ones asked about.
      if (plant !== null) this.setData({ probes: presentProbes(findProbes(plant), value, new Date()) });
    } catch {
      // Without history a quiet probe still shows as 离线, only without how long.
    }
  },

  chooseSegment(event: WechatMiniprogram.TouchEvent<Record<string, never>, Record<string, never>, { segment: Segment }>) {
    const next = event.currentTarget.dataset.segment;
    this.setData({ segment: next });
  },

  chooseFilter(event: WechatMiniprogram.TouchEvent<Record<string, never>, Record<string, never>, { filter: DeviceFilter }>) {
    const filter = event.currentTarget.dataset.filter;
    if (plant === null) return;
    const devices = presentDevices(plant, filter);
    this.setData({ filter, devices, deviceGroups: withControls(devices.groups, controlCells) });
  },

  openDevice(event: WechatMiniprogram.TouchEvent<Record<string, never>, Record<string, never>, { id: string }>) {
    wx.navigateTo({ url: `/pages/device/index?id=${event.currentTarget.dataset.id}` });
  },

  tapRowAction(event: WechatMiniprogram.TouchEvent) {
    const assetId = String(event.currentTarget.dataset.assetId ?? '');
    const pointId = String(event.currentTarget.dataset.pointId ?? '');
    const disabled = event.currentTarget.dataset.disabled === true || event.currentTarget.dataset.disabled === 'true';
    const disabledReason = String(event.currentTarget.dataset.reason ?? '');
    if (disabled) {
      if (disabledReason) wx.showToast({ title: disabledReason, icon: 'none' });
      return;
    }
    this.openActionSheet(assetId, pointId);
  },

  tapUnitAction(event: WechatMiniprogram.TouchEvent) {
    const assetId = String(event.currentTarget.dataset.assetId ?? '');
    const pointId = String(event.currentTarget.dataset.pointId ?? '');
    const disabled = event.currentTarget.dataset.disabled === true || event.currentTarget.dataset.disabled === 'true';
    const disabledReason = String(event.currentTarget.dataset.reason ?? '');
    if (disabled) {
      if (disabledReason) wx.showToast({ title: disabledReason, icon: 'none' });
      return;
    }
    this.openActionSheet(assetId, pointId);
  },

  openActionSheet(assetId: string, pointId: string) {
    if (!canSubmitCommands(principalCache)) return;
    const target = controlTargets.find((item) => item.assetId === assetId);
    const action = target?.actions.find((item) => item.pointId === pointId);
    if (!target || !action) return;
    const device = resolvePlantDeviceFor(target);
    const intent = buildActionConfirmationIntent({
      action,
      assetName: target.assetName,
      device,
    });
    stopHold();
    this.setData({
      settingSheet: null,
      modeSheetOpen: false,
      pendingIntent: intent,
      confirmChecked: false,
      holding: false,
      totpCode: '',
      submitError: '',
      showMfaHint: false,
    });
  },

  toggleHighRiskConfirm() {
    if (this.data.submitting) return;
    stopHold();
    this.setData({ confirmChecked: !this.data.confirmChecked, holding: false, submitError: '' });
  },

  /** Finger down on 按住确认: the ring fills for a second, then the command goes. */
  holdStart() {
    if (!this.data.pendingIntent || !this.data.confirmChecked || this.data.submitting || holdTimer !== null) return;
    this.setData({ holding: true, submitError: '' });
    holdTimer = setTimeout(() => {
      holdTimer = null;
      try {
        wx.vibrateShort({ type: 'medium' });
      } catch {
        // Ignore haptics errors on devices or simulators without vibration support.
      }
      void this.confirmSubmit();
    }, HOLD_MS);
  },

  /** Let go early: nothing is sent and the ring empties. */
  holdEnd() {
    if (holdTimer === null) return;
    stopHold();
    this.setData({ holding: false });
  },

  onTotpInput(event: WechatMiniprogram.Input) {
    this.setData({ totpCode: normalizeTotpCode(event.detail.value), submitError: '' });
  },

  cancelConfirmation() {
    if (this.data.submitting) return;
    stopHold();
    this.setData({
      pendingIntent: null,
      confirmChecked: false,
      holding: false,
      totpCode: '',
      submitError: '',
      showMfaHint: false,
    });
  },

  openSettingSheet(event: WechatMiniprogram.TouchEvent) {
    const assetId = String(event.currentTarget.dataset.assetId ?? '');
    const pointId = String(event.currentTarget.dataset.pointId ?? '');
    const disabled = event.currentTarget.dataset.disabled === true || event.currentTarget.dataset.disabled === 'true';
    if (disabled) {
      const reason = String(event.currentTarget.dataset.reason ?? '');
      if (reason) wx.showToast({ title: reason, icon: 'none' });
      return;
    }
    const target = controlTargets.find((item) => item.assetId === assetId);
    const setting = target?.settings.find((item) => item.pointId === pointId);
    if (!target || !setting) return;

    const device = resolvePlantDeviceFor(target);
    const reading = setting.feedbackSourceKey ? device.reading(setting.feedbackSourceKey) : null;
    const currentNumeric = reading !== null && reading.numeric !== null ? reading.numeric : null;
    const draftValue = clampAndRoundSetting(currentNumeric ?? setting.minimum, setting);
    this.setData({
      pendingIntent: null,
      modeSheetOpen: false,
      settingSheet: {
        assetId: target.assetId,
        assetName: target.assetName,
        deviceName: device.name,
        pointId: setting.pointId,
        label: setting.label,
        unit: setting.unit,
        minimum: setting.minimum,
        maximum: setting.maximum,
        step: setting.step,
        currentNumeric,
        currentText: currentNumeric !== null ? `${currentNumeric}${setting.unit ? ' ' + setting.unit : ''}` : '未读到',
        draftValue,
        inputText: String(draftValue),
      },
      submitError: '',
    });
  },

  stepSheetSetting(event: WechatMiniprogram.TouchEvent) {
    const sheet = this.data.settingSheet;
    if (!sheet || this.data.submitting) return;
    const deltaSign = Number(event.currentTarget.dataset.delta ?? 0);
    if (deltaSign !== 1 && deltaSign !== -1) return;
    const next = clampAndRoundSetting(sheet.draftValue + deltaSign * sheet.step, sheet);
    this.setData({
      settingSheet: { ...sheet, draftValue: next, inputText: String(next) },
      submitError: '',
    });
  },

  onSheetSettingInput(event: WechatMiniprogram.Input) {
    const sheet = this.data.settingSheet;
    if (!sheet) return;
    this.setData({
      settingSheet: { ...sheet, inputText: event.detail.value ?? '' },
      submitError: '',
    });
  },

  submitSettingSheet() {
    const sheet = this.data.settingSheet;
    if (!sheet || this.data.submitting) return;
    const parsed = Number(sheet.inputText.trim());
    if (!sheet.inputText.trim() || !Number.isFinite(parsed) || parsed < sheet.minimum || parsed > sheet.maximum) {
      this.setData({ submitError: `请输入 ${sheet.minimum} 至 ${sheet.maximum} 之间的数值` });
      return;
    }
    const target = controlTargets.find((item) => item.assetId === sheet.assetId);
    const setting = target?.settings.find((item) => item.pointId === sheet.pointId);
    if (!target || !setting) return;
    const normalized = clampAndRoundSetting(parsed, setting);
    const intent = buildSettingConfirmationIntent({
      setting,
      assetName: target.assetName,
      deviceName: sheet.deviceName,
      currentNumeric: sheet.currentNumeric,
      targetValue: normalized,
    });
    this.setData({ settingSheet: null, pendingIntent: intent, confirmChecked: true }, () => {
      void this.confirmSubmit();
    });
  },

  cancelSettingSheet() {
    if (this.data.submitting) return;
    this.setData({ settingSheet: null, submitError: '' });
  },

  openModeSheet() {
    if (!canManageControlMode(principalCache) || controlState === null) return;
    this.setData({
      pendingIntent: null,
      settingSheet: null,
      modeSheetOpen: true,
      modeDraft: controlState.controlMode,
      modeReason: '',
      modeError: '',
    });
  },

  selectModeDraft(event: WechatMiniprogram.TouchEvent<Record<string, never>, Record<string, never>, { mode: SiteControlMode }>) {
    if (this.data.modeSubmitting) return;
    this.setData({ modeDraft: event.currentTarget.dataset.mode, modeError: '' });
  },

  onModeReasonInput(event: WechatMiniprogram.Input) {
    this.setData({ modeReason: event.detail.value ?? '', modeError: '' });
  },

  pickReasonPreset(event: WechatMiniprogram.TouchEvent<Record<string, never>, Record<string, never>, { reason: string }>) {
    if (this.data.modeSubmitting) return;
    this.setData({ modeReason: event.currentTarget.dataset.reason, modeError: '' });
  },

  cancelModeSheet() {
    if (this.data.modeSubmitting) return;
    this.setData({ modeSheetOpen: false, modeError: '' });
  },

  async submitModeSwitch() {
    if (!currentSiteRef || !controlState || this.data.modeSubmitting) return;
    const reason = this.data.modeReason.trim();
    if (!reason) {
      this.setData({ modeError: '请填写切换控制方式的原因，方便交接班追溯。' });
      return;
    }
    const generation = pageGeneration;
    this.setData({ modeSubmitting: true, modeError: '' });
    try {
      await updateSiteControlMode(gateway, currentSiteRef.id, {
        controlMode: this.data.modeDraft,
        reason,
        expectedRevision: controlState.revision,
      });
      if (generation !== pageGeneration) return;
      this.setData({ modeSubmitting: false, modeSheetOpen: false, modeError: '' });
      await this.refresh();
    } catch (error) {
      if (generation !== pageGeneration) return;
      const mapped = mapCommandSubmitError(error, false);
      this.setData({ modeSubmitting: false, modeError: mapped.message });
      if (mapped.shouldRefreshState) {
        await this.refresh();
      }
    }
  },

  dismissCommandStatus() {
    if (this.data.commandStatus?.active) return;
    this.setData({ commandStatus: null, pollingNote: '' });
  },

  noop() {},

  async confirmSubmit() {
    const intent = this.data.pendingIntent;
    if (intent === null || this.data.submitting) return;

    if (intent.highRisk && !this.data.confirmChecked) {
      this.setData({ submitError: '请先勾选确认现场状态安全后再操作。', holding: false });
      return;
    }
    const code = normalizeTotpCode(this.data.totpCode);
    if (intent.requiresTotp && !CODE_PATTERN.test(code)) {
      this.setData({ submitError: '请输入身份验证器里的 6 位动态口令。' });
      return;
    }

    const generation = pageGeneration;
    await submitMutex.run(async () => {
      if (generation !== pageGeneration) return;
      this.setData({ submitting: true, submitError: '', showMfaHint: false });
      try {
        const command = await dispatchControlCommand(gateway, intent, code || undefined);
        if (generation !== pageGeneration) return;
        const presented = presentCommandStatus(command);
        this.setData({
          submitting: false,
          pendingIntent: null,
          confirmChecked: false,
          holding: false,
          totpCode: '',
          submitError: '',
          showMfaHint: false,
          commandStatus: presented,
          pollingNote: '',
        });

        stopCommandPolling();
        if (presented.active && generation === pageGeneration && isVisible) {
          activePolling = startCommandPolling({
            client: gateway,
            commandId: command.commandId,
            onUpdate: (_latest, nextPresented) => {
              if (generation !== pageGeneration) {
                stopCommandPolling();
                return;
              }
              this.setData({ commandStatus: nextPresented, pollingNote: '' });
              if (!nextPresented.active) {
                stopCommandPolling();
                void this.refresh();
              }
            },
            onTimeout: () => {
              stopCommandPolling();
              if (generation !== pageGeneration) return;
              this.setData({ pollingNote: '指令已提交处理中，请稍后下拉刷新确认现场反馈。' });
              void this.refresh();
            },
            onError: (message) => {
              stopCommandPolling();
              if (generation !== pageGeneration) return;
              this.setData({ pollingNote: message });
            },
          });
        } else {
          void this.refresh();
        }
      } catch (error) {
        if (generation !== pageGeneration) return;
        const mapped = mapCommandSubmitError(error, CODE_PATTERN.test(code));
        const nextIntent = mapped.kind === 'step-up' && !intent.requiresTotp
          ? { ...intent, requiresTotp: true }
          : intent;
        this.setData({
          submitting: false,
          holding: false,
          pendingIntent: nextIntent,
          submitError: mapped.message,
          showMfaHint: mapped.showMfaSetupHint,
        });
        if (mapped.shouldRefreshState) {
          void this.refresh();
        }
      }
    });
  },
});
