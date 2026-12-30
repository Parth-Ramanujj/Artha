import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Subject } from 'rxjs';
import { In, LessThanOrEqual, Like, MoreThan, Not, Repository } from 'typeorm';
import { MessageService } from '../message/message.service';
import { StudioProduct } from '../message-studio/entities/studio-product.entity';
import { EngineType, Session } from '../session/entities/session.entity';
import { CampaignService } from '../campaign/campaign.service';
import { CampaignMetaTemplate, metaTemplateComponents, readMetaTemplate } from '../campaign/campaign-meta-template';
import type { SalesSchedule } from '../sales-agent/entities/sales-agent.entity';
import { inQuietHours, isTimezone, phoneToChatId } from '../sales-agent/sales-rules';
import { isUniqueConstraintError } from '../../common/utils/unique-constraint.util';
import { ShopifyCheckout, ShopifyStore } from './entities/shopify.entity';
import { ConnectShopifyDto, ShopifyRecoveryDto } from './dto/shopify.dto';
import {
  DEFAULT_TEMPLATE,
  normalizeShopDomain,
  parseCheckout,
  parseOrder,
  renderRecovery,
  shopifyClientToken,
  shopifyGraphql,
  shopifyHmacValid,
  WEBHOOK_TOPICS,
  type ShopifyOrder,
} from './shopify.api';

const TICK_MS = 60_000;
const DUE_BATCH = 50;
/** A reminder that could not go out within a day (recovery off, number disconnected) is dropped, not sent late. */
const MAX_LATE_MS = 24 * 60 * 60_000;
const MAX_RETRY_ATTEMPTS = 12;
// shortcut: catalog sync reads at most 40 pages of 50 (2,000 products); page further if stores get bigger.
const MAX_PRODUCT_PAGES = 40;
/** The SKU a synced product has here: this and its Shopify product id. */
export const SKU_PREFIX = 'shopify-';

const errMsg = (err: unknown) => (err instanceof Error ? err.message : String(err));
const money = (amount: number, currency: string) => `${currency} ${amount.toFixed(2)}`;

const TRANSIENT_SEND_ERROR_RE =
  /not connected|not active|start the session first|disconnected|offline|econnrefused|econnreset|etimedout|enotfound|eai_again|fetch failed|network|socket|timeout|aborted|service unavailable|http 5\d\d|130429|rate limit|temporarily/i;

function isTransientSendError(err: unknown): boolean {
  const msg = errMsg(err);
  if (/graph api error/i.test(msg) && !/130429|rate limit|temporarily/i.test(msg)) return false;
  return TRANSIENT_SEND_ERROR_RE.test(msg);
}

function fillCartPlaceholders(
  raw: string,
  v: { firstName: string | null; checkoutUrl: string | null; total: string; discountCode: string },
): string {
  return raw
    .replace(/\{\{\s*first_name\s*\}\}/gi, () => v.firstName || 'there')
    .replace(/\{\{\s*name\s*\}\}/gi, () => v.firstName || 'there')
    .replace(/\{\{\s*checkout_url\s*\}\}/gi, () => v.checkoutUrl || '')
    .replace(/\{\{\s*total\s*\}\}/gi, () => v.total)
    .replace(/\{\{\s*discount_code\s*\}\}/gi, () => v.discountCode || '');
}

function buildCartTemplatePayload(
  tpl: CampaignMetaTemplate,
  v: { firstName: string | null; checkoutUrl: string | null; total: string; discountCode: string },
) {
  const filled: CampaignMetaTemplate = {
    ...tpl,
    bodyParams: tpl.bodyParams.map(p => fillCartPlaceholders(p, v)),
    ...(tpl.headerParam ? { headerParam: fillCartPlaceholders(tpl.headerParam, v) } : {}),
    ...(tpl.couponCode ? { couponCode: fillCartPlaceholders(tpl.couponCode, v) } : {}),
  };
  const components = metaTemplateComponents(filled, v.firstName);
  const vars = {
    first_name: v.firstName || 'there',
    checkout_url: v.checkoutUrl || '',
    total: v.total,
    discount_code: v.discountCode || '',
  };
  return {
    templateName: tpl.name,
    language: tpl.language,
    ...(components ? { components } : { vars }),
  };
}

