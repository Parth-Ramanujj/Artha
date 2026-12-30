/** One AI agent you sell. `features` are the API features its hire key is approved for. */
export interface WorkforceAgent {
  id: string;
  name: string;
  role: string;
  tagline: string;
  emoji: string;
  color: string;
  /** What the customer gets — printed on the brochure. (What its key can reach is decided on the server.) */
  highlights: string[];
  /** Suggested price per month, INR, before GST. */
  monthlyPrice: number;
  /** Usage included in the price, shown on the brochure. */
  includes?: string;
  /** Usage caps from the saved price list (enforced on every hire unless a partner or hire sets its own). */
  limits?: Caps;
}

export const WORKFORCE_AGENTS: WorkforceAgent[] = [
  {
    id: 'whatsapp',
    name: 'Saarthi',
    role: 'WhatsApp Agent',
    tagline: 'Answers every WhatsApp chat in seconds, day and night.',
    emoji: '💬',
    color: '#25D366',
    highlights: [
      'AI replies trained on your business',
      'Approved templates, buttons and lists',
      'WhatsApp forms to collect details',
      'Automatic workflows and follow-ups',
    ],
    monthlyPrice: 1999,
    includes: 'Up to 3,000 AI replies / month',
  },
  {
    id: 'social',
    name: 'Mira',
    role: 'Social Media Agent',
    tagline: 'Plans, designs and posts your content on every channel.',
    emoji: '📣',
    color: '#E1306C',
    highlights: [
      'Instagram, Facebook and YouTube posting',
      'AI captions, images and short videos',
      'Ready-made post library and calendar',
      'Comment and DM auto-replies',
    ],
    monthlyPrice: 2499,
    includes: 'Up to 60 AI posts / month',
  },
  {
    id: 'sales',
    name: 'Arjun',
    role: 'Sales Agent',
    tagline: 'Finds new customers and follows up until they buy.',
    emoji: '🎯',
    color: '#F59E0B',
    highlights: [
      'Finds businesses by area and category',
      'Personalised outreach messages',
      'Bulk campaigns with delivery reports',
      'Automatic follow-ups on quiet leads',
    ],
    monthlyPrice: 2999,
    includes: 'Up to 1,000 new leads / month',
  },
  {
    id: 'calling',
    name: 'Vani',
    role: 'Calling Agent',
    tagline: 'Makes and answers phone calls in a natural human voice.',
    emoji: '📞',
    color: '#6366F1',
    highlights: [
      'AI voice calls in Hindi, Gujarati and English',
      'Batch calling with call recordings',
      'Missed-call follow-up on WhatsApp',
      'Call summaries and lead scoring',
    ],
    monthlyPrice: 4999,
    includes: '300 call minutes / month',
  },
  {
    id: 'crm',
    name: 'Smriti',
    role: 'CRM Agent',
    tagline: 'Remembers every customer, deal and promise for you.',
    emoji: '🗂️',
    color: '#0EA5E9',
    highlights: [
      'Team inbox with chat assignment',
      'Deals, reminders and contact segments',
      'SLA tracking and customer feedback',
      'Sync with Google Sheets and other CRMs',
    ],
    monthlyPrice: 1499,
  },
  {
    id: 'google',
    name: 'Kirti',
    role: 'Google Business Agent',
    tagline: 'Grows your Google rating and keeps your profile fresh.',
    emoji: '⭐',
    color: '#EA4335',
    highlights: [
      'AI replies to every Google review',
      'Asks happy customers for reviews',
      'Regular Google posts and offers',
      'Covers all your business locations',
    ],
    monthlyPrice: 999,
  },
  {
    id: 'seller',
    name: 'Nidhi',
    role: 'Marketplace Seller Agent',
    tagline: 'Gets you ready to sell on Amazon, Flipkart, Meesho and more.',
    emoji: '🛒',
    color: '#0D9488',
    highlights: [
      'Amazon, Flipkart, Meesho, Myntra, Blinkit, ONDC and more in one place',
      'Shows which papers each marketplace asks for and what is missing',
      'One board for all your applications, from papers to live',
      'Warns you in Seller Hub before a licence or certificate expires',
    ],
    monthlyPrice: 999,
  },
];

