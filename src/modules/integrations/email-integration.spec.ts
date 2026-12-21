import { createServer } from 'net';
import { BadRequestException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { IntegrationService, readBrevoConfig, readSmtpConfig } from './integration.service';
import { CreateIntegrationDto } from './dto/integration.dto';
import { IntegrationStatus, IntegrationType } from './entities/integration.entity';

const service = new IntegrationService({} as never);

describe('email (SMTP) integration', () => {
  const good = {
    host: 'smtp.example.com',
    port: 587,
    username: 'sales@example.com',
    password: 'app-password',
    fromAddress: 'sales@example.com',
    fromName: 'Sales',
  };

  it('is offered as an integration type and excludes unfinished placeholder types', () => {
    const types = service.getAvailableTypes();
    expect(types).toContainEqual(expect.objectContaining({ type: IntegrationType.EMAIL_SMTP, category: 'email' }));
    const typeNames = types.map(t => t.type);
    for (const stub of [
      IntegrationType.CRM_ZOHO,
      IntegrationType.CRM_HUBSPOT,
      IntegrationType.CRM_SALESFORCE,
      IntegrationType.ECOM_SHOPIFY,
      IntegrationType.ECOM_WOOCOMMERCE,
      IntegrationType.CALENDAR_GOOGLE,
    ]) {
      expect(typeNames).not.toContain(stub);
    }
  });

  it('rejects internal/private URLs on create and testConnection (SSRF guard)', async () => {
    const repo = {
      create: jest.fn((v: unknown) => v),
      save: jest.fn((v: unknown) => Promise.resolve(v)),
      findOne: jest.fn(),
      manager: { findOne: jest.fn().mockResolvedValue(null) },
    };
    const s = new IntegrationService(repo as never);
    await expect(
      s.create('biz', { type: 'email_smtp', name: 'Bad', config: { webhookUrl: 'http://127.0.0.1:2799/internal' } }),
    ).rejects.toThrow('Destination address is not allowed');
    repo.findOne.mockResolvedValue({
      id: 'i1',
      businessId: 'biz',
      type: 'crm_hubspot',
      name: 'Legacy',
      config: { webhookUrl: 'http://169.254.169.254/latest' },
    });
    const res = await s.testConnection('i1', 'biz');
    expect(res).toMatchObject({ success: false, message: 'Destination address is not allowed' });
  });

  it('reads the SMTP settings and turns port 465 into an implicit-TLS connection', () => {
    expect(readSmtpConfig(good)).toMatchObject({ host: 'smtp.example.com', port: 587, secure: false });
    expect(readSmtpConfig({ ...good, port: 465 }).secure).toBe(true);
    expect(readSmtpConfig({ ...good, port: '465', secure: 'false' }).secure).toBe(true);
  });

  it('lists every missing required setting', () => {
    expect(() => readSmtpConfig({ host: '', port: 0 })).toThrow(BadRequestException);
    expect(() => readSmtpConfig({ host: '', port: 0 })).toThrow('host, username, password, fromAddress, port');
    expect(() => readSmtpConfig(null)).toThrow(BadRequestException);
  });

  it('sends through Brevo over HTTPS with the reply address, and reports what Brevo refused', async () => {
    const brevo = {
      apiKey: 'xkeysib-test',
      fromAddress: 'noreply@partner.com',
      fromName: 'Asha',
      replyTo: 'asha@example.com',
    };
    const brevoService = new IntegrationService({} as never);
    jest
      .spyOn(brevoService, 'findOne')
      .mockResolvedValue({ id: 'b1', type: IntegrationType.EMAIL_BREVO, config: brevo } as never);
    const send = jest
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify({ messageId: '<m1>' }), { status: 201 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ message: 'sender not valid' }), { status: 400 }));
    const msg = { to: 'lead@example.com', subject: 'Hi', text: 'Hello' };
    await expect(brevoService.sendEmail('b1', 'biz', msg)).resolves.toEqual({ success: true, messageId: '<m1>' });
    const [url, init] = send.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.brevo.com/v3/smtp/email');
    expect(JSON.parse(init.body as string)).toEqual({
      sender: { email: 'noreply@partner.com', name: 'Asha' },
      to: [{ email: 'lead@example.com' }],
      replyTo: { email: 'asha@example.com' },
      subject: 'Hi',
      textContent: 'Hello',
    });
    await expect(brevoService.sendEmail('b1', 'biz', msg)).rejects.toThrow('Brevo did not send: sender not valid');
    expect(() => readBrevoConfig({ fromAddress: 'x@y.com' })).toThrow('apiKey');
    send.mockRestore();
  });

  it('reports a failed login instead of throwing (no mail is sent)', async () => {
    const result = await service.verifySmtp({ ...good, host: '127.0.0.1', port: 1 });
    expect(result.success).toBe(false);
    expect(result.message).toMatch(/SMTP login failed/);
  });

  it('does not say what runs inside the network, and never connects there', async () => {
    let connections = 0;
    const inside = createServer(socket => {
      connections++;
      socket.end('secret-banner v1.2\r\n');
    });
    // On a mail port, so the refusal comes from the address and not from the port list.
    await new Promise<void>(done => inside.listen(2525, '127.0.0.1', done));
    try {
      const answers = await Promise.all(
        ['127.0.0.1', 'localhost', '10.0.0.5'].map(host => service.verifySmtp({ ...good, host, port: 2525 })),
      );
      expect(new Set(answers.map(a => a.message)).size).toBe(1);
      expect(answers[0]).toEqual({
        success: false,
        message: 'SMTP login failed: no working mail server at this host and port',
      });
      expect(connections).toBe(0);
    } finally {
      await new Promise(done => inside.close(done));
    }
  });

  it('throws and persists error status when connect verification fails (FUNC-05)', async () => {
    const row = {
      id: 'i1',
      businessId: 'biz',
      type: IntegrationType.EMAIL_BREVO,
      name: 'Brevo',
      config: { fromAddress: 'sales@example.com' }, // missing apiKey triggers BadRequestException in readBrevoConfig
      status: IntegrationStatus.DISCONNECTED,
      enabled: true,
      lastError: null as string | null,
    };
    const repo = {
      findOne: jest.fn().mockResolvedValue(row),
      save: jest.fn((v: unknown) => Promise.resolve(v)),
      manager: { findOne: jest.fn().mockResolvedValue(null) },
    };
    const s = new IntegrationService(repo as never);
    await expect(s.connect('i1', 'biz')).rejects.toThrow(BadRequestException);
    expect(row.status).toBe(IntegrationStatus.ERROR);
    expect(row.lastError).toMatch(/apiKey/i);
  });

  it('pauses on disconnect without revoking Google tokens and blocks sendEmail until reconnected (INT-02)', async () => {
    const row = {
      id: 'i1',
      businessId: 'biz',
      type: IntegrationType.EMAIL_SMTP,
      name: 'SMTP',
      config: good,
      status: IntegrationStatus.CONNECTED,
      enabled: true,
      lastError: null as string | null,
    };
    const repo = {
      findOne: jest.fn().mockResolvedValue(row),
      save: jest.fn((v: unknown) => Promise.resolve(v)),
      manager: { findOne: jest.fn().mockResolvedValue(null) },
    };
    const google = { revoke: jest.fn().mockResolvedValue(undefined) };
    const s = new IntegrationService(repo as never, google as never);

    await s.disconnect('i1', 'biz');
    expect(row.enabled).toBe(false);
    expect(row.status).toBe(IntegrationStatus.DISCONNECTED);
    expect(google.revoke).not.toHaveBeenCalled();

    await expect(s.sendEmail('i1', 'biz', { to: 'user@example.com', subject: 'Hi', text: 'Hello' })).rejects.toThrow(
      'paused',
    );

    jest.spyOn(s, 'verifySmtp').mockResolvedValue({ success: true, message: 'OK' });
    await s.connect('i1', 'biz');
    expect(row.enabled).toBe(true);
    expect(row.status).toBe(IntegrationStatus.CONNECTED);
  });

  it('validates CreateIntegrationDto fields at the boundary (API-01)', async () => {
    const bad = plainToInstance(CreateIntegrationDto, {
      name: ' ',
      type: 'not_a_type',
      config: 'not-an-object',
    });
    const errors = await validate(bad);
    expect(errors.map(e => e.property)).toEqual(expect.arrayContaining(['name', 'type', 'config']));
    const overlong = plainToInstance(CreateIntegrationDto, {
      name: 'x'.repeat(120),
      type: IntegrationType.EMAIL_SMTP,
      config: {},
    });
    expect((await validate(overlong)).map(e => e.property)).toContain('name');
  });
});
