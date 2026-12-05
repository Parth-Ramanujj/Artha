import { BadRequestException } from '@nestjs/common';
import { IntegrationService, readSmtpConfig } from './integration.service';
import { IntegrationType } from './entities/integration.entity';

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

  it('is offered as an integration type', () => {
    const types = service.getAvailableTypes();
    expect(types).toContainEqual(expect.objectContaining({ type: IntegrationType.EMAIL_SMTP, category: 'email' }));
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

  describe('through SMTP_RELAY_URL (hosts that block SMTP ports)', () => {
    beforeEach(() => {
      process.env.SMTP_RELAY_URL = 'https://relay.test/artha/mail-relay/';
      process.env.SMTP_RELAY_TOKEN = 'relay-token';
    });
    afterEach(() => {
      delete process.env.SMTP_RELAY_URL;
      delete process.env.SMTP_RELAY_TOKEN;
      jest.restoreAllMocks();
    });

    it('checks the login and sends over HTTPS with the token, passing on the relay reason', async () => {
      const relay = jest
        .spyOn(global, 'fetch')
        .mockResolvedValueOnce(new Response(JSON.stringify({ success: true, message: 'Logged in' })))
        .mockResolvedValueOnce(new Response(JSON.stringify({ success: true, messageId: '<m1>' })))
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ success: false, message: 'smtp.example.com refused the login' }), {
            status: 400,
          }),
        );
      await expect(service.verifySmtp(good)).resolves.toEqual({ success: true, message: 'Logged in' });
      const [url, init] = relay.mock.calls[0] as [string, RequestInit];
      expect(url).toBe('https://relay.test/artha/mail-relay/');
      expect((init.headers as Record<string, string>)['x-relay-token']).toBe('relay-token');
      expect(JSON.parse(init.body as string)).toEqual({ smtp: { ...good, port: 587 }, verifyOnly: true });

      const sender = new IntegrationService({} as never);
      jest
        .spyOn(sender, 'findOne')
        .mockResolvedValue({ id: 'e1', type: IntegrationType.EMAIL_SMTP, config: good } as never);
      const msg = { to: 'lead@example.com', subject: 'Hi', text: 'Hello' };
      await expect(sender.sendEmail('e1', 'biz', msg)).resolves.toEqual({ success: true, messageId: '<m1>' });
      await expect(sender.sendEmail('e1', 'biz', msg)).rejects.toThrow('smtp.example.com refused the login');
    });

    it('says when the relay cannot be reached', async () => {
      jest.spyOn(global, 'fetch').mockRejectedValueOnce(new Error('timeout'));
      await expect(service.verifySmtp(good)).resolves.toEqual({
        success: false,
        message: 'Mail relay is not reachable: timeout',
      });
    });
  });

  it('reports a failed login instead of throwing (no mail is sent)', async () => {
    const result = await service.verifySmtp({ ...good, host: '127.0.0.1', port: 1 });
    expect(result.success).toBe(false);
    expect(result.message).toMatch(/SMTP login failed/);
  });
});
