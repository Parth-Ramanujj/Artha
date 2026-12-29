import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { BadgeCheck, Bot, Loader2, MessageSquare, Phone, PhoneIncoming, PhoneOutgoing } from 'lucide-react';
import { useRole } from '../../hooks/useRole';
import {
  aiCallingApi,
  simPhoneApi,
  type AiCall,
  type SimCallDays,
  type SimCallOutcome,
  type SimCallRow,
  type SimMessageRow,
  type SimPhoneDevice,
} from '../../services/api';
import { canOpenPage } from '../../utils/features';
import { CallDrawer } from '../ai-calling/CallDrawer';
import { cellStyle, errorText, formatDuration, formatWhen, headStyle, REPLY_COLOR } from '../ai-calling/callMeta';
import { EmptyState, Pill } from '../ai-calling/shared';
import { useToast } from '../Toast';
import { CallNote } from './CallNote';
import { CallReport } from './CallReport';

const PAGE = 50;
/** shortcut: the server gives at most this many rows at once; older ones are found by searching. Page with offset if asked for. */
const MAX_ROWS = 200;

const OUTCOME_COLOR: Record<SimCallOutcome, string> = {
  answered: '#22c55e',
  missed: '#ef4444',
  rejected: '#f59e0b',
  no_answer: '#f59e0b',
  busy: '#f59e0b',
  failed: '#ef4444',
};
/** Choices of the filter that are not how the call ended but what it gave. */
const GAVE = ['positive', 'lead'];
const SMS_COLOR: Record<SimMessageRow['status'], string> = {
  requested: '#64748b',
  sent: '#3b82f6',
  delivered: '#22c55e',
  failed: '#ef4444',
};

const linkStyle: CSSProperties = {
  background: 'none',
  border: 'none',
  padding: 0,
  cursor: 'pointer',
  textDecoration: 'underline',
  color: 'inherit',
  fontSize: 13,
};