interface ProductNode {
  id: string;
  title: string;
  handle: string;
  onlineStoreUrl: string | null;
  featuredMedia: { preview?: { image?: { url?: string } | null } | null } | null;
  priceRangeV2: { minVariantPrice: { amount: string; currencyCode: string } };
}

@Injectable()
export class ShopifyService implements OnModuleInit, OnModuleDestroy {
  /** Each new order of a store, before the cart recovery looks at it. The Seller Hub listens. */
  readonly ordered = new Subject<{ businessId: string; order: ShopifyOrder }>();
  private readonly logger = new Logger(ShopifyService.name);
  private timer?: NodeJS.Timeout;
  private ticking = false;
  // shortcut: client-credential tokens are cached in memory (one API instance); a restart just fetches new ones.
  private readonly tokens = new Map<string, { token: string; expiresAt: number }>();

  constructor(
    @InjectRepository(ShopifyStore, 'data') private readonly stores: Repository<ShopifyStore>,
    @InjectRepository(ShopifyCheckout, 'data') private readonly checkouts: Repository<ShopifyCheckout>,
    @InjectRepository(StudioProduct, 'data') private readonly products: Repository<StudioProduct>,
    @InjectRepository(Session, 'data') private readonly sessions: Repository<Session>,
    private readonly messages: MessageService,
    // Required, not @Optional: without it the STOP check would be skipped silently.
    private readonly campaigns: CampaignService,
  ) {}

