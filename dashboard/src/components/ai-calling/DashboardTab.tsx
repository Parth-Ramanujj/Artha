import { useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { BadgeCheck, CircleAlert, ListChecks, Loader2, Mic, PhoneCall, Settings2 } from 'lucide-react';
import { aiCallingApi, type AiCallDashboard, type AiCallOutcomeName } from '../../services/api';
import { useTheme } from '../../hooks/useTheme';
import { errorText, panel } from './callMeta';

type Days = 1 | 7 | 30;
type Jump = 'calls' | 'verified' | 'lists' | 'agent' | 'test';

// Categorical slots 1 and 2 of the validated chart palette, stepped per theme.
const SERIES = {
  light: { calls: '#257de0', connected: '#f47230' },
  dark: { calls: '#338ced', connected: '#e76624' },
};
const OUTCOMES: AiCallOutcomeName[] = [
  'interested',
  'callback',
  'not_interested',
  'wrong_number',
  'do_not_call',
  'no_conversation',
];

const pct = (rate: number) => `${Math.round(rate * 100)}%`;
const minutes = (seconds: number) =>
  seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, '0')}s`;
const shortDay = (date: string) =>
  new Date(`${date}T12:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });

function Tile({ label, value, note }: { label: string; value: string | number; note?: string }) {
  return (
    <div style={{ ...panel, padding: '12px 16px' }}>
      <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>{label}</div>
      <div style={{ fontSize: 24, fontWeight: 700, color: 'var(--text-primary)' }}>{value}</div>
      {note && <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{note}</div>}
    </div>
  );
}

