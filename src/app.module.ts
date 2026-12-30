import { Module, DynamicModule, Type } from '@nestjs/common';
import { ServeStaticModule } from '@nestjs/serve-static';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { isMainPostgres } from './common/utils/column-types';
import * as fs from 'fs';
import * as path from 'path';
import type { ServerResponse } from 'http';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ThrottlerModule } from '@nestjs/throttler';
import { RedisThrottlerStorage } from './common/throttler/redis-throttler.storage';
import { createThrottlerRedisClient } from './common/throttler/throttler-redis.client';
import configuration from './config/configuration';
import { validateEnv } from './config/env.validation';
import { SessionModule } from './modules/session/session.module';
import { MessageModule } from './modules/message/message.module';
import { TemplateModule } from './modules/template/template.module';
import { WebhookModule } from './modules/webhook/webhook.module';
import { HealthModule } from './modules/health/health.module';
import { AuthModule } from './modules/auth/auth.module';
import { AuditModule } from './modules/audit/audit.module';
import { EngineModule } from './engine/engine.module';
import { LoggerModule } from './common/services/logger.module';
import { SettingsModule } from './modules/settings/settings.module';
import { InfraModule } from './modules/infra/infra.module';
import { EventsModule } from './modules/events/events.module';
import { ContactModule } from './modules/contact/contact.module';
import { GroupModule } from './modules/group/group.module';
import { ProfileModule } from './modules/profile/profile.module';
import { CallModule } from './modules/call/call.module';
import { LabelModule } from './modules/label/label.module';
import { ChannelModule } from './modules/channel/channel.module';
import { CacheModule } from './common/cache';
import { StorageModule } from './common/storage/storage.module';
import { StatsModule } from './modules/stats/stats.module';
import { MetricsModule } from './modules/metrics/metrics.module';
import { DocsModule } from './modules/docs/docs.module';
import { StatusModule } from './modules/status/status.module';
import { StatusStoreModule } from './modules/status-store/status-store.module';
import { CatalogModule } from './modules/catalog/catalog.module';
import { HooksModule } from './core/hooks';
import { PluginsModule } from './core/plugins';
import { PluginsApiModule } from './modules/plugins/plugins.module';
import { AgentToolsModule } from './core/agent-tools/agent-tools.module';
import { IntegrationModule } from './modules/integration/integration.module';
import { SearchModule } from './modules/search/search.module';
import { CloudApiWebhookModule } from './modules/cloud-api-webhook/cloud-api-webhook.module';
import { BusinessModule } from './modules/business/business.module';
import { ConversationModule } from './modules/conversation/conversation.module';
import { WorkflowModule } from './modules/workflow/workflow.module';
import { AiModule } from './modules/ai/ai.module';
import { CampaignModule } from './modules/campaign/campaign.module';
import { AiCallingModule } from './modules/ai-calling/ai-calling.module';
import { MessageStudioModule } from './modules/message-studio/message-studio.module';
import { WhatsAppFormModule } from './modules/whatsapp-form/whatsapp-form.module';
import { UsernameLookupModule } from './modules/username-lookup/username-lookup.module';
import { IntegrationModule as IntegrationsModule } from './modules/integrations/integration.module';
import { SalesAgentModule } from './modules/sales-agent/sales-agent.module';
import { GoogleBusinessModule } from './modules/google-business/google-business.module';
import { LibraryModule } from './modules/library/library.module';
import { CustomerCareModule } from './modules/customer-care/customer-care.module';
import { PrivacyModule } from './modules/privacy/privacy.module';
import { GrowthModule } from './modules/growth/growth.module';
import { SocialAutomationModule } from './modules/social-automation/social-automation.module';
import { ScraperModule } from './modules/scraper/scraper.module';
import { CommerceModule } from './modules/commerce/commerce.module';
import { SellerHubModule } from './modules/seller-hub/seller-hub.module';
import { AiWorkforceModule } from './modules/ai-workforce/ai-workforce.module';
import { TrialModule } from './modules/trial/trial.module';
import { MessageCostsModule } from './modules/message-costs/message-costs.module';
import { WalletModule } from './modules/wallet/wallet.module';
import { WhatsAppLogsModule } from './modules/whatsapp-logs/whatsapp-logs.module';
import { ChatArchiveModule } from './modules/chat-archive/chat-archive.module';
import { SimPhoneModule } from './modules/sim-phone/sim-phone.module';
import { WaBusinessModule } from './modules/wa-business/wa-business.module';
import { ProvisioningModule } from './modules/provisioning/provisioning.module';
import { PlatformsModule } from './modules/platforms/platforms.module';

