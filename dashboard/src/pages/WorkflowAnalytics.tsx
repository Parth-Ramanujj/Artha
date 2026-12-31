import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Workflow,
  CheckCircle2,
  AlertTriangle,
  TrendingUp,
  RefreshCw,
  Plus,
  ArrowRight,
  Sparkles,
  Zap,
  Activity,
  Layers,
} from 'lucide-react';
import { PageHeader } from '../components/PageHeader';
import { LoadError } from '../components/LoadError';
import { workflowAnalyticsApi } from '../services/api';
import { useMt } from '../i18n/marketing';

interface WorkflowSummary {
  totalWorkflows: number;
  published: number;
  draft: number;
  totalRuns: number;
  completedRuns: number;
  failedRuns: number;
  successRate: number;
  /** Completed, failed and timed-out runs: what the success rate is counted over. */
  endedRuns?: number;
}

export function WorkflowAnalytics() {
  const navigate = useNavigate();
  const mt = useMt();
  const [summary, setSummary] = useState<WorkflowSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadSummary = () => {
    setLoading(true);
    workflowAnalyticsApi
      .summary()
      .then(res => {
        setSummary(res);
        setError(null);
      })
      .catch(err => setError(err instanceof Error ? err.message : ''))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    loadSummary();
  }, []);

  if (loading) {
    return (
      <div style={{ display: 'flex', justifyContent: 'center', padding: 80 }}>
        <RefreshCw className="animate-spin" size={32} style={{ color: 'var(--color-primary)' }} />
      </div>
    );
  }

  // Never show made-up numbers: a failed load used to say "100% success" here.
  const loadError = error !== null && (
    <LoadError
      message={`${mt('Could not load the workflow numbers.')} ${error || mt('Please try again.')}`}
      onRetry={loadSummary}
    />
  );
  if (!summary) {
    return (
      <div style={{ padding: '24px 32px', maxWidth: 1200, margin: '0 auto' }}>
        <PageHeader title={mt('Workflow Analytics')} />
        {loadError}
      </div>
    );
  }

  const s = summary;
  const ended = s.endedRuns ?? s.totalRuns;
  const rate = ended > 0 ? `${s.successRate}%` : s.totalRuns > 0 ? mt('No finished runs yet') : mt('No runs yet');

  const statCards = [
    { label: mt('Automations'), value: s.totalWorkflows, icon: <Workflow size={20} />, color: 'var(--color-text)', bg: 'rgba(59, 130, 246, 0.1)' },
    { label: mt('Live'), value: s.published, icon: <Zap size={20} />, color: '#22c55e', bg: 'rgba(34, 197, 94, 0.1)' },
    { label: mt('Drafts'), value: s.draft, icon: <Layers size={20} />, color: 'var(--color-text-secondary)', bg: 'rgba(107, 114, 128, 0.1)' },
    { label: mt('Runs'), value: s.totalRuns.toLocaleString(), icon: <Activity size={20} />, color: 'var(--color-text)', bg: 'rgba(168, 85, 247, 0.1)' },
    { label: mt('Finished well'), value: s.completedRuns.toLocaleString(), icon: <CheckCircle2 size={20} />, color: '#22c55e', bg: 'rgba(34, 197, 94, 0.1)' },
    { label: mt('Failed'), value: s.failedRuns.toLocaleString(), icon: <AlertTriangle size={20} />, color: '#ef4444', bg: 'rgba(239, 68, 68, 0.1)' },
    {
      label: mt('Success rate'),
      value: rate,
      icon: <TrendingUp size={20} />,
      color: s.successRate >= 90 ? '#22c55e' : '#f59e0b',
      bg: s.successRate >= 90 ? 'rgba(34, 197, 94, 0.1)' : 'rgba(245, 158, 11, 0.1)',
    },
  ];

  return (
    <div style={{ padding: '24px 32px', maxWidth: 1200, margin: '0 auto' }}>
      <PageHeader
        title={mt('Workflow Analytics')}
        subtitle={mt('How your automatic flows are running')}
        action={{
          label: mt('Open Workflow Builder'),
          onClick: () => navigate('/workflows'),
          icon: <Plus size={16} />,
        }}
      />
      {loadError}

      {/* Grid of Key Stats */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
          gap: 16,
          marginBottom: 24,
        }}
      >
        {statCards.map(card => (
          <div
            key={card.label}
            style={{
              padding: '18px 20px',
              background: 'var(--color-bg-secondary)',
              borderRadius: 12,
              border: '1px solid var(--color-border)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
            }}
          >
            <div>
              <div style={{ fontSize: 13, color: 'var(--color-text-secondary)', fontWeight: 500 }}>{card.label}</div>
              <div style={{ fontSize: 26, fontWeight: 700, color: card.color, marginTop: 4 }}>{card.value}</div>
            </div>
            <div
              style={{
                padding: 10,
                borderRadius: 10,
                background: card.bg,
                color: card.color,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              {card.icon}
            </div>
          </div>
        ))}
      </div>

      {/* Execution Funnel */}
      <div
        style={{
          padding: 24,
          background: 'var(--color-bg-secondary)',
          borderRadius: 12,
          border: '1px solid var(--color-border)',
          marginBottom: 24,
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20 }}>
          <div>
            <h3 style={{ fontSize: 16, fontWeight: 600, margin: '0 0 4px 0' }}>{mt('How runs ended')}</h3>
            <p style={{ fontSize: 13, color: 'var(--color-text-secondary)', margin: 0 }}>
              {mt('Every time a flow started from a WhatsApp message')}
            </p>
          </div>
          <span
            style={{
              padding: '4px 10px',
              borderRadius: 20,
              fontSize: 12,
              fontWeight: 600,
              background: s.successRate >= 90 ? 'rgba(34, 197, 94, 0.15)' : 'rgba(245, 158, 11, 0.15)',
              color: s.successRate >= 90 ? '#22c55e' : '#f59e0b',
            }}
          >
            {ended > 0 ? mt('{{n}}% of finished runs succeeded', { n: s.successRate }) : rate}
          </span>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {/* Stage 1 */}
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, marginBottom: 6 }}>
              <span style={{ fontWeight: 500 }}>{mt('1. Started')}</span>
              <span style={{ fontWeight: 600 }}>{mt('{{n}} runs', { n: s.totalRuns })}</span>
            </div>
            <div style={{ height: 10, background: 'var(--color-border)', borderRadius: 5, overflow: 'hidden' }}>
              <div style={{ width: '100%', height: '100%', background: '#3b82f6', borderRadius: 5 }} />
            </div>
          </div>

          {/* Stage 2 */}
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, marginBottom: 6 }}>
              <span style={{ fontWeight: 500 }}>{mt('2. Finished well')}</span>
              <span style={{ fontWeight: 600, color: '#22c55e' }}>{mt('{{n}} runs', { n: s.completedRuns })}</span>
            </div>
            <div style={{ height: 10, background: 'var(--color-border)', borderRadius: 5, overflow: 'hidden' }}>
              <div
                style={{
                  width: `${Math.min(s.successRate, 100)}%`,
                  height: '100%',
                  background: '#22c55e',
                  borderRadius: 5,
                }}
              />
            </div>
          </div>

          {/* Stage 3 */}
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, marginBottom: 6 }}>
              <span style={{ fontWeight: 500 }}>{mt('3. Failed')}</span>
              <span style={{ fontWeight: 600, color: s.failedRuns > 0 ? '#ef4444' : 'var(--color-text-secondary)' }}>
                {mt('{{n}} runs', { n: s.failedRuns })}
              </span>
            </div>
            <div style={{ height: 10, background: 'var(--color-border)', borderRadius: 5, overflow: 'hidden' }}>
              <div
                style={{
                  width: `${s.totalRuns > 0 ? (s.failedRuns / s.totalRuns) * 100 : 0}%`,
                  height: '100%',
                  background: '#ef4444',
                  borderRadius: 5,
                }}
              />
            </div>
          </div>
        </div>
      </div>

      {/* Row of Tips and Navigation */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))',
          gap: 16,
        }}
      >
        <div
          style={{
            padding: 20,
            background: 'var(--color-bg-secondary)',
            borderRadius: 12,
            border: '1px solid var(--color-border)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
            <Sparkles size={18} style={{ color: '#22c55e' }} />
            <span style={{ fontWeight: 600, fontSize: 14 }}>{mt('Tips for flows that keep working')}</span>
          </div>
          <ul style={{ fontSize: 13, color: 'var(--color-text-secondary)', lineHeight: 1.6, margin: 0, paddingLeft: 18 }}>
            <li>{mt('When a flow calls another service, add a message to send if that call fails.')}</li>
            <li>{mt('Use a Condition step to send important customers straight to a person.')}</li>
            <li>{mt('Try the flow in the test simulator before you publish it.')}</li>
          </ul>
        </div>

        <div
          style={{
            padding: 20,
            background: 'var(--color-bg-secondary)',
            borderRadius: 12,
            border: '1px solid var(--color-border)',
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'space-between',
          }}
        >
          <div>
            <div style={{ fontWeight: 600, fontSize: 14, marginBottom: 6 }}>{mt('Workflow Builder')}</div>
            <p style={{ fontSize: 13, color: 'var(--color-text-secondary)', margin: 0 }}>
              {mt('Drag and drop the steps of a conversation, and connect AI replies, Google Sheets and webhooks.')}
            </p>
          </div>
          <button
            className="btn btn-primary"
            onClick={() => navigate('/workflows')}
            style={{ marginTop: 16, display: 'inline-flex', alignItems: 'center', gap: 6, alignSelf: 'flex-start' }}
          >
            {mt('Open Workflow Builder')} <ArrowRight size={14} />
          </button>
        </div>
      </div>
    </div>
  );
}