/** The calling business at a glance: how many calls went out, how many connected and became leads, and where to go next. */
export function DashboardTab({
  refreshKey,
  live,
  ready,
  onJump,
}: {
  refreshKey: number;
  /** Calls queued or on the line right now (from /stats). */
  live: number;
  ready: boolean | null;
  onJump: (tab: Jump) => void;
}) {
  const { t } = useTranslation();
  const { resolvedTheme } = useTheme();
  const colors = SERIES[resolvedTheme === 'dark' ? 'dark' : 'light'];
  const [days, setDays] = useState<Days>(7);
  const [data, setData] = useState<AiCallDashboard | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    setError(null);
    aiCallingApi
      .dashboard(days)
      .then(d => current && setData(d))
      .catch(err => current && setError(errorText(err, t('aiCalling.dashboard.loadFailed'))));
    return () => {
      current = false;
    };
  }, [days, refreshKey, t]);

  const shown = data?.days === days ? data : null;
  const daily = shown?.daily.map(d => ({ ...d, label: shortDay(d.date) })) ?? [];
  const maxOutcome = Math.max(1, ...OUTCOMES.map(o => shown?.outcomes[o] ?? 0));
  const jumps: Array<{ id: Jump; icon: ReactNode }> = [
    { id: 'lists', icon: <ListChecks size={15} /> },
    { id: 'test', icon: <Mic size={15} /> },
    { id: 'verified', icon: <BadgeCheck size={15} /> },
    { id: 'calls', icon: <PhoneCall size={15} /> },
    { id: 'agent', icon: <Settings2 size={15} /> },
  ];

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <div role="group" aria-label={t('aiCalling.dashboard.period')} style={{ display: 'flex', gap: 4 }}>
          {([1, 7, 30] as const).map(d => (
            <button
              key={d}
              aria-pressed={days === d}
              onClick={() => setDays(d)}
              className={days === d ? 'btn-primary' : 'btn-secondary'}
              style={{ padding: '6px 12px', fontSize: 13 }}
            >
              {t(`aiCalling.dashboard.days.${d}`)}
            </button>
          ))}
        </div>
        <span style={{ flex: 1 }} />
        <span
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            fontSize: 13,
            color: 'var(--text-secondary)',
          }}
        >
          {ready === false && <CircleAlert size={14} color="#f59e0b" />}
          {ready === false ? t('aiCalling.dashboard.notReady') : t('aiCalling.dashboard.live', { count: live })}
        </span>
      </div>

      {error ? (
        <div role="alert" style={{ ...panel, padding: 14, fontSize: 13.5 }}>
          {error}
        </div>
      ) : !shown ? (
        <div style={{ display: 'flex', justifyContent: 'center', padding: 40 }}>
          <Loader2 size={26} className="animate-spin" />
        </div>
      ) : (
        <>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 12 }}>
            <Tile label={t('aiCalling.dashboard.calls')} value={shown.totals.calls} />
            <Tile
              label={t('aiCalling.dashboard.connected')}
              value={shown.totals.connected}
              note={t('aiCalling.dashboard.ofCalls', { rate: pct(shown.totals.connectRate) })}
            />
            <Tile
              label={t('aiCalling.dashboard.verified')}
              value={shown.totals.verified}
              note={t('aiCalling.dashboard.ofConnected', { rate: pct(shown.totals.verifyRate) })}
            />
            <Tile label={t('aiCalling.dashboard.hot')} value={shown.totals.hot} />
            <Tile
              label={t('aiCalling.dashboard.avgTalk')}
              value={minutes(shown.totals.avgTalkSeconds)}
              note={t('aiCalling.dashboard.totalTalk', { time: minutes(shown.totals.talkSeconds) })}
            />
          </div>

          {shown.totals.calls === 0 ? (
            <div style={{ ...panel, padding: 20, fontSize: 13.5, color: 'var(--text-secondary)' }}>
              {t('aiCalling.dashboard.empty')}
            </div>
          ) : (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 16 }}>
              {days > 1 && (
                <div style={{ ...panel, padding: 16 }}>
                  <h3 style={{ margin: '0 0 10px', fontSize: 14 }}>{t('aiCalling.dashboard.perDay')}</h3>
                  <ResponsiveContainer width="100%" height={240}>
                    <BarChart data={daily} barGap={2} margin={{ top: 4, right: 8, left: -16, bottom: 0 }}>
                      <CartesianGrid vertical={false} stroke="var(--border)" />
                      <XAxis dataKey="label" tick={{ fontSize: 11, fill: 'var(--text-secondary)' }} />
                      <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: 'var(--text-secondary)' }} />
                      <Tooltip
                        cursor={{ fill: 'var(--border)', opacity: 0.4 }}
                        contentStyle={{
                          background: 'var(--bg-secondary)',
                          border: '1px solid var(--border)',
                          borderRadius: 8,
                          color: 'var(--text-primary)',
                        }}
                      />
                      <Legend wrapperStyle={{ fontSize: 12 }} />
                      <Bar
                        dataKey="calls"
                        name={t('aiCalling.dashboard.calls')}
                        fill={colors.calls}
                        radius={[4, 4, 0, 0]}
                      />
                      <Bar
                        dataKey="connected"
                        name={t('aiCalling.dashboard.connected')}
                        fill={colors.connected}
                        radius={[4, 4, 0, 0]}
                      />
                    </BarChart>
                  </ResponsiveContainer>
                  <details style={{ fontSize: 12.5, marginTop: 6 }}>
                    <summary style={{ cursor: 'pointer', color: 'var(--text-secondary)' }}>
                      {t('aiCalling.dashboard.asTable')}
                    </summary>
                    <table style={{ width: '100%', marginTop: 6, borderCollapse: 'collapse' }}>
                      <thead>
                        <tr style={{ textAlign: 'left', color: 'var(--text-secondary)' }}>
                          <th>{t('aiCalling.dashboard.day')}</th>
                          <th>{t('aiCalling.dashboard.calls')}</th>
                          <th>{t('aiCalling.dashboard.connected')}</th>
                          <th>{t('aiCalling.dashboard.verified')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {daily.map(d => (
                          <tr key={d.date}>
                            <td>{d.label}</td>
                            <td>{d.calls}</td>
                            <td>{d.connected}</td>
                            <td>{d.verified}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </details>
                </div>
              )}

              <div style={{ ...panel, padding: 16 }}>
                <h3 style={{ margin: '0 0 10px', fontSize: 14 }}>{t('aiCalling.dashboard.outcomes')}</h3>
                <div style={{ display: 'grid', gap: 8 }}>
                  {OUTCOMES.map(o => (
                    <div key={o} style={{ display: 'grid', gap: 3 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13 }}>
                        <span>{t(`aiCalling.outcome.${o}`)}</span>
                        <b>{shown.outcomes[o]}</b>
                      </div>
                      <div style={{ height: 8, borderRadius: 4, background: 'var(--bg-primary)' }}>
                        <div
                          style={{
                            width: `${(shown.outcomes[o] / maxOutcome) * 100}%`,
                            height: '100%',
                            borderRadius: 4,
                            background: colors.calls,
                          }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
        </>
      )}

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {jumps.map(j => (
          <button key={j.id} className="btn-secondary" onClick={() => onJump(j.id)}>
            {j.icon} {t(`aiCalling.dashboard.go.${j.id}`)}
          </button>
        ))}
      </div>
    </div>
  );
}
