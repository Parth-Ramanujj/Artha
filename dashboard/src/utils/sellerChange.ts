type Values = Record<string, unknown> | null;

/** One line for a Seller Hub change in the Logs page: "paper fssai: number ••••0123 → ••••0456". */
export function sellerChangeText(metadata: Record<string, unknown> | null | undefined): string {
  const { record, id, type, before, after } = (metadata ?? {}) as Record<string, unknown> & {
    before?: Values;
    after?: Values;
  };
  const text = (v: unknown) => (v === null || v === undefined ? '—' : typeof v === 'string' ? v : JSON.stringify(v));
  const changes = Object.keys(before ?? after ?? {}).map(f => `${f} ${text(before?.[f])} → ${text(after?.[f])}`);
  return `${[record, type ?? id].filter(Boolean).join(' ')}: ${changes.join(', ')}`;
}
