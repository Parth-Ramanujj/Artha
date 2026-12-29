import { useTranslation } from 'react-i18next';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { simPhoneApi, type SimCallDays } from '../../services/api';
import { formatDuration, panel } from '../ai-calling/callMeta';

const DAYS = [undefined, 1, 7, 30] as const;

/** How many SIM calls there were and what they gave; a number opens its calls in the list below. */
export function CallReport(props: {
  days: SimCallDays | undefined;
  onDays: (days: SimCallDays | undefined) => void;
  filter: string;
  onFilter: (filter: string) => void;
}) {
  const { t } = useTranslation();
  const { days, onDays, filter, onFilter } = props;
  const { data } = useQuery({
    // Under the list's key, so whatever renews the list renews these numbers too.
    queryKey: ['sim-phone', 'calls', 'report', days],
    queryFn: () => simPhoneApi.report(days),
    refetchInterval: 5000,
    placeholderData: keepPreviousData,
  });
  const tiles = [
    { id: '', label: t('simPhone.report.calls'), value: data?.calls },
    { id: 'answered', label: t('simPhone.outcome.answered'), value: data?.answered },
    { id: 'positive', label: t('simPhone.report.positive'), value: data?.positive },
    { id: 'lead', label: t('simPhone.report.leads'), value: data?.leads },
  ];
  const big = { fontSize: 22, fontWeight: 700, color: 'var(--text-primary)' };
  const small = { fontSize: 12.5, color: 'var(--text-secondary)' };
  return (
    <div style={{ display: 'grid', gap: 10 }}>
      <div
        role="group"
        aria-label={t('aiCalling.dashboard.period')}
        style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}
      >
        {DAYS.map(d => (
          <button
            key={d ?? 'all'}
            type="button"
            aria-pressed={days === d}
            onClick={() => onDays(d)}
            className={days === d ? 'btn-primary' : 'btn-secondary'}
            style={{ padding: '5px 11px', fontSize: 13 }}
          >
            {t(d ? `aiCalling.dashboard.days.${d}` : 'simPhone.report.allTime')}
          </button>
        ))}
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: 10 }}>
        {tiles.map(tile => (
          <button
            key={tile.id}
            type="button"
            aria-pressed={filter === tile.id}
            onClick={() => onFilter(tile.id)}
            style={{
              ...panel,
              padding: '10px 14px',
              textAlign: 'start',
              cursor: 'pointer',
              borderColor: filter === tile.id ? 'var(--primary)' : 'var(--border)',
            }}
          >
            <div style={small}>{tile.label}</div>
            <div style={big}>{tile.value ?? '—'}</div>
          </button>
        ))}
        <div style={{ ...panel, padding: '10px 14px' }}>
          <div style={small}>{t('simPhone.report.talkTime')}</div>
          <div style={big}>{formatDuration(data?.talkSeconds ?? 0)}</div>
        </div>
      </div>
    </div>
  );
}
