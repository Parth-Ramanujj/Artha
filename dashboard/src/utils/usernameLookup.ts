import type { UsernameLookupRow } from '../services/api';

/** Split lookup rows into the PRIORITY (Tier 1) and SECONDARY (Tier 2) sections, keeping order. */
export function splitByTier(rows: UsernameLookupRow[]) {
  return { priority: rows.filter(r => r.tier === 1), secondary: rows.filter(r => r.tier === 2) };
}

/** Badge color for a checker status: found, not found, needs a manual check, or skipped. */
export function statusColor(status: string): string {
  switch (status) {
    case 'Claimed':
      return 'var(--success)';
    case 'Available':
      return 'var(--text-secondary)';
    case 'Manual':
    case 'Illegal':
      return 'var(--primary)';
    default:
      // Unknown, WAF: the platform did not give a usable answer.
      return 'var(--warning)';
  }
}

/** Human label for a checker status. */
export function statusLabel(status: string): string {
  const labels: Record<string, string> = {
    Claimed: 'Found',
    Available: 'Not found',
    Unknown: 'Unknown',
    WAF: 'Blocked',
    Illegal: 'Invalid for site',
    Manual: 'Manual check',
  };
  return labels[status] ?? status;
}
