import { useCallback, useEffect, useState } from 'react';
import { Globe, MapPin, MessagesSquare, Pause, Play, RefreshCw, Search, Send, Settings, Users } from 'lucide-react';
import { salesAgentApi } from '../services/api';
import type { SalesOverview } from '../types/salesAgent';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { useRole } from '../hooks/useRole';
import { PageHeader } from '../components/PageHeader';
import { OutboxTab } from '../components/sales-agent/OutboxTab';
import { ProspectsTab } from '../components/sales-agent/ProspectsTab';
import { ConversationsTab } from '../components/sales-agent/ConversationsTab';
import { DiscoverTab } from '../components/sales-agent/DiscoverTab';
import { SettingsTab } from '../components/sales-agent/SettingsTab';
import { WebSearchTab } from '../components/sales-agent/WebSearchTab';
import './SalesAgent.css';

const TABS = [
  { id: 'discover', label: 'Find businesses', icon: Search },
  { id: 'gmaps', label: 'Google Maps', icon: MapPin },
  { id: 'web', label: 'Web & social', icon: Globe },
  { id: 'prospects', label: 'Prospects', icon: Users },
  { id: 'outbox', label: 'Outbox', icon: Send },
  { id: 'conversations', label: 'Conversations', icon: MessagesSquare },
  { id: 'settings', label: 'Settings', icon: Settings },
] as const;
type TabId = (typeof TABS)[number]['id'];
const TAB_KEY = 'sa-tab';

/** "Run now" result in words, e.g. "Read 2 replies, wrote 5 messages, sent 3." */
function cycleSummary(res: unknown): string {
  const r = (res ?? {}) as Record<string, unknown>;
  if (r.skipped) return 'A cycle is already running. Try again in a minute.';
  const parts = [
    r.replies ? `read ${String(r.replies)} replies` : '',
    r.profiled ? `checked ${String(r.profiled)} websites` : '',
    r.written ? `wrote ${String(r.written)} messages` : '',
    r.sent ? `sent ${String(r.sent)}` : '',
  ].filter(Boolean);
  const done = parts.length ? `Done: ${parts.join(', ')}.` : 'Done: nothing new to do right now.';
  return r.quiet ? `${done} Quiet hours, so nothing was sent.` : done;
}

