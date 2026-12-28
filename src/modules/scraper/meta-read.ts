import {
  BadGatewayException,
  BadRequestException,
  HttpException,
  HttpStatus,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { createLogger } from '../../common/services/logger.service';

const TIMEOUT_MS = 20_000;
/** Meta's "too many calls" codes. */
const BUSY = new Set([4, 17, 32, 341, 613, 80001]);
const logger = createLogger('MetaRead');

export interface MetaList<T> {
  data?: T[];
  paging?: { next?: string; cursors?: { after?: string } };
}

interface MetaError {
  message?: string;
  code?: number;
  error_subcode?: number;
}

export const str = (v: unknown) => (typeof v === 'string' && v ? v : null);
export const num = (v: unknown) => (typeof v === 'number' ? v : null);

/**
 * One question to Facebook's or Threads' official API, with a refusal turned into what to do about it.
 * `url` holds the access token, so it is never logged or shown.
 */
export async function metaRead<T>(name: 'Facebook' | 'Threads', url: string | URL, init?: RequestInit): Promise<T> {
  let status: number;
  let body: T & { error?: MetaError; error_message?: string };
  try {
    const res = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
    status = res.status;
    body = (await res.json()) as typeof body;
  } catch (err) {
    logger.warn(`${name} did not answer: ${err instanceof Error ? err.message : String(err)}`);
    throw new ServiceUnavailableException(`${name} did not answer. Try again in a minute.`);
  }
  if (status === 200 && !body.error) return body;
  const { code = 0, error_subcode: subcode, message = body.error_message ?? `error ${status}` } = body.error ?? {};
  // Meta's text for these two can repeat the token.
  if (code === 190 || code === 102) {
    logger.warn(`${name} refused the token (${code}/${subcode ?? '-'})`);
    throw new BadRequestException(
      name === 'Threads'
        ? 'The Threads login has ended. Press Connect Threads again.'
        : 'Facebook does not accept the app. Check META_RESEARCH_APP_ID and META_RESEARCH_APP_SECRET on the server.',
    );
  }
  logger.warn(`${name} answered ${status} (${code}/${subcode ?? '-'}): ${message}`);
  throw refusal(name, status, code, subcode, message);
}

function refusal(name: string, status: number, code: number, subcode: number | undefined, message: string) {
  if (status === 429 || BUSY.has(code))
    return new HttpException(`${name} is asking to wait. Try again in an hour.`, HttpStatus.TOO_MANY_REQUESTS);
  if (code === 3 || code === 10 || (code >= 200 && code < 300))
    return new BadRequestException(`Meta has not allowed the app to read this. ${name} says: ${message}`);
  if (code === 803 || (code === 100 && subcode === 33))
    return new NotFoundException(`${name} shows nothing there. It may not exist, or not be public.`);
  if (status >= 500) return new BadGatewayException(`${name} has a problem right now. Try again later.`);
  return new BadRequestException(`${name} says: ${message}`);
}
