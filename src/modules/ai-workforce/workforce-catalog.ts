import { BadRequestException } from '@nestjs/common';
import type { FeatureId } from '../auth/features';

/**
 * The AI agents sold to customers. The server owns what each agent can reach (its API features) and
 * what it costs, so a hire's key and its charge can never be decided by the caller. Names, pictures
 * and selling points for display live in the dashboard (components/ai-workforce/agents.ts).
 */
export interface CatalogAgent {
  id: string;
  name: string;
  role: string;
  features: FeatureId[];
  monthlyPrice: number;
}

const AGENTS: CatalogAgent[] = [
  {
    id: 'whatsapp',
    name: 'Saarthi',
    role: 'WhatsApp Agent',
    features: ['ai', 'templates', 'messageStudio', 'whatsappForms', 'workflows', 'webhooks'],
    monthlyPrice: 1999,
  },
  {
    id: 'social',
    name: 'Mira',
    role: 'Social Media Agent',
    features: ['socialAutomation', 'library', 'growth'],
    monthlyPrice: 2499,
  },
  {
    id: 'sales',
    name: 'Arjun',
    role: 'Sales Agent',
    features: ['salesAgent', 'campaigns', 'followup'],
    monthlyPrice: 2999,
  },
  { id: 'calling', name: 'Vani', role: 'Calling Agent', features: ['aiCalling', 'customerCare'], monthlyPrice: 4999 },
  {
    id: 'crm',
    name: 'Smriti',
    role: 'CRM Agent',
    features: ['conversations', 'support', 'followup', 'integrations'],
    monthlyPrice: 1499,
  },
  { id: 'google', name: 'Kirti', role: 'Google Business Agent', features: ['googleBusiness'], monthlyPrice: 999 },
  {
    id: 'seller',
    name: 'Nidhi',
    role: 'Marketplace Seller Agent',
    features: ['sellerHub', 'sellerPapers'],
    monthlyPrice: 999,
  },
];

export const CATALOG_AGENTS: CatalogAgent[] = [
  ...AGENTS,
  {
    id: 'team',
    name: 'Full AI Team',
    role: `All ${AGENTS.length} agents`,
    features: [...new Set(AGENTS.flatMap(a => a.features))],
    monthlyPrice: 9999,
  },
];

export interface CatalogPlan {
  label: string;
  days: number;
  discountPct: number;
}

/**
 * Usage the server counts and can stop at a cap the super admin sets. Leads = new businesses the sales
 * agent found; a pincode lookup, or a paid search with nothing new, counts as one. AI replies = one AI answer
 * sent on a WhatsApp chat (default assistant, custom agent or workflow AI step). Posts = one post that went
 * live on Instagram, Facebook, YouTube, LinkedIn or X. A cycle is 30 days from the hire's start.
 */
export const LIMIT_METRICS = {
  aiReplies: { agentId: 'whatsapp', label: 'AI replies per 30 days' },
  posts: { agentId: 'social', label: 'Posts per 30 days' },
  dailyLeads: { agentId: 'sales', label: 'New leads per day' },
  cycleLeads: { agentId: 'sales', label: 'New leads per 30 days' },
  callMinutes: { agentId: 'calling', label: 'Call minutes per 30 days' },
} as const;
export type LimitMetric = keyof typeof LIMIT_METRICS;
export type Caps = Partial<Record<LimitMetric, number>>;

/** A trial is on the owner's cost, so it gets a small amount of everything counted. */
export const TRIAL_CAPS: Required<Caps> = {
  aiReplies: 100,
  posts: 10,
  dailyLeads: 10,
  cycleLeads: 50,
  callMinutes: 10,
};

export const metricsOf = (agentId: string): LimitMetric[] =>
  (Object.keys(LIMIT_METRICS) as LimitMetric[]).filter(m => agentId === 'team' || LIMIT_METRICS[m].agentId === agentId);

