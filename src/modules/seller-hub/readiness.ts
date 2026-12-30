import type { SellerProfile } from './entities/seller-profile.entity';
import type { SellerDocumentView } from './seller-documents.service';
import type { PlatformRequirement, RequirementKey } from './seller-platforms';

/** `check`: cannot be matched to one record, so the person checks it. `empty`: recorded without a number or a copy. */
export type ReadinessState = 'ready' | 'missing' | 'empty' | 'expired' | 'check';

export interface Readiness {
  percent: number;
  items: (PlatformRequirement & { state: ReadinessState })[];
}

/** The papers that answer a requirement, where it is not only the one of its own name. */
const ACCEPTS: Partial<Record<RequirementKey, RequirementKey[]>> = {
  trademark: ['trademark', 'brand_authorisation', 'brand_proof'],
  brand_authorisation: ['brand_authorisation', 'brand_proof'],
  brand_proof: ['brand_proof', 'trademark', 'brand_authorisation'],
};

/** Which papers of one marketplace a business has. `today` is YYYY-MM-DD; a paper is still good on its last day. */
export function readiness(
  requirements: PlatformRequirement[],
  profile: SellerProfile,
  documents: Pick<SellerDocumentView, 'type' | 'number' | 'expiresOn' | 'hasFile'>[],
  today: string,
): Readiness {
  const inProfile: Partial<Record<RequirementKey, boolean>> = {
    gstin: !!profile.gstin,
    gstin_or_enrolment: !!(profile.gstin || profile.enrolmentId),
    pan: !!profile.pan,
    bank: !!(profile.bankLast4 && profile.bankIfsc),
    pickup_address: profile.addresses.some(a => a.kind === 'pickup'),
  };
  const state = (key: RequirementKey): ReadinessState => {
    if (key === 'other') return 'check';
    if (key in inProfile) return inProfile[key] ? 'ready' : 'missing';
    const papers = documents.filter(d => (ACCEPTS[key] ?? [key]).includes(d.type));
    const proven = papers.filter(d => d.number || d.hasFile); // a type alone proves nothing
    if (proven.some(d => !d.expiresOn || d.expiresOn >= today)) return 'ready';
    if (proven.length) return 'expired';
    return papers.length ? 'empty' : 'missing';
  };

  const items = requirements.map(r => ({ ...r, state: state(r.key) }));
  const counted = items.filter(i => i.need === 'must' && i.key !== 'other');
  const ready = counted.filter(i => i.state === 'ready').length;
  return { percent: counted.length ? Math.floor((ready * 100) / counted.length) : 100, items };
}
