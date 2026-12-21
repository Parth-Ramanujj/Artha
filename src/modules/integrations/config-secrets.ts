import { BadRequestException } from '@nestjs/common';
import type { ValueTransformer } from 'typeorm';
import { secretTransformer } from '../social-automation/entities/secret.transformer';

type Config = Record<string, unknown> | null | undefined;

/** What the API shows in place of a saved password or key; sent back unchanged, it means "keep the saved one". */
export const SECRET_MASK = '••••••••';

const SECRET_NAME = /(password|secret|token|api_?key)$/i;
/** Legacy list kept for callers that enumerate encrypted config keys; configTransformer encrypts all SECRET_NAME keys except refreshToken. */
export const STORED_ENCRYPTED = ['password', 'apiKey', 'clientSecret', 'accessToken'];
const isEncryptedField = (key: string): boolean => SECRET_NAME.test(key) && key !== 'refreshToken';

const mapConfig = (config: unknown, change: (key: string, value: unknown) => unknown): unknown =>
  config && typeof config === 'object'
    ? Object.fromEntries(Object.entries(config).map(([key, value]) => [key, change(key, value)]))
    : config;

/** Encrypts the secrets of a config on the way into the database and decrypts them on the way out. */
export const configTransformer: ValueTransformer = {
  to: (config: unknown) =>
    mapConfig(config, (key, v) => (isEncryptedField(key) ? (secretTransformer.to(v) as unknown) : v)),
  from: (config: unknown) =>
    mapConfig(config, (key, v) => (isEncryptedField(key) ? (secretTransformer.from(v) as unknown) : v)),
};

/** The same row with its secrets hidden, for any answer that leaves the server. */
export function withoutSecrets<T extends { config?: Config }>(row: T): T {
  return {
    ...row,
    config: mapConfig(row.config, (key, v) => (v && SECRET_NAME.test(key) ? SECRET_MASK : v)) as Config,
  };
}

/** A config from a client: a masked secret becomes the saved one again. */
export function restoreSecrets(incoming: Record<string, unknown>, saved: Config): Record<string, unknown> {
  return mapConfig(incoming, (key, v) => {
    if (!SECRET_NAME.test(key) || typeof v !== 'string' || !v.includes('•')) return v;
    if (v !== SECRET_MASK) throw new BadRequestException(`Type the whole ${key} again, or leave it as it was`);
    return saved?.[key];
  }) as Record<string, unknown>;
}
