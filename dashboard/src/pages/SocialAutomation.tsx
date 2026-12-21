import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { lazyWithRetry as lazy } from '../utils/lazyWithRetry';
import {
  BarChart3,
  BookOpen,
  Bot,
  Calendar,
  MessageCircle,
  Play,
  Plus,
  Radio,
  RefreshCw,
  Search,
  Send,
  Share2,
  ShieldCheck,
  Sparkles,
  Wand2,
} from 'lucide-react';
import { AccountsTab } from '../components/social-automation/AccountsTab';
import { AccountWindow } from '../components/social-automation/AccountWindow';
import { ActivityFeed } from '../components/social-automation/ActivityFeed';
import { ApprovalQueue } from '../components/social-automation/ApprovalQueue';
import { CommentSimulator } from '../components/social-automation/CommentSimulator';
import { EditPostWindow } from '../components/social-automation/EditPostWindow';
import { HealthPanel, type HealthAction } from '../components/social-automation/HealthPanel';
import { OverviewTab } from '../components/social-automation/OverviewTab';
import { PostsTab } from '../components/social-automation/PostsTab';
import { PostWindow } from '../components/social-automation/PostWindow';
import { RulesTab } from '../components/social-automation/RulesTab';
import { RuleWindow } from '../components/social-automation/RuleWindow';
import {
  canEditPost,
  errText,
  isMeta,
  platformName,
  postOutcome,
  type Outcome,
} from '../components/social-automation/socialLogic';
import { StatCards } from '../components/social-automation/StatCards';
import { LoadError } from '../components/LoadError';
import { PageHeader } from '../components/PageHeader';
import { useMt } from '../i18n/marketing';
import type { Mt } from '../i18n/plainMt';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { API_BASE_URL, socialAutomationApi } from '../services/api';
import type {
  SocialAccount,
  SocialCommentLog,
  SocialCommentRule,
  SocialOverview,
  SocialPost,
} from '../types/socialAutomation';
import './SalesAgent.css';
import './SocialAutomation.css';

const YouTubeStudio = lazy(() =>
  import('../components/social-automation/youtube/YouTubeStudio').then(m => ({ default: m.YouTubeStudio })),
);
const InstagramAnalytics = lazy(() =>
  import('../components/social-automation/InstagramAnalytics').then(m => ({ default: m.InstagramAnalytics })),
);
const ContentStudio = lazy(() =>
  import('../components/social-automation/ContentStudio').then(m => ({ default: m.ContentStudio })),
);
const InstagramPostFinder = lazy(() =>
  import('../components/social-automation/InstagramPostFinder').then(m => ({ default: m.InstagramPostFinder })),
);
const CommentAgent = lazy(() =>
  import('../components/social-automation/CommentAgent').then(m => ({ default: m.CommentAgent })),
);
const SetupGuide = lazy(() =>
  import('../components/social-automation/SetupGuide').then(m => ({ default: m.SetupGuide })),
);

const tabs = (mt: Mt) =>
  [
    { id: 'overview', label: mt('Overview'), icon: Calendar },
    { id: 'activity', label: mt('Activity & Logs'), icon: Radio },
    { id: 'posts', label: mt('Scheduled Posts'), icon: Send },
    { id: 'analytics', label: mt('Instagram Analytics'), icon: BarChart3 },
    { id: 'ig-posts', label: mt('Instagram Post Finder'), icon: Search },
    { id: 'content', label: mt('Content Studio'), icon: Wand2 },
    { id: 'approvals', label: mt('Approvals'), icon: ShieldCheck },
    { id: 'rules', label: mt('Auto-Reply Rules'), icon: Sparkles },
    { id: 'comment-agent', label: mt('Comment Agent'), icon: MessageCircle },
    { id: 'youtube', label: mt('YouTube Studio'), icon: Play },
    { id: 'accounts', label: mt('Connected Accounts'), icon: Share2 },
    { id: 'simulator', label: mt('Comment Simulator'), icon: Bot },
    { id: 'guide', label: mt('Setup Guide'), icon: BookOpen },
  ] as const;
