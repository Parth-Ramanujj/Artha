import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, Bot, Loader2, Trash2, Upload } from 'lucide-react';
import {
  aiCallingApi,
  CALL_LIST_STATUSES,
  type CallListPerson,
  type CallListStatus,
  type CallListSummary,
  type VoiceAgent,
} from '../../services/api';
import { useToast } from '../Toast';
import { Pill } from './shared';
import { errorText, formatWhen, panel } from './callMeta';

const LIST_STATUS_COLOR: Record<CallListStatus, string> = {
  new: '#64748b',
  calling: '#3b82f6',
  no_answer: '#f59e0b',
  interested: '#22c55e',
  callback: '#8b5cf6',
  not_interested: '#94a3b8',
  wrong_number: '#94a3b8',
  do_not_call: '#ef4444',
};
const FILTERS: (CallListStatus | '')[] = ['', 'new', 'interested', 'callback', 'no_answer', 'not_interested'];

/** Saved call lists (plan 029): upload with business columns, follow each person, AI-call the list. */
export function CallListsPanel({ agent, onActivity }: { agent?: VoiceAgent; onActivity?: () => void }) {
  const { t } = useTranslation();
  const toast = useToast();
  const toastRef = useRef(toast);
  useEffect(() => {
    toastRef.current = toast;
  }, [toast]);
  const [lists, setLists] = useState<CallListSummary[]>([]);
  const [open, setOpen] = useState<CallListSummary | null>(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try {
      const { items } = await aiCallingApi.callLists();
      setLists(items);
      setOpen(current => (current ? (items.find(l => l.id === current.id) ?? null) : null));
    } catch (err) {
      toastRef.current.error(errorText(err, t('aiCalling.lists.loadFailed')));
    }
  }, [t]);

  useEffect(() => {
    void load();
  }, [load]);

  const upload = async (file: File) => {
    setBusy(true);
    try {
      const result = await aiCallingApi.uploadCallList(file, name);
      toast.success(t('aiCalling.lists.uploaded', { count: result.added, invalid: result.invalid }));
      setName('');
      await load();
    } catch (err) {
      toast.error(errorText(err, t('aiCalling.lists.uploadFailed')));
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  if (open) {
    return (
      <ListPeople
        list={open}
        agent={agent}
        onBack={() => setOpen(null)}
        onChanged={() => {
          void load();
          onActivity?.();
        }}
      />
    );
  }

  return (
    <div style={{ ...panel, marginBottom: 18 }}>
      <div style={{ fontWeight: 700, marginBottom: 4 }}>{t('aiCalling.lists.title')}</div>
      <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginBottom: 12 }}>{t('aiCalling.lists.intro')}</div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginBottom: 14 }}>
        <input
          value={name}
          maxLength={150}
          onChange={e => setName(e.target.value)}
          placeholder={t('aiCalling.lists.namePlaceholder')}
          aria-label={t('aiCalling.lists.namePlaceholder')}
          style={{ flex: '1 1 220px', padding: '8px 10px' }}
        />
        <input
          ref={fileRef}
          type="file"
          accept=".csv,.xlsx"
          hidden
          aria-label={t('aiCalling.lists.upload')}
          onChange={e => {
            const file = e.target.files?.[0];
            if (file) void upload(file);
          }}
        />
        <button className="btn-primary" disabled={busy} onClick={() => fileRef.current?.click()}>
          {busy ? <Loader2 size={15} className="spin" /> : <Upload size={15} />} {t('aiCalling.lists.upload')}
        </button>
      </div>
      {lists.length === 0 ? (
        <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>{t('aiCalling.lists.empty')}</div>
      ) : (
        <div style={{ display: 'grid', gap: 8 }}>
          {lists.map(list => (
            <button
              key={list.id}
              onClick={() => setOpen(list)}
              style={{
                textAlign: 'left',
                padding: 12,
                borderRadius: 10,
                border: '1px solid var(--border)',
                background: 'var(--bg-primary)',
                cursor: 'pointer',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                <strong>{list.name}</strong>
                <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                  {t('aiCalling.lists.people', { count: list.total })} · {formatWhen(list.createdAt)}
                </span>
              </div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
                {CALL_LIST_STATUSES.filter(s => list.counts[s]).map(s => (
                  <Pill key={s} color={LIST_STATUS_COLOR[s]}>
                    {t(`aiCalling.lists.status.${s}`)} {list.counts[s]}
                  </Pill>
                ))}
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function ListPeople({
  list,
  agent,
  onBack,
  onChanged,
}: {
  list: CallListSummary;
  agent?: VoiceAgent;
  onBack: () => void;
  onChanged: () => void;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const [people, setPeople] = useState<CallListPerson[]>([]);
  const [total, setTotal] = useState(0);
  const [status, setStatus] = useState<CallListStatus | ''>('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [consent, setConsent] = useState(false);
  const [only, setOnly] = useState<'new' | 'not_done'>('new');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await aiCallingApi.callListContacts(list.id, { status: status || undefined, q: search, page });
      setPeople(res.items);
      setTotal(res.total);
    } catch (err) {
      toast.error(errorText(err, t('aiCalling.lists.loadFailed')));
    }
  }, [list.id, status, search, page, t, toast]);

  useEffect(() => {
    void load();
  }, [load]);

  const change = async (person: CallListPerson, next: CallListStatus) => {
    try {
      await aiCallingApi.updateListPerson(list.id, person.id, { status: next });
      await load();
      onChanged();
    } catch (err) {
      toast.error(errorText(err, t('aiCalling.lists.updateFailed')));
    }
  };

  const callAll = async () => {
    setBusy(true);
    try {
      const batch = await aiCallingApi.callTheList(list.id, { agentId: agent?.id, only, consentConfirmed: consent });
      toast.success(t('aiCalling.lists.calling', { count: batch.queued, skipped: batch.skipped }));
      setConsent(false);
      await load();
      onChanged();
    } catch (err) {
      toast.error(errorText(err, t('aiCalling.lists.callFailed')));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!window.confirm(t('aiCalling.lists.confirmDelete', { name: list.name }))) return;
    try {
      await aiCallingApi.deleteCallList(list.id);
      onChanged();
      onBack();
    } catch (err) {
      toast.error(errorText(err, t('aiCalling.lists.updateFailed')));
    }
  };

  return (
    <div style={{ ...panel, marginBottom: 18 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
        <button className="btn-secondary" onClick={onBack} aria-label={t('aiCalling.lists.back')}>
          <ArrowLeft size={15} />
        </button>
        <strong style={{ flex: 1 }}>{list.name}</strong>
        <button className="btn-secondary" onClick={() => void remove()}>
          <Trash2 size={15} /> {t('aiCalling.lists.delete')}
        </button>
      </div>

      <div style={{ ...panel, background: 'var(--bg-primary)', marginBottom: 14 }}>
        <div style={{ fontWeight: 600, marginBottom: 6 }}>
          <Bot size={15} /> {t('aiCalling.lists.callTitle', { agent: agent?.name ?? '' })}
        </div>
        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', fontSize: 13, marginBottom: 8 }}>
          <label>
            <input type="radio" checked={only === 'new'} onChange={() => setOnly('new')} />{' '}
            {t('aiCalling.lists.onlyNew')}
          </label>
          <label>
            <input type="radio" checked={only === 'not_done'} onChange={() => setOnly('not_done')} />{' '}
            {t('aiCalling.lists.notDone')}
          </label>
        </div>
        <label style={{ display: 'flex', gap: 8, fontSize: 13, marginBottom: 10 }}>
          <input type="checkbox" checked={consent} onChange={e => setConsent(e.target.checked)} />
          {t('aiCalling.batches.consent')}
        </label>
        <button className="btn-primary" disabled={busy || !consent || !agent} onClick={() => void callAll()}>
          {busy ? <Loader2 size={15} className="spin" /> : <Bot size={15} />} {t('aiCalling.lists.callButton')}
        </button>
      </div>

      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 10 }}>
        {FILTERS.map(f => (
          <button
            key={f || 'all'}
            className={status === f ? 'btn-primary' : 'btn-secondary'}
            onClick={() => {
              setStatus(f);
              setPage(1);
            }}
          >
            {f ? t(`aiCalling.lists.status.${f}`) : t('aiCalling.lists.all')}
          </button>
        ))}
        <input
          value={search}
          maxLength={60}
          onChange={e => {
            setSearch(e.target.value);
            setPage(1);
          }}
          placeholder={t('aiCalling.lists.search')}
          aria-label={t('aiCalling.lists.search')}
          style={{ flex: '1 1 180px', padding: '6px 10px' }}
        />
      </div>

      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', fontSize: 13, borderCollapse: 'collapse' }}>
          <thead>
            <tr style={{ textAlign: 'left', color: 'var(--text-secondary)' }}>
              <th>{t('aiCalling.lists.col.person')}</th>
              <th>{t('aiCalling.lists.col.status')}</th>
              <th>{t('aiCalling.lists.col.last')}</th>
              <th>{t('aiCalling.lists.col.next')}</th>
            </tr>
          </thead>
          <tbody>
            {people.map(p => (
              <tr key={p.id} style={{ borderTop: '1px solid var(--border)', verticalAlign: 'top' }}>
                <td style={{ padding: '8px 6px' }}>
                  <div style={{ fontWeight: 600 }}>{p.name ?? p.phone}</div>
                  <div style={{ color: 'var(--text-secondary)' }}>
                    {[p.company, p.name ? p.phone : null].filter(Boolean).join(' · ')}
                  </div>
                  {p.about && <div style={{ color: 'var(--text-secondary)', fontSize: 12 }}>{p.about}</div>}
                </td>
                <td style={{ padding: '8px 6px', whiteSpace: 'nowrap' }}>
                  <select
                    value={p.status}
                    aria-label={t('aiCalling.lists.col.status')}
                    onChange={e => void change(p, e.target.value as CallListStatus)}
                    style={{ color: LIST_STATUS_COLOR[p.status] }}
                  >
                    {CALL_LIST_STATUSES.map(s => (
                      <option key={s} value={s}>
                        {t(`aiCalling.lists.status.${s}`)}
                      </option>
                    ))}
                  </select>
                  {typeof p.score === 'number' && (
                    <div style={{ fontSize: 12, marginTop: 4 }}>{t('aiCalling.lists.score', { score: p.score })}</div>
                  )}
                  {p.lastCallAt && (
                    <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{formatWhen(p.lastCallAt)}</div>
                  )}
                </td>
                <td style={{ padding: '8px 6px', maxWidth: 320 }}>{p.lastSummary ?? '—'}</td>
                <td style={{ padding: '8px 6px', maxWidth: 280, color: '#15803d' }}>{p.nextStep ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {total > page * 50 && (
        <button className="btn-secondary" style={{ marginTop: 10 }} onClick={() => setPage(page + 1)}>
          {t('aiCalling.lists.more')}
        </button>
      )}
      {page > 1 && (
        <button className="btn-secondary" style={{ marginTop: 10, marginLeft: 8 }} onClick={() => setPage(page - 1)}>
          {t('aiCalling.lists.previous')}
        </button>
      )}
    </div>
  );
}
