import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Send,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  TrendingUp,
  RefreshCw,
  Plus,
  ArrowRight,
  Sparkles,
  BarChart3,
  Flame,
} from 'lucide-react';
import { PageHeader } from '../components/PageHeader';
import { LoadError } from '../components/LoadError';
import { useRole } from '../hooks/useRole';
import { campaignAnalyticsApi } from '../services/api';

interface AnalyticsSummary {
  totalCampaigns: number;
  completed: number;
  active: number;
  failed: number;
  totalSent: number;
  totalDelivered: number;
  totalFailed: number;
  deliveryRate: number;
}

export function CampaignAnalytics() {
  const navigate = useNavigate();
  const { canWrite } = useRole();
  const [summary, setSummary] = useState<AnalyticsSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadSummary = () => {
    setLoading(true);
    campaignAnalyticsApi
      .summary()
      .then(res => {
        setSummary(res);
        setError(null);
      })
      .catch(err => setError((err instanceof Error && err.message) || 'Please try again.'))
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

  const loadError = error && (
    <LoadError message={`Could not load the campaign numbers. ${error}`} onRetry={loadSummary} />
  );
  if (!summary) {
    return (
      <div style={{ padding: '24px 32px', maxWidth: 1200, margin: '0 auto' }}>
        <PageHeader title="Campaign Analytics" />
        {loadError}
      </div>
    );
  }

  const s = summary;
  // Only official API numbers report delivery; without any report, "0 delivered" would be wrong.
  const hasDelivery = s.totalDelivered > 0;
  const rateColor = s.deliveryRate >= 90 ? '#22c55e' : '#f59e0b';

  const statCards = [
    {
      label: 'Total Campaigns',
      value: s.totalCampaigns,
      icon: <BarChart3 size={20} />,
      color: 'var(--color-text)',
      bg: 'rgba(59, 130, 246, 0.1)',
    },
    {
      label: 'Active In-Flight',
      value: s.active,
      icon: <Flame size={20} />,
      color: '#3b82f6',
      bg: 'rgba(59, 130, 246, 0.1)',
    },
    {
      label: 'Completed',
      value: s.completed,
      icon: <CheckCircle2 size={20} />,
      color: '#22c55e',
      bg: 'rgba(34, 197, 94, 0.1)',
    },
    {
      label: 'Cancelled Campaigns',
      value: s.failed,
      icon: <XCircle size={20} />,
      color: '#ef4444',
      bg: 'rgba(239, 68, 68, 0.1)',
    },
    {
      label: 'Sent',
      value: s.totalSent.toLocaleString(),
      icon: <Send size={20} />,
      color: 'var(--color-text)',
      bg: 'rgba(168, 85, 247, 0.1)',
    },
    {
      label: 'Delivered',
      value: hasDelivery ? s.totalDelivered.toLocaleString() : 'No data yet',
      icon: <CheckCircle2 size={20} />,
      color: '#22c55e',
      bg: 'rgba(34, 197, 94, 0.1)',
    },
    {
      label: 'Delivery Rate',
      value: hasDelivery ? `${s.deliveryRate}%` : 'No data yet',
      icon: <TrendingUp size={20} />,
      color: hasDelivery ? rateColor : 'var(--color-text)',
      bg: s.deliveryRate >= 90 ? 'rgba(34, 197, 94, 0.1)' : 'rgba(245, 158, 11, 0.1)',
    },
    {
      label: 'Failed messages',
      value: s.totalFailed.toLocaleString(),
      icon: <AlertTriangle size={20} />,
      color: '#ef4444',
      bg: 'rgba(239, 68, 68, 0.1)',
    },
  ];

  return (
    <div style={{ padding: '24px 32px', maxWidth: 1200, margin: '0 auto' }}>
      <PageHeader
        title="Campaign Analytics"
        subtitle="End-to-end delivery funnel, throughput, and broadcast performance"
        action={
          canWrite
            ? { label: 'Create Campaign', onClick: () => navigate('/campaigns'), icon: <Plus size={16} /> }
            : undefined
        }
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

      {/* WhatsApp Message Delivery Funnel */}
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
            <h3 style={{ fontSize: 16, fontWeight: 600, margin: '0 0 4px 0' }}>WhatsApp Delivery Funnel</h3>
            <p style={{ fontSize: 13, color: 'var(--color-text-secondary)', margin: 0 }}>
              Messages sent, delivered and failed. WhatsApp reports delivery only for official API numbers.
            </p>
          </div>
          {hasDelivery && (
            <span
              style={{
                padding: '4px 10px',
                borderRadius: 20,
                fontSize: 12,
                fontWeight: 600,
                background: s.deliveryRate >= 95 ? 'rgba(34, 197, 94, 0.15)' : 'rgba(245, 158, 11, 0.15)',
                color: s.deliveryRate >= 95 ? '#22c55e' : '#f59e0b',
              }}
            >
              {s.deliveryRate}% delivered
            </span>
          )}
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {/* Stage 1 */}
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, marginBottom: 6 }}>
              <span style={{ fontWeight: 500 }}>1. Sent</span>
              <span style={{ fontWeight: 600 }}>{s.totalSent} Recipients</span>
            </div>
            <div style={{ height: 10, background: 'var(--color-border)', borderRadius: 5, overflow: 'hidden' }}>
              <div
                style={{ width: s.totalSent > 0 ? '100%' : 0, height: '100%', background: '#3b82f6', borderRadius: 5 }}
              />
            </div>
          </div>

          {/* Stage 2 */}
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, marginBottom: 6 }}>
              <span style={{ fontWeight: 500 }}>2. Delivered to the phone (two grey ticks)</span>
              <span style={{ fontWeight: 600, color: '#22c55e' }}>
                {hasDelivery ? `${s.totalDelivered} Recipients` : 'No data yet'}
              </span>
            </div>
            <div style={{ height: 10, background: 'var(--color-border)', borderRadius: 5, overflow: 'hidden' }}>
              <div
                style={{
                  width: `${Math.min(s.deliveryRate, 100)}%`,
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
              <span style={{ fontWeight: 500 }}>3. Failed (for example, not on WhatsApp)</span>
              <span style={{ fontWeight: 600, color: s.totalFailed > 0 ? '#ef4444' : 'var(--color-text-secondary)' }}>
                {s.totalFailed} Recipients
              </span>
            </div>
            <div style={{ height: 10, background: 'var(--color-border)', borderRadius: 5, overflow: 'hidden' }}>
              <div
                style={{
                  width: `${s.totalSent > 0 ? Math.min(100, (s.totalFailed / s.totalSent) * 100) : 0}%`,
                  height: '100%',
                  background: '#ef4444',
                  borderRadius: 5,
                }}
              />
            </div>
          </div>
        </div>
      </div>

      {/* Insights & Quick Action Row */}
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
            <Sparkles size={18} style={{ color: '#3b82f6' }} />
            <span style={{ fontWeight: 600, fontSize: 14 }}>Broadcast Optimization Tips</span>
          </div>
          <ul
            style={{ fontSize: 13, color: 'var(--color-text-secondary)', lineHeight: 1.6, margin: 0, paddingLeft: 18 }}
          >
            <li>Greet people by their name.</li>
            <li>Maintain pacing to keep WhatsApp anti-spam filters satisfied.</li>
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
            <div style={{ fontWeight: 600, fontSize: 14, marginBottom: 6 }}>Manage Active Campaigns</div>
            <p style={{ fontSize: 13, color: 'var(--color-text-secondary)', margin: 0 }}>
              Launch scheduled campaigns, track live message queues, and inspect individual delivery logs.
            </p>
          </div>
          <button
            className="btn btn-primary"
            onClick={() => navigate('/campaigns')}
            style={{ marginTop: 16, display: 'inline-flex', alignItems: 'center', gap: 6, alignSelf: 'flex-start' }}
          >
            Open Campaign Manager <ArrowRight size={14} />
          </button>
        </div>
      </div>
    </div>
  );
}
