import { useState, useEffect, useMemo, useCallback } from 'react';
import { useSearchParams, useNavigate } from 'react-router-dom';
import {
  TrendingUp,
  DollarSign,
  Plus,
  Search,
  Users,
  Download,
  Phone,
  Pencil,
  Trash2,
  BarChart2,
  BellRing,
} from 'lucide-react';
import { PageHeader } from '../components/PageHeader';
import { Modal } from '../components/Modal';
import { useToast } from '../components/Toast';
import { dealsApi, crmContactApi, type CrmContact, type DealRecord } from '../services/api';
import { useReminders } from '../components/sales-pipeline/useReminders';
import { RemindersPanel } from '../components/sales-pipeline/RemindersPanel';
import { ReminderForm } from '../components/sales-pipeline/ReminderForm';
import { isServerDealId } from '../utils/reminders';
import './SalesPipeline.css';

export interface Deal {
  id: string;
  title: string;
  contactName: string;
  phone: string;
  contactId?: string | null;
  company?: string;
  amount: number;
  stage: 'lead' | 'contacted' | 'qualified' | 'proposal' | 'negotiation' | 'won' | 'lost';
  priority: 'low' | 'medium' | 'high';
  assignee: string;
  expectedClose: string;
  notes?: string;
  createdAt: string;
}

const STAGES = [
  { id: 'lead', label: 'New Leads', icon: '📥', color: '#6366f1' },
  { id: 'contacted', label: 'Contacted', icon: '📞', color: '#3b82f6' },
  { id: 'qualified', label: 'Qualified', icon: '🎯', color: '#06b6d4' },
  { id: 'proposal', label: 'Proposal Sent', icon: '📄', color: '#8b5cf6' },
  { id: 'negotiation', label: 'Negotiation', icon: '🤝', color: '#f59e0b' },
  { id: 'won', label: 'Closed Won', icon: '🏆', color: '#10b981' },
  { id: 'lost', label: 'Closed Lost', icon: '❌', color: '#ef4444' },
] as const;

const fromServer = (d: DealRecord): Deal => ({
  id: d.id,
  title: d.title,
  contactName: d.contactName,
  phone: d.contactPhone,
  contactId: d.contactId ?? null,
  company: '',
  amount: d.amount,
  stage: d.stage,
  priority: d.priority,
  assignee: d.assignedTo || 'Unassigned',
  expectedClose: new Date().toISOString().split('T')[0],
  notes: d.notes || '',
  createdAt: d.createdAt,
});

const EMPTY_DEAL: Partial<Deal> = {
  title: '',
  contactName: '',
  phone: '',
  company: '',
  amount: 0,
  stage: 'lead',
  priority: 'medium',
  assignee: '',
  notes: '',
};

const errorText = (e: unknown) => (e instanceof Error && e.message) || 'Network error';