/** Caps as typed by the super admin: only the agent's own metrics, whole numbers; empty = no cap (null). */
export function cleanCaps(agentId: string, input: Record<string, unknown> | null | undefined): Caps | null {
  if (!input) return null;
  const allowed = metricsOf(agentId);
  const out: Caps = {};
  for (const [k, v] of Object.entries(input)) {
    if (v === null || v === undefined || v === '') continue;
    if (!allowed.includes(k as LimitMetric)) {
      throw new BadRequestException(
        `"${k}" is not a limit of the ${agentId} agent (use ${allowed.join(', ') || 'none'})`,
      );
    }
    if (typeof v !== 'number' || !(v >= 0 && v <= 10_000_000)) {
      throw new BadRequestException(`Limit ${k} must be a number from 0 to 10,000,000`);
    }
    out[k as LimitMetric] = Math.round(v);
  }
  return Object.keys(out).length ? out : null;
}

/**
 * The cap in force: set on the hire, else on the partner for that agent, else on the price list.
 * `share` is the part of a 30-day cap the customer's days give; a cap typed for the hire itself is taken as it is.
 */
export function capsFor(
  catalog: SavedCatalog,
  agentId: string,
  partner: { agentLimits: Record<string, Caps> | null } | null,
  hire: { adminLimits: Caps | null; limits?: Record<string, number> | null } | null,
  share: (m: LimitMetric) => number = () => 1,
): Caps {
  const out: Caps = {};
  for (const m of metricsOf(agentId)) {
    const general = partner?.agentLimits?.[agentId]?.[m] ?? catalog.agents.find(a => a.id === agentId)?.limits?.[m];
    // toFixed: 300 × 1/30 must not round up to 11.
    const cap = hire?.adminLimits?.[m] ?? (general && Math.ceil(Number((general * share(m)).toFixed(6))));
    // The partner's own limit for its customer can only tighten what the super admin allows.
    const own = hire?.limits?.[m];
    if (cap !== undefined || own !== undefined) out[m] = Math.min(cap ?? Infinity, own ?? Infinity);
  }
  return out;
}

/** The price list as the super admin saved it; anything missing falls back to the defaults. */
export interface SavedCatalog {
  setupFee: number;
  /** `limits`: caps for every hire of the agent unless a partner or hire sets its own. */
  agents: { id: string; monthlyPrice: number; includes?: string; limits?: Caps }[];
  plans: CatalogPlan[];
}

export const DEFAULT_CATALOG: SavedCatalog = {
  setupFee: 1999,
  agents: CATALOG_AGENTS.map(a => ({ id: a.id, monthlyPrice: a.monthlyPrice })),
  plans: [
    { label: 'Monthly', days: 30, discountPct: 0 },
    { label: 'Quarterly', days: 90, discountPct: 5 },
    { label: 'Half-yearly', days: 180, discountPct: 10 },
    { label: 'Annual', days: 365, discountPct: 17 },
  ],
};

/** Partners pay this share below retail unless the super admin sets their own discount or prices. */
export const DEFAULT_PARTNER_DISCOUNT_PCT = 40;

const DAYS_PER_MONTH = 30;

export const findAgent = (id: string) => CATALOG_AGENTS.find(a => a.id === id);

export function retailMonthly(catalog: SavedCatalog, agentId: string): number {
  return catalog.agents.find(a => a.id === agentId)?.monthlyPrice ?? findAgent(agentId)?.monthlyPrice ?? 0;
}

/** Discount of the longest plan the period reaches, so a custom 200-day hire gets the half-yearly rate. */
export function discountFor(days: number, plans: CatalogPlan[]): number {
  const reached = plans.filter(p => p.days <= days).sort((a, b) => b.days - a.days)[0];
  return (reached?.discountPct ?? 0) / 100;
}

/** Price for the whole period (a month = 30 days) after the plan discount, rounded to ₹10; ₹10 at least unless free. */
export function periodPrice(monthlyPrice: number, days: number, plans: CatalogPlan[]): number {
  const exact = ((monthlyPrice * days) / DAYS_PER_MONTH) * (1 - discountFor(days, plans));
  return exact > 0 ? Math.max(10, Math.round(exact / 10) * 10) : 0;
}

/** A partner's monthly cost for an agent: their fixed price if set, else retail minus their discount. */
export function wholesaleMonthly(
  catalog: SavedCatalog,
  agentId: string,
  partner: { discountPct: number; agentPrices: Record<string, number> | null },
): number {
  const fixed = partner.agentPrices?.[agentId];
  if (fixed !== undefined) return fixed;
  return Math.round(retailMonthly(catalog, agentId) * (1 - partner.discountPct / 100));
}
