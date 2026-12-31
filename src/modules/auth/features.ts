import { PATH_METADATA } from '@nestjs/common/constants';

/**
 * Features a super admin can approve per API key (`ApiKey.allowedFeatures`). Each feature owns the
 * controller route prefixes below; CORE_CONTROLLER_PATHS are always reachable (sessions, messaging,
 * auth, health — still subject to role/session/business checks). A controller in neither of them is
 * denied to feature-restricted keys (fail closed); features.spec.ts wants every controller in one list.
 */
export const FEATURE_CONTROLLER_PATHS = {
  webhooks: ['webhooks', 'sessions/:sessionId/webhooks', 'webhook-test'],
  templates: ['sessions/:sessionId/templates'],
  messageStudio: ['message-studio'],
  whatsappForms: ['whatsapp-forms'],
  conversations: [
    'conversations',
    'contacts',
    'export',
    'canned-responses',
    'contact-segments',
    'assignment-rules',
    'notifications',
    'deals',
    'reminders',
  ],
  support: ['sla', 'advisor-alerts', 'feedback'],
  followup: ['followup'],
  workflows: ['workflows', 'workflows/analytics', 'ab-tests'],
  campaigns: ['campaigns', 'campaigns/analytics', 'scheduled-messages', 'consent', 'message-costs'],
  ai: ['ai'],
  aiCalling: ['ai-calling', 'ai-calling/twilio', 'ai-calling/voice', 'ai-calling/lists'],
  simPhone: ['sim-phone'],
  customerCare: ['customer-care', 'assistant'],
  salesAgent: ['sales-agent', 'sales-agent/unsubscribe'],
  googleBusiness: ['google-business', 'google', 'google/oauth'],
  library: ['library'],
  growth: ['growth', 'g'],
  socialAutomation: ['social-automation', 'social-automation/youtube'],
  commerce: ['commerce/shopify'],
  sellerHub: [
    'seller-hub',
    'seller-hub/products',
    'seller-hub/stock',
    'seller-hub/listings',
    'seller-hub/pricing',
    'seller-hub/orders',
    'seller-hub/connections',
    'seller-hub/assist',
    'seller-hub/insights',
    'seller-hub/team',
    'seller-media',
    'seller-callback',
  ],
  // Apart from sellerHub: tax and bank details, and copies of papers, are not for everyone who tracks applications.
  sellerPapers: ['seller-hub/profile', 'seller-hub/documents'],
  scraping: ['scraper'],
  integrations: ['integrations', 'sync', 'integration/instances', 'integration/plugins/:pluginId/instances', 'ingress'],
} as const satisfies Record<string, readonly string[]>;

export type FeatureId = keyof typeof FEATURE_CONTROLLER_PATHS;
export const FEATURE_IDS = Object.keys(FEATURE_CONTROLLER_PATHS) as FeatureId[];

export const CORE_CONTROLLER_PATHS = [
  'auth',
  'auth/api-keys',
  // Login accounts: login is public; managing accounts is super admin only.
  'accounts',
  'businesses',
  'sessions',
  'sessions/:sessionId',
  'sessions/:sessionId/calls',
  'sessions/:sessionId/channels',
  'sessions/:sessionId/contacts',
  'sessions/:sessionId/groups',
  'sessions/:sessionId/labels',
  'sessions/:sessionId/messages',
  'sessions/:sessionId/profile',
  'sessions/:sessionId/status',
  'stats',
  'search',
  'health',
  'docs-spec',
  'metrics',
  'infra',
  'infra/db-switch',
  'plugins',
  'settings',
  'audit',
  'cloud-api/webhook',
  'social-automation/webhook',
  'commerce/shopify/webhook',
  // Every customer must reach its wallet to recharge, whatever features it was approved for.
  'wallet',
  // Customers must be able to see why their own messages were not delivered.
  'whatsapp-logs',
  // Old phone chats a business imported; not tied to a number
  'chat-archives',
  // Ad leads, WhatsApp calling, quality alerts and invoices for the customer's own numbers.
  'wa-business',
  'provisioning',
  'platforms',
  // Every customer must be able to erase a person who asks for it, whatever features it was approved for.
  'privacy',
  // Public price list for the brochure; saving it is admin-only.
  'ai-workforce',
  // Reseller API: the service checks the key belongs to a partner, and scopes everything to it.
  'ai-workforce/partner',
  // Super admin only.
  'trials',
] as const;

/**
 * Refused to every key limited to features or pages, so to all customers. Nothing maps these to a feature: listing one
 * as core instead would open it to customer keys.
 */
export const UNRESTRICTED_ONLY_CONTROLLER_PATHS = ['username-lookup'] as const;

