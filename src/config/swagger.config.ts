import { DocumentBuilder, OpenAPIObject } from '@nestjs/swagger';

/**
 * Security scheme name for the API key, used both when defining the scheme and
 * when applying it as a global requirement so Swagger UI sends the header.
 */
export const API_KEY_SECURITY_SCHEME = 'X-API-Key';

/**
 * Security scheme name for the METRICS_TOKEN bearer that gates `GET /api/metrics`.
 * The endpoint is @Public() at the API-key guard and enforces the token itself, so the
 * operation carries this scheme (which overrides the document's global X-API-Key
 * requirement per OpenAPI 3) instead of the API-key one.
 */
export const METRICS_BEARER_SCHEME = 'metrics-bearer';

// Routes whose controllers are @Public() — the ApiKeyGuard skips them at runtime, but the
// global X-API-Key requirement applied below would otherwise make the spec claim they need a
// key. Mirror the @Public() decorators: add a path here when you add one there.
export const PUBLIC_PATHS = [
  '/api/health',
  '/api/health/live',
  '/api/health/ready',
  // Login with an ID and password: throttled per address, and the account locks after 5 wrong passwords.
  '/api/accounts/login',
  '/api/infra/health',
  '/api/ingress/{pluginId}/{instanceId}/{path}',
  // Google redirects the browser here after sign-in; the one-time state value is the check.
  '/api/google/oauth/callback',
  // Threads sends the browser back here (one-time state + cookie); Meta calls the other two with its own signature.
  '/api/threads-login/callback',
  '/api/threads-login/deauthorize',
  '/api/threads-login/delete',
  // Click-to-chat QR / website widget: the 8-hex ref is the only input, the redirect target is stored.
  '/api/g/{ref}',
  '/api/g/{ref}/widget.js',
  // Twilio callbacks: every request must carry Twilio's signature (or the per-call key).
  '/api/ai-calling/twilio/twiml',
  '/api/ai-calling/twilio/stream-status',
  '/api/ai-calling/twilio/status',
  // Customer AI assistant page: the unguessable link token is the only key.
  '/api/assistant/{token}',
  '/api/assistant/{token}/chat',
  '/api/assistant/{token}/voice',
  // Razorpay payment webhook: every request must carry Razorpay's HMAC signature.
  '/api/wallet/razorpay/webhook',
  // AI Workforce brochure: agent prices and plans only (no costs, no customer data).
  '/api/ai-workforce/public/catalog',
  // Unsubscribe link in sales emails: the prospect's random id in the link is the only key.
  '/api/sales-agent/unsubscribe/{id}',
  // Product photos, fetched by the marketplaces: the random name is the only key.
  '/api/seller-media/{name}',
  // The timer of a server that sleeps (its own Bearer secret), and where Etsy sends the browser back (state + cookie).
  '/api/seller-callback/tick',
  '/api/seller-callback/etsy',
  // Pairing an Android phone: the one-time code from the dashboard, valid 10 minutes, is the key.
  '/api/sim-phone/pair',
];

const HTTP_METHODS = ['get', 'post', 'put', 'delete', 'patch', 'options', 'head', 'trace', 'search'] as const;

type PathItem = Record<string, { security?: unknown } | undefined>;

/**
 * Set `security: []` on every operation of a @Public route so the published spec reflects
 * that no API key is required (an empty `security` array overrides the document's global
 * X-API-Key requirement per OpenAPI 3). Mutates and returns the document.
 */
export function exemptPublicOperations(document: OpenAPIObject): OpenAPIObject {
  for (const path of PUBLIC_PATHS) {
    const item = document.paths?.[path] as PathItem | undefined;
    if (!item) continue;
    for (const method of HTTP_METHODS) {
      const op = item[method];
      if (op) op.security = [];
    }
  }
  return document;
}

/**
 * Builds the OpenAPI document configuration for the Artha API.
 */
export function createSwaggerConfig(): Omit<OpenAPIObject, 'paths'> {
  // Source the API version from package.json so it tracks releases automatically — no manual bump, no drift.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { version } = require('../../package.json') as { version: string };
  return (
    new DocumentBuilder()
      .setTitle('Artha API')
      .setDescription('Artha WhatsApp API Gateway')
      .setVersion(version)
      .addApiKey({ type: 'apiKey', name: 'X-API-Key', in: 'header' }, API_KEY_SECURITY_SCHEME)
      // The METRICS_TOKEN bearer gates only GET /api/metrics (applied per-operation there —
      // NOT as a global requirement, since every other route uses the API key).
      .addBearerAuth(
        {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'opaque',
          description: 'METRICS_TOKEN for the GET /api/metrics scrape endpoint',
        },
        METRICS_BEARER_SCHEME,
      )
      // Apply the scheme globally so Swagger UI sends the key with every request
      // (mirrors the global ApiKeyGuard). Without this, "Authorize" is cosmetic.
      .addSecurityRequirements(API_KEY_SECURITY_SCHEME)
      .setContact('Artha', '', '')
      .addTag('provisioning', 'Tenant & API key provisioning for partner integrations')
      .addTag('platforms', 'Unified platform connections (WhatsApp Cloud, Meta, Google, Telegram)')
      .addTag('sessions', 'WhatsApp session management')
      .addTag('messages', 'Send and manage messages')
      .addTag('webhooks', 'Webhook configuration')
      .addTag('contacts', 'Contact management')
      .addTag('groups', 'Group management')
      .addTag('labels', 'Label management (WhatsApp Business)')
      .addTag('channels', 'Channel/Newsletter management')
      .addTag('catalog', 'Product catalog (WhatsApp Business)')
      .addTag('status', 'Status/Stories')
      .addTag('calls', 'Call handling')
      .addTag('profile', 'Own profile management')
      .addTag('search', 'Global message search')
      .addTag('statistics', 'Usage statistics')
      .addTag('templates', 'Message templates')
      .addTag('plugins', 'Plugin management')
      .addTag('settings', 'Application settings')
      .addTag('infrastructure', 'Infrastructure & datastore management')
      .addTag('integration', 'Integration Fabric (provider webhooks & instances)')
      .addTag('auth', 'API key management')
      .addTag('audit', 'Audit log')
      .addTag('metrics', 'Prometheus metrics')
      .addTag('health', 'Health check endpoints')
      // Templated server: defaults to the out-of-box local instance, and the {host}/{port}
      // variables keep Swagger UI "Try it" usable on real deployments (a hardcoded
      // localhost URL would break Try-it for anyone serving elsewhere). Static consumers
      // of the spec (the docs site) also get a concrete base URL to display.
      .addServer('http://{host}:{port}', 'Artha instance', {
        host: { default: 'localhost' },
        port: { default: '2785', description: 'PORT env var' },
      })
      .build()
  );
}
