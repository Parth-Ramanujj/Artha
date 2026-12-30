import type { UserRole } from '../types/role';

// Mirrors FEATURE_IDS in src/modules/auth/features.ts (features.test.ts keeps them in sync).
// The API enforces these; the dashboard only hides what a key is not approved for.
export const FEATURE_IDS = [
  'webhooks',
  'templates',
  'messageStudio',
  'whatsappForms',
  'conversations',
  'support',
  'followup',
  'workflows',
  'campaigns',
  'ai',
  'aiCalling',
  'simPhone',
  'customerCare',
  'salesAgent',
  'googleBusiness',
  'library',
  'growth',
  'socialAutomation',
  'commerce',
  'sellerHub',
  'sellerPapers',
  'scraping',
  'integrations',
] as const;

export type FeatureId = (typeof FEATURE_IDS)[number];

/** Dashboard route → the feature it needs. Routes not listed are core (always shown). */
export const ROUTE_FEATURE: Record<string, FeatureId> = {
  '/webhooks': 'webhooks',
  '/templates': 'templates',
  '/message-studio': 'messageStudio',
  '/whatsapp-templates': 'messageStudio',
  '/message-costs': 'campaigns',
  '/whatsapp-forms': 'whatsappForms',
  '/conversations': 'conversations',
  '/canned-responses': 'conversations',
  '/notifications': 'conversations',
  '/contact-segments': 'conversations',
  '/assignment-rules': 'conversations',
  '/sales-pipeline': 'conversations',
  '/sla': 'support',
  '/advisor-alerts': 'support',
  '/feedback': 'support',
  '/followup': 'followup',
  '/workflows': 'workflows',
  '/workflow-analytics': 'workflows',
  '/ab-testing': 'workflows',
  '/campaigns': 'campaigns',
  '/campaign-analytics': 'campaigns',
  '/ai-agents': 'ai',
  '/chatbot-training': 'ai',
  '/ai-calling': 'aiCalling',
  '/sim-phone': 'simPhone',
  '/customer-care': 'customerCare',
  '/sales-agent': 'salesAgent',
  '/google-business': 'googleBusiness',
  '/library': 'library',
  '/growth': 'growth',
  '/social-automation': 'socialAutomation',
  '/meta-ads': 'socialAutomation',
  '/integrations': 'integrations',
  '/sync': 'integrations',
  '/commerce': 'commerce',
  '/seller-hub': 'sellerHub',
  // Not a page of its own: the Business details and Documents tabs of /seller-hub.
  '/seller-papers': 'sellerPapers',
  '/scraping': 'scraping',
};

/**
 * Pages a super admin can approve one by one. Mirrors PAGE_ROUTES in src/modules/auth/features.ts
 * (features.test.ts keeps them in sync); the API locks everything outside a key's pages too.
 */
export const PAGE_IDS = [
  '/',
  '/sessions',
  '/wallet',
  '/chats',
  '/old-chats',
  '/wa-pricing',
  '/message-tester',
  '/whatsapp-logs',
  '/wa-tools',
  '/leads',
  ...Object.keys(ROUTE_FEATURE).filter(r => r !== '/meta-ads' && r !== '/ab-testing'),
];

/** The pages a key is limited to, or null when it is not limited by page. */
const pagesOf = (allowedFeatures: readonly string[] | null) =>
  allowedFeatures?.some(f => f.startsWith('/')) ? allowedFeatures : null;

/** null = every feature (super admin and legacy keys). A key limited to pages opens those and nothing else. */
export function isRouteAllowed(route: string, allowedFeatures: readonly string[] | null): boolean {
  const pages = pagesOf(allowedFeatures);
  // A/B tests has no menu item of its own: it is reached from Workflows.
  if (pages) return pages.includes(route === '/ab-testing' ? '/workflows' : route);
  const feature = ROUTE_FEATURE[route];
  return !feature || allowedFeatures === null || allowedFeatures.includes(feature);
}

/** Same rule as ApiKeyGuard: a customer key (approved features set) never passes a server-wide admin route. */
export function isOwnerKey(role: UserRole | null, allowedFeatures: readonly string[] | null): boolean {
  return role === 'admin' && allowedFeatures === null;
}

/** Routes marked @OwnBusinessAdmin() on the API (pause or cancel a campaign): the owner, or a customer key that can write. */
export function canManageOwnBusiness(role: UserRole | null, allowedFeatures: readonly string[] | null): boolean {
  return allowedFeatures === null ? role === 'admin' : role === 'admin' || role === 'operator';
}

/** Pages whose API refuses viewers. */
const OPERATOR_ROUTES = new Set([
  '/assignment-rules',
  '/growth',
  '/library',
  '/social-automation',
  '/google-business',
  '/sync',
  '/commerce',
  '/seller-hub',
  '/seller-papers',
  '/sim-phone',
  '/username-lookup',
]);

/** Whether this key may open a page. The menu and the routes both use it, so they cannot disagree. */
export function canOpenPage(route: string, role: UserRole | null, allowedFeatures: readonly string[] | null): boolean {
  // Seller Hub opens with either permission, and shows only the tabs that one covers.
  const allowed = isRouteAllowed(route, allowedFeatures);
  if (!allowed && !(route === '/seller-hub' && isRouteAllowed('/seller-papers', allowedFeatures))) return false;
  // Meta Ads spends money: the API lets only the owner connect, create, start, pause or change a budget.
  if (route === '/meta-ads') return isOwnerKey(role, allowedFeatures);
  // The lookup API takes only unscoped keys (@RequireUnscopedKey), so business-scoped keys never see it.
  if (route === '/username-lookup' && allowedFeatures !== null) return false;
  return !OPERATOR_ROUTES.has(route) || role === 'admin' || role === 'operator';
}
