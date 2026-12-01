/** The normal-range inputs of a point edit form, as typed. */
export interface NormalRangeDraft {
  readonly valueType: string;
  readonly normalMin: string;
  readonly normalMax: string;
}

/** The typed limits to send; a blank side is left out rather than sent as zero. */
export function normalRangeFromDraft(draft: Pick<NormalRangeDraft, 'normalMin' | 'normalMax'>): { readonly normalMin?: number; readonly normalMax?: number } {
  const min = draft.normalMin.trim();
  const max = draft.normalMax.trim();
  return { ...(min === '' ? {} : { normalMin: Number(min) }), ...(max === '' ? {} : { normalMax: Number(max) }) };
}

/** Why the typed normal range cannot be saved, or null when it can. */
export function normalRangeDraftError(draft: NormalRangeDraft): string | null {
  const { normalMin, normalMax } = normalRangeFromDraft(draft);
  if (normalMin === undefined && normalMax === undefined) return null;
  if (draft.valueType !== 'NUMBER') return '只有数值型点位可以设正常范围';
  if ((normalMin !== undefined && !Number.isFinite(normalMin)) || (normalMax !== undefined && !Number.isFinite(normalMax))) return '正常范围要填数字';
  if (normalMin !== undefined && normalMax !== undefined && normalMin >= normalMax) return '下限要小于上限';
  return null;
}
