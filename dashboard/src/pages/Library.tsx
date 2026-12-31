import { useCallback, useEffect, useState } from 'react';
import { useMt } from '../i18n/marketing';
import { libraryApi } from '../services/api';
import type { LibraryAutomation, LibraryItem, LibraryOverview, LibraryRun } from '../types/library';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { PageHeader } from '../components/PageHeader';
import { LoadError } from '../components/LoadError';
import { PageTabs } from '../components/growth/PageTabs';
import { PostsTab } from '../components/library/PostsTab';
import { AutomationsTab } from '../components/library/AutomationsTab';
import { HistoryTab } from '../components/library/HistoryTab';
import { PostEditorModal, type PostDraft } from '../components/library/PostEditorModal';
import { ReadyMadeTab } from '../components/library/ReadyMadeTab';
import { PostNowModal } from '../components/library/PostNowModal';
import { AutomationModal } from '../components/library/AutomationModal';
import './SalesAgent.css';
import './Library.css';

type TabId = 'posts' | 'ready' | 'automations' | 'history';

type Dialog =
  | { kind: 'post'; item: LibraryItem | null; draft?: PostDraft }
  | { kind: 'postNow'; item: LibraryItem }
  | { kind: 'automation'; automation: LibraryAutomation | null; itemIds?: string[] }
  | null;

export function Library() {
  const mt = useMt();
  useDocumentTitle(mt('Library'));
  const [tab, setTab] = useState<TabId>('posts');
  const [overview, setOverview] = useState<LibraryOverview | null>(null);
  const [items, setItems] = useState<LibraryItem[]>([]);
  const [automations, setAutomations] = useState<LibraryAutomation[]>([]);
  const [runs, setRuns] = useState<LibraryRun[]>([]);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(() => {
    Promise.all([libraryApi.overview(), libraryApi.items(), libraryApi.automations(), libraryApi.runs()])
      .then(([o, i, a, r]) => {
        setOverview(o);
        setItems(i);
        setAutomations(a);
        setRuns(r);
        setError(null);
      })
      .catch((err: Error) => setError(err.message));
  }, []);
  useEffect(refresh, [refresh]);

  const sending = runs.some(r => r.running);
  useEffect(() => {
    if (!sending) return;
    const timer = setInterval(refresh, 5_000);
    return () => clearInterval(timer);
  }, [sending, refresh]);

  const saved = () => {
    setDialog(null);
    refresh();
  };

  const tabs: { id: TabId; label: string }[] = [
    { id: 'posts', label: mt('My posts') },
    { id: 'ready', label: mt('Ready-made') },
    { id: 'automations', label: mt('Automations') },
    { id: 'history', label: mt('History') },
  ];
  const o = overview;
  return (
    <div className="sa-page marketing-page">
      <PageHeader
        title={mt('Library')}
        subtitle={mt(
          'Keep your posts in one place, post them to WhatsApp Status or chats, and schedule them to go out automatically',
        )}
      />
      {error !== null && (
        <LoadError message={mt('Could not load your library: {{reason}}', { reason: error })} onRetry={refresh} />
      )}

      {o && (
        <section className="sa-stats" aria-label={mt('Library stats')}>
          <Stat label={mt('Posts')} value={o.items} />
          <Stat label={mt('Photos / videos')} value={`${o.byType.image} / ${o.byType.video}`} />
          <Stat
            label={mt('Active automations')}
            value={o.activeAutomations}
            tone={o.activeAutomations ? 'ok' : 'muted'}
          />
          <Stat label={mt('Next post')} value={o.nextRunAt ? new Date(o.nextRunAt).toLocaleString() : '–'} />
          <Stat label={mt('Messages sent (7 days)')} value={o.sentThisWeek} />
          <Stat label={mt('Status posts (7 days)')} value={o.statusPostsThisWeek} />
        </section>
      )}

      <PageTabs tabs={tabs} value={tab} onChange={setTab} label={mt('Library')} />

      <div role="tabpanel" id="page-panel" aria-labelledby={`tab-${tab}`}>
        {!o && error === null && tab !== 'ready' && <p className="sa-help">{mt('Loading…')}</p>}
        {o && tab === 'posts' && (
          <PostsTab
            items={items}
            onNew={() => setDialog({ kind: 'post', item: null })}
            onEdit={item => setDialog({ kind: 'post', item })}
            onPostNow={item => setDialog({ kind: 'postNow', item })}
            onSchedule={item => setDialog({ kind: 'automation', automation: null, itemIds: [item.id] })}
            onChange={refresh}
          />
        )}
        {o && tab === 'automations' && (
          <AutomationsTab
            automations={automations}
            items={items}
            onNew={() => setDialog({ kind: 'automation', automation: null })}
            onEdit={automation => setDialog({ kind: 'automation', automation })}
            onChange={refresh}
          />
        )}
        {tab === 'ready' && <ReadyMadeTab onUse={draft => setDialog({ kind: 'post', item: null, draft })} />}
        {o && tab === 'history' && <HistoryTab runs={runs} automations={automations} />}
      </div>

      {dialog?.kind === 'post' && (
        <PostEditorModal
          item={dialog.item}
          draft={dialog.draft}
          categories={o?.categories ?? []}
          onClose={() => setDialog(null)}
          onSaved={() => {
            saved();
            setTab('posts');
          }}
        />
      )}
      {dialog?.kind === 'postNow' && (
        <PostNowModal item={dialog.item} onClose={() => setDialog(null)} onDone={refresh} />
      )}
      {dialog?.kind === 'automation' && (
        <AutomationModal
          automation={dialog.automation}
          items={items}
          initialItemIds={dialog.itemIds}
          onClose={() => setDialog(null)}
          onSaved={() => {
            saved();
            setTab('automations');
          }}
        />
      )}
    </div>
  );
}

function Stat({ label, value, tone }: { label: string; value: string | number; tone?: 'ok' | 'muted' }) {
  return (
    <div className={`sa-stat ${tone ?? ''}`}>
      <span className="sa-stat-value">{value}</span>
      <span className="sa-stat-label">{label}</span>
    </div>
  );
}
