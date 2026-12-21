import { useState, useEffect, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  Loader2,
  Megaphone,
  Clock,
  Calendar,
  Pause,
  XCircle,
  Plus,
  AlertCircle,
  Play,
  Users,
  Send,
  CheckCircle2,
  Search,
  Copy,
  Phone,
} from 'lucide-react';
import {
  campaignApi,
  messageCostsApi,
  scheduledMessageApi,
  sessionApi,
  templateApi,
  type Campaign,
  type ContactSegment,
  type ScheduledMessage,
  type Session,
  type MessageTemplate,
} from '../services/api';
import { CampaignSegmentPicker } from '../components/CampaignSegmentPicker';
import { CampaignTemplatePicker, type CampaignMetaTemplate } from '../components/CampaignTemplatePicker';
import { parseCampaignRecipients } from '../utils/campaignRecipients';
import { canManageOwnBusiness } from '../utils/features';
import { INDIA_TEMPLATE_RATES_INR, templatePrice } from '../utils/templatePricing';
import { PageHeader } from '../components/PageHeader';
import { useMt } from '../i18n/marketing';
import type { Mt } from '../i18n/plainMt';
import { Modal } from '../components/Modal';
import { LoadError } from '../components/LoadError';
import { useRole } from '../hooks/useRole';
import { useToast } from '../components/Toast';
import './Campaigns.css';

/** Rows drawn in the recipients table; the counts always cover everyone. */
const MAX_ROWS_SHOWN = 300;

/** Statuses a message has after it was sent; the last two come from WhatsApp's delivery reports. */
const DELIVERED = ['delivered', 'read'];
const SENT = ['sent', ...DELIVERED];

const messageOf = (err: unknown, mt: Mt) => (err instanceof Error && err.message) || mt('Please try again.');

/** A status on a badge. 'Paused' as on the other campaign texts: 'paused' is translated for an ad. */
const statusText = (status: string, mt: Mt) => mt(status === 'paused' ? 'Paused' : status);

/** The estimated cost for a confirm question, or '' when the template's price is not known. */
const costLine = (template: CampaignMetaTemplate | null | undefined, people: number, mt: Mt) =>
  template?.category && template.category.toUpperCase() in INDIA_TEMPLATE_RATES_INR
    ? `\n${mt('Estimated cost: {{total}} (approx. Meta rate for +91 numbers).', { total: templatePrice(template.category, people, mt).total ?? '' })}`
    : '';

