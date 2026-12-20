import { auditRowFor, changeDetails } from './audit-trail.interceptor';
import { AuditSeverity } from './entities/audit-log.entity';

describe('auditRowFor', () => {
  it('records every change and every failure, but not successful reads', () => {
    expect(auditRowFor('POST', '/api/workflows', 201)).toBe(AuditSeverity.INFO);
    expect(auditRowFor('DELETE', '/api/sessions/s1', 200)).toBe(AuditSeverity.INFO);
    expect(auditRowFor('GET', '/api/workflows', 200)).toBeNull();
    expect(auditRowFor('GET', '/api/workflows/x', 404)).toBe(AuditSeverity.WARN);
    expect(auditRowFor('POST', '/api/campaigns', 500)).toBe(AuditSeverity.ERROR);
  });

  it('skips machine traffic that has its own logs', () => {
    expect(auditRowFor('POST', '/api/cloud-api/webhook', 200)).toBeNull();
    expect(auditRowFor('GET', '/api/health', 503)).toBeNull();
    expect(auditRowFor('GET', '/api/audit', 500)).toBeNull();
  });
});

// API-03: a change's row held only the path and duration, so it could not tell what was changed.
describe('changeDetails', () => {
  it('names the fields sent and keeps only safe values', () => {
    const d = changeDetails({ name: 'Acme', plan: 'growth', password: 'hunter2', settings: { maxSessions: 2 } });
    expect(d).toEqual({ fields: ['name', 'plan', 'password', 'settings'], values: { name: 'Acme', plan: 'growth' } });
    expect(JSON.stringify(d)).not.toContain('hunter2');
  });

  it('records the id and name of what was made, never a returned secret', () => {
    const d = changeDetails({ name: 'Ops' }, { id: 'k1', name: 'Ops', apiKey: 'owa_k1_secret', rawKey: 'x' });
    expect(d.result).toEqual({ id: 'k1', name: 'Ops' });
    expect(JSON.stringify(d)).not.toContain('owa_k1_secret');
  });

  it('says which plugin was installed, without query strings', () => {
    expect(changeDetails({ url: 'https://host.example/p.zip?token=abc#sha256=f' }).values).toEqual({
      url: 'https://host.example/p.zip',
    });
    expect(changeDetails(undefined, undefined, 'my-plugin.zip')).toEqual({ fields: [], file: 'my-plugin.zip' });
  });

  it('is empty for a body that is not an object', () => {
    expect(changeDetails(undefined)).toEqual({ fields: [] });
  });
});