/** Past calls or sent SMS, newest first, with a search. */
export function History(props: {
  kind: 'calls' | 'sms';
  phones: SimPhoneDevice[];
  /** Puts the number of a row in the dialer. */
  onPick: (number: string) => void;
}) {
  const { t } = useTranslation();
  const { kind, phones, onPick } = props;
  const [typed, setTyped] = useState('');
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('');
  const [days, setDays] = useState<SimCallDays>();
  const [limit, setLimit] = useState(PAGE);
  useEffect(() => {
    const timer = window.setTimeout(() => setSearch(typed.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [typed]);

  const calls = useQuery({
    queryKey: ['sim-phone', 'calls', search, filter, days, limit],
    queryFn: () => simPhoneApi.calls({ search, [GAVE.includes(filter) ? 'only' : 'outcome']: filter, days, limit }),
    enabled: kind === 'calls',
    refetchInterval: 5000,
    placeholderData: keepPreviousData,
  });
  const sms = useQuery({
    queryKey: ['sim-phone', 'sms', search, limit],
    queryFn: () => simPhoneApi.messages({ search, limit }),
    enabled: kind === 'sms',
    refetchInterval: 5000,
    placeholderData: keepPreviousData,
  });
  const { data, error } = kind === 'calls' ? calls : sms;
  const toast = useToast();
  const queryClient = useQueryClient();
  const { role, allowedFeatures } = useRole();
  /** The conversation belongs to AI Calling, so it opens only for someone who may see that page. */
  const seesTalks = canOpenPage('/ai-calling', role, allowedFeatures);
  const [talk, setTalk] = useState<AiCall | null>(null);
  const [noting, setNoting] = useState<SimCallRow | null>(null);
  const reload = () => void queryClient.invalidateQueries({ queryKey: ['sim-phone', 'calls'] });
  const openTalk = (id: string) =>
    aiCallingApi.call(id).then(setTalk, err => toast.error(errorText(err, t('aiCalling.drawer.loadFailed'))));
  const phoneName = (id: string) => phones.find(p => p.id === id)?.name ?? '—';

  const who = (row: { number: string; contactName: string | null }) =>
    row.number ? (
      <button
        type="button"
        onClick={() => onPick(row.number)}
        title={t('simPhone.useNumber')}
        style={{
          background: 'none',
          border: 'none',
          padding: 0,
          cursor: 'pointer',
          textAlign: 'start',
          color: 'inherit',
        }}
      >
        <div style={{ fontWeight: 600 }}>{row.contactName ?? row.number}</div>
        {row.contactName && <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>{row.number}</div>}
      </button>
    ) : (
      t('simPhone.hidden')
    );

  const talkOf = (call: SimCallRow) => (
    <div style={{ display: 'grid', gap: 5, justifyItems: 'start', minWidth: 200 }}>
      {(call.reply || call.leadId) && (
        <span style={{ display: 'inline-flex', gap: 6, flexWrap: 'wrap' }}>
          {call.reply && <Pill color={REPLY_COLOR[call.reply]}>{t(`aiCalling.outcome.${call.reply}`)}</Pill>}
          {call.leadId && (
            <Pill color="#8b5cf6">
              <BadgeCheck size={13} /> {t('simPhone.lead')}
            </Pill>
          )}
        </span>
      )}
      {call.summary && <div style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{call.summary}</div>}
      <span style={{ display: 'inline-flex', gap: 12, flexWrap: 'wrap' }}>
        {call.aiCallId && seesTalks && (
          <button type="button" style={linkStyle} onClick={() => void openTalk(call.aiCallId!)}>
            {t('simPhone.seeTalk')}
          </button>
        )}
        {call.outcome === 'answered' && (call.reply || !call.automatic) && (
          <button type="button" style={linkStyle} onClick={() => setNoting(call)}>
            {t(call.reply ? 'simPhone.note.edit' : 'simPhone.note.add')}
          </button>
        )}
      </span>
    </div>
  );

  const table = (heads: string[], rows: ReactNode) => (
    <div style={{ overflowX: 'auto', border: '1px solid var(--border)', borderRadius: 12 }}>
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13.5 }}>
        <thead>
          <tr>
            {heads.map(head => (
              <th key={head} scope="col" style={headStyle}>
                {t(`simPhone.columns.${head}`)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{rows}</tbody>
      </table>
    </div>
  );

  return (
    <div style={{ display: 'grid', gap: 12 }}>
      {kind === 'calls' && <CallReport days={days} onDays={setDays} filter={filter} onFilter={setFilter} />}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <input
          className="input"
          type="search"
          style={{ flex: '1 1 180px', maxWidth: 280 }}
          placeholder={t('simPhone.search')}
          aria-label={t('simPhone.search')}
          value={typed}
          onChange={e => setTyped(e.target.value)}
        />
        {kind === 'calls' && (
          <select
            className="input"
            style={{ width: 'auto' }}
            aria-label={t('simPhone.columns.result')}
            value={filter}
            onChange={e => setFilter(e.target.value)}
          >
            <option value="">{t('simPhone.allResults')}</option>
            {Object.keys(OUTCOME_COLOR).map(o => (
              <option key={o} value={o}>
                {t(`simPhone.outcome.${o}`)}
              </option>
            ))}
            <option value="positive">{t('simPhone.report.positive')}</option>
            <option value="lead">{t('simPhone.report.leads')}</option>
          </select>
        )}
      </div>
      {error && (
        <p role="alert" style={{ color: '#ef4444', margin: 0 }}>
          {errorText(error, t('simPhone.loadFailed'))}
        </p>
      )}
      {!data ? (
        !error && <Loader2 size={24} className="animate-spin" style={{ margin: '30px auto' }} />
      ) : data.items.length === 0 ? (
        <EmptyState
          icon={kind === 'calls' ? <Phone size={26} /> : <MessageSquare size={26} />}
          title={t(search || filter || days ? 'simPhone.nothingFound' : `simPhone.empty.${kind}`)}
        />
      ) : kind === 'calls' ? (
        table(
          ['who', 'result', 'talk', 'duration', 'when', 'phone'],
          calls.data?.items.map(call => (
            <tr key={call.id}>
              <td style={cellStyle}>{who(call)}</td>
              <td style={cellStyle}>
                <span style={{ display: 'inline-flex', gap: 8, alignItems: 'center' }}>
                  {call.direction === 'in' ? (
                    <PhoneIncoming size={14} aria-label={t('simPhone.direction.in')} />
                  ) : (
                    <PhoneOutgoing size={14} aria-label={t('simPhone.direction.out')} />
                  )}
                  {call.automatic && <Bot size={14} aria-label={t('simPhone.automatic')} />}
                  <Pill color={call.outcome ? OUTCOME_COLOR[call.outcome] : '#3b82f6'}>
                    {t(call.outcome ? `simPhone.outcome.${call.outcome}` : `simPhone.status.${call.status}`)}
                  </Pill>
                </span>
                {call.error && <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{call.error}</div>}
              </td>
              <td style={cellStyle}>{talkOf(call)}</td>
              <td style={cellStyle}>{formatDuration(call.durationSeconds)}</td>
              <td style={{ ...cellStyle, whiteSpace: 'nowrap' }}>{formatWhen(call.startedAt)}</td>
              <td style={cellStyle}>{phoneName(call.phoneId)}</td>
            </tr>
          )),
        )
      ) : (
        table(
          ['who', 'text', 'result', 'when', 'phone'],
          sms.data?.items.map(message => (
            <tr key={message.id}>
              <td style={cellStyle}>{who(message)}</td>
              <td style={{ ...cellStyle, whiteSpace: 'pre-wrap', wordBreak: 'break-word', minWidth: 160 }}>
                {message.body}
              </td>
              <td style={cellStyle}>
                <Pill color={SMS_COLOR[message.status]}>{t(`simPhone.smsStatus.${message.status}`)}</Pill>
                {message.error && <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{message.error}</div>}
              </td>
              <td style={{ ...cellStyle, whiteSpace: 'nowrap' }}>{formatWhen(message.createdAt)}</td>
              <td style={cellStyle}>{phoneName(message.phoneId)}</td>
            </tr>
          )),
        )
      )}
      {data && data.total > data.items.length && limit < MAX_ROWS && (
        <button className="btn-secondary" style={{ justifySelf: 'center' }} onClick={() => setLimit(l => l + PAGE)}>
          {t('simPhone.more')}
        </button>
      )}
      {talk && (
        <CallDrawer
          call={talk}
          onClose={() => setTalk(null)}
          onChanged={setTalk}
          onDeleted={() => {
            setTalk(null);
            reload();
          }}
        />
      )}
      {noting && (
        <CallNote
          call={noting}
          onClose={() => setNoting(null)}
          onSaved={() => {
            setNoting(null);
            reload();
          }}
        />
      )}
    </div>
  );
}
