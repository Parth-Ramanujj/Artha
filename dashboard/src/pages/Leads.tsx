import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Loader2,
  RefreshCw,
  Search,
  Target,
  UserPlus,
  PhoneCall,
  PhoneOutgoing,
  Send,
  MessageCircle,
  Flame,
  Download,
  Trash2,
  UserX,
} from 'lucide-react';
import { escapeCsvCell } from '../utils/csv';
import { fetchAllPages } from '../utils/fetchAllPages';
import {
  aiCallingApi,
  leadApi,
  type Lead,
  type LeadInterest,
  type LeadStats,
  type LeadStatus,
  type LeadTemperature,
} from '../services/api';
import { useRole } from '../hooks/useRole';
import { isRouteAllowed } from '../utils/features';
import { PageHeader } from '../components/PageHeader';
import { Modal } from '../components/Modal';
import { useToast } from '../components/Toast';

const STATUS_OPTIONS: { value: LeadStatus; label: string; color: string }[] = [
  { value: 'new', label: 'New', color: '#3b82f6' },
  { value: 'qualified', label: 'Qualified', color: '#8b5cf6' },
  { value: 'assigned', label: 'Assigned', color: '#06b6d4' },
  { value: 'contacted', label: 'Contacted', color: '#f59e0b' },
  { value: 'in_progress', label: 'In Progress', color: '#ec4899' },
  { value: 'closed', label: 'Closed', color: '#22c55e' },
  { value: 'converted', label: 'Converted', color: '#16a34a' },
  { value: 'lost', label: 'Lost', color: '#64748b' },
  { value: 'unassigned', label: 'Unassigned', color: '#94a3b8' },
];

const PAGE_SIZE = 50;
const ERASE_WORD = 'ERASE';
/** The number of the chat itself: a customer may have typed somebody else's as the lead's phone. */
const chatPhone = (lead: Lead) => /^(\d+)@c\.us$/.exec(lead.chatId)?.[1] ?? lead.customerPhone;
const NO_STATS: LeadStats = { total: 0, byStatus: {}, byTemperature: {}, newSince: 0, followupSent: 0 };

const statusColor = (status: LeadStatus) => STATUS_OPTIONS.find(s => s.value === status)?.color ?? '#94a3b8';

const TEMPERATURE_OPTIONS: { value: LeadTemperature; label: string; color: string }[] = [
  { value: 'hot', label: '🔥 Hot', color: '#ef4444' },
  { value: 'warm', label: '🌤 Warm', color: '#f59e0b' },
  { value: 'cold', label: '❄ Cold', color: '#64748b' },
];

const INTEREST_OPTIONS: { value: LeadInterest; label: string }[] = [
  { value: 'insurance', label: 'Insurance' },
  { value: 'mutual_fund', label: 'Mutual Fund' },
  { value: 'claim_support', label: 'Claim Support' },
  { value: 'general', label: 'General' },
];

const temperatureColor = (t: LeadTemperature | null) =>
  TEMPERATURE_OPTIONS.find(o => o.value === t)?.color ?? 'var(--text-muted)';

const CLASSIFIED_BY_LABEL: Record<string, string> = { ai: 'AI', rules: 'Keywords', manual: 'Manual' };

const compactSelect = (color: string) => ({
  width: 'auto',
  padding: '4px 8px',
  fontWeight: 600,
  color,
  borderColor: color,
});

const formatDate = (value: string) =>
  new Date(value).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

const leadSource = (lead: Lead) =>
  lead.metadata?.source === 'whatsapp_inbound' ? 'WhatsApp message' : lead.selectedService.replace(/_/g, ' ');

function StatTile({ label, value, icon, color }: { label: string; value: number; icon: ReactNode; color: string }) {
  return (
    <div
      style={{
        padding: 16,
        background: 'var(--bg-secondary)',
        borderRadius: 12,
        border: '1px solid var(--border)',
        display: 'flex',
        alignItems: 'center',
        gap: 14,
      }}
    >
      <div
        style={{
          width: 44,
          height: 44,
          borderRadius: 10,
          background: `${color}26`,
          color,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          flexShrink: 0,
        }}
      >
        {icon}
      </div>
      <div>
        <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>{label}</div>
        <div style={{ fontSize: 24, fontWeight: 700 }}>{value}</div>
      </div>
    </div>
  );
}

