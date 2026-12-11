// The monthly goal kept in WeChat's storage, and asked for in WeChat's own dialog.

import { parseGoal, writeGoal, type GoalStorage } from './goal';

/** The phone's own storage. */
export const phoneStorage: GoalStorage = {
  get: (name) => {
    try {
      return wx.getStorageSync(name);
    } catch {
      return '';
    }
  },
  set: (name, value) => {
    try {
      wx.setStorageSync(name, value);
    } catch {
      // Storage full or unavailable: the goal stays as it was.
    }
  },
};

/**
 * Asks for this Site's monthly goal in WeChat's dialog and keeps it; resolves to the goal kept,
 * or undefined when the person cancelled or typed something that is not an amount.
 */
export function askForGoal(siteId: string, current: number | null): Promise<number | null | undefined> {
  return new Promise((resolve) => {
    wx.showModal({
      title: '本月节能目标',
      content: current === null ? '' : String(current),
      placeholderText: '每月要省多少钱，比如 24000；清空就是不设',
      editable: true,
      confirmText: '保存',
      success: (result) => {
        if (!result.confirm) return resolve(undefined);
        const goal = parseGoal(result.content ?? '');
        if (goal === 'invalid') {
          wx.showToast({ title: '请填一个金额', icon: 'none' });
          return resolve(undefined);
        }
        writeGoal(phoneStorage, siteId, goal);
        resolve(goal);
      },
      fail: () => resolve(undefined),
    });
  });
}
