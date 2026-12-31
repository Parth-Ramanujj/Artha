type Filters = Record<string, unknown> | null | undefined;

/** The tags of a segment. Filters saved before the server checked them can hold text instead of a list. */
export function segmentTags(filters: Filters): string[] {
  const tags = filters?.tags;
  return Array.isArray(tags) ? tags.filter((t): t is string => typeof t === 'string' && t.trim() !== '') : [];
}

/** The filters to save: these tags plus the usable rules set through the API. Null when no rule is left: nobody. */
export function segmentRules(filters: Filters, tags: string[]): Record<string, unknown> | null {
  const rules: Record<string, unknown> = {};
  if (tags.length) rules.tags = tags;
  if (filters?.hasEmail === true) rules.hasEmail = true;
  if (filters?.hasPhone === true) rules.hasPhone = true;
  if (typeof filters?.nameContains === 'string' && filters.nameContains.trim()) {
    rules.nameContains = filters.nameContains;
  }
  return Object.keys(rules).length ? rules : null;
}
