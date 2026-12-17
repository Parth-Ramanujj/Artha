import { plainMt, type Mt } from '../../i18n/plainMt.ts';
import type {
  SocialAccount,
  SocialAccountInput,
  SocialCommentLog,
  SocialCommentRule,
  SocialMediaType,
  SocialPost,
  SocialPostInput,
  SocialPostStatus,
  SocialPlatform,
  SocialRuleInput,
} from '../../types/socialAutomation';

const PLATFORM_NAMES: Record<string, string> = {
  instagram: 'Instagram',
  facebook: 'Facebook',
  telegram: 'Telegram',
  youtube: 'YouTube',
  x: 'X',
  linkedin: 'LinkedIn',
};
export const platformName = (platform: string, mt: Mt = plainMt): string =>
  platform === 'all' ? mt('All platforms') : (PLATFORM_NAMES[platform] ?? platform);

export const postStatusLabels = (mt: Mt): Record<SocialPostStatus, string> => ({
  draft: mt('Draft'),
  scheduled: mt('Scheduled'),
  publishing: mt('Being published'),
  published: mt('Published'),
  failed: mt('Not published'),
  unknown: mt('Needs your check'),
});

export const matchLabels = (mt: Mt): Record<string, string> => ({
  contains: mt('Contains a keyword'),
  exact: mt('Exact match'),
  regex: mt('Regex'),
  all: mt('Every comment'),
});
export const MATCH_LABEL = matchLabels(plainMt);

export const errText = (err: unknown, fallback: string): string =>
  err instanceof Error && err.message ? err.message : fallback;

export const clip = (s: string, n = 120): string => (s.length > n ? `${s.slice(0, n)}…` : s);

export const isMeta = (platform: string): boolean => platform === 'instagram' || platform === 'facebook';
export const isTextOnly = (platform: string): boolean => platform === 'x' || platform === 'linkedin';