export function SalesAgent() {
  useDocumentTitle('Sales Agent');
  // Only an admin key can save the settings, so only an admin sees them.
  const { isAdmin } = useRole();
  const tabs = TABS.filter(t => isAdmin || t.id !== 'settings');
  const [tab, setTabState] = useState<TabId>(() => {
    const saved = localStorage.getItem(TAB_KEY);
    return tabs.some(t => t.id === saved) ? (saved as TabId) : 'discover';
  });
  const setTab = (t: TabId) => {
    setTabState(t);
    localStorage.setItem(TAB_KEY, t);
  };
  const [overview, setOverview] = useState<SalesOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const refresh = useCallback(() => {
    salesAgentApi
      .overview()
      .then(setOverview)
      .catch((err: Error) => setError(err.message));
  }, []);
  useEffect(refresh, [refresh]);

  const act = async (fn: () => Promise<unknown>, done?: (res: unknown) => string) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fn();
      if (done) setNotice(done(res));
      refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong');
    } finally {
      setBusy(false);
    }
  };

  const o = overview;
  const badge: Partial<Record<TabId, number>> = {
    outbox: o?.outbox.pending_review,
    conversations: o?.needsHuman,
  };
  const totalProspects = o ? Object.values(o.prospects).reduce((n, v) => n + v, 0) : 0;
  return (
    <div className="sa-page">
      <PageHeader
        title="Sales Agent"
        subtitle="Finds businesses, writes personal messages, sends them on WhatsApp or email, and answers replies"
        actions={
          <div className="sa-actions">
            {o && (
              <button
                className="btn btn-secondary"
                // Never disabled: it must work while "Run now" is still sending.
                onClick={() =>
                  salesAgentApi
                    .pause(!o.sendingPaused)
                    .then(refresh)
                    .catch((err: Error) => setError(err.message))
                }
              >
                {o.sendingPaused ? <Play size={14} /> : <Pause size={14} />}
                {o.sendingPaused ? 'Resume sending' : 'Pause sending'}
              </button>
            )}
            <button
              className="btn btn-primary"
              disabled={busy}
              title="Read replies, check websites, write and send messages now instead of waiting for the next cycle"
              onClick={() => act(() => salesAgentApi.run(), cycleSummary)}
            >
              <RefreshCw size={14} className={busy ? 'sa-spin' : undefined} /> {busy ? 'Working…' : 'Run now'}
            </button>
          </div>
        }
      />

      {error && (
        <p className="sa-error" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="sa-notice" role="status">
          {notice}
        </p>
      )}

      {o && (!o.enabled || totalProspects === 0) && (
        <section className="sa-start" aria-label="Getting started">
          <h3>Get started in 3 steps</h3>
          <ol>
            <li className={o.companies > 0 ? 'done' : ''}>
              <button type="button" onClick={() => setTab('discover')}>
                Find businesses
              </button>{' '}
              to sell to, by type and area, then{' '}
              <button type="button" onClick={() => setTab('prospects')}>
                start outreach
              </button>{' '}
              to the ones you pick.
            </li>
            <li className={o.enabled ? 'done' : ''}>
              {isAdmin ? (
                <>
                  <button type="button" onClick={() => setTab('settings')}>
                    Set up the agent
                  </button>{' '}
                  : what you sell, WhatsApp or email, then switch it on.
                </>
              ) : (
                'Your provider sets up the agent: what you sell and the number or mailbox it writes from.'
              )}
            </li>
            <li>
              <button type="button" onClick={() => setTab('outbox')}>
                Approve messages
              </button>{' '}
              the agent writes before they go out.
            </li>
          </ol>
        </section>
      )}

      {o && (
        <section className="sa-stats" aria-label="Pipeline">
          <Stat
            label="Agent"
            value={o.enabled ? 'On' : 'Off'}
            tone={o.enabled ? 'ok' : 'muted'}
            onClick={isAdmin ? () => setTab('settings') : undefined}
          />
          <Stat
            label="Waiting for your approval"
            value={o.outbox.pending_review}
            tone={o.outbox.pending_review ? 'warn' : 'muted'}
            onClick={() => setTab('outbox')}
          />
          <Stat
            label="Replies that need you"
            value={o.needsHuman}
            tone={o.needsHuman ? 'warn' : 'muted'}
            onClick={() => setTab('conversations')}
          />
          <Stat label="Businesses found" value={o.companies} onClick={() => setTab('discover')} />
          <Stat
            label="Found, waiting for you to start"
            value={o.prospects.found}
            tone={o.prospects.found ? 'warn' : 'muted'}
            onClick={() => setTab('prospects')}
          />
          <Stat label="New prospects" value={o.prospects.new} onClick={() => setTab('prospects')} />
          <Stat label="Contacted" value={o.prospects.contacted} onClick={() => setTab('prospects')} />
          <Stat
            label="Replied"
            value={o.prospects.replied}
            tone={o.prospects.replied ? 'ok' : undefined}
            onClick={() => setTab('conversations')}
          />
          {o.channels.map(c => (
            <Stat
              key={c.name}
              label={c.name === 'whatsapp' ? 'WhatsApp sent today' : 'Emails sent today'}
              value={c.ready ? `${o.sentToday[c.name] ?? 0} / ${c.dailyCap}` : 'Not set up'}
              tone={c.ready ? undefined : 'muted'}
              onClick={isAdmin ? () => setTab('settings') : undefined}
            />
          ))}
        </section>
      )}
      {o?.sendingPaused && <p className="sa-banner">Sending is paused. Nothing leaves the outbox until you resume.</p>}
      {o?.quietNow && (
        <p className="sa-banner">
          Quiet hours right now: the agent reads replies, but nothing is sent, also not what you write yourself.
        </p>
      )}

      <div className="sa-tabs" role="tablist">
        {tabs.map(t => {
          const Icon = t.icon;
          const count = badge[t.id];
          return (
            <button
              key={t.id}
              role="tab"
              aria-selected={tab === t.id}
              className={tab === t.id ? 'sa-tab active' : 'sa-tab'}
              onClick={() => setTab(t.id)}
            >
              <Icon size={15} aria-hidden /> {t.label}
              {!!count && (
                <span className="sa-badge" aria-label={`${count} waiting`}>
                  {count}
                </span>
              )}
            </button>
          );
        })}
      </div>

      <div role="tabpanel">
        {tab === 'outbox' && <OutboxTab onChange={refresh} />}
        {tab === 'conversations' && <ConversationsTab onChange={refresh} />}
        {tab === 'prospects' && <ProspectsTab onChange={refresh} />}
        {tab === 'discover' && <DiscoverTab onChange={refresh} />}
        {tab === 'gmaps' && (
          <DiscoverTab
            key="gmaps"
            onChange={refresh}
            fixedSource="gmaps"
            intro={
              <p className="sa-help">
                Reads Google Maps directly with this server&apos;s own browser: free, no API key, phone and website for
                most listings. One search gives up to about 120 businesses; turn on Grid search under More options for a
                whole city. Many searches in a row can get this server&apos;s internet address limited by Google for a
                while.
              </p>
            }
          />
        )}
        {tab === 'web' && <WebSearchTab onChange={refresh} />}
        {tab === 'settings' && <SettingsTab onChange={refresh} />}
      </div>
    </div>
  );
}

function Stat({
  label,
  value,
  tone,
  onClick,
}: {
  label: string;
  value: string | number;
  tone?: 'ok' | 'warn' | 'muted';
  onClick?: () => void;
}) {
  return (
    <button type="button" className={`sa-stat ${tone ?? ''}`} onClick={onClick} disabled={!onClick}>
      <span className="sa-stat-value">{value}</span>
      <span className="sa-stat-label">{label}</span>
    </button>
  );
}
