import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { LessThan, Repository } from 'typeorm';
import { createLogger } from '../../../common/services/logger.service';
import { SellerCall } from '../entities/seller-job.entity';
import { AdapterError, type AdapterCall } from './adapter';

/** Keys go to these and nowhere else, whatever an answer says. */
const HOSTS: Record<string, string> = {
  'api.amazon.com': 'Amazon',
  'sellingpartnerapi-eu.amazon.com': 'Amazon',
  'api.flipkart.net': 'Flipkart',
  'openapi.etsy.com': 'Etsy',
};
const TIMEOUT_MS = 20_000;
const MAX_BYTES = 5 * 1024 * 1024;
/** Amazon allows 5 calls a second for a listing, and the others say no number. */
export const GAP_MS = 250;
export const KEEP_CALLS = 2000;
const TRIM_EVERY = 100;
const REQUEST_ID_HEADERS = ['x-amzn-requestid', 'x-amzn-request-id', 'x-request-id', 'x-etsy-request-uuid'];

async function readCapped(body: ReadableStream<Uint8Array> | null): Promise<string> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  // Leaving the loop, also by an error, closes the connection.
  for await (const chunk of (body ?? []) as AsyncIterable<Uint8Array>) {
    total += chunk.byteLength;
    if (total > MAX_BYTES) throw new Error('The answer is too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** The reason in the words of the marketplace: Amazon and Flipkart send `errors`, Etsy `error`. */
function reasonIn(body: unknown): string {
  const b = (body ?? {}) as { errors?: Record<string, unknown>[] } & Record<string, unknown>;
  const first = Array.isArray(b.errors) ? b.errors[0] : undefined;
  const text = [first?.message, first?.description, b.error_description, b.error, b.message].find(
    v => typeof v === 'string' && v,
  );
  return typeof text === 'string' ? text : '';
}

/** Every call to a marketplace goes through here. */
@Injectable()
export class SellerHttpService {
  private readonly logger = createLogger('SellerHttpService');
  private readonly nextCallAt = new Map<string, number>();
  private readonly callsOf = new Map<string, number>();

  constructor(@InjectRepository(SellerCall, 'data') private readonly calls: Repository<SellerCall>) {}

  /** `hide`: the keys of the connection; they are cut out of what the marketplace says. */
  async request<T>(connection: { id: string; businessId: string }, call: AdapterCall, hide: string[] = []): Promise<T> {
    const url = new URL(call.url);
    const who = HOSTS[url.host];
    if (url.protocol !== 'https:' || !who)
      throw new AdapterError('This address does not belong to the marketplace.', 'invalid');
    for (const [name, value] of Object.entries(call.query ?? {})) url.searchParams.set(name, value);

    await this.waitForTurn(connection.id);
    const started = Date.now();
    let status: number | null = null;
    let requestId: string | null = null;
    let text: string;
    try {
      const res = await fetch(url, {
        method: call.method,
        headers: {
          Accept: 'application/json',
          ...(call.json !== undefined && { 'Content-Type': 'application/json' }),
          ...call.headers,
        },
        body: call.form
          ? new URLSearchParams(call.form)
          : call.json !== undefined
            ? JSON.stringify(call.json)
            : undefined,
        redirect: 'manual', // the headers hold keys
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      status = res.status;
      requestId = REQUEST_ID_HEADERS.map(h => res.headers.get(h)).find(Boolean) ?? null;
      text = await readCapped(res.body);
    } catch {
      throw new AdapterError(`${who} did not answer. Artha tries again by itself.`, 'temporary');
    } finally {
      await this.log({
        businessId: connection.businessId,
        connectionId: connection.id,
        method: call.method,
        url: `${url.origin}${url.pathname}`.slice(0, 300),
        status,
        durationMs: Date.now() - started,
        requestId: requestId?.slice(0, 100) ?? null,
      });
    }

    const body = parse(text);
    if (status >= 200 && status < 300) {
      if (text && body === undefined) throw new AdapterError(`${who} sent an answer that cannot be read.`, 'temporary');
      return body as T;
    }
    const secrets = [...hide, ...Object.values(call.headers ?? {}).flatMap(h => h.split(' '))].filter(
      s => s.length > 5,
    );
    const reason = secrets.reduce((said, secret) => said.replaceAll(secret, '•••'), reasonIn(body)).slice(0, 180);
    const said = reason ? `: ${reason}` : '.';
    if (status === 429 || status === 408 || status >= 500 || status < 400)
      throw new AdapterError(`${who} is busy or down (${status}). Artha tries again by itself.`, 'temporary');
    if (status === 401 || status === 403 || call.login)
      throw new AdapterError(`${who} does not accept the keys or the login (${status})${said}`, 'access');
    throw new AdapterError(`${who} refused it (${status})${said}`, 'invalid');
  }

  /** At most one call each GAP_MS for a connection. */
  private async waitForTurn(connectionId: string): Promise<void> {
    const now = Date.now();
    const at = Math.max(now, this.nextCallAt.get(connectionId) ?? 0);
    this.nextCallAt.set(connectionId, at + GAP_MS);
    if (at > now) await new Promise(resolve => setTimeout(resolve, at - now));
  }

  /** Never throws: the call itself was made. */
  private async log(row: Omit<SellerCall, 'id' | 'createdAt'>): Promise<void> {
    try {
      await this.calls.insert({ ...row, createdAt: new Date() });
      const count = this.callsOf.get(row.businessId) ?? 0;
      this.callsOf.set(row.businessId, count + 1);
      if (count % TRIM_EVERY === 0) await this.trim(row.businessId);
    } catch (err) {
      this.logger.warn(`Could not log a call: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private async trim(businessId: string): Promise<void> {
    const [oldest] = await this.calls.find({
      where: { businessId },
      order: { createdAt: 'DESC' },
      select: { id: true, createdAt: true },
      skip: KEEP_CALLS - 1,
      take: 1,
    });
    if (oldest) await this.calls.delete({ businessId, createdAt: LessThan(oldest.createdAt) });
  }
}
