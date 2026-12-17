import { AlertCircle, CheckCircle2, Clock, XCircle } from 'lucide-react';
import { useMt } from '../../i18n/marketing';
import type { Mt } from '../../i18n/plainMt';
import type {
  SocialAccount,
  SocialCommentLog,
  SocialCommentRule,
  SocialOverview,
  SocialPost,
} from '../../types/socialAutomation';
import { explainError, timeAgo } from './explainError';
import { platformName } from './socialLogic';

type Level = 'ok' | 'warn' | 'error' | 'wait';
export type HealthAction = 'connect' | 'accounts' | 'rules' | 'activity' | 'guide';

interface Check {
  level: Level;
  title: string;
  detail?: string;
  action?: { label: string; to: HealthAction };
}

interface HealthPanelProps {
  overview: SocialOverview | null;
  accounts: SocialAccount[];
  rules: SocialCommentRule[];
  logs: SocialCommentLog[];
  posts: SocialPost[];
  onAction: (to: HealthAction) => void;
}

const ICON = { ok: CheckCircle2, warn: AlertCircle, error: XCircle, wait: Clock };

type AccountMeta = { lastError?: string; webhookError?: string; messagesError?: string };

function meta(acc: SocialAccount): AccountMeta {
  try {
    return JSON.parse(acc.metadata || '{}') as AccountMeta;
  } catch {
    return {};
  }
}

/** Every condition that stops posting or auto-replies, worded for the shop owner, worst first. */
function healthChecks({ overview, accounts, rules, logs, posts }: Omit<HealthPanelProps, 'onAction'>, mt: Mt): Check[] {
  const checks: Check[] = [];
  if (accounts.length === 0) {
    checks.push({
      level: 'error',
      title: mt('No account connected yet'),
      detail: mt('Nothing can be posted or answered until an account is connected.'),
      action: { label: mt('Connect account'), to: 'connect' },
    });
  }
  for (const acc of accounts) {
    const m = meta(acc);
    if (acc.status !== 'connected') {
      const e = m.lastError
        ? explainError(m.lastError, mt)
        : { title: mt('The account is disconnected'), fix: mt('Press Test in Connected Accounts to see why.') };
      checks.push({
        level: 'error',
        title: `${acc.accountName}: ${e.title}`,
        detail: e.fix,
        action: { label: mt('Open accounts'), to: 'accounts' },
      });
    } else if (m.webhookError) {
      checks.push({
        level: 'warn',
        title: mt('{{name}}: comment alerts are off', { name: acc.accountName }),
        detail: `${mt("Meta won't tell Artha about new comments.")} ${explainError(m.webhookError, mt).fix}`,
        action: { label: mt('Open accounts'), to: 'accounts' },
      });
    } else if (m.messagesError) {
      checks.push({
        level: 'warn',
        title: mt("{{name}}: DMs can't reach Artha", { name: acc.accountName }),
        detail: `${mt('Comments work, but Meta refused to send messages to this server.')} ${explainError(m.messagesError, mt).fix}`,
        action: { label: mt('Open accounts'), to: 'accounts' },
      });
    } else if (acc.paused) {
      checks.push({
        level: 'warn',
        title: mt('{{name}} is paused', { name: acc.accountName }),
        detail: mt('Nothing is sent or published on it until you press Resume.'),
        action: { label: mt('Open accounts'), to: 'accounts' },
      });
    } else if (acc.dryRun) {
      checks.push({
        level: 'warn',
        title: mt('{{name}} is in test mode', { name: acc.accountName }),
        detail: mt('Automatic replies, DMs and scheduled posts are not sent. Press Go live when you are ready.'),
        action: { label: mt('Open accounts'), to: 'accounts' },
      });
    } else {
      checks.push({
        level: 'ok',
        title: mt('{{name}} is connected ({{platform}})', {
          name: acc.accountName,
          platform: platformName(acc.platform),
        }),
      });
    }
  }
  const hook = overview?.webhook;
  if (hook?.lastUnmatched) {
    checks.push({
      level: 'error',
      title: mt("Meta sent a {{platform}} message for an account that isn't connected here ({{ago}})", {
        platform: platformName(hook.lastUnmatched.platform),
        ago: timeAgo(hook.lastUnmatched.at, undefined, mt),
      }),
      detail: mt(
        'It was for ID {{id}}. Connect that account, or fix the Instagram Business Account ID / Page ID on the existing one (Connected Accounts → Edit).',
        { id: hook.lastUnmatched.accountId },
      ),
      action: { label: mt('Open accounts'), to: 'accounts' },
    });
  }
  if (accounts.length > 0 && hook && 'lastDelivery' in hook) {
    checks.push(
      hook.lastDelivery
        ? {
            level: 'ok',
            title: mt('Meta is reaching this server: last delivery {{ago}}', {
              ago: timeAgo(hook.lastDelivery.at, undefined, mt),
            }),
            detail: mt('{{from}}: {{comments}} comment(s), {{messages}} message(s).', {
              from: hook.lastDelivery.object,
              comments: hook.lastDelivery.comments,
              messages: hook.lastDelivery.messages,
            }),
          }
        : {
            level: 'wait',
            title: mt("Meta hasn't sent anything to this server since it started {{ago}}", {
              ago: timeAgo(hook.serverStartedAt, undefined, mt),
            }),
            detail: mt(
              'If you commented or sent a DM after that: in the Meta app, Webhooks → Instagram and Page must have "comments", "feed" and "messages" Subscribed, and the app must be Live. While the app has only Standard Access, Meta delivers DMs only from people who have a role on the app (add the tester under App roles → Roles → Instagram Testers).',
            ),
            action: { label: mt('Open Setup Guide'), to: 'guide' },
          },
    );
  }
  if (overview?.webhook && !overview.webhook.secretConfigured) {
    checks.push({
      level: 'error',
      title: mt('META_APP_SECRET is not set on the server'),
      detail: mt(
        'Every comment Meta sends is refused for safety. Add the App secret in your server settings (Render → Environment) and redeploy.',
      ),
      action: { label: mt('How to fix'), to: 'guide' },
    });
  } else if (overview?.webhook?.lastRejected?.reason === 'signature') {
    checks.push({
      level: 'error',
      title: mt('A comment from Meta was refused {{ago}}', {
        ago: timeAgo(overview.webhook.lastRejected.at, undefined, mt),
      }),
      detail: mt(
        "The App secret on the server doesn't match your Meta app. Copy the current App secret (Meta app → App settings → Basic) into META_APP_SECRET and redeploy.",
      ),
    });
  }
  if (!rules.some(r => r.enabled)) {
    checks.push({
      level: 'warn',
      title: mt('No auto-reply rule is turned on'),
      detail: mt('Comments are recorded, but nobody gets a reply unless the Comment Agent is on.'),
      action: { label: mt('Add a rule'), to: 'rules' },
    });
  }
  if (accounts.length > 0) {
    checks.push(
      logs.length === 0
        ? {
            level: 'wait',
            title: mt('Waiting for the first comment from Meta'),
            detail: mt(
              'Comment on your post from a different Instagram account. If it does not appear in Activity within a minute: in the Meta app, Webhooks → Instagram → "comments" must be Subscribed, the app must be Live, and the Instagram account must be public.',
            ),
            action: { label: mt('Open Setup Guide'), to: 'guide' },
          }
        : {
            level: 'ok',
            title: mt('Comments are arriving: last one {{ago}}', { ago: timeAgo(logs[0].createdAt, undefined, mt) }),
          },
    );
  }
  const failed = posts.filter(p => p.status === 'failed').length;
  if (failed > 0) {
    checks.push({
      level: 'warn',
      title: failed === 1 ? mt('1 post failed to publish') : mt('{{n}} posts failed to publish', { n: failed }),
      detail: mt('Activity shows the reason and how to fix it.'),
      action: { label: mt('See activity'), to: 'activity' },
    });
  }
  const unknown = posts.filter(p => p.status === 'unknown').length;
  if (unknown > 0) {
    checks.push({
      level: 'warn',
      title:
        unknown === 1 ? mt('1 post may or may not be live') : mt('{{n}} posts may or may not be live', { n: unknown }),
      detail: mt('Look at the account, then tell Artha in Activity whether the post is there.'),
      action: { label: mt('See activity'), to: 'activity' },
    });
  }
  const order: Level[] = ['error', 'warn', 'wait', 'ok'];
  return checks.sort((a, b) => order.indexOf(a.level) - order.indexOf(b.level));
}