/**
 * Dashboard pages a super admin can approve one by one, stored in the same `ApiKey.allowedFeatures` list (page ids
 * start with "/"). A key with pages reaches only the routes of its pages plus PAGE_KEY_ROUTES: nothing else is
 * always included, not even sessions and chats. An entry is a route as declared, optionally with a method; "/*"
 * means the route itself and everything under it. features.spec.ts checks that every entry exists.
 */
export const PAGE_ROUTES = {
  '/': ['stats/*', 'GET webhooks', 'GET sessions/stats/overview', 'POST sessions/:id/stop'],
  '/sessions': [
    'sessions',
    'sessions/:id',
    'sessions/:id/start',
    'sessions/:id/stop',
    'sessions/:id/logout',
    'sessions/:id/force-kill',
    'sessions/:id/qr',
    'sessions/:id/pairing-code',
    'sessions/:id/refresh-token',
    'GET sessions/stats/overview',
    'GET sessions/:sessionId/messages/export',
  ],
  '/wallet': ['wallet/*'],
  '/chats': [
    'sessions/:id/chats/*',
    'sessions/:id/groups',
    'sessions/:sessionId/messages/*',
    'sessions/:sessionId/contacts/*',
    'sessions/:sessionId/groups/*',
    'sessions/:sessionId/labels/*',
    'sessions/:sessionId/channels/*',
    'sessions/:sessionId/status/*',
    'sessions/:sessionId/catalog/*',
    'sessions/:sessionId/calls/*',
    'search',
    'GET infra/engines/current',
    'GET canned-responses',
    'POST ai/copilot',
  ],
  '/old-chats': ['chat-archives/*'],
  '/conversations': ['conversations/*'],
  '/message-tester': [
    'POST sessions/:sessionId/messages/*',
    'GET sessions/:sessionId/messages/batches',
    'GET sessions/:sessionId/messages/batch/:batchId',
    'GET sessions/:sessionId/contacts/check/:number',
    'GET sessions/:id/groups',
    'GET sessions/:sessionId/templates',
    'GET message-studio/templates',
    'POST message-studio/templates/send',
    'POST message-studio/media',
  ],
  '/whatsapp-logs': ['whatsapp-logs/*'],
  '/wa-tools': ['wa-business/*'],
  '/notifications': ['notifications/*'],
  '/whatsapp-templates': [
    'message-studio/templates/*',
    'POST message-studio/media',
    'GET whatsapp-forms',
    'GET message-costs/delivery',
    // "Automations" of a template: small workflows made on this page.
    'workflows',
    'PUT workflows/:id',
    'POST workflows/:id/publish',
    'POST workflows/:id/disable',
  ],
  '/message-studio': ['message-studio/*'],
  '/templates': ['sessions/:sessionId/templates/*', 'POST sessions/:sessionId/messages/send-template'],
  '/canned-responses': ['canned-responses/*'],
  '/whatsapp-forms': ['whatsapp-forms/*'],
  '/wa-pricing': [],
  '/leads': ['workflows/leads/*', 'privacy/*'],
  '/sales-pipeline': ['deals/*', 'reminders/*', 'GET conversations/:id'],
  '/contact-segments': ['contact-segments/*'],
  '/sales-agent': ['sales-agent/*'],
  '/scraping': ['scraper/*'],
  '/campaigns': [
    'campaigns',
    'campaigns/:id/*',
    'scheduled-messages/*',
    'consent/*',
    'GET message-studio/templates',
    'POST message-studio/media',
  ],
  '/growth': ['growth/*', 'contacts/*'],
  '/library': ['library/*'],
  '/social-automation': ['social-automation/*', 'GET integrations'],
  '/google-business': ['google-business/*', 'google/*'],
  '/workflows': [
    'workflows',
    'workflows/:id/*',
    'workflows/runs/*',
    'workflows/agents/*',
    'workflows/presets/*',
    'workflows/test-webhook',
    'ab-tests/*',
    'google/*',
    'GET integrations',
    'GET whatsapp-forms',
    'GET message-studio/*',
    'POST message-studio/media',
    'GET sessions/:sessionId/templates',
  ],
  '/followup': ['followup/*'],
  '/assignment-rules': ['assignment-rules/*'],
  '/chatbot-training': ['ai/config', 'ai/knowledge/*', 'ai/documents/*', 'ai/chat', 'ai/models'],
  '/ai-agents': ['ai/agents/*', 'ai/voices', 'ai/voice/*', 'ai/models'],
  '/ai-calling': ['ai-calling/*'],
  '/sim-phone': ['sim-phone/*'],
  // The page picks which AI caller rings back a missed call.
  '/customer-care': ['customer-care/*', 'assistant/*', 'GET ai-calling/agents'],
  '/sla': ['sla/*'],
  '/advisor-alerts': ['advisor-alerts/*'],
  '/feedback': ['feedback/*'],
  '/message-costs': ['message-costs/*'],
  '/campaign-analytics': ['campaigns/analytics/*'],
  '/workflow-analytics': ['workflows/analytics/*'],
  '/webhooks': ['webhooks/*', 'webhook-test/*', 'sessions/:sessionId/webhooks/*', 'GET sessions/:id/chats'],
  '/integrations': ['integrations/*', 'google/*'],
  '/commerce': ['commerce/*', 'GET wallet'],
  '/seller-hub': [
    'seller-hub/platforms/*',
    'seller-hub/channels/*',
    'seller-hub/readiness',
    'seller-hub/products/*',
    'seller-hub/stock/*',
    'seller-hub/listings/*',
    'seller-hub/pricing/*',
    'seller-hub/orders/*',
    'seller-hub/connections/*',
    'seller-hub/assist/*',
    'seller-hub/insights/*',
    'seller-hub/team/*',
  ],
  // Not a page of its own: the Business details and Documents tabs of /seller-hub.
  '/seller-papers': ['seller-hub/profile/*', 'seller-hub/documents/*'],
  '/sync': ['sync/*'],
} as const satisfies Record<string, readonly string[]>;

