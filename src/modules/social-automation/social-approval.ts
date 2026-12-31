import type { SocialAccount, SocialApproval, SocialPlatform } from './entities/social-automation.entity';

/**
 * Captions a person must check before they go out, whatever the account setting: claims that can mislead
 * or break Meta's ad and branded-content rules. English, Hindi and Gujarati (also in Latin letters).
 */
const SENSITIVE: [RegExp, string][] = [
  [
    /(₹|\brs\.?\s?\d|\binr\b|\d+\s?%\s?(off|discount)|\b(discount|sale|offer|free|cashback|coupon|price|kimat|bhav)\b|छूट|ऑफर|मुफ्त|કિંમત|ઓફર|મફત)/iu,
    'mentions a price, discount or offer: check it is true',
  ],
  [
    /\b(cure[sd]?|treat(s|ment)?|heal(s|ing)?|disease|diabetes|cancer|weight\s?loss|lose\s\d+\s?kg|immunity|ilaj|dava|bimari)\b|इलाज|बीमारी|ઇલાજ|બીમારી/iu,
    'makes a health claim',
  ],
  [
    /\b(guarantee[d]?|100\s?%|sure\s?shot|risk[-\s]?free|returns?\s+of|double\s+your|profit|loan|invest(ment)?)\b|गारंटी|ગેરંટી/iu,
    'promises a result, return or guarantee',
  ],
  [
    /\b(election|vote|voting|bjp|congress|political|religion|religious|caste)\b|चुनाव|ચૂંટણી/iu,
    'touches politics, religion or caste',
  ],
  [
    /\b(collab|sponsor(ed)?|paid partnership|#ad|influencer|ambassador|gifted)\b/i,
    'is a paid partnership: needs the label',
  ],
];

export function sensitiveReasons(text: string): string[] {
  return SENSITIVE.filter(([re]) => re.test(text)).map(([, why]) => why);
}

const META: SocialPlatform[] = ['instagram', 'facebook'];

/** The approval a new or edited post starts with. */
export function initialApproval(
  platform: SocialPlatform,
  caption: string,
  account: Pick<SocialAccount, 'requireApproval'> | null,
): { approval: SocialApproval; approvalNote: string | null } {
  const reasons = sensitiveReasons(caption);
  if (reasons.length) return { approval: 'pending', approvalNote: `Needs a person: it ${reasons.join('; it ')}.` };
  if (META.includes(platform) && (account?.requireApproval ?? true)) return { approval: 'pending', approvalNote: null };
  return { approval: 'not_needed', approvalNote: null };
}

/** Approval states the publisher may publish. */
export const PUBLISHABLE: SocialApproval[] = ['not_needed', 'approved'];
