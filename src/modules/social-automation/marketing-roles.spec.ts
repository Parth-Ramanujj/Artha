import { MODULE_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { OWN_BUSINESS_KEY, PUBLIC_KEY, REQUIRED_ROLE_KEY, UNSCOPED_KEY } from '../auth/decorators/auth.decorators';
import { CampaignModule } from '../campaign/campaign.module';
import { GoogleBusinessModule } from '../google-business/google-business.module';
import { GrowthModule } from '../growth/growth.module';
import { LibraryModule } from '../library/library.module';
import { AbTestController } from '../workflow/ab-test.controller';
import { SocialAutomationModule } from './social-automation.module';

type Controller = { name: string; prototype: object };

/**
 * Who may call each Marketing route, read from the metadata the guards use:
 *  - operator: an operator key or higher
 *  - owner: a business's own operator key, or the super admin (@OwnBusinessAdmin)
 *  - admin: only the super admin
 *  - any: every valid key, also a viewer; only for routes that read
 *  - public: no key at all
 * A new route fails this test until someone decides where it belongs.
 */
const EXPECTED: Record<string, Partial<Record<'operator' | 'owner' | 'admin' | 'any' | 'public', string>>> = {
  ScheduledMessageController: { any: 'findAll', operator: 'create cancel' },
  CampaignController: {
    any: 'findAll findOne findRecipients',
    operator: 'create update start addRecipients',
    owner: 'schedule pause cancelCampaign remove',
  },
  ConsentController: { any: 'findAll getConsent', operator: 'updateConsent' },
  CampaignAnalyticsController: { any: 'getSummary getCampaignStats' },
  GrowthController: {
    operator: `getSettings updateSettings listLinks createLink updateLink deleteLink qr greetings previewSummary
      sendSummary compliance`,
  },
  GrowthPublicController: { public: 'widget redirect' },
  LibraryController: {
    operator: `overview listItems createItem updateItem deleteItem itemMedia postNow write listAutomations
      createAutomation updateAutomation toggleAutomation runAutomation deleteAutomation runs`,
  },
  GoogleBusinessController: {
    operator: `overview getConfig sync reviews publishAll redraft saveDraft publish deleteReply skip requestReviews
      writePost`,
    owner: 'updateConfig accounts locations createPost',
  },
  SocialAutomationController: {
    any: `analyticsReport contentProfile contentPlan listReports reportSettings reportHtml reportPdf safetyStatus`,
    operator: `getOverview listAccounts makeContentPlan trendIdeas competitors instagramPosts instagramPostsExport hashtagUsage searchHashtag captionPack
      creative testAccount aiCaption aiImage aiImageProviders aiVideo aiVideoStatus listPosts createPost dmWaiting
      commentQueue agentSettings approvalQueue updatePost publishPostNow resolvePost listRules toggleRule
      simulateComment listLogs listInbox broadcastAudience listInboxMessages sendInboxMessage sendInboxMedia`,
    owner: `createAccount updateAccount analyticsRefresh saveContentProfile saveReportSettings generateReport setPaused
      deleteAccount linkedinConnect instagramConnect youtubeConnect dmResume sendCommentReply dismissComment
      saveAgentSettings decidePost approvalLink deletePost createRule updateRule deleteRule broadcast`,
  },
  SocialWebhookController: {
    public: `verify media approvePage approveDecision aiMedia linkedinCallback instagramCallback receiveTelegram
      receive`,
  },
  MetaAdsController: {
    operator: 'account pages campaigns campaignAds locations',
    admin: 'connect updateSettings disconnect create setStatus setBudget',
  },
  YoutubeStudioController: {
    operator: 'getSettings stats report playlists resolveChannel split jobs job aiMetadata unanswered reply',
    owner: 'saveSettings bulkReplace',
  },
  AbTestController: { any: 'findAll findOne', operator: 'create update start complete', admin: 'remove' },
};

// From the modules, so that a new controller in one of them is checked too.
const CONTROLLERS: Controller[] = [
  ...[CampaignModule, GrowthModule, LibraryModule, GoogleBusinessModule, SocialAutomationModule].flatMap(
    m => Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, m) as Controller[],
  ),
  AbTestController,
];

const words = (list: string) => list.trim().split(/\s+/).sort();

function access(controller: Controller): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const name of Object.getOwnPropertyNames(controller.prototype)) {
    if (name === 'constructor') continue;
    const handler = Object.getOwnPropertyDescriptor(controller.prototype, name)?.value as object;
    if (!Reflect.hasMetadata(PATH_METADATA, handler)) continue; // a helper, not a route
    const read = (key: string) =>
      (Reflect.getMetadata(key, handler) ?? Reflect.getMetadata(key, controller)) as string | undefined;
    const role = read(REQUIRED_ROLE_KEY) ?? 'any';
    const who = read(PUBLIC_KEY) ? 'public' : role === 'admin' && read(OWN_BUSINESS_KEY) ? 'owner' : role;
    (out[who] ??= []).push(name);
  }
  for (const list of Object.values(out)) list.sort();
  return out;
}

describe('who may call the Marketing routes', () => {
  it('covers every controller of the Marketing modules', () => {
    expect(CONTROLLERS.map(c => c.name).sort()).toEqual(Object.keys(EXPECTED).sort());
  });

  it.each(CONTROLLERS.map(c => [c.name, c] as const))('%s', (name, controller) => {
    const expected = Object.entries(EXPECTED[name] ?? {}).map(([who, list]) => [who, words(list)] as const);
    expect(access(controller)).toEqual(Object.fromEntries(expected));
  });

  it('every controller that takes a key refuses a deactivated business', () => {
    const open = CONTROLLERS.filter(c => !Reflect.getMetadata('requireActiveBusiness', c)).map(c => c.name);
    expect(open.sort()).toEqual(['GrowthPublicController', 'SocialWebhookController']);
  });

  it('business-wide controllers refuse a key that is limited to some WhatsApp numbers', () => {
    const limited = CONTROLLERS.filter(c => Reflect.getMetadata(UNSCOPED_KEY, c)).map(c => c.name);
    expect(limited.sort()).toEqual([
      'GoogleBusinessController',
      'GrowthController',
      'LibraryController',
      'MetaAdsController',
      'SocialAutomationController',
      'YoutubeStudioController',
    ]);
  });
});
