// Per-point checks and SQL fragments for site onboarding, kept out of the legacy site-onboarding.mjs.

interface PointFieldsLike {
  readonly code: string;
  readonly valueType?: string;
  readonly critical?: boolean | string;
  readonly from?: readonly string[];
  readonly normal?: { readonly min?: number | null; readonly max?: number | null } | null;
}

const isLimit = (value: unknown): boolean => value == null || (typeof value === 'number' && Number.isFinite(value));

/** Problems with a point's `critical` flag and `normal` range, given the status the file resolves it to. */
export function validatePointFields(deviceCode: string, point: PointFieldsLike, status: string, problems: string[]): void {
  const label = `${deviceCode}/${point.code}`;
  if (point.critical != null && typeof point.critical !== 'boolean') {
    problems.push(`${label}: critical must be true or false`);
  } else if (point.critical) {
    if (status !== 'ACTIVE') problems.push(`${label}: critical point must be ACTIVE`);
    if (point.from) problems.push(`${label}: critical point cannot copy from another device`);
  }
  if (point.normal == null) return;
  const { min, max } = point.normal;
  if ((point.valueType ?? 'NUMBER') !== 'NUMBER') problems.push(`${label}: only NUMBER points can have a normal range`);
  else if (min == null && max == null) problems.push(`${label}: normal range needs min or max`);
  else if (!isLimit(min) || !isLimit(max)) problems.push(`${label}: normal range limits must be finite numbers`);
  else if (min != null && max != null && !(min < max)) problems.push(`${label}: normal range min must be below max`);
}

/** The `normal_min, normal_max` values of a point row: NULL where the file leaves a side out. */
export function normalRangeSqlValues(point: PointFieldsLike): string {
  const value = (limit: number | null | undefined) => (typeof limit === 'number' && Number.isFinite(limit) ? String(limit) : 'NULL');
  return `${value(point.normal?.min)}, ${value(point.normal?.max)}`;
}
