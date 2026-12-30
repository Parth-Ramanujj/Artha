import { createHash, randomBytes } from 'node:crypto';
import { BadRequestException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Not, Repository } from 'typeorm';
import { AuditService } from '../../audit/audit.service';
import { localDay } from '../../growth/growth-rules';
import { canEncrypt } from '../../integrations/google/google-token-crypto';
import { SellerConnection, SellerSyncState, type ConnectionStatus } from '../entities/seller-connection.entity';
import { SellerCall } from '../entities/seller-job.entity';
import { SellerPlatform } from '../entities/seller-platform.entity';
import { SellerProduct } from '../entities/seller-product.entity';
import { SellerSku } from '../entities/seller-sku.entity';
import { SellerAlertsService } from '../insights/seller-alerts.service';
import { logSellerChange } from '../seller-change-log';
import { AdapterError, type AdapterContext, type AdapterField, type SellerAdapter } from './adapter';
import { adapterOf, adaptersOn } from './adapters';
import type { CreateConnectionDto, UpdateConnectionDto } from './dto/seller-connection.dto';
import { SellerHttpService } from './seller-http.service';
import { SellerJobsService } from './seller-jobs.service';

const MAX_CONNECTIONS = 20;
const MAX_CONFIG_LENGTH = 200;
const MAX_SECRET_LENGTH = 4000;
const LOGIN_MS = 10 * 60_000;
const PAGE_SIZE = 50;

export type AdapterView = Pick<
  SellerAdapter,
  | 'id'
  | 'label'
  | 'platformIds'
  | 'unproven'
  | 'docsUrl'
  | 'howToGetAccess'
  | 'configFields'
  | 'secretFields'
  | 'capabilities'
> & {
  /** The address to enter at the marketplace as callback; null: no login needed. */
  loginRedirectUri: string | null;
};

export interface ConnectionView {
  id: string;
  platformId: string;
  adapter: string;
  label: string;
  config: Record<string, string>;
  /** Which secret fields are filled in; never what is in them. */
  secretsSet: string[];
  /** The seller still has to log in at the marketplace. */
  needsLogin: boolean;
  buffer: number;
  status: ConnectionStatus;
  lastError: string | null;
  lastCheckAt: Date | null;
  lastSyncAt: Date | null;
  ordersReadUntil: Date | null;
  createdAt: Date;
}

export type CallView = Omit<SellerCall, 'businessId'>;

interface Login {
  businessId: string;
  connectionId: string;
  verifier: string;
  redirectUri: string;
  returnTo: string;
  until: number;
}

interface Token {
  value: Promise<string>;
  until: number;
}

function secretsOf(row: SellerConnection): Record<string, string> {
  try {
    return JSON.parse(row.secrets ?? '{}') as Record<string, string>;
  } catch {
    return {}; // encrypted with another key: the seller enters them again
  }
}

/** The fields of `sent` put over `before`; an empty one is taken away. */
function fill(
  fields: AdapterField[],
  sent: Record<string, unknown>,
  before: Record<string, string>,
  maxLength: number,
): Record<string, string> {
  if (Object.keys(sent).some(key => !fields.some(f => f.key === key)))
    throw new BadRequestException('This kind of connection does not have one of the fields.');
  const out = { ...before };
  for (const { key, label, options } of fields) {
    const value = sent[key];
    if (value === undefined || value === null) continue;
    if (typeof value !== 'string' || value.length > maxLength)
      throw new BadRequestException(`${label}: enter a text of at most ${maxLength} characters.`);
    const text = value.trim();
    if (text && options && !options.some(o => o.value === text))
      throw new BadRequestException(`${label}: choose one of the list.`);
    if (text) out[key] = text;
    else delete out[key];
  }
  const missing = fields.find(f => !f.optional && !out[f.key]);
  if (missing) throw new BadRequestException(`Enter this first: ${missing.label}.`);
  return out;
}

