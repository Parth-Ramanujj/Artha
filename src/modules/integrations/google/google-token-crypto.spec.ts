import { canEncrypt, decryptBytes, encryptBytes } from './google-token-crypto';

describe('Encryption of files', () => {
  const saved = process.env.GOOGLE_TOKEN_ENCRYPTION_KEY;
  beforeEach(() => {
    process.env.GOOGLE_TOKEN_ENCRYPTION_KEY = 'test-key-for-unit-tests';
  });
  afterEach(() => {
    if (saved === undefined) delete process.env.GOOGLE_TOKEN_ENCRYPTION_KEY;
    else process.env.GOOGLE_TOKEN_ENCRYPTION_KEY = saved;
  });

  it('gives the file back, and never stores the same bytes twice', () => {
    const plain = Buffer.from('%PDF-1.7\nABCDE1234F');
    const stored = encryptBytes(plain);
    expect(stored[0]).toBe(1);
    expect(stored).toHaveLength(29 + plain.length);
    expect(stored.includes('PDF')).toBe(false);
    expect(stored.includes('ABCDE1234F')).toBe(false);
    expect(encryptBytes(plain).equals(stored)).toBe(false);
    expect(decryptBytes(stored).equals(plain)).toBe(true);
  });

  it('takes an empty file', () => {
    const stored = encryptBytes(Buffer.alloc(0));
    expect(stored).toHaveLength(29);
    expect(decryptBytes(stored)).toHaveLength(0);
  });

  it('refuses a file with one changed byte, wherever it is', () => {
    const stored = encryptBytes(Buffer.from('%PDF-1.7'));
    for (let i = 0; i < stored.length; i++) {
      const changed = Buffer.from(stored);
      changed[i] ^= 1;
      expect(() => decryptBytes(changed)).toThrow();
    }
  });

  it('refuses a file that is too short, and one of another version', () => {
    const stored = encryptBytes(Buffer.alloc(0));
    expect(() => decryptBytes(stored.subarray(0, 28))).toThrow('Stored file has an unknown format');
    expect(() => decryptBytes(Buffer.alloc(0))).toThrow('Stored file has an unknown format');
    expect(() => decryptBytes(Buffer.from('%PDF-1.7 a plain file, longer than the header'))).toThrow(
      'Stored file has an unknown format',
    );
  });

  it('refuses a file saved with another key', () => {
    const stored = encryptBytes(Buffer.from('%PDF-1.7'));
    process.env.GOOGLE_TOKEN_ENCRYPTION_KEY = 'another-key';
    expect(() => decryptBytes(stored)).toThrow();
  });

  it.each([undefined, '', '  '])('cannot encrypt with the key %j', value => {
    expect(canEncrypt()).toBe(true);
    if (value === undefined) delete process.env.GOOGLE_TOKEN_ENCRYPTION_KEY;
    else process.env.GOOGLE_TOKEN_ENCRYPTION_KEY = value;
    expect(canEncrypt()).toBe(false);
    expect(() => encryptBytes(Buffer.from('%PDF-1.7'))).toThrow('GOOGLE_TOKEN_ENCRYPTION_KEY is not set');
  });
});
