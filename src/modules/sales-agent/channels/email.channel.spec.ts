import { IntegrationType } from '../../integrations/entities/integration.entity';
import type { SalesAgentConfig } from '../entities/sales-agent.entity';
import { EmailSalesChannel } from './email.channel';
import { spawnSync } from 'node:child_process';

const mockConnect = jest.fn(() => Promise.resolve());
jest.mock('imapflow', () => ({
  ImapFlow: jest.fn(() => ({
    connect: mockConnect,
    getMailboxLock: () => Promise.resolve({ release: jest.fn() }),
    fetch: () => [],
    logout: () => Promise.resolve(),
  })),
}));

describe('reading replies', () => {
  // In its own process: the old parser overflowed the stack outside its promise, which ends the process.
  it('survives an email with thousands of nested address groups', () => {
    const script = `
      const raw = 'From: a@b.com\\r\\nTo: ' + 'a: '.repeat(5000) + 'x@y.com\\r\\nSubject: s\\r\\n\\r\\nhello';
      require('mailparser').simpleParser(Buffer.from(raw)).then(m => process.stdout.write(m.text.trim()));`;
    const res = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8' });
    expect(res.stderr).toBe('');
    expect(res.stdout).toBe('hello');
  });
});

describe('a way to say no in every cold email', () => {
  const config = {
    businessId: 'biz',
    email: { integrationId: 'i1', optOutLine: 'Reply "no thanks"', postalAddress: '1 Road' },
  } as SalesAgentConfig;
  const url = 'https://api.example.com/api/sales-agent/unsubscribe/p1';
  const setup = (type: IntegrationType) => {
    const integrations = {
      findOne: () =>
        Promise.resolve({
          id: 'i1',
          type,
          config: { host: 'smtp.b.co', port: 587, username: 'u', password: 'p', fromAddress: 'a@b.co' },
        }),
      sendEmail: jest.fn(() => Promise.resolve({ messageId: 'm1' })),
    };
    const google = { gmailSend: jest.fn(() => Promise.resolve({ id: 'g1' })) };
    return { integrations, google, channel: new EmailSalesChannel(integrations as never, google as never) };
  };

  it('asks for a reply only from a mailbox that is read', async () => {
    const smtp = setup(IntegrationType.EMAIL_SMTP).channel;
    const poll = () => smtp.pollReplies(config, new Date(), () => Promise.resolve(false));
    // Not before its mailbox was opened: the IMAP address may be wrong.
    mockConnect.mockRejectedValueOnce(new Error('no such host'));
    await expect(poll()).rejects.toThrow('no such host');
    await expect(smtp.footer(config, url)).resolves.toBe(`Unsubscribe: ${url}\n1 Road`);
    await poll();
    await expect(smtp.footer(config, url)).resolves.toBe(`Reply "no thanks"\nUnsubscribe: ${url}\n1 Road`);
    const moved = { ...config, email: { ...config.email, imapHost: 'other.b.co' } };
    await expect(smtp.footer(moved, url)).resolves.toBe(`Unsubscribe: ${url}\n1 Road`);
    for (const type of [IntegrationType.GOOGLE_GMAIL, IntegrationType.EMAIL_BREVO]) {
      await expect(setup(type).channel.footer(config, url)).resolves.toBe(`Unsubscribe: ${url}\n1 Road`);
    }
  });

  it('carries the one-click headers on every mailbox type, and none without a link', async () => {
    const headers = { 'List-Unsubscribe': `<${url}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' };
    const msg = { to: 'a@b.co', subject: 's', body: 'b', unsubscribeUrl: url };
    const gmail = setup(IntegrationType.GOOGLE_GMAIL);
    await gmail.channel.send(config, msg);
    expect(gmail.google.gmailSend).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ headers }));
    const brevo = setup(IntegrationType.EMAIL_BREVO);
    await brevo.channel.send(config, msg);
    expect(brevo.integrations.sendEmail).toHaveBeenCalledWith('i1', 'biz', expect.objectContaining({ headers }));
    await brevo.channel.send(config, { ...msg, unsubscribeUrl: '' });
    expect(brevo.integrations.sendEmail).toHaveBeenLastCalledWith(
      'i1',
      'biz',
      expect.objectContaining({ headers: undefined }),
    );
  });
});
