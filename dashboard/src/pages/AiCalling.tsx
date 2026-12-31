import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Activity,
  LayoutDashboard,
  BadgeCheck,
  Bot,
  CircleAlert,
  ListChecks,
  Loader2,
  Mic,
  PhoneCall,
  RefreshCw,
  Settings2,
} from 'lucide-react';
import { aiCallingApi, simPhoneApi, type AiCallingSetup, type SimPhoneDevice, type VoiceAgent } from '../services/api';
import { PageHeader } from '../components/PageHeader';
import { canCall, errorText } from '../components/ai-calling/callMeta';
import { SetupPanel } from '../components/ai-calling/SetupPanel';
import { CallsTab } from '../components/ai-calling/CallsTab';
import { BatchesTab } from '../components/ai-calling/BatchesTab';
import { CallListsPanel } from '../components/ai-calling/CallListsPanel';
import { AgentTab } from '../components/ai-calling/AgentTab';
import { TestCallTab } from '../components/ai-calling/TestCallTab';
import { LogsTab } from '../components/ai-calling/LogsTab';
import { DashboardTab } from '../components/ai-calling/DashboardTab';

type Tab = 'dashboard' | 'calls' | 'verified' | 'lists' | 'agent' | 'test' | 'logs';

const TABS: { id: Tab; icon: ReactNode }[] = [
  { id: 'dashboard', icon: <LayoutDashboard size={15} /> },
  { id: 'calls', icon: <PhoneCall size={15} /> },
  { id: 'verified', icon: <BadgeCheck size={15} /> },
  { id: 'lists', icon: <ListChecks size={15} /> },
  { id: 'agent', icon: <Settings2 size={15} /> },
  { id: 'test', icon: <Mic size={15} /> },
  { id: 'logs', icon: <Activity size={15} /> },
];

function Stat({ label, value, color }: { label: string; value: number; color: string }) {
  return (
    <div
      style={{
        padding: '12px 16px',
        background: 'var(--bg-secondary)',
        border: '1px solid var(--border)',
        borderRadius: 12,
      }}
    >
      <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>{label}</div>
      <div style={{ fontSize: 22, fontWeight: 700, color }}>{value}</div>
    </div>
  );
}

function ErrorBox({ message, onRetry }: { message: string; onRetry: () => void }) {
  const { t } = useTranslation();
  return (
    <div
      role="alert"
      style={{
        display: 'flex',
        gap: 10,
        alignItems: 'center',
        flexWrap: 'wrap',
        padding: '10px 14px',
        marginBottom: 20,
        borderRadius: 12,
        border: '1px solid #ef444488',
        background: '#ef44441a',
        fontSize: 13.5,
      }}
    >
      <CircleAlert size={16} color="#ef4444" />
      <span style={{ flex: 1 }}>{message}</span>
      <button className="btn-secondary" onClick={onRetry}>
        <RefreshCw size={14} /> {t('aiCalling.retry')}
      </button>
    </div>
  );
}

