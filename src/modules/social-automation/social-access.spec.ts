import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import type { ApiKey } from '../auth/entities/api-key.entity';
import { SocialAutomationController } from './controllers/social-automation.controller';
import { YoutubeStudioController } from './controllers/youtube-studio.controller';
import * as entities from './entities/social-automation.entity';
import { SocialAnalyticsService } from './social-analytics.service';
import { SocialApprovalService } from './social-approval.service';
import { SocialAutomationService } from './social-automation.service';
import { SocialCommentAgentService } from './social-comment-agent.service';
import { SocialContentService } from './social-content.service';
import { SocialDmAgentService } from './social-dm-agent.service';
import { SocialGrowthService } from './social-growth.service';
import { SocialInboxService } from './social-inbox.service';
import { SocialReportsService } from './social-reports.service';
import { SocialSafetyService } from './social-safety.service';
import { YoutubeStudioService } from './youtube-studio.service';

jest.setTimeout(20_000); // a busy machine; a test normally takes milliseconds

const {
  SocialAccount,
  SocialAccountStat,
  SocialCommentLog,
  SocialCommentRule,
  SocialContentPlan,
  SocialDmThread,
  SocialHashtagSearch,
  SocialMediaInsight,
  SocialMessage,
  SocialPost,
  SocialReport,
} = entities;

const me = { name: 'Me', businessId: 'mine' } as ApiKey;
const other = { name: 'Other', businessId: 'theirs' } as ApiKey;
const req = { headers: {}, protocol: 'https', get: () => 'api.example' } as never;