/** A seller's accounts on the marketplaces: their settings and keys, and whether they work. */
@Injectable()
export class SellerConnectionsService {
  /** Access tokens. In memory: after a restart they are asked again. */
  private readonly tokens = new Map<string, Token>();
  /** Logins under way. shortcut: in memory, so a restart ends them; share it if Artha runs on more than one server. */
  private readonly logins = new Map<string, Login>();

  constructor(
    @InjectRepository(SellerConnection, 'data') private readonly connections: Repository<SellerConnection>,
    @InjectRepository(SellerSyncState, 'data') private readonly states: Repository<SellerSyncState>,
    @InjectRepository(SellerCall, 'data') private readonly calls: Repository<SellerCall>,
    @InjectRepository(SellerPlatform, 'data') private readonly platforms: Repository<SellerPlatform>,
    @InjectRepository(SellerSku, 'data') private readonly skus: Repository<SellerSku>,
    private readonly http: SellerHttpService,
    private readonly jobs: SellerJobsService,
    private readonly alerts: SellerAlertsService,
    private readonly audit: AuditService,
  ) {}

  adapters(redirectUri: (adapterId: string) => string): AdapterView[] {
    return adaptersOn().map(a => ({
      id: a.id,
      label: a.label,
      platformIds: a.platformIds,
      unproven: a.unproven,
      docsUrl: a.docsUrl,
      howToGetAccess: a.howToGetAccess,
      configFields: a.configFields,
      secretFields: a.secretFields,
      capabilities: a.capabilities,
      loginRedirectUri: a.login ? redirectUri(a.id) : null,
    }));
  }

  async list(businessId: string): Promise<ConnectionView[]> {
    const rows = await this.withSecrets()
      .where('c.businessId = :businessId', { businessId })
      .orderBy('c.createdAt', 'ASC')
      .getMany();
    return rows.map(row => this.view(row));
  }

  async create(businessId: string, dto: CreateConnectionDto): Promise<ConnectionView> {
    const adapter = this.adapterFor(dto.adapter);
    const known = await this.platforms.existsBy({ id: dto.platformId, isActive: true });
    if (!known) throw new BadRequestException('Choose a marketplace from the list.');
    if (adapter.platformIds && !adapter.platformIds.includes(dto.platformId))
      throw new BadRequestException(`${adapter.label} does not work for this marketplace.`);
    if ((await this.connections.countBy({ businessId })) >= MAX_CONNECTIONS)
      throw new BadRequestException(`A business can have ${MAX_CONNECTIONS} connections. Delete one first.`);
    const config = fill(adapter.configFields, dto.config ?? {}, {}, MAX_CONFIG_LENGTH);
    const secrets = this.fillSecrets(adapter, dto.secrets ?? {}, {});
    const row = {
      businessId,
      platformId: dto.platformId,
      adapter: adapter.id,
      label: dto.label.trim(),
      config,
      secrets: Object.keys(secrets).length ? JSON.stringify(secrets) : null,
      buffer: dto.buffer ?? 0,
    };
    const id = (await this.connections.insert({ ...row })).identifiers[0].id as string;
    logSellerChange(this.audit, { record: 'connection', businessId, id, type: dto.platformId }, null, row);
    return this.checkedView(businessId, id);
  }

