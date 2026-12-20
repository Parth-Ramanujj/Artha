import { readFileSync } from 'node:fs';

/**
 * The certificate authority a Postgres server's certificate is checked against (SEC-08), from
 * DATABASE_SSL_CA: the PEM itself (\n may be written as \\n in one-line env values) or a path to it.
 * For Supabase, download its CA file from the project's database settings.
 */
export function databaseCa(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const value = env.DATABASE_SSL_CA?.trim();
  if (!value) return undefined;
  return value.includes('-----BEGIN') ? value.replace(/\\n/g, '\n') : readFileSync(value, 'utf8');
}

/** TLS for Supabase: checked when a CA is set, otherwise encrypted but unchecked, as before. */
export function supabaseSsl(env: NodeJS.ProcessEnv = process.env): { rejectUnauthorized: boolean; ca?: string } {
  const ca = databaseCa(env);
  return ca ? { rejectUnauthorized: true, ca } : { rejectUnauthorized: false };
}
