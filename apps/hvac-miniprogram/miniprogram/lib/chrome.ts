// Tab pages draw their own large title under WeChat's capsule (navigationStyle custom), as iOS
// large titles sit under the status bar.

/** Where a tab page's large title starts: just under the capsule. */
export function navTop(): number {
  try {
    return wx.getMenuButtonBoundingClientRect().bottom + 12;
  } catch {
    return 92;
  }
}