  async update(businessId: string, id: string, dto: UpdateConnectionDto): Promise<ConnectionView> {
    const row = await this.load(businessId, id);
    const adapter = dto.config || dto.secrets || dto.isOn ? this.adapterFor(row.adapter) : undefined;
    const config =
      adapter && dto.config ? fill(adapter.configFields, dto.config, row.config, MAX_CONFIG_LENGTH) : row.config;
    const before = secretsOf(row);
    const secrets = adapter && dto.secrets ? this.fillSecrets(adapter, dto.secrets, before) : before;
    const newKeys = JSON.stringify([config, secrets]) !== JSON.stringify([row.config, before]);
    const isOn = dto.isOn ?? row.status !== 'off';
    const checkAgain = isOn && (newKeys || row.status === 'off');
    const changes = {
      label: dto.label?.trim() ?? row.label,
      config,
      buffer: dto.buffer ?? row.buffer,
      status: isOn ? (checkAgain ? 'new' : row.status) : 'off',
      ...(newKeys && { secrets: Object.keys(secrets).length ? JSON.stringify(secrets) : null }),
    } satisfies Partial<SellerConnection>;
    await this.connections.update({ id, businessId }, changes);
    if (newKeys) this.tokens.delete(id);
    if (!isOn) await this.jobs.cancelWaiting(id, new Date());
    const about = { record: 'connection', businessId, id, type: row.platformId } as const;
    const logged = ({ status, ...rest }: Partial<SellerConnection>) => ({ ...rest, isActive: status !== 'off' });
    logSellerChange(this.audit, about, logged({ ...row }), logged({ ...row, ...changes }));
    return checkAgain ? this.checkedView(businessId, id) : this.view(await this.load(businessId, id));
  }

  async remove(businessId: string, id: string): Promise<void> {
    const row = await this.load(businessId, id);
    await this.connections.delete({ id, businessId });
    this.tokens.delete(id);
    await this.jobs.removeOf(businessId, id);
    await this.states.delete({ businessId, connectionId: id });
    await this.calls.delete({ businessId, connectionId: id });
    logSellerChange(this.audit, { record: 'connection', businessId, id, type: row.platformId }, row, null);
  }

  /** Asks the marketplace now whether the connection works. */
  async check(businessId: string, id: string): Promise<ConnectionView> {
    const row = await this.load(businessId, id);
    if (row.status === 'off') throw new BadRequestException('Switch the connection on first.');
    if (this.view(row).needsLogin) throw new BadRequestException('Log in at the marketplace first.');
    this.adapterFor(row.adapter);
    return this.checkedView(businessId, id);
  }