// Only import QueueModule if explicitly enabled to avoid Redis connection errors
const queueModules: Array<Type | DynamicModule> = [];
if (process.env.QUEUE_ENABLED === 'true') {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const queueModule = require('./modules/queue/queue.module') as {
    QueueModule: Type;
  };
  queueModules.push(queueModule.QueueModule);
}

// Global message search. Opt-out via SEARCH_ENABLED=false: the module (route + provider + registry)
// is absent entirely — zero footprint, no DI wiring. Mirrors the queueModules/MCP conditional shape so
// an opt-out deployment never even loads the search providers. Default is ON for zero-config first boot.
const searchModules: Array<Type | DynamicModule> = [];
if (process.env.SEARCH_ENABLED !== 'false') {
  searchModules.push(SearchModule);
}

// Autonomous sales agent (Harvey port). Opt-out via SALES_AGENT_ENABLED=false; its email channel alone
// via SALES_AGENT_EMAIL_ENABLED=false (see sales-agent.module.ts). Its tables exist either way.
const salesAgentModules: Array<Type | DynamicModule> = [];
if (process.env.SALES_AGENT_ENABLED !== 'false') {
  salesAgentModules.push(SalesAgentModule.register());
}

// Google Business Profile reviews/replies/posts. Opt-out via GOOGLE_BUSINESS_ENABLED=false; its tables exist either way.
const googleBusinessModules: Array<Type | DynamicModule> = [];
if (process.env.GOOGLE_BUSINESS_ENABLED !== 'false') {
  googleBusinessModules.push(GoogleBusinessModule);
}

// Only mount the MCP server if explicitly enabled to avoid startup cost and
// the SDK import (which pulls in @modelcontextprotocol/sdk) in non-MCP deployments.
const mcpModules: Array<Type | DynamicModule> = [];
if (process.env.MCP_ENABLED === 'true') {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { McpModule } = require('./modules/mcp/mcp.module') as typeof import('./modules/mcp/mcp.module');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { version } = require('../package.json') as { version: string };
  mcpModules.push(
    McpModule.forRoot({
      basePath: '/mcp',
      serverInfo: { name: 'openwa', version },
    }),
  );
}

// Serve the bundled dashboard SPA from this same NestJS process/port when a build is
// present (the production image copies dashboard/dist in). In local dev the build is
// absent, so this stays inert and the Vite dev server (:2886) handles the UI. Opt out
// explicitly with SERVE_DASHBOARD=false. The path + flags are exported so main.ts can
// log a clear status line (served / disabled / build missing) at startup.
export const DASHBOARD_DIST = path.resolve(__dirname, '..', 'dashboard', 'dist');
export const dashboardServingEnabled = process.env.SERVE_DASHBOARD !== 'false';
export const dashboardBuildPresent = fs.existsSync(path.join(DASHBOARD_DIST, 'index.html'));

