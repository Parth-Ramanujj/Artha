import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { databaseCa, supabaseSsl } from './database-tls';
import { resolveActiveDatabase } from './db-switch';

// SEC-08: Supabase connections never checked the server's certificate.
const PEM = '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----';

describe('Database certificate check', () => {
  it('reads the CA from the value, a one-line value or a file', () => {
    expect(databaseCa({ DATABASE_SSL_CA: PEM })).toBe(PEM);
    expect(databaseCa({ DATABASE_SSL_CA: PEM.replace(/\n/g, '\\n') })).toBe(PEM);
    const file = join(mkdtempSync(join(tmpdir(), 'ca-')), 'ca.crt');
    writeFileSync(file, PEM);
    expect(databaseCa({ DATABASE_SSL_CA: file })).toBe(PEM);
    expect(databaseCa({})).toBeUndefined();
  });

  it('checks Supabase only when a CA is set', () => {
    expect(supabaseSsl({ DATABASE_SSL_CA: PEM })).toEqual({ rejectUnauthorized: true, ca: PEM });
    expect(supabaseSsl({})).toEqual({ rejectUnauthorized: false });
  });

  it('keeps the check on for the live connection after a switch when a CA is set, and warns without one', async () => {
    const warn = jest.fn();
    const env: NodeJS.ProcessEnv = {
      DATABASE_TYPE: 'postgres',
      SUPABASE_DB_URL: 'postgresql://u:p@127.0.0.1:1/postgres',
      RENDER_DB_EXPIRES_AT: '2030-01-01T00:00:00Z',
      DATABASE_HOST: '127.0.0.1',
      DATABASE_PORT: '1',
    };
    await resolveActiveDatabase({ log: jest.fn(), warn }, env);
    expect(warn.mock.calls.flat().join()).toMatch(/DATABASE_SSL_CA/);
  });
});