/** Every service of the Social page on SQLite. Only Meta, YouTube and the AI are fakes: any use of them is counted. */
describe('the Social page stays inside its own business', () => {
  let ds: DataSource;
  let social: SocialAutomationController;
  let studio: YoutubeStudioController;
  let meta: Record<'connectAccount' | 'replyToComment' | 'sendMessage' | 'sendAttachment', jest.Mock>;
  let youtube: { call: jest.Mock; reply: jest.Mock; quota: jest.Mock };
  let ai: { complete: jest.Mock };
  let mine: entities.SocialAccount;
  let theirs: entities.SocialAccount;

  beforeEach(async () => {
    ds = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: Object.values(entities).filter(e => typeof e === 'function') as never,
      synchronize: true,
    });
    await ds.initialize();
    const repo = ds.getRepository.bind(ds);
    meta = {
      connectAccount: jest.fn().mockResolvedValue({ valid: true, name: 'Cakes' }),
      replyToComment: jest.fn().mockResolvedValue({ success: true }),
      sendMessage: jest.fn().mockResolvedValue({ success: true, messageId: 'mid' }),
      sendAttachment: jest.fn().mockResolvedValue({ success: true, messageId: 'mid2' }),
    };
    youtube = { call: jest.fn(), reply: jest.fn(), quota: jest.fn() };
    ai = { complete: jest.fn() };
    const graph = meta as never;
    const safety = new SocialSafetyService(repo(SocialMessage), repo(SocialCommentLog));
    const service = new SocialAutomationService(
      repo(SocialAccount),
      repo(SocialPost),
      repo(SocialCommentRule),
      repo(SocialCommentLog),
      repo(SocialMessage),
      graph,
      safety,
    );
    const businesses = {
      assertSessionUsable: (_key: ApiKey, id: string) =>
        id === 'my-number' ? Promise.resolve() : Promise.reject(new Error('not available to you')),
    } as never;
    social = new SocialAutomationController(
      service,
      businesses,
      new SocialInboxService(repo(SocialAccount), repo(SocialMessage), graph, service, safety),
      {} as never,
      youtube as never,
      new SocialAnalyticsService(repo(SocialAccount), repo(SocialAccountStat), repo(SocialMediaInsight), graph),
      new SocialReportsService(
        repo(SocialAccount),
        repo(SocialAccountStat),
        repo(SocialMediaInsight),
        repo(SocialReport),
      ),
      new SocialContentService(
        repo(SocialAccount),
        repo(SocialMediaInsight),
        repo(SocialContentPlan),
        ai as never,
        {} as never,
      ),
      new SocialApprovalService(repo(SocialPost), repo(SocialAccount)),
      new SocialCommentAgentService(repo(SocialCommentLog), repo(SocialAccount), graph, safety, {} as never),
      new SocialDmAgentService(repo(SocialDmThread), safety, {} as never),
      new SocialGrowthService(repo(SocialAccount), repo(SocialHashtagSearch), graph),
    );
    studio = new YoutubeStudioController(
      new YoutubeStudioService(
        repo(SocialAccount),
        repo(SocialPost),
        repo(SocialCommentLog),
        youtube as never,
        {} as never,
        {} as never,
        {} as never,
        ai as never,
      ),
      businesses,
    );
    mine = await account('mine', '1');
    theirs = await account('theirs', '2');
  });

  afterEach(() => ds.destroy());

  const account = (businessId: string, accountId: string, platform: entities.SocialPlatform = 'instagram') =>
    ds.getRepository(SocialAccount).save({
      businessId,
      platform,
      accountName: 'Cakes',
      accountId,
      pageId: '99',
      accessToken: 'SECRET-TOKEN',
      metadata: '{}',
    });
  const post = (over: object = {}) =>
    ds.getRepository(SocialPost).save({
      businessId: 'theirs',
      accountId: theirs.id,
      platform: 'instagram' as const,
      caption: 'Fresh cakes',
      mediaUrl: 'https://cdn.example/c.jpg',
      approval: 'pending' as const,
      ...over,
    });
  const rule = { name: 'r', keywords: ['price'], replyTemplates: ['See our page'] };

  it('an id of another business is refused on every route and nothing is changed or sent', async () => {
    const { id: postId } = await post();
    const { id: unknownId } = await post({ status: 'unknown' });
    const { id: ruleId } = await social.createRule(other, rule as never);
    const { id: logId } = await ds.getRepository(SocialCommentLog).save({
      businessId: 'theirs',
      accountId: theirs.id,
      platform: 'instagram',
      postId: 'p',
      commentId: 'c',
      commentText: 'price?',
      replyText: 'draft',
      status: 'pending',
    });
    const { id: threadRow } = await ds
      .getRepository(SocialDmThread)
      .save({ businessId: 'theirs', accountId: theirs.id, threadId: 't', mode: 'human' });
    const channel = await account('theirs', 'UC' + 'a'.repeat(22), 'youtube');
    const a = theirs.id;
    const dump = () => Promise.all(ds.entityMetadatas.map(m => ds.getRepository(m.target).find()));
    const before = JSON.stringify(await dump());

    const calls: Record<string, () => Promise<unknown>> = {
      updateAccount: () => social.updateAccount(me, a, { accountName: 'stolen' }),
      deleteAccount: () => social.deleteAccount(me, a),
      testAccount: () => social.testAccount(me, a),
      analyticsReport: () => social.analyticsReport(me, a),
      analyticsRefresh: () => social.analyticsRefresh(me, a),
      contentProfile: () => social.contentProfile(me, a),
      saveContentProfile: () => social.saveContentProfile(me, a, {}),
      contentPlan: () => social.contentPlan(me, a, '2030-01'),
      makeContentPlan: () => social.makeContentPlan(me, a, { month: '2030-01' }),
      trendIdeas: () => social.trendIdeas(me, a, {}),
      captionPack: () => social.captionPack(me, a, { topic: 'cake' }),
      creative: () => social.creative(me, a, { photo: 'aGk=', headline: 'x' }, req),
      competitors: () => social.competitors(me, a),
      instagramPosts: () => social.instagramPosts(me, a, 'rival'),
      instagramPostsExport: () => social.instagramPostsExport(me, a, 'rival', undefined, {} as never),
      hashtagUsage: () => social.hashtagUsage(me, a),
      searchHashtag: () => social.searchHashtag(me, a, { hashtag: 'cake' }),
      reportSettings: () => social.reportSettings(me, a),
      saveReportSettings: () => social.saveReportSettings(me, a, {}),
      generateReport: () => social.generateReport(me, a, { period: 'week' }),
      createPost: () => social.createPost(me, { platform: 'instagram', accountId: a, caption: 'x' } as never),
      updatePost: () => social.updatePost(me, postId, { caption: 'x' }),
      publishPostNow: () => social.publishPostNow(me, postId),
      resolvePost: () => social.resolvePost(me, unknownId, { live: true }),
      decidePost: () => social.decidePost(me, postId, { decision: 'approve' }),
      approvalLink: () => social.approvalLink(me, postId, req),
      deletePost: () => social.deletePost(me, postId),
      updateRule: () => social.updateRule(me, ruleId, { name: 'x' }),
      toggleRule: () => social.toggleRule(me, ruleId, { enabled: false }),
      deleteRule: () => social.deleteRule(me, ruleId),
      sendCommentReply: () => social.sendCommentReply(me, logId, { text: 'hi' }),
      dismissComment: () => social.dismissComment(me, logId),
      agentSettings: () => social.agentSettings(me, a),
      saveAgentSettings: () => social.saveAgentSettings(me, a, {}),
      dmResume: () => social.dmResume(me, threadRow),
      sendInboxMessage: () => social.sendInboxMessage(me, a, 't', { text: 'hi' }),
      sendInboxMedia: () => social.sendInboxMedia(me, a, 't', { base64: 'aGk=', mimetype: 'image/png' }),
      youtubeSettings: () => studio.getSettings(me, channel.id),
      youtubeSave: () => studio.saveSettings(me, channel.id, {}),
      youtubeStats: () => studio.stats(me, channel.id),
      youtubeReport: () => studio.report(me, channel.id),
      youtubePlaylists: () => studio.playlists(me, channel.id),
      youtubeResolve: () => studio.resolveChannel(me, channel.id, { input: '@cakes' }),
      youtubeReplace: () => studio.bulkReplace(me, channel.id, { find: 'a', replace: 'b', dryRun: false }),
      youtubeSplit: () => studio.split(me, { accountId: channel.id, title: 't' } as never, { path: 'x' }),
      youtubeJob: () => studio.job(me, randomUUID()),
      youtubeReply: () => studio.reply(me, logId, { text: 'hi' }),
    };
    const letThrough: string[] = [];
    for (const [route, call] of Object.entries(calls)) {
      const status = await call().then(
        () => 'ok',
        (err: { status?: number; message?: string }) => err.status ?? String(err.message),
      );
      if (status !== 404) letThrough.push(`${route}: ${status}`);
    }
    expect(letThrough).toEqual([]);
    expect(JSON.stringify(await dump())).toBe(before);
    for (const fake of [...Object.values(meta), youtube.call, youtube.reply, ai.complete])
      expect(fake).not.toHaveBeenCalled();
  });

  it('lists show only their own rows, and never a token', async () => {
    await post();
    await social.createRule(other, rule as never);
    await ds.getRepository(SocialMessage).save({
      businessId: 'theirs',
      accountId: theirs.id,
      platform: 'instagram',
      threadId: 't',
      direction: 'in',
      text: 'hi',
      createdAt: new Date(),
    });
    for (const list of [
      social.listPosts(me),
      social.listRules(me),
      social.listLogs(me),
      social.listReports(me, theirs.id),
      social.listInbox(me, 'instagram'),
      social.listInboxMessages(me, theirs.id, 't'),
      social.approvalQueue(me),
      social.commentQueue(me),
      social.dmWaiting(me),
      studio.unanswered(me),
      studio.jobs(me),
    ])
      expect(await list).toEqual([]);
    expect(await social.broadcastAudience(me, 'instagram')).toEqual({ count: 0 });
    expect(await social.broadcastAudience(other, 'instagram')).toEqual({ count: 1 });
    expect(await social.getOverview(me)).toMatchObject({ totalAccounts: 1, totalPosts: 0, totalRules: 0 });
    const accounts = await social.listAccounts(me);
    expect(accounts.map(a => a.id)).toEqual([mine.id]);
    expect(JSON.stringify([accounts, await social.safetyStatus(me)])).not.toContain('SECRET-TOKEN');
  });

  it('the pause switch stops only the accounts of that business', async () => {
    expect(await social.setPaused(me, { paused: true })).toEqual({ paused: true, accounts: 1 });
    expect((await social.safetyStatus(me)).accounts).toEqual([expect.objectContaining({ paused: true })]);
    expect((await social.safetyStatus(other)).accounts).toEqual([expect.objectContaining({ paused: false })]);
  });

  it("YouTube alerts cannot be set to another business's WhatsApp number", async () => {
    const channel = await account('mine', 'UC' + 'b'.repeat(22), 'youtube');
    const save = (sessionId: string) => studio.saveSettings(me, channel.id, { alerts: { sessionId } });
    await expect(save('their-number')).rejects.toThrow('not available to you');
    expect((await studio.getSettings(me, channel.id)).settings.alerts.sessionId).toBe('');
    expect(await save('my-number')).toMatchObject({ alerts: { sessionId: 'my-number' } });
  });

  it('a person can answer a chat, and the answer is kept in it', async () => {
    await ds.getRepository(SocialMessage).save({
      businessId: 'mine',
      accountId: mine.id,
      platform: 'instagram',
      threadId: 't',
      direction: 'in',
      text: 'open today?',
      createdAt: new Date(Date.now() - 1000),
    });
    await social.sendInboxMessage(me, mine.id, 't', { text: 'Yes, until 9' });
    expect(meta.sendMessage).toHaveBeenCalledWith('99', 't', 'Yes, until 9', 'SECRET-TOKEN', []);
    expect((await social.listInboxMessages(me, mine.id, 't')).map(m => m.text)).toEqual([
      'open today?',
      'Yes, until 9',
    ]);
  });

  describe('comment rules', () => {
    it.each([
      ['no keyword', { keywords: [' '] }, 'at least one keyword'],
      ['a broken regex', { matchType: 'regex', keywords: ['('] }, 'Invalid regex'],
      ['a very long regex', { matchType: 'regex', keywords: ['a'.repeat(201)] }, 'longer than'],
      ['an empty automatic DM', { autoDm: true }, 'Write the DM text'],
      ['nothing to do', { replyTemplates: [] }, 'does nothing'],
    ])('refuses %s, when saved and when changed', async (_name, bad, message) => {
      await expect(social.createRule(me, { ...rule, ...bad } as never)).rejects.toThrow(message);
      const { id } = await social.createRule(me, rule as never);
      await expect(social.updateRule(me, id, bad as never)).rejects.toThrow(message);
      expect(await social.listRules(me)).toMatchObject([{ keywords: '["price"]', replyTemplates: '["See our page"]' }]);
    });

    it('a test shows the reply without sending it, and a rule that is off does not match', async () => {
      const { id } = await social.createRule(me, rule as never);
      const simulate = () => social.simulateComment(me, { commentText: 'What PRICE?' });
      expect(await simulate()).toMatchObject({ matched: true, ruleId: id, generatedReply: 'See our page' });
      expect(meta.replyToComment).not.toHaveBeenCalled();
      await social.toggleRule(me, id, { enabled: false });
      expect(await simulate()).toMatchObject({ matched: false });
      expect(await social.deleteRule(me, id)).toEqual({ success: true });
      expect(await social.listRules(me)).toEqual([]);
    });
  });
});
