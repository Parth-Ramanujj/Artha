import type { BusinessService } from '../business/business.service';

/**
 * The business ids whose CRM rows a key may use, the one new rows get first. A key without a business (the
 * platform admin) owns the default business, plus the rows saved before that was filled in ('' and 'default').
 */
export async function ownersOf(
  businesses: Pick<BusinessService, 'getOrCreateDefaultBusiness'>,
  businessId: string,
): Promise<string[]> {
  return businessId ? [businessId] : [(await businesses.getOrCreateDefaultBusiness()).id, 'default', ''];
}