/** A JSON list of strings as the server stores it; anything else is an empty list. */
export function parseList(json: string | null | undefined): string[] {
  try {
    const v: unknown = JSON.parse(json || '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

// ── Times ──

/** An ISO instant as the local time a datetime-local field shows; empty when there is none. */
export function toLocalInput(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  const two = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}:${two(d.getMinutes())}`;
}

/** datetime-local has no time zone: it is the viewer's local time. */
export const fromLocalInput = (value: string): string | null => (value ? new Date(value).toISOString() : null);

// ── Posts ──

export const canEditPost = (p: SocialPost): boolean => ['draft', 'scheduled', 'failed'].includes(p.status);

/** The server refuses a post that is waiting for approval, or whose last try may already be live. */
export const canPublishPost = (p: SocialPost): boolean =>
  canEditPost(p) && p.approval !== 'pending' && p.approval !== 'rejected';

export const isVideoPost = (p: Pick<SocialPost, 'mediaType' | 'platform'>): boolean =>
  p.mediaType === 'VIDEO' || p.platform === 'youtube';

export interface Outcome {
  ok: boolean;
  text: string;
}

const isDryRun = (error: string | null | undefined) => /^Dry run/i.test(error ?? '');

/** What really happened to a post the server returned after saving, scheduling or publishing it. */
export function postOutcome(p: SocialPost, mt: Mt = plainMt): Outcome {
  const where = platformName(p.platform);
  switch (p.status) {
    case 'published':
      return {
        ok: true,
        text: p.error
          ? mt('Post published on {{platform}}, but: {{reason}}', { platform: where, reason: p.error })
          : mt('Post published on {{platform}}.', { platform: where }),
      };
    case 'publishing':
      return {
        ok: true,
        text: mt('The post is being published on {{platform}}. This page updates by itself.', { platform: where }),
      };
    case 'unknown':
      return {
        ok: false,
        text: mt(
          'Artha could not tell whether the post went out. Look at your {{platform}} account first, then press "It is live" or "It is not live" on the post.',
          { platform: where },
        ),
      };
    case 'scheduled':
      if (p.error) return { ok: false, text: `${mt('Not published yet. The post stays scheduled.')} ${p.error}` };
      return {
        ok: true,
        text:
          (p.scheduledAt
            ? mt('Post scheduled for {{time}}.', { time: new Date(p.scheduledAt).toLocaleString() })
            : mt('Post scheduled for later.')) +
          (p.approval === 'pending' ? ` ${mt('It goes out only after someone approves it in Approvals.')}` : ''),
      };
    case 'draft':
      if (isDryRun(p.error)) {
        return {
          ok: true,
          text: mt(
            'Test mode is on for this account, so the post was not published. It is saved as a draft. Press Go live in Connected Accounts to publish for real.',
          ),
        };
      }
      if (p.error) return { ok: false, text: `${mt('The post is still a draft.')} ${p.error}` };
      return {
        ok: true,
        text: p.approval === 'pending' ? mt('Saved as a draft. It is waiting in Approvals.') : mt('Draft saved.'),
      };
    default:
      return {
        ok: false,
        text: p.error?.startsWith('Not published')
          ? p.error
          : mt('Publishing failed: {{reason}}', { reason: p.error || mt('no reason given') }),
      };
  }
}

export interface PostEdit {
  caption: string;
  mediaUrl: string;
  mediaType: SocialMediaType;
  placement: 'feed' | 'story';
  altText: string;
  scheduledAt: string;
}

export const postEditForm = (p: SocialPost): PostEdit => ({
  caption: p.caption,
  mediaUrl: p.mediaUrl ?? '',
  mediaType: p.mediaType,
  placement: p.placement ?? 'feed',
  altText: p.altText ?? '',
  scheduledAt: toLocalInput(p.scheduledAt),
});

export function postEditError(p: SocialPost, f: PostEdit, now = Date.now(), mt: Mt = plainMt): string | null {
  if (!f.caption.trim()) return mt('Write a caption.');
  const mediaUrl = f.mediaUrl.trim();
  // An unchanged link is fine as it is: split YouTube parts live in Artha's own storage (storage:…).
  if (!isTextOnly(p.platform) && mediaUrl !== p.mediaUrl && !/^https:\/\/\S+$/i.test(mediaUrl)) {
    return mt('Add a public link to the photo or video. It must start with https://');
  }
  if (f.scheduledAt && !(new Date(f.scheduledAt).getTime() > now)) {
    return mt('This time has passed. Pick a later time, or clear it to keep the post as a draft.');
  }
  return null;
}

/** Only what changed, plus the time: an empty time keeps the post as a draft. */
export function postUpdatePayload(
  p: SocialPost,
  f: PostEdit,
): Partial<Pick<SocialPostInput, 'caption' | 'mediaUrl' | 'mediaType' | 'placement' | 'altText' | 'scheduledAt'>> {
  const was = postEditForm(p);
  const media = !isTextOnly(p.platform);
  const mediaUrl = f.mediaUrl.trim();
  return {
    ...(f.caption !== was.caption ? { caption: f.caption } : {}),
    ...(media && mediaUrl && mediaUrl !== was.mediaUrl ? { mediaUrl } : {}),
    ...(media && f.mediaType !== was.mediaType ? { mediaType: f.mediaType } : {}),
    ...(p.platform === 'instagram' && f.placement !== was.placement ? { placement: f.placement } : {}),
    ...(p.platform === 'instagram' && f.altText.trim() !== was.altText ? { altText: f.altText.trim() } : {}),
    scheduledAt: fromLocalInput(f.scheduledAt),
  };
}

// ── Accounts ──

export interface AccountForm {
  platform: SocialPlatform;
  accountName: string;
  accountId: string;
  accessToken: string;
  pageId: string;
  aiAutoReply: boolean;
  integrationId: string;
  apiKey: string;
  apiSecret: string;
  accessTokenSecret: string;
}

export const accountForm = (acc?: SocialAccount | null): AccountForm => ({
  platform: acc?.platform ?? 'instagram',
  accountName: acc?.accountName ?? '',
  accountId: acc?.accountId ?? '',
  accessToken: '', // the server never sends a saved key back
  pageId: acc?.pageId ?? '',
  aiAutoReply: acc?.aiAutoReply ?? false,
  integrationId: '',
  apiKey: '',
  apiSecret: '',
  accessTokenSecret: '',
});

/** Platforms whose direct messages the AI agent can answer. */
export const hasDms = (platform: string): boolean => isMeta(platform) || platform === 'telegram';

/** Only the fields this platform has and that really changed: the server refuses the others. */
export function accountUpdatePayload(acc: SocialAccount, f: AccountForm): Partial<SocialAccountInput> {
  const out: Partial<SocialAccountInput> = {};
  const name = f.accountName.trim();
  if (name && name !== acc.accountName) out.accountName = name;
  if (hasDms(acc.platform) && f.aiAutoReply !== (acc.aiAutoReply ?? false)) out.aiAutoReply = f.aiAutoReply;
  if (acc.platform !== 'youtube' && acc.platform !== 'linkedin' && f.accessToken.trim()) {
    out.accessToken = f.accessToken.trim();
  }
  if (acc.platform === 'x') {
    if (f.apiKey.trim()) out.apiKey = f.apiKey.trim();
    if (f.apiSecret.trim()) out.apiSecret = f.apiSecret.trim();
    if (f.accessTokenSecret.trim()) out.accessTokenSecret = f.accessTokenSecret.trim();
  }
  if (isMeta(acc.platform)) {
    const accountId = f.accountId.trim();
    const pageId = f.pageId.trim();
    if (accountId && accountId !== acc.accountId) out.accountId = accountId;
    if (acc.platform === 'instagram' && pageId && pageId !== acc.pageId) {
      out.pageId = pageId;
      // The server checks the connection again only when it gets the account ID or a token.
      out.accountId = accountId || acc.accountId;
    }
  }
  return out;
}

/** The connected accounts a post on this platform can go to, oldest first (the server's own default order). */
export const accountsFor = (accounts: SocialAccount[], platform: string): SocialAccount[] =>
  accounts
    .filter(a => a.platform === platform && a.status === 'connected')
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));

// ── Rules ──

export interface RuleForm extends Pick<
  SocialRuleInput,
  'name' | 'platform' | 'matchType' | 'autoDm' | 'useAi' | 'delaySeconds'
> {
  appliesTo: 'comments' | 'dms' | 'both';
  keywords: string;
  replyTemplates: string;
  autoDmTemplate: string;
}

export const EMPTY_RULE: RuleForm = {
  name: '',
  platform: 'all',
  appliesTo: 'comments',
  matchType: 'contains',
  keywords: '',
  replyTemplates: '',
  autoDm: false,
  autoDmTemplate: '',
  useAi: false,
  delaySeconds: 3,
};

export function ruleInput(f: RuleForm): SocialRuleInput {
  const split = (text: string, by: string | RegExp) =>
    text
      .split(by)
      .map(x => x.trim())
      .filter(Boolean);
  const autoDm = f.autoDm && f.appliesTo !== 'dms';
  return {
    name: f.name.trim(),
    platform: f.platform,
    appliesTo: f.appliesTo,
    matchType: f.matchType,
    keywords: f.matchType === 'all' ? [] : split(f.keywords, f.matchType === 'regex' ? /,(?![^{]*\})/ : ','), // not inside \d{2,4}
    replyTemplates: split(f.replyTemplates, '\n'),
    autoLike: false,
    autoDm,
    autoDmTemplate: autoDm ? f.autoDmTemplate.trim() : undefined,
    useAi: f.useAi,
    delaySeconds: f.delaySeconds,
    enabled: true,
  };
}

export function ruleError(r: SocialRuleInput, mt: Mt = plainMt): string | null {
  if (!r.name) return mt('Give the rule a name.');
  if (r.matchType !== 'all' && !r.keywords.length) return mt('Add at least one keyword, or choose Match All Comments.');
  if (r.autoDm && !r.autoDmTemplate) return mt('Write the private message (DM) text, or turn the DM off.');
  if (!r.useAi && !r.autoDm && !r.replyTemplates.length) {
    return mt('This rule would do nothing yet. Write a reply or turn on AI.');
  }
  if (!Number.isInteger(r.delaySeconds) || r.delaySeconds < 0 || r.delaySeconds > 10) {
    return mt('The delay must be a whole number from 0 to 10 seconds.');
  }
  return null;
}

// ── Activity ──

export type Tone = 'ok' | 'warn' | 'error' | 'info';

export interface ActivityText {
  tone: Tone;
  title: string;
  lines: string[];
  /** A raw error worth explaining; null when the lines already say it. */
  error: string | null;
}

export function postEvent(p: SocialPost, mt: Mt = plainMt): ActivityText {
  const where = platformName(p.platform);
  const lines = p.caption ? [`"${clip(p.caption)}"`] : [];
  switch (p.status) {
    case 'published':
      return {
        tone: p.error ? 'warn' : 'ok',
        title: mt('Post published on {{platform}}', { platform: where }),
        lines: p.error ? [...lines, mt('Note: {{note}}', { note: p.error })] : lines,
        error: null,
      };
    case 'failed':
      return {
        tone: 'error',
        title: mt('Post could not be published on {{platform}}', { platform: where }),
        lines,
        error: p.error,
      };
    case 'unknown':
      return {
        tone: 'warn',
        title: mt('Please check: Artha could not tell whether this post went out on {{platform}}', { platform: where }),
        lines,
        error: null,
      };
    case 'publishing':
      return {
        tone: 'info',
        title: mt('Publishing to {{platform}}… (videos can take up to 3 minutes)', { platform: where }),
        lines,
        error: null,
      };
    case 'scheduled':
      return {
        tone: p.error ? 'warn' : 'info',
        title: p.scheduledAt
          ? mt('Post scheduled for {{time}}', { time: new Date(p.scheduledAt).toLocaleString() })
          : mt('Post scheduled for later'),
        lines: p.error ? [...lines, p.error] : lines,
        error: null,
      };
    default:
      if (isDryRun(p.error)) {
        return {
          tone: 'info',
          title: mt('Test mode: the post was not published on {{platform}}', { platform: where }),
          lines: [...lines, mt('It is saved as a draft. Press Go live in Connected Accounts to publish for real.')],
          error: null,
        };
      }
      return {
        tone: p.error ? 'warn' : 'info',
        title: mt('Draft saved (not published)'),
        lines: p.error ? [...lines, p.error] : lines,
        error: null,
      };
  }
}

const DM_PROBLEM = /(?:DM|private reply) (?:failed|not sent)/i;

/**
 * One customer comment in plain words, from what the server wrote on the log. The log records when a private
 * message was NOT sent, but has no field that proves one was, so this never says a DM went out.
 */
export function commentEvent(l: SocialCommentLog, rules: SocialCommentRule[], mt: Mt = plainMt): ActivityText {
  const who = l.fromUserName ? `@${l.fromUserName}` : mt('@someone');
  const platform = platformName(l.platform);
  const raw = l.error ?? '';
  const lines = [`"${clip(l.commentText)}"`];
  const rule = l.ruleId ? rules.find(r => r.id === l.ruleId) : undefined;
  if (rule) lines.push(mt('Rule used: {{name}}', { name: rule.name }));
  const testMode = l.status === 'ignored' && (isDryRun(raw) || (!!l.ruleId && !raw));
  if (l.replyText) {
    const text = clip(l.replyText);
    lines.push(
      l.replied
        ? mt('Reply: "{{text}}"', { text })
        : l.status === 'pending'
          ? mt('Suggested reply, not sent yet: "{{text}}"', { text })
          : testMode
            ? mt('Would have replied: "{{text}}"', { text })
            : mt('Reply, not sent: "{{text}}"', { text }),
    );
  }
  if (DM_PROBLEM.test(raw)) {
    const reason = /(?:DM|private reply) not sent: ([^;]+)/i.exec(raw)?.[1];
    lines.push(
      reason ? mt('Private message (DM): not sent. {{reason}}', { reason }) : mt('Private message (DM): not sent'),
    );
  }
  if (l.liked) lines.push(mt('Comment liked'));

  const say = (tone: Tone, title: string, extra?: string, error: string | null = null): ActivityText => ({
    tone,
    title,
    lines: extra ? [...lines, extra] : lines,
    error,
  });
  /** The server's note, with its English prefix said in the person's language. */
  const reasonAfter = (prefix: string) =>
    raw.startsWith(prefix) ? mt('Reason: {{reason}}', { reason: raw.slice(prefix.length) }) : raw;
  const answerHere =
    l.platform === 'youtube'
      ? mt('Answer it in YouTube Studio or on YouTube.')
      : mt('Answer it in the Comment Agent tab.');

  switch (l.status) {
    case 'pending':
      return say(
        'warn',
        mt('{{who}} commented. A reply is waiting for your OK', { who }),
        mt('Approve it in the Comment Agent tab.'),
      );
    case 'sending':
      return say('info', mt('{{who}} commented. Artha is answering now', { who }));
    case 'escalated':
      return say(
        'warn',
        mt('{{who}} commented and needs an answer from a person', { who }),
        raw ? `${raw}. ${answerHere}` : answerHere,
      );
    case 'moderated':
      return say('ok', mt('{{who}} commented. The comment was hidden', { who }), reasonAfter('Hidden: ') || undefined);
    case 'ignored': {
      const wouldHide = /^Dry run: would hide \((.+)\)/.exec(raw)?.[1];
      if (wouldHide) {
        return say(
          'info',
          mt('{{who}} commented. Test mode: the comment was not hidden', { who }),
          mt('Looks like: {{reason}}', { reason: wouldHide }),
        );
      }
      if (testMode) {
        return say(
          'info',
          mt('{{who}} commented. Test mode: nothing was sent', { who }),
          mt('Press Go live in Connected Accounts to send.'),
        );
      }
      if (raw.startsWith('Held for a person')) {
        return say(
          'warn',
          mt('{{who}} commented. It was held for a person, so no reply was sent', { who }),
          `${reasonAfter('Held for a person: ')}. ${mt('Answer it on {{platform}}.', { platform })}`,
        );
      }
      if (raw === 'Dismissed') return say('info', mt('{{who}} commented. It was dismissed without a reply', { who }));
      if (raw.startsWith('Not hidden: ')) {
        return say(
          'warn',
          mt('{{who}} commented. The comment looks bad but was not hidden', { who }),
          raw.slice('Not hidden: '.length),
        );
      }
      if (raw.endsWith('hiding is off')) {
        return say('info', mt('{{who}} commented. The comment looks bad, and hiding is turned off', { who }), raw);
      }
      if (raw) return say('info', mt('{{who}} commented. No reply was sent', { who }), raw);
      if (l.category) {
        return say('info', mt('{{who}} commented. The Comment Agent saw nothing to answer', { who }));
      }
      return say(
        'warn',
        mt('{{who}} commented on {{platform}}. No rule matched, so no reply was sent', { who, platform }),
        mt('Add these words to a rule if you want to answer comments like this.'),
      );
    }
    case 'failed':
      if (raw.startsWith('Could not hide'))
        return say('error', mt('{{who}} commented, but hiding the comment failed', { who }), undefined, raw);
      if (raw.startsWith('Interrupted')) {
        return say('warn', mt('{{who}} commented. Answering was cut off', { who }), raw);
      }
      if (raw.startsWith('Not sent: ')) {
        return say(
          'error',
          mt('{{who}} commented, but the reply was not sent', { who }),
          raw.slice('Not sent: '.length),
          raw,
        );
      }
      if (DM_PROBLEM.test(raw) && !raw.includes('Reply failed')) {
        return say(
          'error',
          mt('{{who}} commented, but the private message (DM) was not sent', { who }),
          undefined,
          raw,
        );
      }
      return say('error', mt('{{who}} commented, but the reply failed', { who }), undefined, raw || null);
    default:
      if (l.replied) {
        if (!raw) return say('ok', mt('{{who}} commented and got a reply', { who }));
        return say(
          'warn',
          DM_PROBLEM.test(raw)
            ? mt('{{who}} commented and got a reply, but the private message (DM) was not sent', { who })
            : mt('{{who}} commented and got a reply, with a problem', { who }),
          undefined,
          raw,
        );
      }
      return say(
        raw ? 'warn' : 'ok',
        mt('{{who}} commented. A rule ran, without a public reply', { who }),
        undefined,
        raw || null,
      );
  }
}
