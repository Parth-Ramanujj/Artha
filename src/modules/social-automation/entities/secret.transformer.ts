import { Logger, ServiceUnavailableException } from '@nestjs/common';
import type { ValueTransformer } from 'typeorm';
import { decryptSecret, encryptSecret } from '../../integrations/google/google-token-crypto';

const logger = new Logger('SocialTokenCrypto');
const hasKey = (): boolean => !!process.env.GOOGLE_TOKEN_ENCRYPTION_KEY?.trim();
const isEncrypted = (v: string): boolean => /^v1\.[^.]+\.[^.]+\.[^.]+$/.test(v);
let warned = false;

/** A live server takes no new social login it could only keep as plain text. */
export function assertSecretsEncrypted(): void {
  if (hasKey() || process.env.NODE_ENV !== 'production') return;
  throw new ServiceUnavailableException(
    'This server cannot store logins safely yet. Set GOOGLE_TOKEN_ENCRYPTION_KEY on the server, then connect again.',
  );
}

/**
 * Stores social account tokens AES-256-GCM encrypted (key: GOOGLE_TOKEN_ENCRYPTION_KEY, shared with the
 * other stored tokens). Rows saved before the key existed are still read as plain text and get encrypted
 * the next time they are saved. Without the key tokens stay plain text, with one warning.
 */
export const secretTransformer: ValueTransformer = {
  to(value: unknown): unknown {
    if (typeof value !== 'string' || !value || isEncrypted(value)) return value;
    if (!hasKey()) {
      if (!warned) logger.warn('GOOGLE_TOKEN_ENCRYPTION_KEY is not set: social tokens are stored unencrypted');
      warned = true;
      return value;
    }
    return encryptSecret(value);
  },
  from(value: unknown): unknown {
    if (typeof value !== 'string' || !isEncrypted(value)) return value;
    try {
      return decryptSecret(value);
    } catch {
      // Key changed or missing. The stored value is passed on as it is: it fails as "invalid token", and saving
      // the row writes the same value back, so the login works again once the right key is set.
      logger.error('A stored social token cannot be decrypted (encryption key changed?); reconnect the account');
      return value;
    }
  },
};