  async callLog(
    businessId: string,
    { connectionId, page = 1 }: { connectionId?: string; page?: number },
  ): Promise<{ items: CallView[]; total: number; page: number; pageSize: number }> {
    const [rows, total] = await this.calls.findAndCount({
      where: { businessId, ...(connectionId && { connectionId }) },
      order: { createdAt: 'DESC', id: 'ASC' },
      skip: (page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
    });
    return { items: rows.map(({ businessId: _, ...call }) => call), total, page, pageSize: PAGE_SIZE };
  }

  /** The page of the marketplace where the seller logs in. `state` goes in a cookie too, so only this browser can finish. */
  async startLogin(
    businessId: string,
    id: string,
    redirectUri: (adapterId: string) => string,
    returnTo: string,
  ): Promise<{ url: string; state: string }> {
    const row = await this.load(businessId, id);
    const { login } = this.adapterFor(row.adapter);
    if (!login) throw new BadRequestException('This connection needs no login.');
    if (row.status === 'off') throw new BadRequestException('Switch the connection on first.');
    this.assertCanKeepSecrets();
    const now = Date.now();
    for (const [key, l] of this.logins) if (l.until < now) this.logins.delete(key);
    const state = randomBytes(24).toString('base64url');
    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const uri = redirectUri(row.adapter);
    this.logins.set(state, {
      businessId,
      connectionId: id,
      verifier,
      redirectUri: uri,
      returnTo,
      until: now + LOGIN_MS,
    });
    return { url: login.url(this.context(row), { state, challenge, redirectUri: uri }), state };
  }

  async finishLogin(adapterId: string, code: string, state: string): Promise<{ returnTo: string }> {
    const started = this.logins.get(state);
    this.logins.delete(state);
    if (!started || started.until < Date.now())
      throw new BadRequestException('This login has expired. Press Log in again.');
    const { businessId, connectionId, verifier, redirectUri, returnTo } = started;
    const row = await this.load(businessId, connectionId);
    const { login } = this.adapterFor(row.adapter);
    if (!login || row.adapter !== adapterId) throw new BadRequestException('This login is for another marketplace.');
    const context = this.context(row);
    await context.saveSecrets(await login.finish(context, { code, verifier, redirectUri }));
    this.tokens.delete(connectionId);
    await this.checkedView(businessId, connectionId);
    return { returnTo };
  }

  /** Connections that were checked and are on, with their secrets, for the background work. */
  async working(where: { businessId?: string; id?: string } = {}): Promise<SellerConnection[]> {
    const query = this.withSecrets().where('c.status IN (:...on)', { on: ['ok', 'error'] });
    if (where.businessId) query.andWhere('c.businessId = :businessId', where);
    if (where.id) query.andWhere('c.id = :id', where);
    return (await query.orderBy('c.createdAt', 'ASC').getMany()).filter(row => adapterOf(row.adapter));
  }

  /** 404 for another business; a clear answer when it cannot work now. */
  async oneToSync(businessId: string, id: string): Promise<SellerConnection> {
    const row = await this.load(businessId, id);
    this.adapterFor(row.adapter);
    if (row.status === 'off') throw new BadRequestException('Switch the connection on first.');
    if (row.status === 'new') throw new BadRequestException('Check the connection first.');
    return row;
  }

  /** What the adapter gets of a connection that was loaded with its secrets. */
  context(row: SellerConnection): AdapterContext {
    const secrets = secretsOf(row);
    return {
      connectionId: row.id,
      config: row.config,
      secrets,
      request: async call => {
        try {
          return await this.http.request(row, call, Object.values(secrets));
        } catch (err) {
          if (err instanceof AdapterError && err.kind === 'access') this.tokens.delete(row.id);
          throw err;
        }
      },
      token: get => this.token(row.id, get),
      saveSecrets: async changes => {
        Object.assign(secrets, changes);
        // The seller may have changed the other keys meanwhile.
        const now = await this.withSecrets().where('c.id = :id', { id: row.id }).getOne();
        if (!now) return;
        this.assertCanKeepSecrets();
        await this.connections.update({ id: row.id }, { secrets: JSON.stringify({ ...secretsOf(now), ...changes }) });
      },
      someSkus: count => this.someSkus(row.businessId, count),
    };
  }

  /** It works. */
  async worked(row: Pick<SellerConnection, 'id'>, now: Date, more: Partial<SellerConnection> = {}): Promise<void> {
    await this.connections.update(
      { id: row.id, status: Not<ConnectionStatus>('off') },
      { status: 'ok', lastError: null, lastSyncAt: now, ...more },
    );
  }

  /**
   * The marketplace does not let us in: said once, until it works again. Once a day when it breaks and works by turns,
   * as when only the orders are refused; again after the seller checked it, because then it is a new failure.
   */
  async broke(
    row: Pick<SellerConnection, 'id' | 'businessId' | 'label' | 'lastCheckAt'>,
    message: string,
    now: Date,
  ): Promise<void> {
    const lastError = message.slice(0, 300);
    const { affected } = await this.connections.update(
      { id: row.id, status: In<ConnectionStatus>(['new', 'ok']) },
      { status: 'error', lastError },
    );
    if (affected)
      await this.alerts.raise(row.businessId, [
        {
          key: `connection-error:${row.id}:${localDay('Asia/Kolkata', now).date}:${row.lastCheckAt?.toISOString() ?? ''}`,
          level: 'error',
          text: `${row.label} does not work: ${message}`,
          link: 'connections',
        },
      ]);
    else await this.note(row, message);
  }

  /** Something went wrong that says nothing about the keys. */
  async note(row: Pick<SellerConnection, 'id'>, message: string): Promise<void> {
    await this.connections.update({ id: row.id }, { lastError: message.slice(0, 300) });
  }

  async ordersRead(id: string, ordersReadUntil: Date): Promise<void> {
    await this.connections.update({ id }, { ordersReadUntil });
  }

  private async checkedView(businessId: string, id: string): Promise<ConnectionView> {
    const row = await this.load(businessId, id);
    if (this.view(row).needsLogin) return this.view(row);
    const now = new Date();
    try {
      await this.adapterFor(row.adapter).healthCheck(this.context(row));
      if (row.status !== 'ok') await this.jobs.forgetStopped(id);
      await this.worked(row, now, { lastCheckAt: now, lastSyncAt: row.lastSyncAt });
    } catch (err) {
      if (!(err instanceof AdapterError)) throw err;
      await this.broke(row, err.message, now);
      await this.connections.update({ id }, { lastCheckAt: now });
    }
    return this.view(await this.load(businessId, id));
  }

  /** Two calls at the same moment ask once. */
  private token(id: string, get: () => Promise<{ value: string; expiresInS: number }>): Promise<string> {
    const known = this.tokens.get(id);
    if (known && known.until > Date.now()) return known.value;
    const next: Token = {
      until: Infinity,
      value: get().then(({ value, expiresInS }) => {
        next.until = Date.now() + (expiresInS - 60) * 1000;
        return value;
      }),
    };
    this.tokens.set(id, next);
    return next.value.catch((err: unknown) => {
      if (this.tokens.get(id) === next) this.tokens.delete(id);
      throw err;
    });
  }

  private async someSkus(businessId: string, count: number) {
    const rows = await this.skus
      .createQueryBuilder('s')
      .innerJoin(SellerProduct, 'p', "p.id = s.productId AND p.status = 'active'")
      .select('s.sku', 'sku')
      .addSelect('p.name', 'name')
      .addSelect('s.pricePaise', 'pricePaise')
      .where('s.businessId = :businessId AND s.pricePaise IS NOT NULL', { businessId })
      .orderBy('s.sku', 'ASC')
      .limit(count)
      .getRawMany<{ sku: string; name: string; pricePaise: number }>();
    return rows;
  }

  private adapterFor(id: string): SellerAdapter {
    const adapter = adapterOf(id);
    if (!adapter) throw new BadRequestException('This kind of connection is not switched on on this server.');
    return adapter;
  }

  private fillSecrets(
    adapter: SellerAdapter,
    sent: Record<string, unknown>,
    before: Record<string, string>,
  ): Record<string, string> {
    const filled = Object.fromEntries(Object.entries(sent).filter(([, value]) => value !== ''));
    if (Object.keys(filled).length) this.assertCanKeepSecrets();
    return fill(adapter.secretFields, filled, before, MAX_SECRET_LENGTH);
  }

  private assertCanKeepSecrets(): void {
    if (!canEncrypt())
      throw new ServiceUnavailableException(
        'This server cannot keep keys safely yet. Set GOOGLE_TOKEN_ENCRYPTION_KEY on the server first.',
      );
  }

  private withSecrets() {
    return this.connections.createQueryBuilder('c').addSelect('c.secrets');
  }

  private async load(businessId: string, id: string): Promise<SellerConnection> {
    const row = await this.withSecrets()
      .where('c.id = :id AND c.businessId = :businessId', { id, businessId })
      .getOne();
    if (!row) throw new NotFoundException('Connection not found');
    return row;
  }

  private view(row: SellerConnection): ConnectionView {
    const adapter = adapterOf(row.adapter);
    const secrets = secretsOf(row);
    return {
      id: row.id,
      platformId: row.platformId,
      adapter: row.adapter,
      label: row.label,
      config: row.config,
      secretsSet: (adapter?.secretFields ?? []).map(f => f.key).filter(key => secrets[key]),
      needsLogin: !!adapter?.login && !secrets.refreshToken,
      buffer: row.buffer,
      status: row.status,
      lastError: row.lastError,
      lastCheckAt: row.lastCheckAt,
      lastSyncAt: row.lastSyncAt,
      ordersReadUntil: row.ordersReadUntil,
      createdAt: row.createdAt,
    };
  }
}