const serveStaticModules: Array<Type | DynamicModule> = [];
if (dashboardServingEnabled && dashboardBuildPresent) {
  serveStaticModules.push(
    ServeStaticModule.forRoot({
      rootPath: DASHBOARD_DIST,
      // Let Nest own these so unknown API/socket routes return real 404s/JSON rather
      // than the SPA index.html fallback (Express 5 / path-to-regexp v8 wildcard syntax).
      exclude: ['/api/{*splat}', '/socket.io/{*splat}', '/mcp', '/mcp/{*splat}'],
      // Disable this module's OWN catch-all SPA fallback. main.ts already serves dashboard
      // documents (it injects the per-response CSP nonce, which is why it must own them), and
      // that handler is correctly narrow: it skips /assets and only answers extensionless paths
      // or explicit text/html navigations. The built-in fallback here is not narrow — it answers
      // EVERY unmatched GET with index.html, so a mistyped `<script src>` came back 200 HTML and
      // the browser reported a JavaScript parse error instead of the real 404, hiding broken
      // builds behind a confusing symptom. It is also outright broken when the install path
      // contains a dot-segment (~/.openwa, a checkout under ~/.cache): it sends the index by
      // ABSOLUTE path and Express's `send` refuses dot-segments, 404ing every client-side route.
      // Turning it off fixes both, and makes behaviour identical on either path shape.
      // ServeStaticModule has no explicit off switch, so this is a renderPath literal that no
      // real request can match.
      renderPath: '/__openwa_spa_fallback_owned_by_main_ts__',
      // Vite content-hashes every file under assets/, so a changed file always gets a new URL: browsers
      // can keep these forever instead of re-validating each chunk on every visit. index.html stays
      // no-store (main.ts), so new deploys are still picked up immediately.
      serveStaticOptions: {
        setHeaders: (res: ServerResponse, filePath: string) => {
          if (filePath.startsWith(path.join(DASHBOARD_DIST, 'assets') + path.sep)) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          }
        },
      },
    }),
  );
}