export function SalesPipeline() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const toast = useToast();

  const [deals, setDeals] = useState<Deal[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // Filter states
  const [searchQuery, setSearchQuery] = useState('');
  const [assigneeFilter, setAssigneeFilter] = useState('all');
  const [priorityFilter, setPriorityFilter] = useState('all');
  const [currency, setCurrency] = useState<'INR' | 'USD'>('INR');

  // Modal State
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [crmContacts, setCrmContacts] = useState<CrmContact[]>([]);
  const [newDeal, setNewDeal] = useState<Partial<Deal>>(EMPTY_DEAL);

  const reminderState = useReminders();
  // undefined = form closed; '' = open with no deal; otherwise the deal to pre-select.
  const [reminderDealId, setReminderDealId] = useState<string | undefined>(undefined);
  const openRemindersByDeal = useMemo(() => {
    const counts = new Map<string, number>();
    for (const r of reminderState.reminders) {
      if (r.dealId) counts.set(r.dealId, (counts.get(r.dealId) ?? 0) + 1);
    }
    return counts;
  }, [reminderState.reminders]);

  // The server's list is the only one: an empty answer means no deals, and a failure is shown as one.
  const loadDeals = useCallback(async () => {
    try {
      setDeals(((await dealsApi.list()) ?? []).map(fromServer));
      setLoadError(null);
    } catch (e) {
      setLoadError(errorText(e));
    }
  }, []);

  useEffect(() => {
    void loadDeals();
  }, [loadDeals]);

  useEffect(() => {
    if (!isModalOpen) return;
    crmContactApi
      .list()
      .then(setCrmContacts)
      .catch(() => setCrmContacts([]));
  }, [isModalOpen]);

  // Handle URL params when coming from Chats (AI Copilot)
  useEffect(() => {
    const contactParam = searchParams.get('newDealContact');
    const phoneParam = searchParams.get('phone');
    if (contactParam || phoneParam) {
      setNewDeal(prev => ({
        ...prev,
        title: `Deal with ${contactParam || 'Client'}`,
        contactName: contactParam || '',
        phone: phoneParam || '',
      }));
      setIsModalOpen(true);
    }
  }, [searchParams]);

  // Calculations
  const formatAmount = (amt: number) => {
    if (currency === 'INR') {
      return `₹${amt.toLocaleString('en-IN')}`;
    }
    return `$${Math.round(amt / 85).toLocaleString('en-US')}`;
  };

  const totalPipelineValue = useMemo(() => {
    return deals.filter(d => d.stage !== 'lost').reduce((acc, curr) => acc + curr.amount, 0);
  }, [deals]);

  const wonValue = useMemo(() => {
    return deals.filter(d => d.stage === 'won').reduce((acc, curr) => acc + curr.amount, 0);
  }, [deals]);

  const activeDealsCount = useMemo(() => {
    return deals.filter(d => d.stage !== 'won' && d.stage !== 'lost').length;
  }, [deals]);

  const winRate = useMemo(() => {
    const closed = deals.filter(d => d.stage === 'won' || d.stage === 'lost').length;
    if (closed === 0) return 0;
    const wonCount = deals.filter(d => d.stage === 'won').length;
    return Math.round((wonCount / closed) * 100);
  }, [deals]);

  // The owners found on the deals; the chosen one stays listed even when its last deal moves to someone else.
  const assignees = useMemo(
    () => [...new Set([...deals.map(d => d.assignee), ...(assigneeFilter === 'all' ? [] : [assigneeFilter])])].sort(),
    [deals, assigneeFilter],
  );

  // Filtered Deals
  const filteredDeals = useMemo(() => {
    return deals.filter(d => {
      const matchSearch =
        d.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
        d.contactName.toLowerCase().includes(searchQuery.toLowerCase()) ||
        d.phone.includes(searchQuery) ||
        (d.company && d.company.toLowerCase().includes(searchQuery.toLowerCase()));

      const matchAssignee = assigneeFilter === 'all' || d.assignee === assigneeFilter;
      const matchPriority = priorityFilter === 'all' || d.priority === priorityFilter;

      return matchSearch && matchAssignee && matchPriority;
    });
  }, [deals, searchQuery, assigneeFilter, priorityFilter]);

  // Move deal to new stage: shown at once, and put back if the server refuses
  const handleMoveStage = async (dealId: string, newStage: Deal['stage']) => {
    const oldStage = deals.find(d => d.id === dealId)?.stage;
    if (!oldStage || oldStage === newStage) return;
    const show = (stage: Deal['stage']) =>
      setDeals(prev => prev.map(deal => (deal.id === dealId ? { ...deal, stage } : deal)));
    show(newStage);
    try {
      await dealsApi.update(dealId, { stage: newStage });
      toast.success(`Deal moved to ${STAGES.find(s => s.id === newStage)?.label}`);
    } catch (e) {
      show(oldStage);
      toast.error('Deal not moved', errorText(e));
    }
  };

  // Delete Deal
  const handleDeleteDeal = async (dealId: string) => {
    try {
      await dealsApi.delete(dealId);
      setDeals(prev => prev.filter(d => d.id !== dealId));
      toast.info('Deal removed from pipeline');
    } catch (e) {
      toast.error('Deal not deleted', errorText(e));
    }
  };

  const openCreate = () => {
    setNewDeal(EMPTY_DEAL);
    setIsModalOpen(true);
  };

  const openEdit = (deal: Deal) => {
    setNewDeal({ ...deal });
    setIsModalOpen(true);
  };

  // Add / Edit Deal Submit
  const handleSaveDeal = async () => {
    const title = newDeal.title?.trim();
    const contactName = newDeal.contactName?.trim();
    const phone = newDeal.phone?.trim();
    if (!title || !contactName) {
      toast.warning('Please provide Deal Title and Contact Name');
      return;
    }
    if (!phone && (newDeal.id || !newDeal.contactId)) {
      toast.warning('Please provide a WhatsApp phone, or link a CRM contact');
      return;
    }

    setSaving(true);
    try {
      const data = {
        title,
        contactName,
        contactPhone: phone || undefined, // left out, the linked contact's number is used
        amount: Number(newDeal.amount) || 0,
        stage: newDeal.stage || 'lead',
        priority: newDeal.priority || 'medium',
        assignedTo: newDeal.assignee?.trim() || 'Unassigned',
        notes: newDeal.notes || '',
      };
      if (newDeal.id) {
        const contactId = newDeal.contactId || null;
        // Sent only when changed: a link to a contact deleted since then would be refused.
        const relinked = contactId !== (deals.find(d => d.id === newDeal.id)?.contactId ?? null);
        const updated = await dealsApi.update(newDeal.id, { ...data, ...(relinked ? { contactId } : {}) });
        setDeals(prev => prev.map(d => (d.id === updated.id ? fromServer(updated) : d)));
      } else {
        const created = await dealsApi.create({ ...data, contactId: newDeal.contactId || undefined });
        setDeals(prev => [fromServer(created), ...prev]);
      }
      setIsModalOpen(false);
      toast.success(newDeal.id ? 'Deal updated' : 'New deal created');
    } catch (e) {
      toast.error('Deal not saved', errorText(e)); // the form stays open with everything typed
    } finally {
      setSaving(false);
    }
  };

  // Export to CSV
  const handleExportCsv = () => {
    const headers = ['ID,Title,Contact,Phone,Company,Amount,Stage,Priority,Assignee,ExpectedClose'];
    const rows = deals.map(
      d =>
        `"${d.id}","${d.title}","${d.contactName}","${d.phone}","${d.company || ''}",${d.amount},"${d.stage}","${d.priority}","${d.assignee}","${d.expectedClose}"`,
    );
    const blob = new Blob([[headers, ...rows].join('\n')], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `sales_pipeline_${new Date().toISOString().split('T')[0]}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    toast.addToast({ type: 'success', title: 'Pipeline exported as CSV' });
  };

  return (
    <div className="sales-pipeline-page" data-testid="sales-pipeline-page">
      <PageHeader
        title="Sales Pipeline Management"
        subtitle="Manage leads, visual deal stages, revenue forecasts, and WhatsApp CRM closing"
      />

      {/* KPI Cards */}
      <div className="pipeline-kpis">
        <div className="pipeline-kpi-card">
          <div className="kpi-icon-box purple">
            <TrendingUp />
          </div>
          <div className="kpi-details">
            <span className="kpi-label">Total Pipeline Value</span>
            <span className="kpi-value">{formatAmount(totalPipelineValue)}</span>
            <span className="kpi-subtitle">Active Weighted Revenue</span>
          </div>
        </div>

        <div className="pipeline-kpi-card">
          <div className="kpi-icon-box green">
            <DollarSign />
          </div>
          <div className="kpi-details">
            <span className="kpi-label">Closed Won Revenue</span>
            <span className="kpi-value">{formatAmount(wonValue)}</span>
            <span className="kpi-subtitle">{winRate}% Overall Win Rate</span>
          </div>
        </div>

        <div className="pipeline-kpi-card">
          <div className="kpi-icon-box blue">
            <Users />
          </div>
          <div className="kpi-details">
            <span className="kpi-label">Active Deals</span>
            <span className="kpi-value">{activeDealsCount} Deals</span>
            <span className="kpi-subtitle">Across 5 Live Stages</span>
          </div>
        </div>

        <div className="pipeline-kpi-card">
          <div className="kpi-icon-box orange">
            <BarChart2 />
          </div>
          <div className="kpi-details">
            <span className="kpi-label">Avg Deal Size</span>
            <span className="kpi-value">
              {formatAmount(deals.length > 0 ? Math.round(totalPipelineValue / deals.length) : 0)}
            </span>
            <span className="kpi-subtitle">High Value B2B Accounts</span>
          </div>
        </div>
      </div>

      {/* Controls & Filter Bar */}
      <div className="pipeline-controls">
        <div className="pipeline-filters-left">
          <div className="search-input-box">
            <Search size={16} style={{ color: 'var(--text-secondary)' }} />
            <input
              type="text"
              placeholder="Search deals, contacts, or phone..."
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
            />
          </div>

          <select className="pipeline-select" value={assigneeFilter} onChange={e => setAssigneeFilter(e.target.value)}>
            <option value="all">All Sales Agents</option>
            {assignees.map(name => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>

          <select className="pipeline-select" value={priorityFilter} onChange={e => setPriorityFilter(e.target.value)}>
            <option value="all">All Priorities</option>
            <option value="high">High Priority</option>
            <option value="medium">Medium Priority</option>
            <option value="low">Low Priority</option>
          </select>

          <button
            type="button"
            className="pipeline-select"
            style={{ cursor: 'pointer', fontWeight: 600 }}
            onClick={() => setCurrency(currency === 'INR' ? 'USD' : 'INR')}
          >
            Currency: {currency}
          </button>
        </div>

        <div className="pipeline-actions-right">
          <button className="btn-secondary" onClick={handleExportCsv} title="Export CSV">
            <Download size={15} />
            Export CSV
          </button>
          <button className="btn-primary" onClick={openCreate}>
            <Plus size={16} />
            Create Deal
          </button>
        </div>
      </div>

      {loadError && (
        <div className="pipeline-load-error" role="alert">
          <span>Could not load the deals: {loadError}</span>
          <button type="button" className="btn-secondary" onClick={() => void loadDeals()}>
            Try again
          </button>
        </div>
      )}

      <RemindersPanel
        state={reminderState}
        deals={deals}
        onAdd={() => setReminderDealId('')}
        onOpenChat={phone => navigate(`/chats?phone=${encodeURIComponent(phone)}`)}
      />

      {/* Kanban Board */}
      <div className="kanban-board-container">
        <div className="kanban-board">
          {STAGES.map(stage => {
            const stageDeals = filteredDeals.filter(d => d.stage === stage.id);
            const stageTotal = stageDeals.reduce((sum, d) => sum + d.amount, 0);

            return (
              <div key={stage.id} className="kanban-column" data-stage={stage.id}>
                <div className="kanban-column-header">
                  <div className="column-header-title">
                    <span>{stage.icon}</span>
                    <span>{stage.label}</span>
                    <span className="column-count-badge">{stageDeals.length}</span>
                  </div>
                  <span className="column-total-value">{formatAmount(stageTotal)}</span>
                </div>

                <div className="kanban-cards-list">
                  {stageDeals.map(deal => (
                    <div key={deal.id} className="deal-card">
                      <div className="deal-card-top">
                        <h4 className="deal-title">{deal.title}</h4>
                        <span className={`deal-priority-badge ${deal.priority}`}>{deal.priority}</span>
                      </div>

                      <div className="deal-contact-row">
                        <div className="deal-contact-info">
                          <Users size={13} />
                          <span>{deal.contactName}</span>
                          {deal.company && <small>({deal.company})</small>}
                          {deal.contactId && (
                            <small title="Linked CRM contact" style={{ color: 'var(--accent-color, #22c55e)' }}>
                              ● linked
                            </small>
                          )}
                        </div>
                        {deal.phone && (
                          <button
                            type="button"
                            className="deal-whatsapp-btn"
                            onClick={() => navigate(`/chats?phone=${deal.phone}`)}
                            title="Open WhatsApp Chat"
                          >
                            <Phone size={11} />
                            WhatsApp
                          </button>
                        )}
                      </div>

                      <div className="deal-value-row">
                        <span className="deal-amount">{formatAmount(deal.amount)}</span>
                        <div className="deal-assignee">
                          <span className="assignee-avatar">{deal.assignee.charAt(0)}</span>
                          <span>{deal.assignee}</span>
                        </div>
                      </div>

                      <div className="deal-card-footer">
                        <select
                          className="deal-move-select"
                          value={deal.stage}
                          onChange={e => handleMoveStage(deal.id, e.target.value as Deal['stage'])}
                        >
                          {STAGES.map(s => (
                            <option key={s.id} value={s.id}>
                              Move: {s.label}
                            </option>
                          ))}
                        </select>
                        {isServerDealId(deal.id) && (
                          <button
                            type="button"
                            className={`deal-remind-btn${openRemindersByDeal.has(deal.id) ? ' has-open' : ''}`}
                            onClick={() => setReminderDealId(deal.id)}
                            aria-label={`Add reminder for ${deal.title}`}
                            title={
                              openRemindersByDeal.has(deal.id)
                                ? `${openRemindersByDeal.get(deal.id)} open reminder(s) — add another`
                                : 'Add follow-up reminder'
                            }
                          >
                            <BellRing size={12} aria-hidden />
                            {openRemindersByDeal.get(deal.id) ?? ''}
                          </button>
                        )}
                        <button
                          type="button"
                          className="deal-delete-btn"
                          onClick={() => openEdit(deal)}
                          aria-label={`Edit ${deal.title}`}
                          title="Edit Deal"
                        >
                          <Pencil size={13} aria-hidden />
                        </button>
                        <button
                          type="button"
                          className="deal-delete-btn"
                          onClick={() => handleDeleteDeal(deal.id)}
                          title="Delete Deal"
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </div>
                  ))}

                  {stageDeals.length === 0 && (
                    <div
                      style={{
                        textAlign: 'center',
                        padding: '2rem 1rem',
                        color: 'var(--text-secondary)',
                        fontSize: '0.8125rem',
                      }}
                    >
                      No deals in this stage
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {reminderDealId !== undefined && (
        <ReminderForm
          deals={deals}
          initialDealId={reminderDealId || undefined}
          onSubmit={reminderState.create}
          onClose={() => setReminderDealId(undefined)}
        />
      )}

      {/* Add / Edit Deal Modal */}
      {isModalOpen && (
        <Modal
          open
          title={newDeal.id ? 'Edit Deal' : 'Create New Sales Deal'}
          onClose={() => setIsModalOpen(false)}
          footer={
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', width: '100%' }}>
              <button className="btn-secondary" onClick={() => setIsModalOpen(false)}>
                Cancel
              </button>
              <button className="btn-primary" onClick={handleSaveDeal} disabled={saving}>
                {saving ? 'Saving…' : newDeal.id ? 'Save Changes' : 'Create Deal'}
              </button>
            </div>
          }
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div>
              <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 4 }}>Deal Title *</label>
              <input
                type="text"
                placeholder="e.g. Enterprise WhatsApp Annual Subscription"
                value={newDeal.title || ''}
                onChange={e => setNewDeal(prev => ({ ...prev, title: e.target.value }))}
                style={{ width: '100%', padding: '8px 12px', borderRadius: 8, border: '1px solid var(--border)' }}
              />
            </div>

            <div>
              <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 4 }}>
                Link CRM Contact (optional)
              </label>
              <select
                value={newDeal.contactId || ''}
                onChange={e => {
                  const picked = crmContacts.find(c => c.id === e.target.value);
                  setNewDeal(prev => ({
                    ...prev,
                    contactId: picked?.id,
                    contactName: picked ? picked.name || prev.contactName : prev.contactName,
                    phone: picked ? picked.phone || prev.phone : prev.phone,
                  }));
                }}
                style={{ width: '100%', padding: '8px 12px', borderRadius: 8, border: '1px solid var(--border)' }}
              >
                <option value="">— Not linked —</option>
                {newDeal.contactId && !crmContacts.some(c => c.id === newDeal.contactId) && (
                  <option value={newDeal.contactId}>{newDeal.contactName} (linked)</option>
                )}
                {crmContacts.map(c => (
                  <option key={c.id} value={c.id}>
                    {c.name || c.phone || c.waContactId}
                  </option>
                ))}
              </select>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
              <div>
                <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 4 }}>
                  Contact Name *
                </label>
                <input
                  type="text"
                  placeholder="e.g. Rajesh Patel"
                  value={newDeal.contactName || ''}
                  onChange={e => setNewDeal(prev => ({ ...prev, contactName: e.target.value }))}
                  style={{
                    width: '100%',
                    padding: '8px 12px',
                    borderRadius: 8,
                    border: '1px solid var(--border)',
                  }}
                />
              </div>

              <div>
                <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 4 }}>
                  WhatsApp Phone{newDeal.contactId ? '' : ' *'}
                </label>
                <input
                  type="text"
                  placeholder="e.g. 919876543210"
                  value={newDeal.phone || ''}
                  onChange={e => setNewDeal(prev => ({ ...prev, phone: e.target.value }))}
                  style={{
                    width: '100%',
                    padding: '8px 12px',
                    borderRadius: 8,
                    border: '1px solid var(--border)',
                  }}
                />
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
              <div>
                <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 4 }}>Company Name</label>
                <input
                  type="text"
                  placeholder="e.g. Acme Corp"
                  value={newDeal.company || ''}
                  onChange={e => setNewDeal(prev => ({ ...prev, company: e.target.value }))}
                  style={{
                    width: '100%',
                    padding: '8px 12px',
                    borderRadius: 8,
                    border: '1px solid var(--border)',
                  }}
                />
              </div>

              <div>
                <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 4 }}>
                  Deal Amount ({currency}) *
                </label>
                <input
                  type="number"
                  placeholder="50000"
                  min={0}
                  value={newDeal.amount || ''}
                  onChange={e => setNewDeal(prev => ({ ...prev, amount: Number(e.target.value) }))}
                  style={{
                    width: '100%',
                    padding: '8px 12px',
                    borderRadius: 8,
                    border: '1px solid var(--border)',
                  }}
                />
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
              <div>
                <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 4 }}>
                  Pipeline Stage
                </label>
                <select
                  value={newDeal.stage || 'lead'}
                  onChange={e => setNewDeal(prev => ({ ...prev, stage: e.target.value as Deal['stage'] }))}
                  style={{
                    width: '100%',
                    padding: '8px 12px',
                    borderRadius: 8,
                    border: '1px solid var(--border)',
                  }}
                >
                  {STAGES.map(s => (
                    <option key={s.id} value={s.id}>
                      {s.label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 4 }}>Priority</label>
                <select
                  value={newDeal.priority || 'medium'}
                  onChange={e => setNewDeal(prev => ({ ...prev, priority: e.target.value as Deal['priority'] }))}
                  style={{
                    width: '100%',
                    padding: '8px 12px',
                    borderRadius: 8,
                    border: '1px solid var(--border)',
                  }}
                >
                  <option value="high">High Priority</option>
                  <option value="medium">Medium Priority</option>
                  <option value="low">Low Priority</option>
                </select>
              </div>
            </div>

            <div>
              <label
                htmlFor="deal-assignee"
                style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 4 }}
              >
                Assigned To
              </label>
              <input
                id="deal-assignee"
                type="text"
                maxLength={100}
                placeholder="Unassigned"
                value={newDeal.assignee || ''}
                onChange={e => setNewDeal(prev => ({ ...prev, assignee: e.target.value }))}
                style={{ width: '100%', padding: '8px 12px', borderRadius: 8, border: '1px solid var(--border)' }}
              />
            </div>

            <div>
              <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 4 }}>
                Notes / Requirements
              </label>
              <textarea
                rows={3}
                placeholder="Key requirements discussed with customer on WhatsApp..."
                value={newDeal.notes || ''}
                onChange={e => setNewDeal(prev => ({ ...prev, notes: e.target.value }))}
                style={{ width: '100%', padding: '8px 12px', borderRadius: 8, border: '1px solid var(--border)' }}
              />
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
export default SalesPipeline;
