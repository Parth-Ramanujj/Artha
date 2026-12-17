import { AddSocialCommentAgent1791800000000 } from '../../database/migrations/1791800000000-AddSocialCommentAgent';
import { AddSocialPostApproval1791600000000 } from '../../database/migrations/1791600000000-AddSocialPostApproval';
import { AddSocialContentPlans1791500000000 } from '../../database/migrations/1791500000000-AddSocialContentPlans';
import { AddSocialReports1791400000000 } from '../../database/migrations/1791400000000-AddSocialReports';
import { DataSource } from 'typeorm';
import { AddSocialAutomation1788600000000 } from '../../database/migrations/1788600000000-AddSocialAutomation';
import { AddSocialMessages1789400000000 } from '../../database/migrations/1789400000000-AddSocialMessages';
import { AddSocialAccountAiAutoReply1789600000000 } from '../../database/migrations/1789600000000-AddSocialAccountAiAutoReply';
import { AddSocialAccountSafety1791200000000 } from '../../database/migrations/1791200000000-AddSocialAccountSafety';
import {
  SocialAccount,
  SocialCommentLog,
  SocialCommentRule,
  SocialMessage,
  SocialPost,
} from './entities/social-automation.entity';
import { assertSecretsEncrypted, secretTransformer } from './entities/secret.transformer';
import { needsHuman, SocialSafetyService, withinReplyWindow } from './social-safety.service';

jest.setTimeout(20_000); // a busy machine; a test normally takes milliseconds

const HOUR = 60 * 60_000;

describe('needsHuman', () => {
  it.each([
    ['STOP', 'stop'],
    ['please band karo messages', 'stop'],
    ['can I talk to a human', 'human'],
    ['I want a refund', 'sensitive'],
    ['paisa pacha aapo', 'sensitive'],
    ['what is the price?', null],
    ['', null],
  ])('%s → %s', (text, expected) => expect(needsHuman(text)).toBe(expected));
});

describe('withinReplyWindow', () => {
  const now = Date.now();
  it('allows a reply 23 hours after the last customer message', () =>
    expect(withinReplyWindow(new Date(now - 23 * HOUR), now)).toBe(true));
  it('refuses after 24 hours and when the customer never wrote', () => {
    expect(withinReplyWindow(new Date(now - 24 * HOUR), now)).toBe(false);
    expect(withinReplyWindow(null, now)).toBe(false);
  });
});

