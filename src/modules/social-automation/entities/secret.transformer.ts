import { Logger } from '@nestjs/common';
import type { ValueTransformer } from 'typeorm';
import { decryptSecret, encryptSecret } from '../../integrations/google/google-token-crypto';

const logger = new Logger('SocialTokenCrypto');
const hasKey = (): boolean => !!process.env.GOOGLE_TOKEN_ENCRYPTION_KEY?.trim();
const isEncrypted = (v: string): boolean => /^v1\.[^.]+\.[^.]+\.[^.]+$/.test(v);
let warned = false;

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
      // Key changed or missing: the account must be reconnected; an empty token fails as "invalid token".
      logger.error('A stored social token cannot be decrypted (encryption key changed?); reconnect the account');
      return '';
    }
  },
};