function FollowupCell({ lead }: { lead: Lead }) {
  if (lead.followupRepliedAt) {
    return <span style={{ color: '#22c55e', fontWeight: 600 }}>Replied {formatDate(lead.followupRepliedAt)}</span>;
  }
  if (lead.followupSentAt) {
    return <span>Sent {formatDate(lead.followupSentAt)}</span>;
  }
  return <span style={{ color: 'var(--text-muted)' }}>Not sent yet</span>;
}

const cellStyle = { padding: '12px 14px', borderBottom: '1px solid var(--border)', verticalAlign: 'middle' as const };
const headStyle = {
  ...cellStyle,
  fontSize: 12,
  fontWeight: 600,
  color: 'var(--text-secondary)',
  textAlign: 'left' as const,
  whiteSpace: 'nowrap' as const,
  background: 'var(--bg-secondary)',
};

export function Leads() {
  const { allowedFeatures } = useRole();
  const { t } = useTranslation();
  const toast = useToast();
  const [leads, setLeads] = useState<Lead[]>([]);
  const [total, setTotal] = useState(0);
  const [stats, setStats] = useState<LeadStats>(NO_STATS);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [search, setSearch] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<LeadStatus | 'all'>('all');
  const [temperatureFilter, setTemperatureFilter] = useState<LeadTemperature | 'all'>('all');
  const [savingId, setSavingId] = useState<string | null>(null);
  const [callingId, setCallingId] = useState<string | null>(null);
  const [erasing, setErasing] = useState<Lead | null>(null);
  const [eraseWord, setEraseWord] = useState('');

  const filters = {
    status: statusFilter === 'all' ? undefined : statusFilter,
    temperature: temperatureFilter === 'all' ? undefined : temperatureFilter,
    search: appliedSearch || undefined,
  };

  // Only the answer to the newest request is shown, so a slow older one cannot replace it.
  const latestLoad = useRef(0);
  const load = () => {
    const current = ++latestLoad.current;
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    setLoading(true);
    Promise.all([
      leadApi.page({ ...filters, limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE }),
      leadApi.stats(startOfToday),
    ])
      .then(([result, counts]) => {
        if (current !== latestLoad.current) return;
        setLeads(result.data);
        setTotal(result.total);
        setStats(counts);
        // The last page can empty itself when its leads are deleted or no longer match.
        setPage(p => Math.min(p, Math.max(1, Math.ceil(result.total / PAGE_SIZE))));
      })
      .catch(() => {
        if (current !== latestLoad.current) return;
        setLeads([]);
        setTotal(0);
        toast.error('Failed to load leads');
      })
      .finally(() => {
        if (current === latestLoad.current) setLoading(false);
      });
  };
  // Always the newest one, with the filters of now: a save can end after the user changed them.
  const reload = useRef(load);
  useEffect(() => {
    reload.current = load;
  });

  useEffect(() => {
    reload.current();
  }, [page, statusFilter, temperatureFilter, appliedSearch]);

  useEffect(() => {
    const timer = setTimeout(() => {
      setAppliedSearch(search.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(timer);
  }, [search]);

  const changeStatus = async (lead: Lead, status: LeadStatus) => {
    setSavingId(lead.id);
    try {
      const updated = await leadApi.updateStatus(lead.id, status);
      setLeads(prev => prev.map(l => (l.id === lead.id ? { ...l, ...updated } : l)));
      reload.current();
      toast.success(`${lead.leadNumber} marked ${STATUS_OPTIONS.find(s => s.value === status)?.label ?? status}`);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Failed to update lead');
    } finally {
      setSavingId(null);
    }
  };

  const changeClassification = async (
    lead: Lead,
    change: { temperature?: LeadTemperature; interest?: LeadInterest },
  ) => {
    setSavingId(lead.id);
    try {
      const updated = await leadApi.updateClassification(lead.id, change);
      setLeads(prev => prev.map(l => (l.id === lead.id ? { ...l, ...updated } : l)));
      reload.current();
      toast.success(`${lead.leadNumber} updated`);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Failed to update lead');
    } finally {
      setSavingId(null);
    }
  };

  // Deletes the lead on the customer's request, and the stored messages of its chat go with it.
  const remove = async (lead: Lead) => {
    const who = lead.customerName || lead.customerPhone || lead.leadNumber;
    const question =
      `Delete the lead ${who} and the messages of their chat stored here? ` +
      `Their contact, other leads, deals, call records and what the sales agent sent are kept. ` +
      `The messages on their phone and yours are not touched: delete the chat on your phone too, ` +
      `because linking your WhatsApp number again can load recent chats from it. ` +
      `This cannot be undone.`;
    if (!window.confirm(question)) return;
    setSavingId(lead.id);
    try {
      await leadApi.remove(lead.id);
      setLeads(prev => prev.filter(l => l.id !== lead.id));
      reload.current();
      toast.success(`${lead.leadNumber} deleted`);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Failed to delete lead');
    } finally {
      setSavingId(null);
    }
  };

  const erasePerson = async (lead: Lead) => {
    setSavingId(lead.id);
    try {
      const { erased, optOutKept } = await leadApi.erasePerson(lead.id);
      setErasing(null);
      reload.current();
      const { deals, ...gone } = erased;
      const count = Object.values(gone).reduce((sum, n) => sum + n, 0);
      toast.success(
        'Person erased',
        `${count} records deleted, ${erased.messages + erased.socialMessages} of them messages. ` +
          `${deals} deals kept without the person.${optOutKept ? ' Their opt-out is kept.' : ''}`,
      );
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Failed to erase the person');
    } finally {
      setSavingId(null);
    }
  };

  const aiCall = async (lead: Lead) => {
    setCallingId(lead.id);
    try {
      const call = await aiCallingApi.queueCall({
        phone: lead.customerPhone,
        name: lead.customerName ?? undefined,
        leadId: lead.id,
      });
      if (call.status === 'skipped') toast.error(`${lead.leadNumber} opted out (DND), so the AI will not call`);
      else toast.success(`AI call queued for ${lead.customerName || lead.leadNumber} — see AI Calling for the result`);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Could not queue the AI call');
    } finally {
      setCallingId(null);
    }
  };

  /** Every lead that matches the filters, not only the page on screen, as a CSV file. */
  const exportCsv = async () => {
    setExporting(true);
    try {
      const all = await fetchAllPages<Lead>((limit, offset) => leadApi.page({ ...filters, limit, offset }), {
        pageSize: 500,
        maxItems: Infinity,
      });
      // A lead that arrives during the export shifts the pages, so one can come twice.
      downloadCsv([...new Map(all.map(l => [l.id, l])).values()]);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Could not export the leads');
    } finally {
      setExporting(false);
    }
  };

  const downloadCsv = (rowsToExport: Lead[]) => {
    const head = ['Lead', 'Name', 'Phone', 'Source', 'Status', 'Temperature', 'First message', 'Received'];
    const rows = rowsToExport.map(l =>
      [
        l.leadNumber,
        l.customerName,
        l.customerPhone,
        l.selectedService,
        l.status,
        l.temperature,
        l.firstMessage,
        l.createdAt,
      ]
        .map(escapeCsvCell)
        .join(','),
    );
    const blob = new Blob([[head.join(','), ...rows].join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `leads-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const contactedCount = (stats.byStatus.contacted ?? 0) + (stats.byStatus.in_progress ?? 0);
  const totalPages = Math.ceil(total / PAGE_SIZE);

  return (
    <div style={{ padding: '24px clamp(16px, 4vw, 32px)', maxWidth: 1240, margin: '0 auto' }}>
      <PageHeader
        title={t('leads.title', 'Leads')}
        subtitle={t('leads.subtitle', 'Everyone who messages you on WhatsApp is saved here as a lead')}
        icon={<Target size={24} />}
        action={{
          label: 'Refresh',
          onClick: load,
          icon: <RefreshCw size={16} />,
        }}
      />

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
          gap: 16,
          margin: '16px 0 24px',
        }}
      >
        <StatTile label="New today" value={stats.newSince} icon={<UserPlus size={22} />} color="#3b82f6" />
        <StatTile label="Hot leads" value={stats.byTemperature.hot ?? 0} icon={<Flame size={22} />} color="#ef4444" />
        <StatTile label="Contacted" value={contactedCount} icon={<PhoneCall size={22} />} color="#f59e0b" />
        <StatTile label="Follow-up sent" value={stats.followupSent} icon={<Send size={22} />} color="#22c55e" />
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'center', marginBottom: 16 }}>
        <div style={{ position: 'relative', flex: '1 1 240px', maxWidth: 360 }}>
          <Search
            size={16}
            style={{
              position: 'absolute',
              left: 12,
              top: '50%',
              transform: 'translateY(-50%)',
              color: 'var(--text-muted)',
            }}
          />
          <input
            aria-label="Search name, phone or lead number"
            className="input"
            placeholder="Search name, phone or lead number"
            value={search}
            onChange={e => setSearch(e.target.value)}
            style={{ paddingLeft: 36, width: '100%' }}
          />
        </div>
        <select
          aria-label="Filter by status"
          className="input"
          value={statusFilter}
          onChange={e => {
            setStatusFilter(e.target.value as LeadStatus | 'all');
            setPage(1);
          }}
          style={{ width: 'auto' }}
        >
          <option value="all">All statuses ({stats.total})</option>
          {STATUS_OPTIONS.map(s => (
            <option key={s.value} value={s.value}>
              {s.label} ({stats.byStatus[s.value] ?? 0})
            </option>
          ))}
        </select>
        <select
          aria-label="Filter by temperature"
          className="input"
          value={temperatureFilter}
          onChange={e => {
            setTemperatureFilter(e.target.value as LeadTemperature | 'all');
            setPage(1);
          }}
          style={{ width: 'auto' }}
        >
          <option value="all">Hot, warm and cold</option>
          {TEMPERATURE_OPTIONS.map(o => (
            <option key={o.value} value={o.value}>
              {o.label} ({stats.byTemperature[o.value] ?? 0})
            </option>
          ))}
        </select>
        <button className="btn-secondary" disabled={!total || exporting} onClick={() => void exportCsv()}>
          {exporting ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />} Export CSV
        </button>
      </div>

      {loading && leads.length === 0 ? (
        <div style={{ display: 'flex', justifyContent: 'center', padding: 48 }}>
          <Loader2 size={28} className="animate-spin" />
        </div>
      ) : leads.length === 0 ? (
        <div
          style={{
            padding: 48,
            textAlign: 'center',
            background: 'var(--bg-secondary)',
            border: '1px dashed var(--border)',
            borderRadius: 12,
            color: 'var(--text-secondary)',
          }}
        >
          <Target size={32} style={{ marginBottom: 8, opacity: 0.6 }} />
          <div style={{ fontWeight: 600, color: 'var(--text-primary)' }}>
            {stats.total === 0 ? 'No leads yet' : 'No leads match this filter'}
          </div>
          <div style={{ fontSize: 13, marginTop: 4 }}>
            {stats.total === 0
              ? 'A lead is created automatically when someone sends you a personal WhatsApp message.'
              : 'Try a different search or status.'}
          </div>
        </div>
      ) : (
        <div
          aria-busy={loading}
          style={{
            overflowX: 'auto',
            border: '1px solid var(--border)',
            borderRadius: 12,
            opacity: loading ? 0.6 : 1,
          }}
        >
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13.5, minWidth: 1160 }}>
            <thead>
              <tr>
                <th style={headStyle}>Lead</th>
                <th style={headStyle}>Customer</th>
                <th style={headStyle}>Temperature</th>
                <th style={headStyle}>Interest &amp; first message</th>
                <th style={headStyle}>Received</th>
                <th style={headStyle}>Morning follow-up</th>
                <th style={headStyle}>Status</th>
                <th style={headStyle}>AI call</th>
              </tr>
            </thead>
            <tbody>
              {leads.map(lead => (
                <tr key={lead.id}>
                  <td style={{ ...cellStyle, fontFamily: 'monospace', fontSize: 12.5, whiteSpace: 'nowrap' }}>
                    {lead.leadNumber}
                  </td>
                  <td style={cellStyle}>
                    <div style={{ fontWeight: 600 }}>{lead.customerName || 'Unknown'}</div>
                    {lead.customerPhone ? (
                      <a
                        href={`https://wa.me/${lead.customerPhone}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 4,
                          fontSize: 12.5,
                          color: '#22c55e',
                        }}
                      >
                        <MessageCircle size={13} /> +{lead.customerPhone}
                      </a>
                    ) : (
                      <span
                        style={{ fontSize: 12.5, color: 'var(--text-muted)' }}
                        title="WhatsApp hid this contact's number (privacy ID). Reply from Chats to reach them."
                      >
                        Number hidden by WhatsApp
                      </span>
                    )}
                  </td>
                  <td style={cellStyle}>
                    <select
                      aria-label={`Temperature of ${lead.leadNumber}`}
                      className="input"
                      value={lead.temperature ?? ''}
                      disabled={savingId === lead.id}
                      onChange={e =>
                        void changeClassification(lead, { temperature: e.target.value as LeadTemperature })
                      }
                      title={lead.classificationReason ?? undefined}
                      style={compactSelect(temperatureColor(lead.temperature))}
                    >
                      {!lead.temperature && (
                        <option value="" disabled>
                          Not classified
                        </option>
                      )}
                      {TEMPERATURE_OPTIONS.map(o => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                    {lead.classifiedBy && (
                      <div
                        style={{ fontSize: 11.5, color: 'var(--text-muted)', marginTop: 4 }}
                        title={lead.classificationReason ?? undefined}
                      >
                        by {CLASSIFIED_BY_LABEL[lead.classifiedBy] ?? lead.classifiedBy}
                        {lead.classificationReason ? ` · ${lead.classificationReason}` : ''}
                      </div>
                    )}
                  </td>
                  <td style={{ ...cellStyle, maxWidth: 280 }}>
                    <select
                      aria-label={`Interest of ${lead.leadNumber}`}
                      className="input"
                      value={lead.interest ?? ''}
                      disabled={savingId === lead.id}
                      onChange={e => void changeClassification(lead, { interest: e.target.value as LeadInterest })}
                      style={{ width: 'auto', padding: '4px 8px' }}
                    >
                      {!lead.interest && (
                        <option value="" disabled>
                          {leadSource(lead)}
                        </option>
                      )}
                      {INTEREST_OPTIONS.map(o => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                    {lead.firstMessage && (
                      <div
                        title={lead.firstMessage}
                        style={{
                          fontSize: 12.5,
                          color: 'var(--text-secondary)',
                          marginTop: 4,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        &ldquo;{lead.firstMessage}&rdquo;
                      </div>
                    )}
                  </td>
                  <td style={{ ...cellStyle, whiteSpace: 'nowrap' }}>{formatDate(lead.createdAt)}</td>
                  <td style={{ ...cellStyle, whiteSpace: 'nowrap' }}>
                    <FollowupCell lead={lead} />
                  </td>
                  <td style={cellStyle}>
                    <select
                      aria-label={`Status of ${lead.leadNumber}`}
                      className="input"
                      value={lead.status}
                      disabled={savingId === lead.id}
                      onChange={e => void changeStatus(lead, e.target.value as LeadStatus)}
                      style={compactSelect(statusColor(lead.status))}
                    >
                      {STATUS_OPTIONS.map(s => (
                        <option key={s.value} value={s.value}>
                          {s.label}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td style={cellStyle}>
                    {isRouteAllowed('/ai-calling', allowedFeatures) && (
                      <button
                        className="btn-secondary"
                        disabled={!lead.customerPhone || callingId === lead.id}
                        onClick={() => void aiCall(lead)}
                        title={lead.customerPhone ? 'Have the AI agent call this lead' : 'WhatsApp hid this number'}
                        style={{ whiteSpace: 'nowrap' }}
                      >
                        {callingId === lead.id ? (
                          <Loader2 size={14} className="animate-spin" />
                        ) : (
                          <PhoneOutgoing size={14} />
                        )}{' '}
                        AI Call
                      </button>
                    )}
                    <button
                      className="btn-secondary"
                      disabled={savingId === lead.id}
                      onClick={() => void remove(lead)}
                      aria-label={`Delete ${lead.leadNumber}`}
                      title="Delete on the customer's request"
                      style={{ marginLeft: 6 }}
                    >
                      <Trash2 size={14} />
                    </button>
                    <button
                      className="btn-secondary"
                      disabled={savingId === lead.id}
                      onClick={() => {
                        setEraseWord('');
                        setErasing(lead);
                      }}
                      aria-label={`Erase the person of ${lead.leadNumber}`}
                      title="Erase this person: everything stored about them"
                      style={{ marginLeft: 6 }}
                    >
                      <UserX size={14} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {totalPages > 1 && (
        <nav
          aria-label="Lead pages"
          style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', gap: 12, marginTop: 16 }}
        >
          <button className="btn-secondary" disabled={page <= 1} onClick={() => setPage(p => p - 1)}>
            {t('common.previous')}
          </button>
          <span aria-live="polite" style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
            Page {page} of {totalPages} ({total} leads)
          </span>
          <button className="btn-secondary" disabled={page >= totalPages} onClick={() => setPage(p => p + 1)}>
            {t('common.next')}
          </button>
        </nav>
      )}

      {erasing && (
        <Modal
          onClose={() => setErasing(null)}
          title="Erase this person"
          className="confirm-modal"
          closeLabel={t('common.close')}
          footer={
            <>
              <button className="btn-secondary" onClick={() => setErasing(null)}>
                {t('common.cancel')}
              </button>
              <button
                className="btn-danger"
                disabled={eraseWord.trim().toUpperCase() !== ERASE_WORD || savingId === erasing.id}
                onClick={() => void erasePerson(erasing)}
              >
                {savingId === erasing.id ? <Loader2 className="animate-spin" size={16} /> : 'Erase forever'}
              </button>
            </>
          }
        >
          <p>
            Everything this business stores here about <strong>{erasing.customerName || erasing.leadNumber}</strong>{' '}
            {chatPhone(erasing) ? `(+${chatPhone(erasing)})` : '(number hidden)'} is deleted and cannot be brought back:
          </p>
          <ul>
            <li>their contact, all their leads, chats and messages, also from Instagram and other social chats</li>
            <li>AI call transcripts, sales agent chats, form answers and workflow runs</li>
            <li>their reminders, follow-ups, scheduled messages and places in campaigns and lists</li>
          </ul>
          <p>What stays:</p>
          <ul>
            <li>deals, with only the amount, stage and dates</li>
            <li>invoices and payments, which the books need</li>
            <li>a &ldquo;stop&rdquo; they sent, with only their number, so nobody messages them again</li>
            <li>messages on their phone and yours, and copies sent to Google Sheets or other apps</li>
          </ul>
          <p>
            Delete the chat on your phone too: linking your WhatsApp number again can load recent chats from it back
            into this app.
          </p>
          <label htmlFor="erase-word">Type {ERASE_WORD} to confirm</label>
          <input
            id="erase-word"
            className="input"
            autoComplete="off"
            value={eraseWord}
            onChange={e => setEraseWord(e.target.value)}
            style={{ width: '100%', marginTop: 6 }}
          />
        </Modal>
      )}
    </div>
  );
}