describe('SocialSafetyService', () => {
  let ds: DataSource;
  let safety: SocialSafetyService;
  let account: SocialAccount;
  let audit: { log: jest.Mock };
  const prevPaused = process.env.AGENT_PAUSED;

  const inbound = (threadId: string, ageMs: number) =>
    ds.getRepository(SocialMessage).save({
      businessId: 'b',
      accountId: account.id,
      platform: 'instagram',
      threadId,
      direction: 'in',
      text: 'hi',
      createdAt: new Date(Date.now() - ageMs),
    });

  beforeEach(async () => {
    delete process.env.AGENT_PAUSED;
    ds = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [SocialAccount, SocialPost, SocialCommentRule, SocialCommentLog, SocialMessage],
    });
    await ds.initialize();
    const qr = ds.createQueryRunner();
    await new AddSocialAutomation1788600000000().up(qr);
    await new AddSocialMessages1789400000000().up(qr);
    await new AddSocialAccountAiAutoReply1789600000000().up(qr);
    await new AddSocialAccountSafety1791200000000().up(qr);
    await new AddSocialReports1791400000000().up(qr);
    await new AddSocialContentPlans1791500000000().up(qr);
    await new AddSocialPostApproval1791600000000().up(qr);
    await new AddSocialCommentAgent1791800000000().up(qr);
    account = await ds.getRepository(SocialAccount).save({
      businessId: 'b',
      platform: 'instagram',
      accountName: 'Shop',
      accountId: '1784',
      accessToken: 'tok',
      pageId: '1784',
      metadata: '{}',
    });
    audit = { log: jest.fn() };
    safety = new SocialSafetyService(
      ds.getRepository(SocialMessage),
      ds.getRepository(SocialCommentLog),
      audit as never,
    );
  });

  afterEach(async () => {
    await ds.destroy();
    if (prevPaused === undefined) delete process.env.AGENT_PAUSED;
    else process.env.AGENT_PAUSED = prevPaused;
  });

  it('existing accounts default to live with caps of 200', () => {
    expect(account).toMatchObject({ dryRun: false, paused: false, dailyReplyCap: 200, dailyDmCap: 200 });
  });

  it('AGENT_PAUSED blocks every outbound action, manual ones too, and audits it', async () => {
    process.env.AGENT_PAUSED = 'true';
    await expect(safety.check(account, 'publish', { automated: false })).resolves.toMatchObject({ mode: 'blocked' });
    const [action, context, severity] = audit.log.mock.calls[0] as [
      string,
      { businessId: string; metadata: object },
      string,
    ];
    expect([action, severity, context.businessId]).toEqual(['social_outbound', 'warn', 'b']);
    expect(context.metadata).toMatchObject({ mode: 'blocked', action: 'publish' });
  });

  it('a paused account sends nothing', async () => {
    account.paused = true;
    await expect(safety.check(account, 'comment_reply', { automated: true })).resolves.toMatchObject({
      mode: 'blocked',
    });
  });

  it('blocks a DM outside the 24-hour window, even from a person', async () => {
    await inbound('old', 25 * HOUR);
    await expect(safety.check(account, 'dm', { automated: false, threadId: 'old' })).resolves.toMatchObject({
      mode: 'blocked',
      reason: "Outside Meta's 24-hour window since the customer's last message",
    });
    await expect(safety.check(account, 'dm', { automated: false, threadId: 'never-wrote' })).resolves.toMatchObject({
      mode: 'blocked',
    });
    await inbound('fresh', HOUR);
    await expect(safety.check(account, 'dm', { automated: false, threadId: 'fresh' })).resolves.toEqual({
      mode: 'live',
    });
  });

  it('dry-run holds automated sends but not a person in the dashboard', async () => {
    account.dryRun = true;
    await inbound('t', HOUR);
    await expect(safety.check(account, 'dm', { automated: true, threadId: 't' })).resolves.toEqual({
      mode: 'dry_run',
    });
    await expect(safety.check(account, 'dm', { automated: false, threadId: 't' })).resolves.toEqual({ mode: 'live' });
    await expect(safety.check(account, 'publish', { automated: true })).resolves.toEqual({ mode: 'dry_run' });
  });

  it('stops automated DMs at the daily cap', async () => {
    account.dailyDmCap = 2;
    await inbound('t', HOUR);
    const out = { businessId: 'b', accountId: account.id, platform: 'instagram' as const, threadId: 't' };
    await ds.getRepository(SocialMessage).save([
      { ...out, direction: 'out', text: 'a', createdAt: new Date() },
      { ...out, direction: 'out', text: 'b', createdAt: new Date() },
    ]);
    await expect(safety.check(account, 'dm', { automated: true, threadId: 't' })).resolves.toMatchObject({
      mode: 'blocked',
      reason: 'Daily cap reached (2/2)',
    });
    // A person replying by hand is not capped.
    await expect(safety.check(account, 'dm', { automated: false, threadId: 't' })).resolves.toEqual({ mode: 'live' });
  });

  it('stops automated comment replies at the daily cap', async () => {
    account.dailyReplyCap = 1;
    await ds.getRepository(SocialCommentLog).save({
      businessId: 'b',
      platform: 'instagram',
      postId: 'p',
      commentId: 'c',
      commentText: 'nice',
      replied: true,
    });
    await expect(safety.check(account, 'comment_reply', { automated: true })).resolves.toMatchObject({
      mode: 'blocked',
    });
  });
});

describe('secretTransformer', () => {
  const prev = process.env.GOOGLE_TOKEN_ENCRYPTION_KEY;
  afterEach(() => {
    if (prev === undefined) delete process.env.GOOGLE_TOKEN_ENCRYPTION_KEY;
    else process.env.GOOGLE_TOKEN_ENCRYPTION_KEY = prev;
  });

  it('encrypts with the key, reads it back, and still reads old plain-text tokens', () => {
    process.env.GOOGLE_TOKEN_ENCRYPTION_KEY = 'test-key';
    const stored = secretTransformer.to('IGAAtoken') as string;
    expect(stored).not.toContain('IGAAtoken');
    expect(stored.startsWith('v1.')).toBe(true);
    expect(secretTransformer.from(stored)).toBe('IGAAtoken');
    expect(secretTransformer.from('EAAplain')).toBe('EAAplain');
    expect(secretTransformer.to(stored)).toBe(stored); // never encrypted twice
  });

  it('a token it cannot read is written back unchanged, so saving a setting never erases it', () => {
    process.env.GOOGLE_TOKEN_ENCRYPTION_KEY = 'old-key';
    const stored = secretTransformer.to('tok') as string;
    process.env.GOOGLE_TOKEN_ENCRYPTION_KEY = 'new-key';
    expect(secretTransformer.to(secretTransformer.from(stored))).toBe(stored);
    process.env.GOOGLE_TOKEN_ENCRYPTION_KEY = 'old-key';
    expect(secretTransformer.from(stored)).toBe('tok');
  });

  it('a live server without the key takes no new login', () => {
    const env = process.env.NODE_ENV;
    delete process.env.GOOGLE_TOKEN_ENCRYPTION_KEY;
    try {
      process.env.NODE_ENV = 'production';
      expect(assertSecretsEncrypted).toThrow('GOOGLE_TOKEN_ENCRYPTION_KEY');
      process.env.GOOGLE_TOKEN_ENCRYPTION_KEY = 'k';
      expect(assertSecretsEncrypted).not.toThrow();
    } finally {
      process.env.NODE_ENV = env;
    }
  });
});