type TabId = ReturnType<typeof tabs>[number]['id'];

/** Each list is absent until it loaded once: "nothing here" is then never said by mistake. */
interface PageData {
  overview?: SocialOverview;
  accounts?: SocialAccount[];
  posts?: SocialPost[];
  rules?: SocialCommentRule[];
  logs?: SocialCommentLog[];
}

const LOADERS: { [K in keyof Required<PageData>]: () => Promise<Required<PageData>[K]> } = {
  overview: socialAutomationApi.overview,
  accounts: socialAutomationApi.accounts,
  posts: socialAutomationApi.posts,
  rules: socialAutomationApi.rules,
  logs: () => socialAutomationApi.logs(100),
};
const loaderNames = (mt: Mt): Record<keyof PageData, string> => ({
  overview: mt('the numbers'),
  accounts: mt('accounts'),
  posts: mt('posts'),
  rules: mt('rules'),
  logs: mt('comments'),
});

const NO_ACCOUNTS: SocialAccount[] = [];

/** What a sign-in redirect (Instagram, LinkedIn) left in the address bar. */
function readSignIn() {
  const params = new URLSearchParams(window.location.search);
  const platform = params.has('instagram') ? 'Instagram' : 'LinkedIn';
  const result = params.get('instagram') ?? params.get('linkedin');
  return result ? { platform, ok: result === 'connected', reason: params.get('message') } : null;
}

const signInOutcome = ({ platform, ok, reason }: NonNullable<ReturnType<typeof readSignIn>>, mt: Mt): Outcome =>
  ok
    ? { ok, text: mt('{{platform}} account connected.', { platform }) }
    : {
        ok,
        text: mt('{{platform}} sign-in failed: {{reason}}', { platform, reason: reason || mt('no reason given') }),
      };

