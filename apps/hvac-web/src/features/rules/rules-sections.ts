/** The 规则与策略 page's sections, in the order its index lists them. */
export const RULES_SECTIONS = ['alarm-rules', 'alarm-templates', 'waveforms', 'optimization'] as const;

export type RulesSection = (typeof RULES_SECTIONS)[number];

export const RULES_SECTION_LABEL: Readonly<Record<RulesSection, string>> = {
  'alarm-rules': '告警规则',
  'alarm-templates': '告警规则模板',
  waveforms: '波形抓拍规则',
  optimization: '优化与自动控制',
};

/**
 * Engineering sections (templates shared across sites, solver routing and blocked suggestions) are shown to the same
 * accounts that saw them under 系统管理 › 工程治理.
 */
export function canManageEngineering(capabilities: readonly string[]): boolean {
  return capabilities.some((cap) => cap === 'schedule.manage' || cap === 'iam.admin' || cap === 'audit.read' || cap === 'device.write');
}

/** The sections this account may open; the others keep the access of the pages they came from. */
export function visibleRulesSections(capabilities: readonly string[]): readonly RulesSection[] {
  const engineering = canManageEngineering(capabilities);
  return RULES_SECTIONS.filter((section) => section !== 'alarm-templates' || engineering);
}