export type PageId = keyof typeof PAGE_ROUTES;
export const PAGE_IDS = Object.keys(PAGE_ROUTES) as PageId[];

/** What every page needs: who am I, my own login, and which WhatsApp numbers I have (to pick one). */
export const PAGE_KEY_ROUTES = [
  'POST auth/validate',
  'POST accounts/logout',
  'GET accounts/me',
  'POST accounts/me/password',
  'GET sessions',
  'GET sessions/:id',
] as const;

/** The pages a key is limited to, or null when it is not limited by page (all features, or whole features). */
export function pagesOf(allowedFeatures: readonly string[] | null | undefined): string[] | null {
  const pages = (allowedFeatures ?? []).filter(f => f.startsWith('/'));
  return pages.length ? pages : null;
}

/** Whether one of the key's pages uses this route. `route` is the pattern the router matched, not the typed address. */
export function pagesReachRoute(pages: readonly string[], method: string, route: string | undefined): boolean {
  if (!route) return false;
  const path = route.replace(/^\/api(?=\/|$)/, '').replace(/^\/+|\/+$/g, '');
  const verb = method === 'HEAD' ? 'GET' : method;
  const entries = pages.flatMap((p): readonly string[] =>
    Object.hasOwn(PAGE_ROUTES, p) ? PAGE_ROUTES[p as PageId] : [],
  );
  return [...PAGE_KEY_ROUTES, ...entries].some(entry => {
    const [only, pattern] = entry.includes(' ') ? entry.split(' ') : [null, entry];
    if (only && only !== verb) return false;
    if (!pattern.endsWith('/*')) return path === pattern;
    const root = pattern.slice(0, -2);
    return path === root || path.startsWith(root + '/');
  });
}

const FEATURE_BY_PATH = new Map<string, FeatureId | 'core'>([
  ...CORE_CONTROLLER_PATHS.map(p => [p, 'core'] as const),
  ...FEATURE_IDS.flatMap(f => FEATURE_CONTROLLER_PATHS[f].map(p => [p, f] as const)),
]);

/** The feature a controller class belongs to, 'core', or undefined when it is not classified. */
export function featureOfController(controller: object): FeatureId | 'core' | undefined {
  const path = Reflect.getMetadata(PATH_METADATA, controller) as string | string[] | undefined;
  if (path === undefined) return undefined;
  const features = new Set(
    (Array.isArray(path) ? path : [path]).map(p => FEATURE_BY_PATH.get(p.replace(/^\/+|\/+$/g, ''))),
  );
  // A multi-path controller only counts when every path agrees; otherwise treat it as unclassified.
  return features.size === 1 ? [...features][0] : undefined;
}

/**
 * A customer key is a business key a super admin issued with approved features. Only these get the
 * strict tenant rules (own sessions only, never admin routes); older business keys (allowedFeatures
 * null) keep their previous behaviour so existing deployments don't break. Setting features on an old
 * key opts it in.
 */
export function isCustomerKey(key: { businessId?: string | null; allowedFeatures?: string[] | null }): boolean {
  return !!key.businessId && Array.isArray(key.allowedFeatures);
}

/** null = every feature (legacy keys and super admin); otherwise only the listed ones plus core. */
export function canUseFeature(allowedFeatures: string[] | null, feature: FeatureId | 'core' | undefined): boolean {
  if (allowedFeatures === null) return true;
  if (feature === 'core') return true;
  return feature !== undefined && allowedFeatures.includes(feature);
}
