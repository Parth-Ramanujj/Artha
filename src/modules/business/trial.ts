import type { Business } from './entities/business.entity';

/** The plan of a workspace made for one trial (see TrialService). The business form cannot choose it. */
export const TRIAL_PLAN = 'trial';

/**
 * When this workspace's trial ends; null when it is not a trial. The end date is what makes it one: the
 * provisioning API takes any plan name, and a real customer must never be closed or erased as a trial.
 */
export function trialEndOf(business: Pick<Business, 'plan' | 'settings'> | null): Date | null {
  if (business?.plan !== TRIAL_PLAN) return null;
  const end = new Date(String(business.settings?.trialEndsAt));
  return Number.isNaN(end.getTime()) ? null : end;
}