export function SocialAutomation() {
  const mt = useMt();
  useDocumentTitle(mt('Social Automation'));

  const [activeTab, setActiveTab] = useState<TabId>('overview');
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<PageData>({});
  const [failure, setFailure] = useState<{ lists: (keyof PageData)[]; reason: unknown } | null>(null);
  // The result of the last thing the person did. A background refresh never touches it.
  const [actionOutcome, setOutcome] = useState<Outcome | null>(null);
  // Kept raw: the translations are not loaded yet on the first render.
  const [signIn, setSignIn] = useState(readSignIn);
  const outcome = actionOutcome ?? (signIn && signInOutcome(signIn, mt));
  const [showPost, setShowPost] = useState(false);
  const [showRule, setShowRule] = useState(false);
  const [editingPost, setEditingPost] = useState<SocialPost | null>(null);
  const [accountWindow, setAccountWindow] = useState<{ editing: SocialAccount | null } | null>(null);
  const latestLoad = useRef(0);

  const { overview, posts, rules, logs } = data;
  const accounts = data.accounts ?? NO_ACCOUNTS;

  const loadData = useCallback(async () => {
    const mine = ++latestLoad.current;
    setLoading(true);
    const keys = Object.keys(LOADERS) as (keyof PageData)[];
    const results = await Promise.allSettled(keys.map(k => LOADERS[k]()));
    if (mine !== latestLoad.current) return; // a newer load is on its way
    const fresh: Record<string, unknown> = {};
    const failed: (keyof PageData)[] = [];
    let reason: unknown;
    results.forEach((r, i) => {
      if (r.status === 'fulfilled') fresh[keys[i]] = r.value;
      else {
        failed.push(keys[i]);
        reason ??= r.reason;
      }
    });
    setData(old => ({ ...old, ...fresh }));
    setFailure(failed.length ? { lists: failed, reason } : null);
    setLoading(false);
  }, []);

  useEffect(() => {
    if (signIn) window.history.replaceState(null, '', window.location.pathname);
  }, [signIn]);

  useEffect(() => {
    void loadData();
    // Keeps Activity and the health panel current while comments arrive.
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void loadData();
    }, 20_000);
    return () => window.clearInterval(timer);
  }, [loadData]);

  /** Runs one action of the person, then says what happened and shows the new state. */
  const act = async (job: () => Promise<Outcome | null>, failed: string) => {
    setSignIn(null);
    setOutcome(null);
    try {
      setOutcome(await job());
    } catch (err) {
      setOutcome({ ok: false, text: errText(err, failed) });
    }
    await loadData();
  };

  const connect = () => setAccountWindow({ editing: null });
  const openPost = () => setShowPost(true);
  const openRule = () => setShowRule(true);

  const handleHealthAction = (to: HealthAction) => {
    if (to === 'connect') connect();
    else setActiveTab(to);
  };

  const publishNow = (id: string) => {
    const post = posts?.find(p => p.id === id);
    void act(async () => {
      setOutcome({
        ok: true,
        text: post ? mt('Publishing to {{platform}}…', { platform: platformName(post.platform) }) : mt('Publishing…'),
      });
      return postOutcome(await socialAutomationApi.publishPostNow(id), mt);
    }, mt('Publishing failed'));
  };

  const resolvePost = (post: SocialPost, live: boolean) =>
    act(async () => {
      await socialAutomationApi.resolvePost(post.id, live);
      return {
        ok: true,
        text: live ? mt('Marked as published.') : mt('The post is a draft again. You can edit it or publish it.'),
      };
    }, mt('Could not save your answer'));

  const deletePost = (id: string) => {
    const post = posts?.find(p => p.id === id);
    const where = post && !canEditPost(post) ? platformName(post.platform) : null; // it is, or may be, out already
    if (
      !window.confirm(
        where
          ? mt(
              'Delete this post from Artha? This does not remove it from {{platform}}: delete it there too if you want it gone.',
              { platform: where },
            )
          : mt('Delete this post?'),
      )
    )
      return;
    void act(async () => {
      await socialAutomationApi.deletePost(id);
      return { ok: true, text: mt('Post deleted from Artha') };
    }, mt('Delete failed'));
  };

  const toggleRule = (rule: SocialCommentRule) =>
    void act(async () => {
      await socialAutomationApi.toggleRule(rule.id, !rule.enabled);
      return null;
    }, mt('Could not change the rule'));

  const deleteRule = (id: string) => {
    if (!window.confirm(mt('Delete this auto-reply rule?'))) return;
    void act(async () => {
      await socialAutomationApi.deleteRule(id);
      return { ok: true, text: mt('Rule deleted') };
    }, mt('Delete failed'));
  };

  const testAccount = (acc: SocialAccount) =>
    void act(async () => {
      const res = await socialAutomationApi.testAccount(acc.id);
      const name = res.name || acc.accountName;
      if (!res.valid)
        return {
          ok: false,
          text: mt('The test failed: {{reason}}', { reason: res.error || mt('the key was refused') }),
        };
      if (res.webhookError) {
        return {
          ok: false,
          text: mt('Connected as {{name}}, but comment webhooks could not be turned on: {{reason}}', {
            name,
            reason: res.webhookError,
          }),
        };
      }
      if (res.messagesError) {
        return {
          ok: false,
          text: mt('Connected as {{name}}, but DMs cannot reach Artha: {{reason}}', {
            name,
            reason: res.messagesError,
          }),
        };
      }
      return {
        ok: true,
        text: isMeta(acc.platform)
          ? mt('Connected as {{name}}. Posting and comment webhooks are ready.', { name })
          : mt('Connected as {{name}}.', { name }),
      };
    }, mt('The test did not work'));

  /** Test mode / pause switches; going live asks first because sends become real. */
  const changeSafety = (
    acc: SocialAccount,
    patch: { dryRun?: boolean; paused?: boolean; requireApproval?: boolean },
  ) => {
    if (
      patch.dryRun === false &&
      !window.confirm(
        mt('Switch {{name}} to Live? Automated replies, DMs and scheduled posts will really be sent.', {
          name: acc.accountName,
        }),
      )
    )
      return;
    void act(async () => {
      await socialAutomationApi.updateAccount(acc.id, patch);
      return null;
    }, mt('Could not change the account'));
  };

  const pauseAll = (paused: boolean) =>
    void act(async () => {
      const res = await socialAutomationApi.setPaused(paused);
      return {
        ok: true,
        text: paused
          ? mt('Paused {{n}} account(s): nothing will be sent.', { n: res.accounts })
          : mt('Resumed {{n}} account(s).', { n: res.accounts }),
      };
    }, mt('Could not change the pause'));

  const disconnect = (acc: SocialAccount) => {
    if (
      !window.confirm(
        mt(
          'Disconnect {{name}}?\n\nThis also deletes its chats, comment history, statistics and reports from Artha. You cannot undo this. Your posts stay.',
          { name: acc.accountName },
        ),
      )
    )
      return;
    void act(async () => {
      await socialAutomationApi.deleteAccount(acc.id);
      return { ok: true, text: mt('Account disconnected') };
    }, mt('Disconnect failed'));
  };

  const saved = (result: Outcome) => {
    setSignIn(null);
    setOutcome(result);
    void loadData();
  };

  const webhookUrl = new URL(`${API_BASE_URL}/social-automation/webhook`, window.location.origin).href;
  const loadError =
    failure &&
    mt('Could not load {{lists}}: {{reason}}. What you see may be old or missing.', {
      lists: failure.lists.map(k => loaderNames(mt)[k]).join(', '),
      reason: errText(failure.reason, mt('no answer from the server')),
    });
  const waiting = loadError ? null : <p className="sa-help">{mt('Loading…')}</p>;
  const feed = (limit?: number) =>
    posts && logs && rules ? (
      <ActivityFeed
        posts={posts}
        logs={logs}
        rules={rules}
        accounts={accounts}
        onPublish={publishNow}
        onResolve={resolvePost}
        limit={limit}
      />
    ) : (
      waiting
    );

  const tab = () => {
    switch (activeTab) {
      case 'overview':
        return (
          <OverviewTab
            accountCount={data.accounts?.length}
            postCount={posts?.length}
            ruleCount={rules?.length}
            onConnect={connect}
            onNewPost={openPost}
            onNewRule={openRule}
            onOpen={setActiveTab}
          >
            {feed(6)}
          </OverviewTab>
        );
      case 'activity':
        return (
          <div className="sa-panel">
            <h3 style={{ margin: 0, fontSize: '1rem' }}>{mt('Activity & Logs')}</h3>
            <p className="sa-help">
              {mt(
                'Every post and every customer comment, newest first, with what Artha did and how to fix anything that failed.',
              )}
            </p>
            {feed()}
          </div>
        );
      case 'posts':
        return posts ? (
          <PostsTab
            posts={posts}
            accounts={accounts}
            accountsLoaded={!!data.accounts}
            onNew={openPost}
            onPublish={publishNow}
            onEdit={setEditingPost}
            onDelete={deletePost}
            onResolve={resolvePost}
          />
        ) : (
          waiting
        );
      case 'rules':
        return rules ? (
          <RulesTab rules={rules} onNew={openRule} onToggle={toggleRule} onDelete={deleteRule} />
        ) : (
          waiting
        );
      case 'simulator':
        return <CommentSimulator />;
      case 'guide':
        return (
          <SetupGuide
            webhookUrl={webhookUrl}
            verifyTokens={accounts
              .filter(a => a.webhookVerifyToken)
              .map(a => ({ id: a.id, name: a.accountName, token: a.webhookVerifyToken ?? '' }))}
            onConnectAccount={connect}
          />
        );
    }
    // Every tab below says "connect an account first" when the list is empty, so wait for the real list.
    if (!data.accounts) return waiting;
    switch (activeTab) {
      case 'accounts':
        return (
          <AccountsTab
            accounts={accounts}
            webhookUrl={webhookUrl}
            onConnect={connect}
            onGuide={() => setActiveTab('guide')}
            onPauseAll={pauseAll}
            onEdit={editing => setAccountWindow({ editing })}
            onTest={testAccount}
            onSafety={changeSafety}
            onDisconnect={disconnect}
          />
        );
      case 'youtube':
        return (
          <YouTubeStudio
            accounts={accounts}
            onPostsChanged={() => void loadData()}
            onConnect={() => setActiveTab('accounts')}
          />
        );
      case 'analytics':
        return <InstagramAnalytics accounts={accounts} />;
      case 'ig-posts':
        return <InstagramPostFinder accounts={accounts} />;
      case 'content':
        return <ContentStudio accounts={accounts} />;
      case 'comment-agent':
        return <CommentAgent accounts={accounts} />;
      case 'approvals':
        return <ApprovalQueue accounts={accounts} onChanged={() => void loadData()} />;
    }
  };

  return (
    <div className="sa-page marketing-page social-page">
      <PageHeader
        title={mt('Social Automation')}
        subtitle={mt('Publish and schedule posts, and answer comments and messages automatically')}
        actions={
          <div className="sa-actions">
            <button className="btn btn-secondary" onClick={() => void loadData()} disabled={loading}>
              <RefreshCw size={14} className={loading ? 'spin' : ''} /> {mt('Refresh')}
            </button>
            <button className="btn btn-primary" onClick={openPost}>
              <Plus size={14} /> {mt('New Post')}
            </button>
          </div>
        }
      />

      {loadError && <LoadError message={loadError} onRetry={() => void loadData()} />}
      {outcome && (
        <p className={outcome.ok ? 'sa-notice' : 'sa-error'} role={outcome.ok ? 'status' : 'alert'}>
          {outcome.text}
        </p>
      )}

      {overview && data.accounts && rules && logs && posts && (
        <HealthPanel
          overview={overview}
          accounts={accounts}
          rules={rules}
          logs={logs}
          posts={posts}
          onAction={handleHealthAction}
        />
      )}

      <StatCards overview={overview} />

      <nav className="sa-tabs" aria-label={mt('Social automation navigation')}>
        {tabs(mt).map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            className={`sa-tab ${activeTab === id ? 'active' : ''}`}
            aria-current={activeTab === id}
            onClick={() => setActiveTab(id)}
          >
            <Icon
              size={14}
              aria-hidden="true"
              style={{ display: 'inline', marginRight: '0.35rem', verticalAlign: 'middle' }}
            />
            {label}
            {id === 'posts' && !!posts?.length && ` (${posts.length})`}
            {id === 'rules' && !!rules?.length && ` (${rules.length})`}
            {id === 'accounts' && accounts.length > 0 && ` (${accounts.length})`}
          </button>
        ))}
      </nav>

      <Suspense fallback={<p className="sa-help">{mt('Loading…')}</p>}>{tab()}</Suspense>

      <PostWindow
        open={showPost}
        accounts={accounts}
        onClose={() => setShowPost(false)}
        onSaved={post => {
          setShowPost(false);
          saved(postOutcome(post, mt));
        }}
      />
      {editingPost && (
        <EditPostWindow
          post={editingPost}
          accountName={accounts.find(a => a.id === editingPost.accountId)?.accountName}
          onClose={() => setEditingPost(null)}
          onSaved={post => {
            setEditingPost(now => (now === editingPost ? null : now)); // another post may be open by now
            saved(postOutcome(post, mt));
          }}
        />
      )}
      <RuleWindow
        open={showRule}
        onClose={() => setShowRule(false)}
        onSaved={() => {
          setShowRule(false);
          saved({ ok: true, text: mt('The rule is saved and turned on.') });
        }}
      />
      {accountWindow && (
        <AccountWindow
          editing={accountWindow.editing}
          accounts={accounts}
          onClose={() => setAccountWindow(null)}
          onSaved={result => {
            setAccountWindow(now => (now === accountWindow ? null : now)); // it may be another window by now
            saved(result);
          }}
          onOpenGuide={() => {
            setAccountWindow(null);
            setActiveTab('guide');
          }}
        />
      )}
    </div>
  );
}