/** All agents together, priced about 37% below buying them one by one. */
export const TEAM_BUNDLE: WorkforceAgent = {
  id: 'team',
  name: 'Full AI Team',
  role: `All ${WORKFORCE_AGENTS.length} agents`,
  tagline: 'Saarthi, Mira, Arjun, Vani, Smriti, Kirti and Nidhi working together.',
  emoji: '🚀',
  color: '#8B5CF6',
  highlights: ['Every agent above', 'One API key for your whole business', 'Priority setup and support'],
  monthlyPrice: 9999,
};

export const DEFAULT_HIREABLE: WorkforceAgent[] = [...WORKFORCE_AGENTS, TEAM_BUNDLE];

export const GST_RATE = 0.18;
const DAYS_PER_MONTH = 30;

/** A billing period the admin can rename, lengthen or re-discount from the Price list tab. */
export interface WorkforcePlan {
  label: string;
  days: number;
  discountPct: number;
}

/**
 * Usage the server counts and stops at a cap the super admin sets (same list as the server's
 * workforce-catalog.ts). A lead is a new business the sales agent found; an AI reply is one answer sent on
 * a WhatsApp chat; a post is one that went live on Instagram, Facebook, YouTube, LinkedIn or X. A cycle is 30 days from the hire.
 */
export const LIMIT_METRICS = {
  aiReplies: { agentId: 'whatsapp', label: 'AI replies / 30 days', hint: '3000' },
  posts: { agentId: 'social', label: 'Posts / 30 days', hint: '60' },
  dailyLeads: { agentId: 'sales', label: 'Leads / day', hint: '25' },
  cycleLeads: { agentId: 'sales', label: 'Leads / 30 days', hint: '1000' },
  callMinutes: { agentId: 'calling', label: 'Call min / 30 days', hint: '300' },
} as const;
export type LimitMetric = keyof typeof LIMIT_METRICS;
export type Caps = Partial<Record<LimitMetric, number>>;

export const metricsOf = (agentId: string): LimitMetric[] =>
  (Object.keys(LIMIT_METRICS) as LimitMetric[]).filter(m => agentId === 'team' || LIMIT_METRICS[m].agentId === agentId);

/** The admin-editable price list, saved on the server. Costs and features stay in code. */
export interface WorkforceCatalog {
  setupFee: number;
  /** `limits`: usage caps for every hire of the agent unless a partner or a hire sets its own. */
  agents: { id: string; monthlyPrice: number; includes?: string; limits?: Caps }[];
  plans: WorkforcePlan[];
}

export const DEFAULT_CATALOG: WorkforceCatalog = {
  setupFee: 1999,
  agents: DEFAULT_HIREABLE.map(a => ({ id: a.id, monthlyPrice: a.monthlyPrice, includes: a.includes })),
  plans: [
    { label: 'Monthly', days: 30, discountPct: 0 },
    { label: 'Quarterly', days: 90, discountPct: 5 },
    { label: 'Half-yearly', days: 180, discountPct: 10 },
    { label: 'Annual', days: 365, discountPct: 17 },
  ],
};

/** The agents with the saved prices applied; agents missing from the saved list keep their defaults. */
export function applyCatalog(catalog: WorkforceCatalog): WorkforceAgent[] {
  return DEFAULT_HIREABLE.map(a => {
    const saved = catalog.agents.find(s => s.id === a.id);
    return saved
      ? { ...a, monthlyPrice: saved.monthlyPrice, includes: saved.includes || undefined, limits: saved.limits }
      : a;
  });
}

/** Discount of the longest plan the period reaches, so a custom 200-day hire gets the half-yearly rate. */
export function discountFor(days: number, plans: WorkforcePlan[]): number {
  const reached = plans.filter(p => p.days <= days).sort((a, b) => b.days - a.days)[0];
  return (reached?.discountPct ?? 0) / 100;
}

/** Suggested price for the whole period (a month = 30 days), rounded to ₹10 (₹10 at least unless free), before GST. */
export function suggestedPrice(monthlyPrice: number, days: number, plans: WorkforcePlan[]): number {
  const exact = ((monthlyPrice * days) / DAYS_PER_MONTH) * (1 - discountFor(days, plans));
  return exact > 0 ? Math.max(10, Math.round(exact / 10) * 10) : 0;
}

export function planLabel(days: number, plans: WorkforcePlan[]): string {
  return plans.find(p => p.days === days)?.label ?? `${days} days`;
}

export function addDays(from: Date, days: number): Date {
  const d = new Date(from);
  d.setDate(d.getDate() + days);
  return d;
}

export const inr = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`;