export function HealthPanel(props: HealthPanelProps) {
  const mt = useMt();
  const checks = healthChecks(props, mt);
  const problems = checks.filter(c => c.level === 'error' || c.level === 'warn').length;
  const overall: Level = checks.some(c => c.level === 'error')
    ? 'error'
    : problems
      ? 'warn'
      : checks.some(c => c.level === 'wait')
        ? 'wait'
        : 'ok';
  const headline = {
    ok: mt('Everything is working'),
    wait: mt('Set up. Waiting for activity'),
    warn: problems === 1 ? mt('1 thing needs attention') : mt('{{n}} things need attention', { n: problems }),
    error: problems === 1 ? mt('1 problem stops automation') : mt('{{n}} problems stop automation', { n: problems }),
  }[overall];
  const Head = ICON[overall];

  return (
    <section className={`sa-health ${overall}`} aria-label={mt('Automation health')}>
      <h2 className="sa-health-head">
        <Head size={18} aria-hidden="true" /> {headline}
      </h2>
      <ul className="sa-health-list">
        {checks.map(c => {
          const Icon = ICON[c.level];
          return (
            <li key={c.title} className={`sa-health-item ${c.level}`}>
              <Icon size={16} aria-hidden="true" className="sa-health-icon" />
              <div className="sa-health-text">
                <strong>{c.title}</strong>
                {c.detail && <span>{c.detail}</span>}
              </div>
              {c.action && (
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => props.onAction(c.action!.to)}>
                  {c.action.label}
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