  onModuleInit() {
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  // ── connection ──

  private withSecrets() {
    return this.stores.createQueryBuilder('s').addSelect('s.clientSecret').addSelect('s.legacyToken');
  }

  private async storeFor(businessId: string, secrets = false): Promise<ShopifyStore> {
    const store = secrets
      ? await this.withSecrets().where('s.businessId = :businessId', { businessId }).getOne()
      : await this.stores.findOne({ where: { businessId } });
    if (!store) throw new NotFoundException('Connect your Shopify store first');
    return store;
  }

  private async token(store: ShopifyStore): Promise<string> {
    if (store.legacyToken) return store.legacyToken;
    const cached = this.tokens.get(store.shopDomain);
    if (cached && cached.expiresAt - Date.now() > 5 * 60_000) return cached.token;
    const fresh = await shopifyClientToken(store.shopDomain, store.clientId, store.clientSecret);
    this.tokens.set(store.shopDomain, fresh);
    return fresh.token;
  }

  private async gql<T>(store: ShopifyStore, query: string, variables?: Record<string, unknown>): Promise<T> {
    return shopifyGraphql<T>(store.shopDomain, await this.token(store), query, variables);
  }

  /** Checks the app keys against the store, saves them, and subscribes the store's webhooks. */
  async connect(businessId: string, dto: ConnectShopifyDto, publicOrigin: string) {
    const shopDomain = normalizeShopDomain(dto.shopDomain);
    if (!shopDomain) throw new BadRequestException('Enter the store address, e.g. my-shop.myshopify.com');
    const other = await this.stores.findOne({ where: { shopDomain } });
    if (other && other.businessId !== businessId) {
      throw new ConflictException('This Shopify store is already connected to another business');
    }
    const existing = await this.withSecrets().where('s.businessId = :businessId', { businessId }).getOne();
    const store = this.stores.create({
      ...(existing ?? {}),
      businessId,
      shopDomain,
      clientId: dto.clientId.trim(),
      // Editing the connection without retyping the secret or legacy token keeps the saved ones.
      clientSecret: dto.clientSecret?.trim() || existing?.clientSecret || '',
      legacyToken: dto.clearAccessToken ? null : dto.accessToken?.trim() || existing?.legacyToken || null,
      messageTemplate: existing?.messageTemplate || DEFAULT_TEMPLATE,
      recoveryCooldownHours: existing?.recoveryCooldownHours ?? 24,
      quietHoursEnabled: existing?.quietHoursEnabled ?? true,
      quietStart: existing?.quietStart ?? '21:00',
      quietEnd: existing?.quietEnd ?? '09:00',
      timezone: existing?.timezone ?? 'Asia/Kolkata',
    });
    if (!store.clientSecret) throw new BadRequestException('Enter the app’s client secret');
    this.tokens.delete(shopDomain);

    let shop: { name: string; currencyCode: string };
    try {
      shop = (await this.gql<{ shop: { name: string; currencyCode: string } }>(store, '{ shop { name currencyCode } }'))
        .shop;
    } catch (err) {
      throw new BadRequestException(`Shopify did not accept these details: ${errMsg(err)}`);
    }
    store.shopName = shop.name;
    store.currency = shop.currencyCode;
    store.status = 'connected';
    store.lastError = null;
    store.webhooks = await this.subscribeWebhooks(store, publicOrigin);
    await this.stores.save(store);
    return this.overview(businessId, publicOrigin);
  }

  /** The URL Shopify delivers to; needs a public https address. */
  webhookUrl(publicOrigin: string): string | null {
    const base = (process.env.BASE_URL || publicOrigin || '').trim().replace(/\/+$/, '');
    return /^https:\/\//i.test(base) ? `${base}/api/commerce/shopify/webhook` : null;
  }

  private async subscribeWebhooks(store: ShopifyStore, publicOrigin: string): Promise<Record<string, string>> {
    const uri = this.webhookUrl(publicOrigin);
    const result: Record<string, string> = {};
    for (const topic of WEBHOOK_TOPICS) {
      if (!uri) {
        result[topic] = 'Needs a public https address (set BASE_URL on the server)';
        continue;
      }
      try {
        const res = await this.gql<{
          webhookSubscriptionCreate: { userErrors: Array<{ message: string }> };
        }>(
          store,
          `mutation($topic: WebhookSubscriptionTopic!, $sub: WebhookSubscriptionInput!) {
            webhookSubscriptionCreate(topic: $topic, webhookSubscription: $sub) { userErrors { field message } }
          }`,
          { topic, sub: { uri, format: 'JSON' } },
        );
        const errors = res.webhookSubscriptionCreate.userErrors.map(e => e.message);
        // Connecting again finds the subscription already there.
        result[topic] = errors.length === 0 || errors.every(e => /taken|exists/i.test(e)) ? 'ok' : errors.join('; ');
      } catch (err) {
        result[topic] = errMsg(err);
      }
    }
    return result;
  }

  async disconnect(businessId: string): Promise<void> {
    const store = await this.storeFor(businessId, true);
    try {
      const subs = await this.gql<{
        webhookSubscriptions: {
          nodes: Array<{ id: string; endpoint?: { callbackUrl?: string | null } | null }>;
        };
      }>(
        store,
        `{ webhookSubscriptions(first: 25) { nodes { id endpoint { ... on WebhookHttpEndpoint { callbackUrl } } } } }`,
      );
      for (const sub of subs?.webhookSubscriptions?.nodes ?? []) {
        const url = sub.endpoint?.callbackUrl ?? '';
        if (url.includes('/api/commerce/shopify/webhook')) {
          await this.gql(
            store,
            `mutation($id: ID!) { webhookSubscriptionDelete(id: $id) { deletedWebhookSubscriptionId } }`,
            { id: sub.id },
          ).catch(() => undefined);
        }
      }
    } catch {
      // Best-effort cleanup at Shopify; local disconnect still proceeds.
    }
    this.tokens.delete(store.shopDomain);
    await this.stores.delete(store.id);
  }

  // ── overview ──

  async overview(businessId: string, publicOrigin = '') {
    const store = await this.stores.findOne({ where: { businessId } });
    const webhookUrl = this.webhookUrl(publicOrigin);
    if (!store) return { connected: false as const, webhookUrl, defaultTemplate: DEFAULT_TEMPLATE };
    const count = (status: ShopifyCheckout['status'][]) =>
      this.checkouts.count({ where: { businessId, status: In(status) } });
    const recovered = await this.checkouts.find({
      where: { businessId, status: 'recovered' },
      select: { id: true, orderTotal: true, currency: true },
    });
    const storeCurrency = (store.currency || 'INR').toUpperCase();
    const minorByCurrency = new Map<string, number>();
    for (const c of recovered) {
      const cur = (c.currency || storeCurrency).toUpperCase();
      minorByCurrency.set(cur, (minorByCurrency.get(cur) ?? 0) + Math.round((c.orderTotal || 0) * 100));
    }
    const recoveredByCurrency = Object.fromEntries(
      [...minorByCurrency.entries()].map(([cur, minor]) => [cur, minor / 100]),
    );
    return {
      connected: true as const,
      webhookUrl,
      defaultTemplate: DEFAULT_TEMPLATE,
      store,
      stats: {
        abandoned: await this.checkouts.count({ where: { businessId, status: Not('purchased') } }),
        waiting: await count(['waiting']),
        sent: await count(['sent', 'recovered']),
        recovered: recovered.length,
        recoveredRevenue: (minorByCurrency.get(storeCurrency) ?? 0) / 100,
        recoveredByCurrency,
        failed: await count(['failed']),
      },
      recent: await this.checkouts.find({ where: { businessId }, order: { updatedAt: 'DESC' }, take: 25 }),
    };
  }

  // ── catalog ──

  /** Copies the store's products into the product catalog used in WhatsApp messages. */
  async syncCatalog(businessId: string) {
    const store = await this.storeFor(businessId, true);
    const seen = new Set<string>();
    let cursor: string | null = null;
    let complete = false;
    try {
      for (let page = 0; page < MAX_PRODUCT_PAGES; page++) {
        const res: {
          products: { nodes: ProductNode[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } };
        } = await this.gql(
          store,
          `query($cursor: String) {
            products(first: 50, after: $cursor) {
              nodes {
                id title handle onlineStoreUrl
                featuredMedia { preview { image { url } } }
                priceRangeV2 { minVariantPrice { amount currencyCode } }
              }
              pageInfo { hasNextPage endCursor }
            }
          }`,
          { cursor },
        );
        for (const p of res.products.nodes) seen.add(await this.upsertProduct(store, p));
        if (!res.products.pageInfo.hasNextPage) {
          complete = true;
          break;
        }
        cursor = res.products.pageInfo.endCursor;
      }
    } catch (err) {
      await this.stores.update(store.id, { status: 'error', lastError: `Catalog sync: ${errMsg(err)}` });
      throw new BadRequestException(`Shopify catalog sync failed: ${errMsg(err)}`);
    }
    // Products deleted in Shopify leave the catalog too (only after a full read, so a cut-off sync removes nothing).
    let archived = 0;
    if (complete) {
      const stale = await this.products.find({
        where: { businessId, sku: Like(`${SKU_PREFIX}%`), archived: false },
        select: { id: true, sku: true },
      });
      const gone = stale.filter(p => p.sku && !seen.has(p.sku)).map(p => p.id);
      if (gone.length) await this.products.update({ id: In(gone) }, { archived: true });
      archived = gone.length;
    }
    await this.stores.update(store.id, {
      productsSynced: seen.size,
      lastSyncAt: new Date(),
      status: 'connected',
      lastError: null,
    });
    return { synced: seen.size, archived, complete };
  }

  private async upsertProduct(store: ShopifyStore, p: ProductNode): Promise<string> {
    const sku = `${SKU_PREFIX}${p.id.split('/').pop()}`;
    const existing = await this.products.findOne({ where: { businessId: store.businessId, sku } });
    await this.products.save(
      this.products.create({
        ...(existing ?? {}),
        businessId: store.businessId,
        sku,
        name: p.title.slice(0, 150),
        price: Number(p.priceRangeV2.minVariantPrice.amount) || 0,
        currency: p.priceRangeV2.minVariantPrice.currencyCode.slice(0, 3),
        imageUrl: p.featuredMedia?.preview?.image?.url ?? existing?.imageUrl ?? null,
        productUrl: p.onlineStoreUrl || `https://${store.shopDomain}/products/${p.handle}`,
        category: existing?.category ?? 'Shopify',
        inStock: existing?.inStock ?? true,
        archived: false,
      }),
    );
    return sku;
  }

  // ── recovery settings ──

  async saveRecovery(businessId: string, dto: ShopifyRecoveryDto, publicOrigin = '') {
    const store = await this.storeFor(businessId);
    const nextSessionId = dto.sessionId !== undefined ? dto.sessionId || null : store.sessionId;
    let session: Pick<Session, 'id' | 'businessId' | 'engineType'> | null = null;
    if (nextSessionId) {
      session = await this.sessions.findOne({
        where: { id: nextSessionId },
        select: { id: true, businessId: true, engineType: true },
      });
      if (dto.sessionId !== undefined && (!session || (session.businessId && session.businessId !== businessId))) {
        throw new BadRequestException('Pick one of your WhatsApp numbers');
      }
    }
    const effectiveEnabled = dto.enabled !== undefined ? dto.enabled : store.recoveryEnabled;
    if (effectiveEnabled && !nextSessionId) {
      throw new BadRequestException('Pick the WhatsApp number that sends the reminders');
    }
    if (dto.timezone !== undefined && !isTimezone(dto.timezone.trim())) {
      throw new BadRequestException('Enter a valid IANA timezone, e.g. Asia/Kolkata');
    }
    let nextTemplate = store.metaTemplate ?? null;
    if (dto.metaTemplate === null) {
      nextTemplate = null;
    } else if (dto.metaTemplate !== undefined) {
      const parsed = readMetaTemplate({ metaTemplate: dto.metaTemplate });
      if (!parsed) {
        throw new BadRequestException('Pick an approved Meta template with a name and language');
      }
      nextTemplate = parsed;
    }
    const isCloudApi = session ? (session.engineType ?? process.env.ENGINE_TYPE) === EngineType.CLOUD_API : false;
    if (effectiveEnabled && isCloudApi && !nextTemplate) {
      throw new BadRequestException(
        'Pick an approved Meta template for this official WhatsApp number before turning cart recovery on',
      );
    }
    await this.stores.update(store.id, {
      ...(dto.enabled !== undefined ? { recoveryEnabled: dto.enabled } : {}),
      ...(dto.delayMinutes !== undefined ? { recoveryDelayMinutes: dto.delayMinutes } : {}),
      ...(dto.discountCode !== undefined ? { discountCode: dto.discountCode.trim() } : {}),
      ...(dto.messageTemplate !== undefined ? { messageTemplate: dto.messageTemplate.trim() || DEFAULT_TEMPLATE } : {}),
      ...(dto.sessionId !== undefined ? { sessionId: dto.sessionId || null } : {}),
      ...(dto.defaultCountryCode !== undefined ? { defaultCountryCode: dto.defaultCountryCode } : {}),
      ...(dto.recoveryCooldownHours !== undefined ? { recoveryCooldownHours: dto.recoveryCooldownHours } : {}),
      ...(dto.quietHoursEnabled !== undefined ? { quietHoursEnabled: dto.quietHoursEnabled } : {}),
      ...(dto.quietStart !== undefined ? { quietStart: dto.quietStart.trim() } : {}),
      ...(dto.quietEnd !== undefined ? { quietEnd: dto.quietEnd.trim() } : {}),
      ...(dto.timezone !== undefined ? { timezone: dto.timezone.trim() } : {}),
      ...(dto.metaTemplate !== undefined ? { metaTemplate: nextTemplate } : {}),
    });
    return this.overview(businessId, publicOrigin);
  }

  /** Sends the reminder, filled with sample cart details, to a number of the business's choosing. */
  async sendTest(businessId: string, phone: string) {
    const store = await this.storeFor(businessId);
    if (!store.sessionId) throw new BadRequestException('Pick the WhatsApp number that sends the reminders');
    const chatId = phoneToChatId(phone);
    if (!chatId) throw new BadRequestException('Enter the phone number with country code');
    const sample = {
      firstName: 'Test',
      checkoutUrl: `https://${store.shopDomain}/cart`,
      total: money(999, store.currency),
      discountCode: store.discountCode,
    };
    // A Meta template only exists on an official number; other engines would look for a saved message instead.
    if (store.metaTemplate?.name && (await this.isCloudApi(store.sessionId))) {
      await this.messages.sendTemplate(store.sessionId, {
        chatId,
        ...buildCartTemplatePayload(store.metaTemplate, sample),
      });
      return { sent: true, text: `[template: ${store.metaTemplate.name}]` };
    }
    const text = renderRecovery(store.messageTemplate, sample);
    await this.messages.sendText(store.sessionId, { chatId, text });
    return { sent: true, text };
  }

  // ── webhooks ──

  /** Verified by the store's own client secret; unknown stores and bad signatures are refused. */
  async handleWebhook(shopDomain: string, topic: string, rawBody: Buffer | undefined, hmac: string | undefined) {
    const shop = normalizeShopDomain(shopDomain || '');
    const store = shop ? await this.withSecrets().where('s.shopDomain = :shop', { shop }).getOne() : null;
    if (!store || !rawBody || !shopifyHmacValid(rawBody, hmac, store.clientSecret)) return false;
    const payload = JSON.parse(rawBody.toString('utf8')) as Record<string, unknown>;
    if (topic === 'checkouts/create' || topic === 'checkouts/update') await this.onCheckout(store, payload);
    else if (topic === 'orders/create') {
      const order = parseOrder(payload);
      if (order) this.ordered.next({ businessId: store.businessId, order });
      await this.onOrder(store, payload);
    }
    return true;
  }

  private async onCheckout(store: ShopifyStore, payload: Record<string, unknown>) {
    const c = parseCheckout(payload, store.defaultCountryCode);
    if (!c) return;
    const token = c.token.slice(0, 100);
    const phone = c.phone ? c.phone.slice(0, 20) : null;
    const firstName = c.firstName ? c.firstName.slice(0, 100) : null;
    const currency = (c.currency || store.currency).slice(0, 3).toUpperCase();
    const existing = await this.checkouts.findOne({ where: { businessId: store.businessId, token } });
    // A message already went out (or the order came in): later updates change nothing.
    if (existing && existing.status !== 'waiting' && existing.status !== 'skipped') return;

    let status: ShopifyCheckout['status'];
    let error: string | null = null;
    let sendAt: Date | null = null;
    if (c.completed) {
      status = 'purchased';
    } else if (!phone) {
      status = 'skipped';
      error = 'No phone number on the checkout';
    } else if (!c.checkoutUrl) {
      status = 'skipped';
      error = 'Shopify sent no checkout link (the app needs access to customer name, email, phone and address)';
    } else {
      // Counted from the customer's last activity, so someone still typing their address isn't nudged.
      status = 'waiting';
      sendAt = new Date(c.updatedAt.getTime() + store.recoveryDelayMinutes * 60_000);
    }

    if (existing) {
      await this.checkouts.update(
        { id: existing.id, status: In(['waiting', 'skipped']) },
        { phone, firstName, checkoutUrl: c.checkoutUrl, totalPrice: c.totalPrice, currency, status, error, sendAt },
      );
      return;
    }

    const row = this.checkouts.create({
      businessId: store.businessId,
      token,
      phone,
      firstName,
      checkoutUrl: c.checkoutUrl,
      totalPrice: c.totalPrice,
      currency,
      status,
      error,
      sendAt,
    });
    try {
      await this.checkouts.save(row);
    } catch (err) {
      if (!isUniqueConstraintError(err)) throw err;
    }
  }

  private async onOrder(store: ShopifyStore, payload: Record<string, unknown>) {
    const token = typeof payload.checkout_token === 'string' ? payload.checkout_token.slice(0, 100) : '';
    const total = Number(payload.total_price) || 0;
    const rawCur =
      typeof payload.currency === 'string'
        ? payload.currency
        : typeof payload.presentment_currency === 'string'
          ? payload.presentment_currency
          : store.currency;
    const orderCurrency = (rawCur || store.currency || 'INR').slice(0, 3).toUpperCase();
    const row = token
      ? await this.checkouts.findOne({ where: { businessId: store.businessId, token } })
      : await this.recentSentByPhone(store, payload);
    if (!row) {
      if (!token) return;
      const parsed = parseCheckout({ ...payload, token }, store.defaultCountryCode);
      try {
        await this.checkouts.save(
          this.checkouts.create({
            businessId: store.businessId,
            token,
            phone: parsed?.phone ? parsed.phone.slice(0, 20) : null,
            firstName: parsed?.firstName ? parsed.firstName.slice(0, 100) : null,
            totalPrice: total,
            orderTotal: total,
            currency: orderCurrency,
            status: 'purchased',
            sendAt: null,
          }),
        );
      } catch (err) {
        if (!isUniqueConstraintError(err)) throw err;
        await this.checkouts.update(
          { businessId: store.businessId, token, status: In(['waiting', 'skipped', 'failed']) },
          { status: 'purchased', sendAt: null },
        );
      }
      return;
    }
    if (row.status === 'sent') {
      await this.checkouts.update(row.id, {
        status: 'recovered',
        recoveredAt: new Date(),
        orderTotal: total,
        currency: orderCurrency,
      });
    } else if (row.status === 'waiting' || row.status === 'skipped' || row.status === 'failed') {
      await this.checkouts.update(row.id, { status: 'purchased', sendAt: null });
    }
  }

  /** Orders without a checkout token: the last reminder sent to the same phone in the past week. */
  private async recentSentByPhone(store: ShopifyStore, payload: Record<string, unknown>) {
    const c = parseCheckout({ ...payload, token: 'order' }, store.defaultCountryCode);
    if (!c?.phone) return null;
    const row = await this.checkouts.findOne({
      where: { businessId: store.businessId, phone: c.phone, status: 'sent' },
      order: { sentAt: 'DESC' },
    });
    return row?.sentAt && Date.now() - row.sentAt.getTime() < 7 * 24 * 60 * 60_000 ? row : null;
  }

  // ── sending ──

  async tick(now = new Date()): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      const due = await this.checkouts.find({
        where: { status: 'waiting', sendAt: LessThanOrEqual(now) },
        order: { sendAt: 'ASC' },
        take: DUE_BATCH,
      });
      for (const row of due) await this.sendReminder(row, now);
    } catch (err) {
      this.logger.error(`Cart recovery run failed: ${errMsg(err)}`);
    } finally {
      this.ticking = false;
    }
  }

  private async isCloudApi(sessionId: string): Promise<boolean> {
    const session = await this.sessions.findOne({ where: { id: sessionId }, select: { id: true, engineType: true } });
    return !!session && (session.engineType ?? process.env.ENGINE_TYPE) === EngineType.CLOUD_API;
  }

  private nextAllowedTime(store: ShopifyStore, now: Date): Date | null {
    if (!store.quietHoursEnabled) return null;
    const schedule = {
      quietStart: store.quietStart || '21:00',
      quietEnd: store.quietEnd || '09:00',
      timezone: store.timezone || 'Asia/Kolkata',
    } as SalesSchedule;
    if (!inQuietHours(schedule, now)) return null;
    const maxMin = 24 * 60;
    let lo = 1;
    let hit = -1;
    for (let m = 15; m <= maxMin; m += 15) {
      if (!inQuietHours(schedule, new Date(now.getTime() + m * 60_000))) {
        hit = m;
        break;
      }
      lo = m + 1;
    }
    if (hit < 0) {
      for (let m = lo; m <= maxMin; m++) {
        const candidate = new Date(now.getTime() + m * 60_000);
        if (!inQuietHours(schedule, candidate)) return candidate;
      }
      return null;
    }
    for (let m = Math.max(1, hit - 14); m <= hit; m++) {
      const candidate = new Date(now.getTime() + m * 60_000);
      if (!inQuietHours(schedule, candidate)) return candidate;
    }
    return new Date(now.getTime() + hit * 60_000);
  }

  private async sendReminder(row: ShopifyCheckout, now: Date) {
    const store = await this.stores.findOne({ where: { businessId: row.businessId } });
    const skip = (error: string) => this.checkouts.update(row.id, { status: 'skipped', error });
    if (!store) return skip('Store disconnected');
    if (!store.recoveryEnabled || !store.sessionId) return skip('Cart recovery was off');
    const attempts = row.attempts ?? 0;
    if (attempts === 0 && row.sendAt && now.getTime() - row.sendAt.getTime() > MAX_LATE_MS) {
      return skip('Too late to send');
    }
    if (attempts > 0 && row.createdAt && now.getTime() - row.createdAt.getTime() > MAX_LATE_MS) {
      return this.checkouts.update(row.id, { status: 'failed', error: row.error || 'Retry window expired' });
    }
    const chatId = row.phone ? phoneToChatId(row.phone) : null;
    if (!chatId) return skip('No valid phone number');

    if (await this.campaigns.isOptedOut(row.businessId, store.sessionId, chatId)) {
      return skip('Customer opted out');
    }

    const cooldownHours = store.recoveryCooldownHours ?? 24;
    if (cooldownHours > 0 && row.phone) {
      const cutoff = new Date(now.getTime() - cooldownHours * 3_600_000);
      const recent = await this.checkouts.findOne({
        where: {
          businessId: row.businessId,
          phone: row.phone,
          status: In(['sent', 'recovered']),
          sentAt: MoreThan(cutoff),
        },
        select: { id: true },
      });
      if (recent) return skip(`Already reminded within ${cooldownHours}h`);
    }

    const resumeAt = this.nextAllowedTime(store, now);
    if (resumeAt) {
      await this.checkouts.update(row.id, { sendAt: resumeAt, error: 'Deferred to end of quiet hours' });
      return;
    }

    const isCloudApi = await this.isCloudApi(store.sessionId);
    if (isCloudApi && !store.metaTemplate?.name) {
      await this.checkouts.update(row.id, {
        status: 'failed',
        error: 'Official WhatsApp numbers require an approved Meta template',
      });
      return;
    }

    // Claim first so a slow send and the next tick never message the same customer twice.
    const claim = await this.checkouts.update(
      { id: row.id, status: 'waiting' },
      { status: 'sent', sentAt: now, error: null },
    );
    if (!claim.affected) return;
    const vars = {
      firstName: row.firstName,
      checkoutUrl: row.checkoutUrl,
      total: money(row.totalPrice, row.currency),
      discountCode: store.discountCode,
    };
    try {
      if (isCloudApi && store.metaTemplate?.name) {
        await this.messages.sendTemplate(store.sessionId, {
          chatId,
          ...buildCartTemplatePayload(store.metaTemplate, vars),
        });
      } else {
        const text = renderRecovery(store.messageTemplate, vars);
        await this.messages.sendText(store.sessionId, { chatId, text });
      }
    } catch (err) {
      const msg = errMsg(err).slice(0, 1000);
      const nextAttempts = attempts + 1;
      const createdMs = row.createdAt ? row.createdAt.getTime() : now.getTime();
      const withinWindow = now.getTime() - createdMs < MAX_LATE_MS;
      if (isTransientSendError(err) && withinWindow && nextAttempts < MAX_RETRY_ATTEMPTS) {
        const backoffMs = Math.min(60, 5 * 2 ** Math.min(4, attempts)) * 60_000;
        await this.checkouts.update(row.id, {
          status: 'waiting',
          sentAt: null,
          attempts: nextAttempts,
          sendAt: new Date(now.getTime() + backoffMs),
          error: msg,
        });
        return;
      }
      await this.checkouts.update(row.id, { status: 'failed', attempts: nextAttempts, error: msg });
    }
  }
}