export function AiCalling() {
  const { t } = useTranslation();
  const [tab, setTab] = useState<Tab>('dashboard');
  const [loadedSetup, setSetup] = useState<AiCallingSetup | null>(null);
  const [phones, setPhones] = useState<SimPhoneDevice[]>([]);
  const [setupError, setSetupError] = useState<string | null>(null);
  const [agents, setAgents] = useState<VoiceAgent[]>([]);
  const [agentId, setAgentId] = useState<string>();
  const [agentError, setAgentError] = useState<string | null>(null);
  const [stats, setStats] = useState<Record<string, number>>({});
  const [refreshKey, setRefreshKey] = useState(0);

  const loadStats = useCallback(() => {
    aiCallingApi
      .stats()
      .then(s => setStats(s as Record<string, number>))
      .catch(() => undefined); // keep the last numbers rather than showing zeros
  }, []);

  const loadMeta = useCallback(
    (fresh = false) => {
      setSetupError(null);
      aiCallingApi
        .setup(fresh)
        .then(setSetup)
        .catch(err => setSetupError(errorText(err, t('aiCalling.setupLoadFailed'))));
      setAgentError(null);
      aiCallingApi
        .agents()
        .then(list => {
          setAgents(list);
          if (!list.length) setAgentError(t('aiCalling.noAgent'));
        })
        .catch(err => setAgentError(errorText(err, t('aiCalling.agentLoadFailed'))));
      simPhoneApi
        .live()
        .then(live => setPhones(live.phones))
        .catch(() => undefined); // this key may not see the phones; the phone company stays the choice
      loadStats();
    },
    [loadStats, t],
  );

  useEffect(() => {
    loadMeta();
  }, [loadMeta]);

  const refresh = () => {
    loadMeta(true);
    setRefreshKey(k => k + 1);
  };

  // Calls and lists use the default agent; it decides what must be set up before they can start.
  const caller = agents.find(a => a.isDefault) ?? agents[0];
  const agent = agents.find(a => a.id === agentId) ?? caller;
  const setup = useMemo(
    () => loadedSetup && { ...loadedSetup, readyForPhoneCalls: canCall(loadedSetup, caller) },
    [loadedSetup, caller],
  );
  const talked = stats.completed ?? 0;
  const pending = (stats.queued ?? 0) + (stats.dialing ?? 0) + (stats.ringing ?? 0) + (stats.in_progress ?? 0);
  const unanswered = (stats.no_answer ?? 0) + (stats.busy ?? 0);

  return (
    <div style={{ padding: '24px clamp(16px, 4vw, 32px)', maxWidth: 1240, margin: '0 auto' }}>
      <PageHeader
        title={t('nav.aiCalling', 'AI Calling')}
        subtitle={t('aiCalling.subtitle')}
        icon={<Bot size={24} />}
        action={{ label: t('aiCalling.refresh'), onClick: refresh, icon: <RefreshCw size={16} /> }}
      />

      {setupError ? (
        <ErrorBox message={setupError} onRetry={() => loadMeta(true)} />
      ) : setup ? (
        <SetupPanel setup={setup} onChanged={loadMeta} />
      ) : (
        <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginBottom: 20 }}>
          <Loader2 size={14} className="animate-spin" style={{ verticalAlign: '-2px' }} />{' '}
          {t('aiCalling.checkingSetup')}
        </div>
      )}

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
          gap: 12,
          margin: '4px 0 20px',
        }}
      >
        <Stat label={t('aiCalling.stats.talked')} value={talked} color="#22c55e" />
        <Stat label={t('aiCalling.stats.verified')} value={stats.verified ?? 0} color="#8b5cf6" />
        <Stat label={t('aiCalling.stats.pending')} value={pending} color="#3b82f6" />
        <Stat label={t('aiCalling.stats.unanswered')} value={unanswered} color="#f59e0b" />
      </div>

      <div
        role="tablist"
        style={{
          display: 'flex',
          gap: 4,
          borderBottom: '1px solid var(--border)',
          marginBottom: 18,
          overflowX: 'auto',
        }}
      >
        {TABS.map(item => (
          <button
            key={item.id}
            role="tab"
            id={`ai-calling-tab-${item.id}`}
            aria-controls="ai-calling-panel"
            aria-selected={tab === item.id}
            onClick={() => setTab(item.id)}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              padding: '10px 14px',
              background: 'none',
              border: 'none',
              borderBottom: `2px solid ${tab === item.id ? 'var(--primary)' : 'transparent'}`,
              color: tab === item.id ? 'var(--text-primary)' : 'var(--text-secondary)',
              fontWeight: tab === item.id ? 700 : 500,
              cursor: 'pointer',
              whiteSpace: 'nowrap',
            }}
          >
            {item.icon} {t(`aiCalling.tabs.${item.id}`)}
          </button>
        ))}
      </div>

      <div role="tabpanel" id="ai-calling-panel" aria-labelledby={`ai-calling-tab-${tab}`}>
        {tab === 'dashboard' && (
          <DashboardTab
            refreshKey={refreshKey}
            live={pending}
            ready={setup ? setup.readyForPhoneCalls : null}
            onJump={setTab}
          />
        )}
        {tab === 'calls' && <CallsTab setup={setup} refreshKey={refreshKey} onActivity={loadStats} />}
        {tab === 'verified' && <CallsTab verifiedOnly setup={setup} refreshKey={refreshKey} onActivity={loadStats} />}
        {tab === 'lists' && (
          <>
            <CallListsPanel agent={caller} onActivity={loadStats} />
            <BatchesTab agent={caller} phones={phones} setup={setup} refreshKey={refreshKey} onActivity={loadStats} />
          </>
        )}
        {tab === 'agent' &&
          (agent ? (
            <AgentTab
              agents={agents}
              agent={agent}
              onPick={setAgentId}
              overrides={setup?.agentOverrides}
              phones={phones}
              onSaved={saved => setAgents(list => list.map(a => (a.id === saved.id ? saved : a)))}
            />
          ) : agentError ? (
            <ErrorBox message={agentError} onRetry={() => loadMeta(true)} />
          ) : (
            <div style={{ display: 'flex', justifyContent: 'center', padding: 40 }}>
              <Loader2 size={26} className="animate-spin" />
            </div>
          ))}
        {tab === 'test' && <TestCallTab agents={agents} agentId={agent?.id} onPick={setAgentId} setup={setup} />}
        {tab === 'logs' && <LogsTab refreshKey={refreshKey} onActivity={loadStats} />}
      </div>
    </div>
  );
}