export function Campaigns() {
  const { t } = useTranslation();
  const mt = useMt();
  const { role, allowedFeatures, canWrite } = useRole();
  const canStop = canManageOwnBusiness(role, allowedFeatures);
  const toast = useToast();
  const [tab, setTab] = useState<'campaigns' | 'scheduled'>('campaigns');
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [scheduled, setScheduled] = useState<ScheduledMessage[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadErrors, setLoadErrors] = useState<{ campaigns?: string; scheduled?: string }>({});

  // Sessions for the create-form dropdowns
  const [sessions, setSessions] = useState<Session[]>([]);
  const [sessionsError, setSessionsError] = useState<string | null>(null);

  // Create Campaign modal state
  const [showCreateModal, setShowCreateModal] = useState(false);
  // Opened from WhatsApp Templates → "Send to many people": ?template=name|lang&session=id
  const [searchParams, setSearchParams] = useSearchParams();
  const [templateFromLink, setTemplateFromLink] = useState('');
  const [creating, setCreating] = useState(false);
  const [campaignName, setCampaignName] = useState('');
  const [campaignDescription, setCampaignDescription] = useState('');
  const [campaignSessionId, setCampaignSessionId] = useState('');
  const [campaignMessageContent, setCampaignMessageContent] = useState('');
  const [campaignRate, setCampaignRate] = useState(10);
  const [startNow, setStartNow] = useState(true);
  const [sessionTemplates, setSessionTemplates] = useState<MessageTemplate[]>([]);
  const [selectedTemplateId, setSelectedTemplateId] = useState('');
  const [campaignRecipientsText, setCampaignRecipientsText] = useState('');
  const [campaignSegment, setCampaignSegment] = useState<ContactSegment | null>(null);
  // Before sending: who is inside their free 24h window, and which numbers failed before.
  const [precheck, setPrecheck] = useState<{ inWindow: number; failedBefore: number } | null>(null);
  useEffect(() => {
    const ids = parseCampaignRecipients(campaignRecipientsText)
      .chatIds.map(n => (n.includes('@') ? n : `${n.replace(/\D/g, '')}@c.us`))
      .filter(id => id !== '@c.us');
    if (!ids.length) {
      setPrecheck(null);
      return;
    }
    let stale = false;
    const timer = setTimeout(() => {
      messageCostsApi
        .precheck(ids)
        .then(res => !stale && setPrecheck(res))
        .catch(() => !stale && setPrecheck(null));
    }, 600);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [campaignRecipientsText]);
  // Set by CampaignTemplatePicker: the filled-in template (null until complete) and whether one is picked.
  const [metaTemplate, setMetaTemplate] = useState<CampaignMetaTemplate | null>(null);
  const [metaTemplateSelected, setMetaTemplateSelected] = useState(false);

  // Starting campaign state
  const [startingCampaignId, setStartingCampaignId] = useState<string | null>(null);

  // Recipients modal state for existing campaign
  const [recipientModalCampaign, setRecipientModalCampaign] = useState<Campaign | null>(null);
  const [recipientsList, setRecipientsList] = useState<
    Array<{ id: string; chatId: string; status: string; sentAt?: string; errorMessage?: string }>
  >([]);
  const [loadingRecipients, setLoadingRecipients] = useState(false);
  const [recipientsError, setRecipientsError] = useState<string | null>(null);
  const [newRecipientsInput, setNewRecipientsInput] = useState('');
  const [newRecipientsSegment, setNewRecipientsSegment] = useState<ContactSegment | null>(null);
  const [addingRecipients, setAddingRecipients] = useState(false);
  const [recipientsSearch, setRecipientsSearch] = useState('');
  const [recipientsFilter, setRecipientsFilter] = useState<'all' | 'pending' | 'sent' | 'failed'>('all');
  const [copiedChatId, setCopiedChatId] = useState<string | null>(null);

  // Schedule Message modal state
  const [showScheduleModal, setShowScheduleModal] = useState(false);
  const [scheduling, setScheduling] = useState(false);
  const [scheduleSessionId, setScheduleSessionId] = useState('');
  const [scheduleChatId, setScheduleChatId] = useState('');
  const [scheduleMessage, setScheduleMessage] = useState('');
  const [scheduleAt, setScheduleAt] = useState('');

  // Load sessions for form dropdowns
  const loadSessions = () => {
    sessionApi
      .list()
      .then(sess => {
        setSessions(sess);
        setSessionsError(null);
        if (sess.length > 0) {
          setCampaignSessionId(prev => prev || sess[0].id);
          setScheduleSessionId(prev => prev || sess[0].id);
        }
      })
      .catch(err => setSessionsError(messageOf(err, mt)));
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(loadSessions, []);

  // A link from WhatsApp Templates opens "New campaign" with that number and template already chosen.
  useEffect(() => {
    const template = searchParams.get('template');
    if (!template || !canWrite) return;
    const session = searchParams.get('session');
    if (session) setCampaignSessionId(session);
    setTemplateFromLink(template);
    setCampaignName(prev => prev || mt('{{template}} campaign', { template: template.split('|')[0] }));
    setShowCreateModal(true);
    setSearchParams({}, { replace: true });
  }, [searchParams, setSearchParams, canWrite, mt]);

  // Fetch templates when session changes in create modal
  useEffect(() => {
    if (!campaignSessionId) {
      setSessionTemplates([]);
      return;
    }
    templateApi
      .list(campaignSessionId)
      .then(setSessionTemplates)
      .catch(() => setSessionTemplates([]));
  }, [campaignSessionId]);

  const canCreateCampaign =
    Boolean(campaignName.trim() && campaignSessionId) &&
    (metaTemplateSelected ? Boolean(metaTemplate) : Boolean(campaignMessageContent.trim()));

  const handleMetaTemplateChange = (tpl: CampaignMetaTemplate | null, selected: boolean) => {
    setMetaTemplate(tpl);
    setMetaTemplateSelected(selected);
  };

  const loadData = (quiet = false) => {
    if (!quiet) setLoading(true);
    if (tab === 'campaigns') {
      campaignApi
        .list({ limit: 50 })
        .then(list => {
          setCampaigns(list);
          setLoadErrors(prev => ({ ...prev, campaigns: undefined }));
        })
        .catch(err => setLoadErrors(prev => ({ ...prev, campaigns: messageOf(err, mt) })))
        .finally(() => setLoading(false));
    } else {
      scheduledMessageApi
        .list({ limit: 200 })
        .then(list => {
          setScheduled(list);
          setLoadErrors(prev => ({ ...prev, scheduled: undefined }));
        })
        .catch(err => setLoadErrors(prev => ({ ...prev, scheduled: messageOf(err, mt) })))
        .finally(() => setLoading(false));
    }
  };

  useEffect(() => {
    loadData();
  }, [tab]);

  // Progress moves on the server while messages go out.
  const anyRunning = tab === 'campaigns' && campaigns.some(c => c.status === 'running');
  useEffect(() => {
    if (!anyRunning) return;
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') loadData(true);
    }, 5_000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [anyRunning]);

  const handleSelectTemplate = (templateId: string) => {
    setSelectedTemplateId(templateId);
    if (!templateId) return;
    const tpl = sessionTemplates.find(t => t.id === templateId);
    if (tpl) {
      const parts: string[] = [];
      if (tpl.header) parts.push(tpl.header);
      if (tpl.body) parts.push(tpl.body);
      if (tpl.footer) parts.push(tpl.footer);
      setCampaignMessageContent(parts.join('\n\n'));
    }
  };

  const handlePause = async (id: string) => {
    try {
      await campaignApi.pause(id);
      toast.info(mt('Campaign Paused'), mt('Campaign delivery has been paused.'));
      loadData();
    } catch (err) {
      toast.error(t('common.error', 'Error'), (err instanceof Error && err.message) || mt('Failed to pause campaign'));
    }
  };

  const handleStartCampaign = async (c: Campaign) => {
    if (c.totalRecipients === 0) {
      openRecipientsModal(c);
      toast.info(mt('Add Recipients'), mt('Please add recipient phone numbers before sending.'));
      return;
    }

    const left = Math.max(0, c.totalRecipients - c.sentCount - c.failedCount);
    const cost = left > 0 ? costLine(c.messageOptions?.metaTemplate, left, mt) : '';
    if (
      !window.confirm(
        `${mt('Send "{{name}}" now to up to {{n}} people? Messages cannot be taken back.', { name: c.name, n: left })}${cost}`,
      )
    )
      return;

    try {
      setStartingCampaignId(c.id);
      await campaignApi.start(c.id);
      toast.success(mt('Campaign Started'), mt('Messages are being sent via WhatsApp.'));
      loadData();
      if (recipientModalCampaign?.id === c.id) {
        setRecipientModalCampaign(null);
      }
    } catch (err) {
      toast.error(t('common.error', 'Error'), (err instanceof Error && err.message) || mt('Failed to start campaign'));
    } finally {
      setStartingCampaignId(null);
    }
  };

  const openRecipientsModal = (camp: Campaign) => {
    setRecipientModalCampaign(camp);
    setRecipientsSearch('');
    setRecipientsFilter('all');
    setNewRecipientsInput('');
    setNewRecipientsSegment(null);
    setCopiedChatId(null);
    setRecipientsList([]);
    loadRecipients(camp.id);
  };

  const handleCopyChatId = (phone: string) => {
    navigator.clipboard.writeText(phone);
    setCopiedChatId(phone);
    toast.info(mt('Copied'), phone);
    setTimeout(() => setCopiedChatId(null), 2000);
  };

  // The latest request; a late answer for the campaign opened before must not show under this one.
  const recipientsRequest = useRef(0);
  const loadRecipients = (campId: string) => {
    const request = ++recipientsRequest.current;
    const isLatest = () => request === recipientsRequest.current;
    setLoadingRecipients(true);
    campaignApi
      .allRecipients(campId)
      .then(list => {
        if (!isLatest()) return;
        setRecipientsList(list);
        setRecipientsError(null);
      })
      .catch(err => isLatest() && setRecipientsError(messageOf(err, mt)))
      .finally(() => isLatest() && setLoadingRecipients(false));
  };

  const tellLeftOut = (withoutNumber = 0) => {
    if (withoutNumber > 0) {
      toast.warning(
        mt('Some contacts were left out'),
        mt('{{n}} contact(s) of the segment have no phone number.', { n: withoutNumber }),
      );
    }
  };

  const handleAddRecipientsToCampaign = async () => {
    if (!recipientModalCampaign) return;
    const { chatIds, names } = parseCampaignRecipients(newRecipientsInput);

    if (chatIds.length === 0 && !newRecipientsSegment) return;

    try {
      setAddingRecipients(true);
      const res = await campaignApi.addRecipients(recipientModalCampaign.id, {
        chatIds,
        names,
        segmentId: newRecipientsSegment?.id,
      });
      toast.success(mt('Recipients Added'), mt('{{n}} recipient(s) added to campaign.', { n: res.added }));
      tellLeftOut(res.withoutNumber);
      setNewRecipientsInput('');
      setNewRecipientsSegment(null);
      setRecipientModalCampaign(prev => (prev ? { ...prev, totalRecipients: prev.totalRecipients + res.added } : null));
      loadRecipients(recipientModalCampaign.id);
      loadData();
    } catch (err) {
      toast.error(t('common.error', 'Error'), (err instanceof Error && err.message) || mt('Failed to add recipients'));
    } finally {
      setAddingRecipients(false);
    }
  };

  const handleCancelCampaign = async (id: string) => {
    if (!window.confirm(mt('Are you sure you want to cancel this campaign?'))) return;
    try {
      await campaignApi.cancel(id);
      toast.success(mt('Campaign Cancelled'), mt('Campaign was cancelled.'));
      loadData();
    } catch (err) {
      toast.error(t('common.error', 'Error'), (err instanceof Error && err.message) || mt('Failed to cancel campaign'));
    }
  };

  const handleCancelScheduled = async (id: string) => {
    if (!window.confirm(mt('Cancel this scheduled message?'))) return;
    try {
      await scheduledMessageApi.cancel(id);
      toast.success(mt('Message Cancelled'), mt('Scheduled message was cancelled.'));
      loadData();
    } catch (err) {
      toast.error(
        t('common.error', 'Error'),
        (err instanceof Error && err.message) || mt('Failed to cancel scheduled message'),
      );
    }
  };

  const resetCreateForm = () => {
    setTemplateFromLink('');
    setCampaignName('');
    setCampaignDescription('');
    setSelectedTemplateId('');
    setMetaTemplate(null);
    setMetaTemplateSelected(false);
    setCampaignMessageContent('');
    setCampaignRecipientsText('');
    setCampaignSegment(null);
    setCampaignRate(10);
    setShowCreateModal(false);
  };

  const handleCreateCampaign = async () => {
    if (!canCreateCampaign) return;
    // Parse and add recipients if provided ("number, name" per line fills {{name}})
    const { chatIds, names } = parseCampaignRecipients(campaignRecipientsText);
    // With a segment this is the most it can be: someone may be in both, or have no number.
    const people = chatIds.length + (campaignSegment?.contactCount ?? 0);
    const question = campaignSegment
      ? mt('Send "{{name}}" now to up to {{n}} people? Messages cannot be taken back.', {
          name: campaignName.trim(),
          n: people,
        })
      : mt('Send this campaign now to {{n}} people? Messages cannot be taken back.', { n: people });
    if (
      startNow &&
      people > 0 &&
      !window.confirm(`${question}${costLine(metaTemplateSelected ? metaTemplate : null, people, mt)}`)
    ) {
      return;
    }
    let camp: Campaign | null = null;
    let recipientsAdded = false;
    try {
      setCreating(true);
      camp = await campaignApi.create({
        name: campaignName.trim(),
        description: campaignDescription.trim() || null,
        sessionId: campaignSessionId,
        ...(metaTemplateSelected && metaTemplate
          ? { messageOptions: { metaTemplate } }
          : { templateId: selectedTemplateId || null, messageContent: campaignMessageContent.trim() }),
        ratePerMinute: campaignRate,
      });

      let added = 0;
      if (chatIds.length > 0 || campaignSegment) {
        const res = await campaignApi.addRecipients(camp.id, { chatIds, names, segmentId: campaignSegment?.id });
        added = res.added;
        tellLeftOut(res.withoutNumber);
      }
      recipientsAdded = true;

      if (startNow && added > 0) {
        await campaignApi.start(camp.id);
        toast.success(
          mt('Sending started'),
          mt('{{n}} message(s) are going out. Follow the progress in the list.', { n: added }),
        );
      } else {
        toast.success(
          mt('Campaign Created'),
          added
            ? mt('Saved as a draft. Press ▶ Start on it when you are ready.')
            : mt('Saved. Add recipients (👥), then press ▶ Start.'),
        );
      }
      resetCreateForm();
      loadData();
    } catch (err) {
      const reason = (err instanceof Error && err.message) || mt('Failed to create campaign');
      if (!camp) {
        toast.error(t('common.error', 'Error'), reason);
        return;
      }
      // It is already saved: leaving the form open would make a second copy on the next press.
      resetCreateForm();
      loadData();
      if (recipientsAdded) {
        toast.error(
          mt('Saved as a draft, but not started'),
          mt('{{reason}}. Press ▶ Start on it to try again.', { reason }),
        );
      } else {
        toast.error(
          mt('Saved as a draft, but the recipients were not added'),
          mt('{{reason}}. Add them here.', { reason }),
        );
        openRecipientsModal(camp);
        setNewRecipientsInput(campaignRecipientsText);
        setNewRecipientsSegment(campaignSegment);
      }
    } finally {
      setCreating(false);
    }
  };

  const handleScheduleMessage = async () => {
    if (!scheduleSessionId || !scheduleChatId.trim() || !scheduleMessage.trim() || !scheduleAt) return;
    try {
      setScheduling(true);
      await scheduledMessageApi.create({
        sessionId: scheduleSessionId,
        chatId: scheduleChatId.trim(),
        content: scheduleMessage.trim(),
        scheduledAt: new Date(scheduleAt).toISOString(),
      });
      toast.success(mt('Message Scheduled'), mt('Message will be delivered at the scheduled time.'));
      setScheduleChatId('');
      setScheduleMessage('');
      setScheduleAt('');
      setShowScheduleModal(false);
      loadData();
    } catch (err) {
      toast.error(
        t('common.error', 'Error'),
        (err instanceof Error && err.message) || mt('Failed to schedule message'),
      );
    } finally {
      setScheduling(false);
    }
  };

  return (
    <div className="campaigns-page page-container">
      <PageHeader
        title={t('campaigns.title', 'Campaigns')}
        subtitle={t('campaigns.subtitle', 'Manage campaigns and scheduled messages')}
        actions={
          canWrite && (
            <>
              {tab === 'campaigns' && (
                <button className="btn-primary" onClick={() => setShowCreateModal(true)}>
                  <Plus size={18} />
                  {mt('Create Campaign')}
                </button>
              )}
              {tab === 'scheduled' && (
                <button className="btn-primary" onClick={() => setShowScheduleModal(true)}>
                  <Plus size={18} />
                  {mt('Schedule Message')}
                </button>
              )}
            </>
          )
        }
      />

      <div className="campaigns-nav-tabs">
        <button
          className={`btn btn-sm ${tab === 'campaigns' ? 'btn-primary' : 'btn-ghost'}`}
          onClick={() => setTab('campaigns')}
        >
          <Megaphone size={16} />
          <span style={{ marginLeft: 4 }}>{mt('Campaigns')}</span>
        </button>
        <button
          className={`btn btn-sm ${tab === 'scheduled' ? 'btn-primary' : 'btn-ghost'}`}
          onClick={() => setTab('scheduled')}
        >
          <Clock size={16} />
          <span style={{ marginLeft: 4 }}>{mt('Scheduled Messages')}</span>
        </button>
      </div>

      {!loading && loadErrors[tab] && (
        <LoadError
          message={
            tab === 'campaigns'
              ? mt('Could not load your campaigns. {{reason}}', { reason: loadErrors[tab] })
              : mt('Could not load the scheduled messages. {{reason}}', { reason: loadErrors[tab] })
          }
          onRetry={() => loadData()}
        />
      )}

      {loading ? (
        <div className="loading-state">
          <Loader2 className="animate-spin" size={24} />
        </div>
      ) : tab === 'campaigns' ? (
        campaigns.length === 0 ? (
          loadErrors.campaigns ? null : (
            <div className="empty-state">
              <Megaphone size={48} strokeWidth={1} />
              <p>{mt('No campaigns created')}</p>
            </div>
          )
        ) : (
          <div className="table-container">
            <table className="data-table">
              <thead>
                <tr>
                  <th>{t('common.name', 'Name')}</th>
                  <th>{t('common.status', 'Status')}</th>
                  <th>{mt('Recipients')}</th>
                  <th>{mt('Progress')}</th>
                  <th>{mt('Scheduled At')}</th>
                  {canWrite && <th>{mt('Actions')}</th>}
                </tr>
              </thead>
              <tbody>
                {campaigns.map(c => (
                  <tr key={c.id}>
                    <td>
                      <div className="campaign-title">{c.name}</div>
                      {c.description && <div className="campaign-desc">{c.description}</div>}
                    </td>
                    <td>
                      <span className={`campaign-badge ${c.status}`}>{statusText(c.status, mt)}</span>
                    </td>
                    <td>{c.totalRecipients}</td>
                    <td>
                      {mt('{{sent}}/{{total}} sent', { sent: c.sentCount, total: c.totalRecipients })}
                      {c.deliveredCount > 0 && (
                        <span style={{ marginLeft: 4 }}>{mt('({{n}} delivered)', { n: c.deliveredCount })}</span>
                      )}
                      {c.failedCount > 0 && (
                        <span style={{ color: 'var(--color-danger, #ef4444)', marginLeft: 4 }}>
                          {mt('({{n}} failed)', { n: c.failedCount })}
                        </span>
                      )}
                    </td>
                    <td>{c.scheduledAt ? new Date(c.scheduledAt).toLocaleString() : '—'}</td>
                    {canWrite && (
                      <td>
                        <div style={{ display: 'flex', gap: '0.25rem' }}>
                          {['draft', 'paused', 'scheduled'].includes(c.status) && (
                            <button
                              className="btn-icon btn-ghost"
                              style={{ color: '#10b981' }}
                              title={mt('Start / Send Campaign')}
                              aria-label={mt('Start {{name}}', { name: c.name })}
                              disabled={startingCampaignId === c.id}
                              onClick={() => void handleStartCampaign(c)}
                            >
                              {startingCampaignId === c.id ? (
                                <Loader2 className="animate-spin" size={16} />
                              ) : (
                                <Play size={16} />
                              )}
                            </button>
                          )}
                          <button
                            className="btn-icon btn-ghost"
                            title={mt('Manage Recipients')}
                            aria-label={mt('Recipients of {{name}}', { name: c.name })}
                            onClick={() => openRecipientsModal(c)}
                          >
                            <Users size={16} />
                          </button>
                          {canStop && c.status === 'running' && (
                            <button
                              className="btn-icon btn-ghost"
                              title={mt('Pause')}
                              aria-label={mt('Pause {{name}}', { name: c.name })}
                              onClick={() => void handlePause(c.id)}
                            >
                              <Pause size={16} />
                            </button>
                          )}
                          {canStop && ['draft', 'scheduled', 'running', 'paused'].includes(c.status) && (
                            <button
                              className="btn-icon btn-ghost btn-danger"
                              title={mt('Cancel')}
                              aria-label={mt('Cancel {{name}}', { name: c.name })}
                              onClick={() => void handleCancelCampaign(c.id)}
                            >
                              <XCircle size={16} />
                            </button>
                          )}
                        </div>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      ) : scheduled.length === 0 ? (
        loadErrors.scheduled ? null : (
          <div className="empty-state">
            <Calendar size={48} strokeWidth={1} />
            <p>{mt('No scheduled messages')}</p>
          </div>
        )
      ) : (
        <div className="table-container">
          <table className="data-table">
            <thead>
              <tr>
                <th>{mt('Chat')}</th>
                <th>{t('common.status', 'Status')}</th>
                <th>{mt('Content')}</th>
                <th>{mt('Scheduled At')}</th>
                {canWrite && <th>{mt('Actions')}</th>}
              </tr>
            </thead>
            <tbody>
              {scheduled.map(msg => (
                <tr key={msg.id}>
                  <td style={{ fontFamily: 'monospace', fontSize: '0.85rem' }}>{msg.chatId}</td>
                  <td>
                    <span className={`campaign-badge ${msg.status}`}>{statusText(msg.status, mt)}</span>
                  </td>
                  <td style={{ maxWidth: 300, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {msg.content}
                  </td>
                  <td>{new Date(msg.scheduledAt).toLocaleString()}</td>
                  {canWrite && (
                    <td>
                      {msg.status === 'pending' && (
                        <button
                          className="btn-icon btn-ghost btn-danger"
                          title={mt('Cancel')}
                          aria-label={mt('Cancel the message to {{chat}}', { chat: msg.chatId })}
                          onClick={() => void handleCancelScheduled(msg.id)}
                        >
                          <XCircle size={16} />
                        </button>
                      )}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Create Campaign Modal */}
      {showCreateModal && (
        <Modal
          open
          onClose={() => {
            setShowCreateModal(false);
            setTemplateFromLink('');
          }}
          title={mt('Create Campaign')}
          footer={
            <>
              <button className="btn-secondary" onClick={() => setShowCreateModal(false)}>
                {t('common.cancel', 'Cancel')}
              </button>
              <button className="btn-primary" onClick={handleCreateCampaign} disabled={creating || !canCreateCampaign}>
                {creating ? <Loader2 className="animate-spin" size={16} /> : t('common.create', 'Create')}
              </button>
            </>
          }
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.9rem' }}>
            {sessionsError && (
              <LoadError
                message={mt('Could not load your WhatsApp numbers. {{reason}}', { reason: sessionsError })}
                onRetry={loadSessions}
              />
            )}
            {sessions.length === 0 && !sessionsError && (
              <div
                style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', color: '#d97706', fontSize: '0.875rem' }}
              >
                <AlertCircle size={16} />
                <span>{mt('No WhatsApp sessions found. Please connect a session in the Sessions tab first.')}</span>
              </div>
            )}
            <div className="form-group">
              <label className="form-label" htmlFor="campaign-name">
                {t('common.name', 'Name')} *
              </label>
              <input
                className="form-input"
                id="campaign-name"
                type="text"
                placeholder={mt('Campaign name')}
                value={campaignName}
                onChange={e => setCampaignName(e.target.value)}
              />
            </div>
            <div className="form-group">
              <label className="form-label" htmlFor="campaign-description">
                {mt('Description')}
              </label>
              <textarea
                className="form-textarea"
                id="campaign-description"
                placeholder={mt('Optional description')}
                value={campaignDescription}
                onChange={e => setCampaignDescription(e.target.value)}
                rows={2}
              />
            </div>
            <div className="form-group">
              <label className="form-label" htmlFor="campaign-session">
                {mt('Session')} *
              </label>
              <select
                className="form-select"
                id="campaign-session"
                value={campaignSessionId}
                onChange={e => setCampaignSessionId(e.target.value)}
              >
                <option value="">{mt('Select a session')}</option>
                {sessions.map(s => (
                  <option key={s.id} value={s.id}>
                    {s.name} ({mt(s.status)})
                  </option>
                ))}
              </select>
            </div>
            <CampaignTemplatePicker
              sessionId={campaignSessionId}
              initialKey={templateFromLink || undefined}
              recipientsCount={parseCampaignRecipients(campaignRecipientsText).chatIds.length}
              onChange={handleMetaTemplateChange}
            />
            {!metaTemplateSelected && sessionTemplates.length > 0 && (
              <div className="form-group">
                <label className="form-label" htmlFor="campaign-saved-template">
                  {mt('{{label}} (Optional)', { label: t('templates.title', 'Message Template') })}
                </label>
                <select
                  className="form-select"
                  id="campaign-saved-template"
                  value={selectedTemplateId}
                  onChange={e => handleSelectTemplate(e.target.value)}
                >
                  <option value="">{mt('-- Choose a saved template or write custom --')}</option>
                  {sessionTemplates.map(tpl => (
                    <option key={tpl.id} value={tpl.id}>
                      {tpl.name}
                    </option>
                  ))}
                </select>
              </div>
            )}
            {!metaTemplateSelected && (
              <div className="form-group">
                <label className="form-label" htmlFor="campaign-message">
                  {mt('Message Content')} *
                </label>
                <textarea
                  className="form-textarea"
                  id="campaign-message"
                  placeholder={mt('The message text to send')}
                  value={campaignMessageContent}
                  onChange={e => setCampaignMessageContent(e.target.value)}
                  rows={4}
                />
              </div>
            )}
            <div className="form-group">
              <label className="form-label" htmlFor="campaign-recipients">
                {mt('Recipients (Phone Numbers)')}
              </label>
              <textarea
                className="form-textarea"
                placeholder={mt(
                  'One per line, optionally with a name for {{name}}:\n919876500000, Ravi\n919876543210, Priya',
                  { name: '{{name}}' },
                )}
                id="campaign-recipients"
                value={campaignRecipientsText}
                onChange={e => setCampaignRecipientsText(e.target.value)}
                rows={3}
              />
              <span style={{ fontSize: '0.8rem', color: 'var(--color-muted, #6b7280)' }}>
                {mt('You can also add or import recipients after creating the campaign.')}
              </span>
              {metaTemplateSelected && precheck && (precheck.inWindow > 0 || precheck.failedBefore > 0) && (
                <div style={{ fontSize: '0.8rem', display: 'flex', flexDirection: 'column', gap: '0.2rem' }}>
                  {precheck.inWindow > 0 && (
                    <span style={{ color: 'var(--color-success, #16a34a)' }}>
                      {mt(
                        '💡 {{n}} of these people messaged you in the last 24 hours — a normal reply from Chats is free for them; a paid template is not needed.',
                        { n: precheck.inWindow },
                      )}
                    </span>
                  )}
                  {precheck.failedBefore > 0 && (
                    <span style={{ color: 'var(--color-warning, #d97706)' }}>
                      {mt('⚠️ {{n}} numbers failed before (not on WhatsApp or blocked). Consider removing them.', {
                        n: precheck.failedBefore,
                      })}
                    </span>
                  )}
                </div>
              )}
            </div>
            <CampaignSegmentPicker value={campaignSegment} onChange={setCampaignSegment} />
            <div className="form-group">
              <label className="form-label" htmlFor="campaign-rate">
                {mt('Rate Per Minute')}
              </label>
              <input
                className="form-input"
                id="campaign-rate"
                type="number"
                min={1}
                max={60}
                value={campaignRate}
                onChange={e => setCampaignRate(Number(e.target.value))}
              />
            </div>
            <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontWeight: 600 }}>
              <input type="checkbox" checked={startNow} onChange={e => setStartNow(e.target.checked)} />
              {mt('Start sending right after creating')}
            </label>
          </div>
        </Modal>
      )}

      {/* Schedule Message Modal */}
      {showScheduleModal && (
        <Modal
          open
          onClose={() => setShowScheduleModal(false)}
          title={mt('Schedule Message')}
          footer={
            <>
              <button className="btn-secondary" onClick={() => setShowScheduleModal(false)}>
                {t('common.cancel', 'Cancel')}
              </button>
              <button
                className="btn-primary"
                onClick={handleScheduleMessage}
                disabled={
                  scheduling || !scheduleSessionId || !scheduleChatId.trim() || !scheduleMessage.trim() || !scheduleAt
                }
              >
                {scheduling ? <Loader2 className="animate-spin" size={16} /> : mt('Schedule')}
              </button>
            </>
          }
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.9rem' }}>
            <div className="form-group">
              <label className="form-label" htmlFor="schedule-session">
                {mt('Session')} *
              </label>
              <select
                className="form-select"
                id="schedule-session"
                value={scheduleSessionId}
                onChange={e => setScheduleSessionId(e.target.value)}
              >
                <option value="">{mt('Select a session')}</option>
                {sessions.map(s => (
                  <option key={s.id} value={s.id}>
                    {s.name} ({mt(s.status)})
                  </option>
                ))}
              </select>
            </div>
            <div className="form-group">
              <label className="form-label" htmlFor="schedule-chat">
                {mt('Chat ID / Phone')} *
              </label>
              <input
                className="form-input"
                id="schedule-chat"
                type="text"
                placeholder={mt('e.g. 919876500000@c.us')}
                value={scheduleChatId}
                onChange={e => setScheduleChatId(e.target.value)}
              />
            </div>
            <div className="form-group">
              <label className="form-label" htmlFor="schedule-message">
                {mt('Message')} *
              </label>
              <textarea
                className="form-textarea"
                placeholder={mt('Message to send')}
                id="schedule-message"
                value={scheduleMessage}
                onChange={e => setScheduleMessage(e.target.value)}
                rows={4}
              />
            </div>
            <div className="form-group">
              <label className="form-label" htmlFor="schedule-at">
                {mt('Scheduled At')} *
              </label>
              <input
                className="form-input"
                id="schedule-at"
                type="datetime-local"
                value={scheduleAt}
                onChange={e => setScheduleAt(e.target.value)}
              />
            </div>
          </div>
        </Modal>
      )}

      {/* Manage Recipients Modal */}
      {recipientModalCampaign &&
        (() => {
          const detectedCount = parseCampaignRecipients(newRecipientsInput).chatIds.length;
          const addCount = detectedCount + (newRecipientsSegment?.contactCount ?? 0);

          const countOf = (...statuses: string[]) => recipientsList.filter(r => statuses.includes(r.status)).length;
          const totalCount = recipientsList.length || recipientModalCampaign.totalRecipients;
          const sentCount = countOf(...SENT);
          const deliveredCount = countOf(...DELIVERED);
          const failedCount = countOf('failed');
          const skippedCount = countOf('skipped');
          const pendingCount = countOf('pending');
          const progressPercent =
            totalCount > 0 ? Math.min(100, Math.round(((totalCount - pendingCount) / totalCount) * 100)) : 0;

          const inFilter = (status: string, filter: typeof recipientsFilter) =>
            filter === 'all' || (filter === 'sent' ? SENT.includes(status) : status === filter);

          const filteredRecipients = recipientsList.filter(r => {
            const cleanPhone = r.chatId.replace(/@c\.us$/, '');
            const matchesSearch =
              recipientsSearch.trim() === '' ||
              r.chatId.toLowerCase().includes(recipientsSearch.trim().toLowerCase()) ||
              cleanPhone.includes(recipientsSearch.trim());
            const matchesFilter = inFilter(r.status, recipientsFilter);
            return matchesSearch && matchesFilter;
          });

          return (
            <Modal
              open
              className="recipients-modal-dialog"
              onClose={() => setRecipientModalCampaign(null)}
              title={
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                    <Users size={20} style={{ color: '#25d366' }} />
                    <span>{mt('Recipients: {{name}}', { name: recipientModalCampaign.name })}</span>
                  </div>
                  <span className={`campaign-badge ${recipientModalCampaign.status}`}>
                    {statusText(recipientModalCampaign.status, mt)}
                  </span>
                </div>
              }
              footer={
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    width: '100%',
                    alignItems: 'center',
                    gap: '0.75rem',
                    flexWrap: 'wrap',
                  }}
                >
                  <div>
                    {['draft', 'paused', 'scheduled'].includes(recipientModalCampaign.status) && (
                      <button
                        className="btn-send-whatsapp"
                        onClick={() => void handleStartCampaign(recipientModalCampaign)}
                        disabled={
                          startingCampaignId === recipientModalCampaign.id ||
                          (totalCount === 0 && recipientsList.length === 0)
                        }
                      >
                        {startingCampaignId === recipientModalCampaign.id ? (
                          <>
                            <Loader2 className="animate-spin" size={16} />
                            <span>{mt('Sending WhatsApp Campaign...')}</span>
                          </>
                        ) : (
                          <>
                            <Send size={16} />
                            <span>
                              {pendingCount || totalCount
                                ? mt('Send Campaign Now ({{n}})', { n: pendingCount || totalCount })
                                : mt('Send Campaign Now')}
                            </span>
                          </>
                        )}
                      </button>
                    )}
                    {canStop && recipientModalCampaign.status === 'running' && (
                      <button className="btn-secondary" onClick={() => void handlePause(recipientModalCampaign.id)}>
                        <Pause size={16} />
                        <span style={{ marginLeft: 6 }}>{mt('Pause Campaign')}</span>
                      </button>
                    )}
                  </div>
                  <button className="btn-secondary" onClick={() => setRecipientModalCampaign(null)}>
                    {t('common.close', 'Close')}
                  </button>
                </div>
              }
            >
              <div className="recipients-modal-body">
                {!loadingRecipients && recipientsError && (
                  <LoadError
                    message={mt('Could not load the recipients. {{reason}}', { reason: recipientsError })}
                    onRetry={() => loadRecipients(recipientModalCampaign.id)}
                  />
                )}
                {/* Overview KPI Cards + Progress */}
                {(!recipientsError || recipientsList.length > 0) && (
                  <div className="recipients-overview-card">
                    <div className="recipients-stats-grid">
                      <div className="stat-kpi-card total">
                        <div className="stat-kpi-icon">
                          <Users size={18} />
                        </div>
                        <div className="stat-kpi-info">
                          <span className="stat-kpi-value">{totalCount}</span>
                          <span className="stat-kpi-label">{mt('Total')}</span>
                        </div>
                      </div>

                      <div className="stat-kpi-card sent">
                        <div className="stat-kpi-icon">
                          <CheckCircle2 size={18} />
                        </div>
                        <div className="stat-kpi-info">
                          <span className="stat-kpi-value">{sentCount}</span>
                          <span className="stat-kpi-label">{mt('Sent')}</span>
                        </div>
                      </div>

                      {deliveredCount > 0 && (
                        <div className="stat-kpi-card sent">
                          <div className="stat-kpi-icon">
                            <CheckCircle2 size={18} />
                          </div>
                          <div className="stat-kpi-info">
                            <span className="stat-kpi-value">{deliveredCount}</span>
                            <span className="stat-kpi-label">{mt('Delivered')}</span>
                          </div>
                        </div>
                      )}

                      <div className="stat-kpi-card pending">
                        <div className="stat-kpi-icon">
                          <Clock size={18} />
                        </div>
                        <div className="stat-kpi-info">
                          <span className="stat-kpi-value">{pendingCount}</span>
                          <span className="stat-kpi-label">{mt('Pending')}</span>
                        </div>
                      </div>

                      <div className="stat-kpi-card failed">
                        <div className="stat-kpi-icon">
                          <AlertCircle size={18} />
                        </div>
                        <div className="stat-kpi-info">
                          <span className="stat-kpi-value">{failedCount}</span>
                          <span className="stat-kpi-label">{mt('Failed')}</span>
                        </div>
                      </div>

                      {skippedCount > 0 && (
                        <div className="stat-kpi-card pending" title={mt('They asked not to be messaged (STOP)')}>
                          <div className="stat-kpi-icon">
                            <XCircle size={18} />
                          </div>
                          <div className="stat-kpi-info">
                            <span className="stat-kpi-value">{skippedCount}</span>
                            <span className="stat-kpi-label">{mt('Opted out')}</span>
                          </div>
                        </div>
                      )}
                    </div>

                    <div className="recipients-progress-section">
                      <div className="recipients-progress-header">
                        <span>{mt('Sending progress')}</span>
                        <span>{progressPercent}%</span>
                      </div>
                      <div className="recipients-progress-track">
                        <div className="recipients-progress-fill" style={{ width: `${progressPercent}%` }} />
                      </div>
                    </div>
                  </div>
                )}

                {/* Add Recipients Card */}
                {['draft', 'paused', 'scheduled'].includes(recipientModalCampaign.status) && (
                  <div className="recipients-add-card">
                    <div className="recipients-add-header">
                      <div className="recipients-add-title">
                        <Phone size={16} style={{ color: '#25d366' }} />
                        <span>{mt('Add WhatsApp Phone Numbers')}</span>
                      </div>
                      {detectedCount > 0 && (
                        <span className="detected-badge">
                          {detectedCount === 1
                            ? mt('✨ 1 number detected')
                            : mt('✨ {{n}} numbers detected', { n: detectedCount })}
                        </span>
                      )}
                    </div>

                    <textarea
                      className="recipients-textarea"
                      aria-label={mt('WhatsApp phone numbers to add')}
                      placeholder={mt(
                        'Enter phone numbers separated by comma, space or new line (e.g. 919876500000, 919876543210)',
                      )}
                      value={newRecipientsInput}
                      onChange={e => setNewRecipientsInput(e.target.value)}
                      rows={3}
                    />

                    <CampaignSegmentPicker value={newRecipientsSegment} onChange={setNewRecipientsSegment} />

                    <div className="recipients-add-actions">
                      <span className="recipients-helper-text">
                        {mt('Include country code (e.g. 91 for India). Formatting will be normalized automatically.')}
                      </span>
                      <button
                        className="btn-primary btn-sm"
                        onClick={handleAddRecipientsToCampaign}
                        disabled={addingRecipients || addCount === 0}
                      >
                        {addingRecipients ? <Loader2 className="animate-spin" size={14} /> : <Plus size={14} />}
                        <span style={{ marginLeft: 4 }}>
                          {addCount > 0 ? mt('Add ({{n}})', { n: addCount }) : mt('Add')}
                        </span>
                      </button>
                    </div>
                  </div>
                )}

                {/* Recipients List & Filter Section */}
                <div className="recipients-list-section">
                  <div className="recipients-list-controls">
                    <div className="recipients-search-wrapper">
                      <Search size={15} className="recipients-search-icon" />
                      <input
                        type="text"
                        className="recipients-search-input"
                        placeholder={mt('Search phone number...')}
                        aria-label={mt('Search phone number')}
                        value={recipientsSearch}
                        onChange={e => setRecipientsSearch(e.target.value)}
                      />
                    </div>

                    <div className="recipients-filter-pills">
                      {(['all', 'pending', 'sent', 'failed'] as const).map(fKey => {
                        const count = recipientsList.filter(r => inFilter(r.status, fKey)).length;
                        return (
                          <button
                            key={fKey}
                            type="button"
                            className={`filter-pill-btn ${recipientsFilter === fKey ? 'active' : ''}`}
                            onClick={() => setRecipientsFilter(fKey)}
                          >
                            {mt(fKey.charAt(0).toUpperCase() + fKey.slice(1))} ({count})
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {loadingRecipients ? (
                    <div
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        justifyContent: 'center',
                        padding: '2.5rem',
                        gap: '0.5rem',
                        color: 'var(--text-muted)',
                      }}
                    >
                      <Loader2 className="animate-spin" size={24} style={{ color: 'var(--primary)' }} />
                      <span style={{ fontSize: '0.85rem' }}>{mt('Loading recipients...')}</span>
                    </div>
                  ) : recipientsError && recipientsList.length === 0 ? null : filteredRecipients.length === 0 ? (
                    <div
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        justifyContent: 'center',
                        padding: '2rem',
                        textAlign: 'center',
                        gap: '0.5rem',
                        color: 'var(--text-muted)',
                      }}
                    >
                      <Users size={28} style={{ opacity: 0.4 }} />
                      <div style={{ fontSize: '0.875rem', fontWeight: 500, color: 'var(--text-secondary)' }}>
                        {recipientsList.length === 0
                          ? mt('No recipients added yet')
                          : mt('No matching recipients found')}
                      </div>
                      <div style={{ fontSize: '0.75rem', maxWidth: 320 }}>
                        {recipientsList.length === 0
                          ? mt('Add phone numbers in the input box above to send messages.')
                          : mt('Try searching with another number or change the filter tab.')}
                      </div>
                    </div>
                  ) : (
                    <div className="recipients-table-scroll">
                      <table className="recipients-table">
                        <thead>
                          <tr>
                            <th style={{ width: 36 }}>#</th>
                            <th>{mt('WhatsApp Contact')}</th>
                            <th>{mt('Status')}</th>
                            <th>{mt('Sent at')}</th>
                            <th style={{ width: 40, textAlign: 'center' }}></th>
                          </tr>
                        </thead>
                        <tbody>
                          {filteredRecipients.slice(0, MAX_ROWS_SHOWN).map((r, idx) => {
                            const cleanNumber = r.chatId.replace(/@c\.us$/, '');
                            const isCopied = copiedChatId === cleanNumber;
                            return (
                              <tr key={r.id}>
                                <td style={{ color: 'var(--text-muted)', fontSize: '0.75rem' }}>{idx + 1}</td>
                                <td>
                                  <div className="recipients-phone-cell">
                                    <Phone size={13} style={{ color: '#25d366', opacity: 0.8 }} />
                                    <span>+{cleanNumber}</span>
                                  </div>
                                </td>
                                <td>
                                  <span className={`recipient-status-badge ${r.status}`}>
                                    {r.status === 'sent' && <CheckCircle2 size={11} />}
                                    {r.status === 'pending' && <Clock size={11} />}
                                    {r.status === 'failed' && <AlertCircle size={11} />}
                                    {statusText(r.status, mt)}
                                  </span>
                                  {r.errorMessage && (
                                    <div style={{ color: '#ef4444', fontSize: '0.72rem', marginTop: 2 }}>
                                      {r.errorMessage}
                                    </div>
                                  )}
                                </td>
                                <td style={{ color: 'var(--text-secondary)', fontSize: '0.8rem' }}>
                                  {r.sentAt
                                    ? new Date(r.sentAt).toLocaleString([], {
                                        dateStyle: 'short',
                                        timeStyle: 'short',
                                      })
                                    : '—'}
                                </td>
                                <td style={{ textAlign: 'center' }}>
                                  <button
                                    type="button"
                                    title={isCopied ? mt('Copied!') : mt('Copy number')}
                                    aria-label={mt('Copy number {{number}}', { number: cleanNumber })}
                                    onClick={() => handleCopyChatId(cleanNumber)}
                                    style={{
                                      background: 'transparent',
                                      border: 'none',
                                      cursor: 'pointer',
                                      padding: '4px',
                                      color: isCopied ? '#25d366' : 'var(--text-muted)',
                                      borderRadius: 4,
                                      display: 'inline-flex',
                                      alignItems: 'center',
                                      justifyContent: 'center',
                                    }}
                                  >
                                    <Copy size={13} />
                                  </button>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                      {filteredRecipients.length > MAX_ROWS_SHOWN && (
                        <p style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', padding: '0.5rem' }}>
                          {mt('Showing the first {{shown}} of {{total}}. Search to find a number.', {
                            shown: MAX_ROWS_SHOWN,
                            total: filteredRecipients.length,
                          })}
                        </p>
                      )}
                    </div>
                  )}
                </div>
              </div>
            </Modal>
          );
        })()}
    </div>
  );
}