@Module({
  imports: [
    // Configuration
    ConfigModule.forRoot({
      isGlobal: true,
      load: [configuration],
      validate: validateEnv,
    }),

    // Main Database (always SQLite - boot config)
    TypeOrmModule.forRootAsync({
      name: 'main',
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => {
        // Default ON for zero-config first boot. When disabled
        // (MAIN_DATABASE_SYNCHRONIZE=false), the main-owned migrations create the
        // api_keys/audit_logs schema instead — never both at once.
        const synchronize = configService.get<boolean>('database.synchronize', true);
        const mainEntities = [
          __dirname + '/modules/auth/**/*.entity{.ts,.js}',
          __dirname + '/modules/audit/**/*.entity{.ts,.js}',
        ];
        // Opt-in (MAIN_DATABASE_TYPE=postgres): keep api_keys/audit_logs in the data Postgres so they
        // survive hosts that wipe ./data on restart (Render). Two small tables, so synchronize manages
        // them; the main migrations are SQLite-only and are not run here.
        if (isMainPostgres()) {
          const schema = configService.get<string>('dataDatabase.schema', 'public');
          return {
            name: 'main',
            type: 'postgres' as const,
            schema,
            host: configService.get<string>('dataDatabase.host'),
            port: configService.get<number>('dataDatabase.port'),
            username: configService.get<string>('dataDatabase.username'),
            password: configService.get<string>('dataDatabase.password'),
            database: configService.get<string>('dataDatabase.name', 'openwa'),
            ssl: configService.get<boolean>('dataDatabase.ssl', false)
              ? {
                  rejectUnauthorized: configService.get<boolean>('dataDatabase.sslRejectUnauthorized', true),
                  ca: configService.get<string>('dataDatabase.sslCa'),
                }
              : false,
            entities: mainEntities,
            synchronize: true,
            migrationsRun: false,
            logging: configService.get<boolean>('database.logging', false),
            extra: {
              max: 3,
              ...(schema && schema !== 'public' ? { options: `-c search_path=${schema},public` } : {}),
            },
          };
        }
        return {
          name: 'main',
          type: 'better-sqlite3' as const,
          database: configService.get<string>('database.database', './data/main.sqlite'),
          entities: mainEntities,
          // Dedicated migrations dir for the main connection only (must NOT run the
          // data-connection migrations, which target session/webhook/message tables).
          migrations: [__dirname + '/database/migrations-main/*{.ts,.js}'],
          synchronize,
          migrationsRun: !synchronize,
          logging: configService.get<boolean>('database.logging', false),
          // Same pragmas as the data connection: audit rows are written per request here.
          prepareDatabase: (db: { pragma: (sql: string) => unknown }) => {
            db.pragma('journal_mode = WAL');
            db.pragma('synchronous = NORMAL');
          },
        };
      },
    }),

    // Data Storage Database (pluggable - user data)
    TypeOrmModule.forRootAsync({
      name: 'data',
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => {
        const dbType = configService.get<'sqlite' | 'postgres'>('dataDatabase.type', 'sqlite');
        const baseConfig = {
          entities: [
            __dirname + '/modules/session/**/*.entity{.ts,.js}',
            __dirname + '/modules/webhook/**/*.entity{.ts,.js}',
            __dirname + '/modules/message/**/*.entity{.ts,.js}',
            __dirname + '/modules/template/**/*.entity{.ts,.js}',
            __dirname + '/engine/**/*.entity{.ts,.js}',
            __dirname + '/modules/integration/**/*.entity{.ts,.js}',
            __dirname + '/modules/status-store/**/*.entity{.ts,.js}',
            __dirname + '/modules/business/**/*.entity{.ts,.js}',
            __dirname + '/modules/conversation/**/*.entity{.ts,.js}',
            __dirname + '/modules/workflow/**/*.entity{.ts,.js}',
            __dirname + '/modules/ai/**/*.entity{.ts,.js}',
            __dirname + '/modules/campaign/**/*.entity{.ts,.js}',
            __dirname + '/modules/integrations/**/*.entity{.ts,.js}',
            __dirname + '/modules/ai-calling/**/*.entity{.ts,.js}',
            __dirname + '/modules/message-studio/**/*.entity{.ts,.js}',
            __dirname + '/modules/whatsapp-form/**/*.entity{.ts,.js}',
            __dirname + '/modules/sales-agent/**/*.entity{.ts,.js}',
            __dirname + '/modules/google-business/**/*.entity{.ts,.js}',
            __dirname + '/modules/library/**/*.entity{.ts,.js}',
            __dirname + '/modules/customer-care/**/*.entity{.ts,.js}',
            __dirname + '/modules/growth/**/*.entity{.ts,.js}',
            __dirname + '/modules/social-automation/**/*.entity{.ts,.js}',
            __dirname + '/modules/scraper/**/*.entity{.ts,.js}',
            __dirname + '/modules/commerce/**/*.entity{.ts,.js}',
            __dirname + '/modules/ai-workforce/**/*.entity{.ts,.js}',
            __dirname + '/modules/message-costs/**/*.entity{.ts,.js}',
            __dirname + '/modules/wallet/**/*.entity{.ts,.js}',
            __dirname + '/modules/whatsapp-logs/**/*.entity{.ts,.js}',
            __dirname + '/modules/chat-archive/**/*.entity{.ts,.js}',
            __dirname + '/modules/sim-phone/**/*.entity{.ts,.js}',
            __dirname + '/modules/wa-business/**/*.entity{.ts,.js}',
            __dirname + '/modules/seller-hub/**/*.entity{.ts,.js}',
          ],
          migrations: [__dirname + '/database/migrations/*{.ts,.js}'],
          logging: configService.get<boolean>('dataDatabase.logging', false),
        };

        if (dbType === 'postgres') {
          // Schema selection: 'public' (default) is a no-op vs the historical behavior. A non-public
          // schema additionally sets the session search_path via pg's startup `options` parameter so
          // the project's RAW, unqualified migration SQL (CREATE TABLE "x"..., ALTER TABLE "y"...)
          // resolves to the configured schema — TypeORM's `schema` option alone does NOT set
          // search_path, so without this raw DDL would land in `public` while the migration ledger
          // lands in the configured schema.
          const schema = configService.get<string>('dataDatabase.schema', 'public');
          const useCustomSearchPath = schema && schema !== 'public';
          return {
            ...baseConfig,
            name: 'data',
            type: 'postgres' as const,
            schema,
            host: configService.get<string>('dataDatabase.host'),
            port: configService.get<number>('dataDatabase.port'),
            username: configService.get<string>('dataDatabase.username'),
            password: configService.get<string>('dataDatabase.password'),
            database: configService.get<string>('dataDatabase.name', 'openwa'),

            ssl: configService.get<boolean>('dataDatabase.ssl', false)
              ? {
                  rejectUnauthorized: configService.get<boolean>('dataDatabase.sslRejectUnauthorized', true),
                  ca: configService.get<string>('dataDatabase.sslCa'),
                }
              : false,

            // Never auto-sync Postgres in production; rely on migrations.
            synchronize: configService.get<boolean>('dataDatabase.synchronize', false),
            migrationsRun: true,
            retryAttempts: 10,
            retryDelay: Math.floor(3000 + Math.random() * 2000),
            extra: {
              max: configService.get<number>('dataDatabase.poolSize', 10),
              // Runtime query/pool timeouts so a stuck query or saturated pool fails fast instead of
              // hanging requests. statement_timeout bounds live runtime queries; the boot migrations
              // (migrationsRun above) reset it to 0 per-transaction via SET LOCAL, so a long
              // CREATE INDEX / backfill at boot is never aborted by it.
              statement_timeout: configService.get<number>('dataDatabase.statementTimeoutMs', 30000),
              idleTimeoutMillis: configService.get<number>('dataDatabase.idleTimeoutMs', 30000),
              connectionTimeoutMillis: configService.get<number>('dataDatabase.connectionTimeoutMs', 10000),
              // Only set for a non-public schema (see above). `<schema>,public` keeps public on the
              // path so pg_catalog + any public helpers still resolve; the configured schema wins.
              ...(useCustomSearchPath ? { options: `-c search_path=${schema},public` } : {}),
            },
          };
        }

        // SQLite data DB: schema is MIGRATION-managed by default (DATABASE_SYNCHRONIZE unset/false),
        // matching configuration.ts and .env.example ("Set false in production"). Set
        // DATABASE_SYNCHRONIZE=true for zero-config synchronize instead. Computed once: the resolved
        // value is always a boolean, so a get(..., true) fallback would never fire (and would be a trap).
        const synchronize = configService.get<boolean>('dataDatabase.synchronize', false);
        return {
          ...baseConfig,
          name: 'data',
          type: 'better-sqlite3' as const,
          database: configService.get<string>('dataDatabase.database', './data/openwa.sqlite'),
          synchronize,
          migrationsRun: !synchronize,
          // WAL lets reads run during writes and NORMAL skips an fsync per commit (still crash-safe
          // for the app; only an OS/power loss can drop the last few commits). Big win for chat bursts.
          prepareDatabase: (db: { pragma: (sql: string) => unknown }) => {
            db.pragma('journal_mode = WAL');
            db.pragma('synchronous = NORMAL');
          },
        };
      },
    }),

    // Rate limiting. When REDIS_ENABLED, the hit-count storage moves to Redis so limits aggregate
    // across replicas; otherwise the default in-memory (per-process) storage is used. Default off —
    // a single-node deployment gains nothing from Redis storage, and it adds a connection dep.
    ThrottlerModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => {
        const throttlers = [
          {
            name: 'short',
            ttl: configService.get<number>('api.rateLimit.shortTtl', 1000),
            limit: configService.get<number>('api.rateLimit.shortLimit', 50),
          },
          {
            name: 'medium',
            ttl: configService.get<number>('api.rateLimit.mediumTtl', 60000),
            limit: configService.get<number>('api.rateLimit.mediumLimit', 1200),
          },
          {
            name: 'long',
            ttl: configService.get<number>('api.rateLimit.longTtl', 3600000),
            limit: configService.get<number>('api.rateLimit.longLimit', 30000),
          },
        ];
        // Fail-open on Redis error (see RedisThrottlerStorage), so a Redis outage never blocks the
        // API. The client is built fail-fast (see throttler-redis.client.ts) so that fail-open
        // engages immediately instead of after a queue/timeout stall per request.
        const redisStorage =
          process.env.REDIS_ENABLED === 'true'
            ? new RedisThrottlerStorage(createThrottlerRedisClient(configService))
            : undefined;
        return { throttlers, ...(redisStorage ? { storage: redisStorage } : {}) };
      },
    }),

    // Core modules
    HooksModule, // Global hook system for plugin integration
    PluginsModule, // Global plugin system
    LoggerModule,
    CacheModule,
    StorageModule,
    AuditModule,
    EventsModule, // WebSocket real-time events
    ...queueModules,
    AuthModule,
    EngineModule,
    SessionModule,
    MessageModule,
    TemplateModule,
    WebhookModule,
    HealthModule,
    DocsModule, // Per-key API reference behind /api/docs
    SettingsModule,
    InfraModule,
    ContactModule,
    GroupModule,
    ProfileModule, // Own-profile API (name / status / picture)
    CallModule, // Incoming-call API (reject a ringing call)
    LabelModule, // Phase 3: Labels Management
    ChannelModule, // Phase 3: Channels/Newsletter
    StatsModule, // Phase 3: Statistics Dashboard
    MetricsModule, // Prometheus /api/metrics
    StatusModule, // Phase 3: Status/Stories API
    StatusStoreModule, // Phase 3: inbound status/story TTL store (24h purge + media persistence)
    CatalogModule, // Phase 3: Catalog API (WhatsApp Business)
    PluginsApiModule, // Phase 5: Plugins API
    AgentToolsModule, // Agent-invocable tool registry (protocol-neutral)
    IntegrationModule, // Integration Fabric: @Public provider-webhook ingress + fast-ack pipeline
    BusinessModule, // Multi-tenant business isolation
    ConversationModule, // Phase 6: Shared inbox — conversations + contacts
    WorkflowModule, // Phase 7: Deterministic workflow engine
    AiModule, // Phase 8: AI chatbot and knowledge base
    CampaignModule, // Phase 9: Scheduled messages, campaigns, consent
    AiCallingModule, // AI voice calls to leads (Twilio + Sarvam + Groq)
    MessageStudioModule, // Visual WhatsApp message builder, product catalog, test sends
    WhatsAppFormModule, // WhatsApp Forms: visual builder for Meta WhatsApp Flows
    UsernameLookupModule, // Username existence check on priority platforms (tools/sherlock)
    IntegrationsModule, // CRM, e-commerce, and calendar integration stubs
    CloudApiWebhookModule, // Official WhatsApp Cloud API webhook receiver
    ...searchModules, // Global message search (opt-out via SEARCH_ENABLED=false; default ON)
    ...salesAgentModules, // Sales agent: prospecting + WhatsApp/email outreach (opt-out via SALES_AGENT_ENABLED=false)
    ...googleBusinessModules, // Google Business Profile: review replies, alerts, review requests, posts
    LibraryModule, // Library: reusable posts, scheduled/recurring WhatsApp Status posts and messages
    CustomerCareModule, // Missed-call WhatsApp + AI call follow-up, and the WhatsApp → web AI assistant link
    PrivacyModule, // Erases everything stored about one person
    GrowthModule, // Growth: QR/widget links, greetings, owner summary, compliance, voice-note actions
    WhatsAppLogsModule, // message logs: every Cloud API send and webhook, plus the delivery health check
    ChatArchiveModule, // imported old WhatsApp phone-app chat exports
    SimPhoneModule, // calls and SMS through a paired Android phone's own SIM
    WaBusinessModule, // Click-to-WhatsApp ad leads, WhatsApp calling, quality alerts, invoices
    WalletModule, // customer prepaid wallets: Razorpay recharge, per-message charges
    MessageCostsModule, // WhatsApp message costs from Meta pricing on status webhooks
    SocialAutomationModule,
    // Scraping section (opt-out via SCRAPER_ENABLED=false). Its tables exist either way.
    ...(process.env.SCRAPER_ENABLED !== 'false' ? [ScraperModule] : []),
    CommerceModule, // Shopify: store connection, catalog sync, abandoned-cart WhatsApp reminders // Instagram & Facebook: scheduled posts, comment auto-reply/like/DM via Meta webhook
    SellerHubModule, // Seller Hub: marketplace list and each business's applications
    AiWorkforceModule, // AI Workforce: editable price list for the agents sold to customers
    TrialModule, // Trials: a key for chosen pages in a new empty workspace that closes by itself
    ProvisioningModule, // Multi-tenant provisioning API for partner integrations
    PlatformsModule, // Unified platform connection API (WhatsApp Cloud, Meta, Google)
    ...mcpModules, // MCP Streamable-HTTP server (opt-in via MCP_ENABLED=true)
    ...serveStaticModules, // Bundled dashboard SPA (production single-port setup)
  ],
})
export class AppModule {}
