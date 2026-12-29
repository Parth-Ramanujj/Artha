import { useState } from 'react';
import {
  AtSign,
  BookOpen,
  Bot,
  Camera,
  FileText,
  Globe,
  History,
  List,
  Map as MapIcon,
  MessageCircle,
  Search,
  Send,
  Table as TableIcon,
  ThumbsUp,
  Tv,
  Users,
  Wand2,
} from 'lucide-react';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { useRole } from '../hooks/useRole';
import { PageHeader } from '../components/PageHeader';
import { AutoTab } from '../components/scraping/AutoTab';
import { ScrapeTab } from '../components/scraping/ScrapeTab';
import { JobTab } from '../components/scraping/JobTab';
import { AgentTab, MapTab, ResearchTab } from '../components/scraping/MapAgentTabs';
import { HistoryTab } from '../components/scraping/HistoryTab';
import { FacebookTab } from '../components/scraping/FacebookTab';
import { InstagramTab } from '../components/scraping/InstagramTab';
import { ProfilesTab } from '../components/scraping/ProfilesTab';
import { TelegramTab } from '../components/scraping/TelegramTab';
import { ThreadsTab } from '../components/scraping/ThreadsTab';
import { XTab } from '../components/scraping/XTab';
import { YoutubeTab } from '../components/scraping/YoutubeTab';
import { TableTab } from '../components/scraping/TableTab';
import './SalesAgent.css';
import './Scraping.css';

const TABS = [
  { id: 'auto', label: 'Any link', icon: Wand2 },
  { id: 'scrape', label: 'One page', icon: FileText },
  { id: 'crawl', label: 'Whole site', icon: Globe },
  { id: 'batch', label: 'URL list', icon: List },
  { id: 'table', label: 'Table', icon: TableIcon },
  { id: 'search', label: 'Search & read', icon: Search },
  { id: 'map', label: 'Site map', icon: MapIcon },
  { id: 'agent', label: 'AI browser', icon: Bot },
  { id: 'research', label: 'Research', icon: BookOpen },
  { id: 'instagram', label: 'Instagram', icon: Camera },
  { id: 'youtube', label: 'YouTube', icon: Tv },
  { id: 'telegram', label: 'Telegram', icon: Send },
  { id: 'x', label: 'X (Twitter)', icon: AtSign },
  { id: 'facebook', label: 'Facebook', icon: ThumbsUp },
  { id: 'threads', label: 'Threads', icon: MessageCircle },
  { id: 'profiles', label: 'Profiles', icon: Users },
  { id: 'history', label: 'History', icon: History },
] as const;
type TabId = (typeof TABS)[number]['id'];
const TAB_KEY = 'sc-tab';
/** The server refuses these to everyone but the super admin (assertMayUseX, assertMayUseMeta, assertMayUseProfiles). */
const ADMIN_ONLY: readonly TabId[] = ['x', 'facebook', 'threads', 'profiles'];

export function Scraping() {
  useDocumentTitle('Web Scraping');
  const { isAdmin } = useRole();
  const tabs = isAdmin ? TABS : TABS.filter(t => !ADMIN_ONLY.includes(t.id));
  const [tab, setTabState] = useState<TabId>(() => {
    const saved = localStorage.getItem(TAB_KEY);
    return tabs.some(t => t.id === saved) ? (saved as TabId) : 'auto';
  });
  const setTab = (t: TabId) => {
    setTabState(t);
    localStorage.setItem(TAB_KEY, t);
  };
  // Kept here so a running scrape is still on screen after a look at another tab.
  const [jobIds, setJobIds] = useState<Partial<Record<TabId, string>>>({});
  const started = (t: TabId) => (id: string) => setJobIds(prev => ({ ...prev, [t]: id }));

  return (
    <div className="sa-page sc-page">
      <PageHeader
        title="Web Scraping"
        subtitle="Turn any website into clean text, contacts and data: one page, a whole site, search results, or let AI browse for you"
      />

      <div className="sa-tabs" role="tablist">
        {tabs.map(t => {
          const Icon = t.icon;
          return (
            <button
              key={t.id}
              role="tab"
              aria-selected={tab === t.id}
              className={tab === t.id ? 'sa-tab active' : 'sa-tab'}
              onClick={() => setTab(t.id)}
            >
              <Icon size={15} aria-hidden /> {t.label}
            </button>
          );
        })}
      </div>

      <div role="tabpanel">
        {tab === 'auto' && <AutoTab jobId={jobIds.auto} onStarted={started('auto')} />}
        {tab === 'scrape' && <ScrapeTab />}
        {(tab === 'crawl' || tab === 'batch' || tab === 'search') && (
          <JobTab key={tab} mode={tab} jobId={jobIds[tab]} onStarted={started(tab)} />
        )}
        {tab === 'table' && <TableTab jobId={jobIds.table} onStarted={started('table')} />}
        {tab === 'map' && <MapTab />}
        {tab === 'agent' && <AgentTab jobId={jobIds.agent} onStarted={started('agent')} />}
        {tab === 'research' && <ResearchTab jobId={jobIds.research} onStarted={started('research')} />}
        {tab === 'instagram' && <InstagramTab />}
        {tab === 'youtube' && <YoutubeTab />}
        {tab === 'telegram' && <TelegramTab />}
        {tab === 'x' && <XTab />}
        {tab === 'facebook' && <FacebookTab />}
        {tab === 'threads' && <ThreadsTab />}
        {tab === 'profiles' && <ProfilesTab jobId={jobIds.profiles} onStarted={started('profiles')} />}
        {tab === 'history' && <HistoryTab />}
      </div>
    </div>
  );
}
