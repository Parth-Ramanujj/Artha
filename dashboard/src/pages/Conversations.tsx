import { useState, useEffect, useRef, useCallback } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  Loader2,
  MessageCircle,
  Eye,
  CheckCheck,
  Search,
  UserCheck,
  RefreshCw,
  Clock,
  Inbox,
  CheckCircle,
} from 'lucide-react';
import { conversationApi, type Conversation, type ConversationCounts } from '../services/api';
import { useSessionsQuery } from '../hooks/queries';
import { useWebSocket } from '../hooks/useWebSocket';
import { PageHeader } from '../components/PageHeader';
import { Modal } from '../components/Modal';
import { useToast } from '../components/Toast';

const STATUS_CONFIG: Record<string, { label: string; color: string; bg: string; dot: string; icon: string }> = {
  open: { label: 'Open', color: '#22c55e', bg: 'rgba(34, 197, 94, 0.1)', dot: '#22c55e', icon: '🟢' },
  pending: { label: 'Pending', color: '#f59e0b', bg: 'rgba(245, 158, 11, 0.1)', dot: '#f59e0b', icon: '🟡' },
  closed: { label: 'Closed', color: '#6b7280', bg: 'rgba(107, 114, 128, 0.1)', dot: '#6b7280', icon: '⚪' },
};

const PAGE_SIZE = 100;

/** A rating is asked of one customer, never of a group. */
const isGroup = (c: Conversation) => c.chatId.endsWith('@g.us');

export function Conversations() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const toast = useToast();
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('');
  const [search, setSearch] = useState<string>('');
  // What the server was asked for: the typed text, once typing pauses.
  const [searchTerm, setSearchTerm] = useState('');
  const [counts, setCounts] = useState<ConversationCounts | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);

  // Closing a chat can send the customer a rating question, so it asks first.
  const [closeTarget, setCloseTarget] = useState<Conversation | null>(null);
  const [askRating, setAskRating] = useState(true);

  // Assign Agent Modal
  const [assignTarget, setAssignTarget] = useState<Conversation | null>(null);
  const [selectedAgentName, setSelectedAgentName] = useState('');
  const [isAssigning, setIsAssigning] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setSearchTerm(search.trim()), 300);
    return () => clearTimeout(timer);
  }, [search]);

  // Rows already on screen, so a live refresh keeps the pages the user has opened.
  const loadedRef = useRef(0);
  useEffect(() => {
    loadedRef.current = conversations.length;
  }, [conversations]);
  // Only the newest request may fill the list: an older, slower answer is for another filter or search.
  const requestRef = useRef(0);
  // A live refresh gives way to a load the user is waiting for.
  const busyRef = useRef(false);

  const loadConversations = useCallback(
    async (quiet = false) => {
      if (quiet && busyRef.current) return;
      const request = ++requestRef.current;
      const limit = quiet ? Math.max(PAGE_SIZE, loadedRef.current) : PAGE_SIZE;
      if (!quiet) {
        busyRef.current = true;
        setLoading(true);
        setLoadError('');
      }
      try {
        const [rows, totals] = await Promise.all([
          conversationApi.list({ status: statusFilter || undefined, search: searchTerm || undefined, limit }),
          conversationApi.counts(),
        ]);
        if (request !== requestRef.current) return;
        setConversations(rows);
        setHasMore(rows.length === limit);
        setCounts(totals);
        setLoadError('');
      } catch (err) {
        // A failed quiet refresh leaves the last good list on screen.
        if (request !== requestRef.current || quiet) return;
        setConversations([]);
        setCounts(null);
        setHasMore(false);
        setLoadError((err instanceof Error && err.message) || 'The server did not answer');
      } finally {
        if (request === requestRef.current) {
          busyRef.current = false;
          setLoading(false);
        }
      }
    },
    [statusFilter, searchTerm],
  );

  useEffect(() => {
    void loadConversations();
  }, [loadConversations]);

  const handleLoadMore = async () => {
    const request = requestRef.current;
    busyRef.current = true;
    setLoadingMore(true);
    try {
      const rows = await conversationApi.list({
        status: statusFilter || undefined,
        search: searchTerm || undefined,
        limit: PAGE_SIZE,
        offset: conversations.length,
      });
      if (request !== requestRef.current) return;
      setConversations(prev => [...prev, ...rows.filter(r => !prev.some(c => c.id === r.id))]);
      setHasMore(rows.length === PAGE_SIZE);
    } catch (err) {
      toast.error(t('common.error', 'Error'), (err instanceof Error && err.message) || 'Failed to load more');
    } finally {
      if (request === requestRef.current) busyRef.current = false;
      setLoadingMore(false);
    }
  };

  // New messages on any of the user's numbers refresh the list; a burst of them counts as one.
  const { data: sessions = [] } = useSessionsQuery();
  const sessionIds = sessions.map(s => s.id).join(',');
  const refreshTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const refreshSoon = useCallback(() => {
    clearTimeout(refreshTimer.current);
    refreshTimer.current = setTimeout(() => void loadConversations(true), 1000);
  }, [loadConversations]);
  useEffect(() => () => clearTimeout(refreshTimer.current), [loadConversations]);
  const { isConnected, subscribe } = useWebSocket({ onMessage: refreshSoon });
  useEffect(() => {
    if (!isConnected || !sessionIds) return;
    for (const id of sessionIds.split(',')) subscribe(id, ['message.received', 'message.sent']);
  }, [isConnected, sessionIds, subscribe]);

  const handleMarkRead = async (id: string) => {
    try {
      const updated = await conversationApi.markRead(id);
      setConversations(prev => prev.map(c => (c.id === id ? updated : c)));
      void loadConversations(true);
      toast.success(t('common.success', 'Success'), 'Marked as read');
    } catch (err) {
      toast.error(t('common.error', 'Error'), (err instanceof Error && err.message) || 'Failed to mark as read');
    }
  };

  const handleStatusChange = async (id: string, newStatus: string, rating?: boolean) => {
    try {
      const updated = await conversationApi.update(id, { status: newStatus, askRating: rating });
      setConversations(prev => prev.map(c => (c.id === id ? updated : c)));
      void loadConversations(true);
      toast.success(t('common.success', 'Success'), `Status updated to ${newStatus}`);
    } catch (err) {
      toast.error(t('common.error', 'Error'), (err instanceof Error && err.message) || 'Failed to update status');
    }
  };

  const openAssignModal = (conv: Conversation) => {
    setAssignTarget(conv);
    setSelectedAgentName(conv.assignedTo || '');
  };

  const handleSaveAssignment = async () => {
    if (!assignTarget) return;
    setIsAssigning(true);
    try {
      const trimmed = selectedAgentName.trim();
      const updated = await conversationApi.update(assignTarget.id, {
        assignedTo: trimmed || null,
      });
      setConversations(prev => prev.map(c => (c.id === assignTarget.id ? updated : c)));
      toast.success(
        t('common.success', 'Success'),
        trimmed ? `Assigned to ${trimmed}` : 'Assignment cleared'
      );
      setAssignTarget(null);
    } catch (err) {
      toast.error(t('common.error', 'Error'), (err instanceof Error && err.message) || 'Failed to assign conversation');
    } finally {
      setIsAssigning(false);
    }
  };

  const confirmClose = () => {
    if (!closeTarget) return;
    void handleStatusChange(closeTarget.id, 'closed', askRating && !isGroup(closeTarget));
    setCloseTarget(null);
  };

  /** People chats are already assigned to; the app has no list of team members. */
  const advisors = [...new Set(conversations.map(c => c.assignedTo).filter((n): n is string => Boolean(n)))].sort();

  /** A count is unknown, not zero, until the server has given it. */
  const shown = (n: number | undefined) => n ?? '—';

  return (
    <div style={{ padding: '24px 32px', maxWidth: 1280, margin: '0 auto' }}>
      <PageHeader
        title={t('conversations.title', 'Shared Inbox')}
        subtitle={t('conversations.subtitle', 'Live shared omnichannel inbox for all customer WhatsApp chats')}
      />

      {/* Top Summary Metrics */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
          gap: 16,
          marginBottom: 24,
        }}
      >
        <div
          style={{
            padding: '16px 20px',
            background: 'var(--color-bg-secondary)',
            border: '1px solid var(--color-border)',
            borderRadius: 12,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          <div>
            <div style={{ fontSize: 13, color: 'var(--color-text-secondary)', fontWeight: 500 }}>Total Inquiries</div>
            <div style={{ fontSize: 26, fontWeight: 700, marginTop: 4 }}>{shown(counts?.total)}</div>
          </div>
          <div style={{ padding: 10, borderRadius: 10, background: 'rgba(59, 130, 246, 0.1)', color: '#3b82f6' }}>
            <Inbox size={22} />
          </div>
        </div>

        <div
          style={{
            padding: '16px 20px',
            background: 'var(--color-bg-secondary)',
            border: '1px solid var(--color-border)',
            borderRadius: 12,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          <div>
            <div style={{ fontSize: 13, color: 'var(--color-text-secondary)', fontWeight: 500 }}>Active / Open</div>
            <div style={{ fontSize: 26, fontWeight: 700, marginTop: 4, color: '#22c55e' }}>{shown(counts?.open)}</div>
          </div>
          <div style={{ padding: 10, borderRadius: 10, background: 'rgba(34, 197, 94, 0.1)', color: '#22c55e' }}>
            <CheckCircle size={22} />
          </div>
        </div>

        <div
          style={{
            padding: '16px 20px',
            background: 'var(--color-bg-secondary)',
            border: '1px solid var(--color-border)',
            borderRadius: 12,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          <div>
            <div style={{ fontSize: 13, color: 'var(--color-text-secondary)', fontWeight: 500 }}>Pending Follow-up</div>
            <div style={{ fontSize: 26, fontWeight: 700, marginTop: 4, color: '#f59e0b' }}>{shown(counts?.pending)}</div>
          </div>
          <div style={{ padding: 10, borderRadius: 10, background: 'rgba(245, 158, 11, 0.1)', color: '#f59e0b' }}>
            <Clock size={22} />
          </div>
        </div>

        <div
          style={{
            padding: '16px 20px',
            background: 'var(--color-bg-secondary)',
            border: '1px solid var(--color-border)',
            borderRadius: 12,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          <div>
            <div style={{ fontSize: 13, color: 'var(--color-text-secondary)', fontWeight: 500 }}>Closed</div>
            <div style={{ fontSize: 26, fontWeight: 700, marginTop: 4, color: '#3b82f6' }}>{shown(counts?.closed)}</div>
          </div>
          <div style={{ padding: 10, borderRadius: 10, background: 'rgba(59, 130, 246, 0.1)', color: '#3b82f6' }}>
            <CheckCheck size={22} />
          </div>
        </div>

        <div
          style={{
            padding: '16px 20px',
            background: 'var(--color-bg-secondary)',
            border: '1px solid var(--color-border)',
            borderRadius: 12,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          <div>
            <div style={{ fontSize: 13, color: 'var(--color-text-secondary)', fontWeight: 500 }}>Unread Messages</div>
            <div style={{ fontSize: 26, fontWeight: 700, marginTop: 4, color: (counts?.unread ?? 0) > 0 ? '#ef4444' : 'var(--color-text)' }}>
              {shown(counts?.unread)}
            </div>
          </div>
          <div style={{ padding: 10, borderRadius: 10, background: 'rgba(239, 68, 68, 0.1)', color: '#ef4444' }}>
            <MessageCircle size={22} />
          </div>
        </div>
      </div>

      {/* Filter Tabs and Search Bar */}
      <div
        style={{
          display: 'flex',
          gap: 12,
          marginBottom: 16,
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
        }}
      >
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {[
            { key: '', label: 'All Inquiries', count: counts?.total },
            { key: 'open', label: 'Open', count: counts?.open },
            { key: 'pending', label: 'Pending', count: counts?.pending },
            { key: 'closed', label: 'Closed', count: counts?.closed },
          ].map(tab => (
            <button
              key={tab.key}
              className={`btn btn-sm ${statusFilter === tab.key ? 'btn-primary' : 'btn-secondary'}`}
              onClick={() => setStatusFilter(tab.key)}
              style={{ display: 'flex', alignItems: 'center', gap: 6 }}
            >
              <span>{tab.label}</span>
              <span
                style={{
                  fontSize: 11,
                  padding: '1px 6px',
                  borderRadius: 10,
                  background: statusFilter === tab.key ? 'rgba(255,255,255,0.2)' : 'rgba(0,0,0,0.06)',
                  fontWeight: 600,
                }}
              >
                {shown(tab.count)}
              </span>
            </button>
          ))}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <div style={{ position: 'relative', width: 260 }}>
            <Search
              size={15}
              style={{
                position: 'absolute',
                left: 10,
                top: '50%',
                transform: 'translateY(-50%)',
                opacity: 0.5,
              }}
            />
            <input
              type="text"
              className="input input-sm"
              style={{ paddingLeft: 32, width: '100%' }}
              placeholder={t('common.search', 'Search by name, phone, message...')}
              aria-label="Search chats by name, phone or message"
              value={search}
              onChange={e => setSearch(e.target.value)}
            />
          </div>
          <button
            className="btn btn-secondary btn-sm"
            onClick={() => void loadConversations()}
            disabled={loading}
            title="Refresh list"
            aria-label="Refresh list"
          >
            <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
          </button>
        </div>
      </div>

      {/* Main Table / Empty State */}
      {loading ? (
        <div style={{ display: 'flex', justifyContent: 'center', padding: 60 }}>
          <Loader2 className="animate-spin" size={32} style={{ color: 'var(--color-primary)' }} />
        </div>
      ) : loadError ? (
        <div
          role="alert"
          style={{
            padding: '60px 24px',
            textAlign: 'center',
            background: 'var(--color-bg-secondary)',
            borderRadius: 12,
            border: '1px solid #ef4444',
          }}
        >
          <h3 style={{ fontSize: 17, fontWeight: 600, margin: '0 0 6px 0' }}>Could not load the conversations</h3>
          <p style={{ fontSize: 13, color: 'var(--color-text-secondary)', margin: '0 0 12px 0' }}>{loadError}</p>
          <button className="btn btn-primary btn-sm" onClick={() => void loadConversations()}>
            Try again
          </button>
        </div>
      ) : conversations.length === 0 ? (
        <div
          style={{
            padding: '60px 24px',
            textAlign: 'center',
            background: 'var(--color-bg-secondary)',
            borderRadius: 12,
            border: '1px dashed var(--color-border)',
          }}
        >
          <MessageCircle size={44} strokeWidth={1.5} style={{ opacity: 0.4, marginBottom: 12 }} />
          <h3 style={{ fontSize: 17, fontWeight: 600, margin: '0 0 6px 0' }}>No conversations match your criteria</h3>
          <p style={{ fontSize: 13, color: 'var(--color-text-secondary)', margin: 0 }}>
            Try adjusting your search terms or status filters above.
          </p>
        </div>
      ) : (
        <div
          style={{
            background: 'var(--color-bg-secondary)',
            border: '1px solid var(--color-border)',
            borderRadius: 12,
            overflow: 'hidden',
          }}
        >
          <div style={{ overflowX: 'auto' }}>
            <table className="data-table" style={{ width: '100%', margin: 0 }}>
              <thead>
                <tr style={{ background: 'rgba(0,0,0,0.02)' }}>
                  <th style={{ padding: '14px 18px', textAlign: 'left', fontSize: 12, fontWeight: 600 }}>Contact & Chat</th>
                  <th style={{ padding: '14px 18px', textAlign: 'left', fontSize: 12, fontWeight: 600 }}>Status</th>
                  <th style={{ padding: '14px 18px', textAlign: 'left', fontSize: 12, fontWeight: 600 }}>Assigned Advisor</th>
                  <th style={{ padding: '14px 18px', textAlign: 'left', fontSize: 12, fontWeight: 600 }}>Latest Activity</th>
                  <th style={{ padding: '14px 18px', textAlign: 'center', fontSize: 12, fontWeight: 600 }}>Unread</th>
                  <th style={{ padding: '14px 18px', textAlign: 'right', fontSize: 12, fontWeight: 600 }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {conversations.map(conv => {
                  const cfg = STATUS_CONFIG[conv.status] || {
                    label: conv.status,
                    color: '#6b7280',
                    bg: 'rgba(107, 114, 128, 0.1)',
                    dot: '#6b7280',
                  };
                  const initial = (conv.chatName || conv.chatId || 'U').slice(0, 2).toUpperCase();

                  return (
                    <tr
                      key={conv.id}
                      style={{
                        borderTop: '1px solid var(--color-border)',
                        background: conv.unreadCount > 0 ? 'rgba(59, 130, 246, 0.03)' : 'transparent',
                      }}
                    >
                      {/* Contact Info */}
                      <td style={{ padding: '14px 18px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                          <div
                            style={{
                              width: 38,
                              height: 38,
                              borderRadius: '50%',
                              background: 'rgba(59, 130, 246, 0.1)',
                              color: 'var(--color-primary, #3b82f6)',
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              fontWeight: 700,
                              fontSize: 13,
                              flexShrink: 0,
                            }}
                          >
                            {initial}
                          </div>
                          <div>
                            <Link
                              style={{ fontWeight: 600, fontSize: 14, color: 'var(--color-primary)' }}
                              to={`/chats?sessionId=${encodeURIComponent(conv.sessionId)}&chatId=${encodeURIComponent(conv.chatId)}`}
                              title="Open the full chat"
                            >
                              {conv.chatName || conv.chatId}
                            </Link>
                            <div style={{ fontSize: 12, color: 'var(--color-text-secondary)', marginTop: 2 }}>
                              <span style={{ fontFamily: 'monospace' }}>{conv.chatId}</span>
                              {conv.sessionId && (
                                <span style={{ marginLeft: 6, opacity: 0.7 }}>&bull; {conv.sessionId}</span>
                              )}
                            </div>
                          </div>
                        </div>
                      </td>

                      {/* Status Dropdown */}
                      <td style={{ padding: '14px 18px' }}>
                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                          <span
                            style={{
                              width: 8,
                              height: 8,
                              borderRadius: '50%',
                              background: cfg.dot,
                              boxShadow: `0 0 6px ${cfg.dot}`,
                            }}
                          />
                          <select
                            className="input input-xs"
                            value={conv.status}
                            aria-label={`Status of ${conv.chatName || conv.chatId}`}
                            onChange={e => {
                              if (e.target.value !== 'closed') return void handleStatusChange(conv.id, e.target.value);
                              setAskRating(true);
                              setCloseTarget(conv);
                            }}
                            style={{
                              color: cfg.color,
                              fontWeight: 600,
                              background: cfg.bg,
                              borderColor: 'transparent',
                              borderRadius: 6,
                              padding: '2px 8px',
                              cursor: 'pointer',
                            }}
                          >
                            <option value="open">Open</option>
                            <option value="pending">Pending</option>
                            <option value="closed">Closed</option>
                          </select>
                        </div>
                      </td>

                      {/* Assigned Advisor */}
                      <td style={{ padding: '14px 18px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          {conv.assignedTo ? (
                            <span
                              style={{
                                fontSize: 12,
                                fontWeight: 500,
                                background: 'rgba(0,0,0,0.05)',
                                padding: '3px 8px',
                                borderRadius: 6,
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 4,
                              }}
                            >
                              👤 {conv.assignedTo}
                            </span>
                          ) : (
                            <span style={{ fontSize: 12, color: 'var(--color-text-secondary)' }}>Unassigned</span>
                          )}
                          <button
                            className="btn btn-icon btn-ghost btn-xs"
                            title="Reassign conversation"
                            onClick={() => openAssignModal(conv)}
                          >
                            <UserCheck size={14} />
                          </button>
                        </div>
                      </td>

                      {/* Latest Activity / Preview */}
                      <td style={{ padding: '14px 18px', maxWidth: 300 }}>
                        <div
                          style={{
                            fontSize: 13,
                            color: 'var(--color-text)',
                            whiteSpace: 'nowrap',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                          }}
                          title={conv.lastMessagePreview || ''}
                        >
                          {conv.lastMessagePreview || <span style={{ opacity: 0.5 }}>— No messages —</span>}
                        </div>
                        {conv.lastMessageAt && (
                          <div style={{ fontSize: 11, color: 'var(--color-text-secondary)', marginTop: 3 }}>
                            {new Date(conv.lastMessageAt).toLocaleString()}
                          </div>
                        )}
                      </td>

                      {/* Unread Count */}
                      <td style={{ padding: '14px 18px', textAlign: 'center' }}>
                        {conv.unreadCount > 0 ? (
                          <span
                            style={{
                              padding: '2px 8px',
                              borderRadius: 12,
                              background: '#ef4444',
                              color: '#fff',
                              fontSize: 11,
                              fontWeight: 700,
                            }}
                          >
                            {conv.unreadCount} new
                          </span>
                        ) : (
                          <span style={{ fontSize: 12, color: 'var(--color-text-secondary)' }}>0</span>
                        )}
                      </td>

                      {/* Actions */}
                      <td style={{ padding: '14px 18px', textAlign: 'right' }}>
                        <div style={{ display: 'inline-flex', gap: 6 }}>
                          <button
                            className="btn btn-primary btn-xs"
                            onClick={() =>
                              navigate(
                                `/chats?sessionId=${encodeURIComponent(conv.sessionId)}&chatId=${encodeURIComponent(
                                  conv.chatId
                                )}`
                              )
                            }
                            style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
                          >
                            <Eye size={13} /> Chat
                          </button>
                          {conv.unreadCount > 0 && (
                            <button
                              className="btn btn-secondary btn-xs"
                              title="Mark conversation as read"
                              onClick={() => void handleMarkRead(conv.id)}
                            >
                              <CheckCheck size={13} />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {hasMore && (
            <div style={{ padding: 14, textAlign: 'center', borderTop: '1px solid var(--color-border)' }}>
              <button
                className="btn btn-secondary btn-sm"
                onClick={() => void handleLoadMore()}
                disabled={loadingMore}
              >
                {loadingMore ? 'Loading…' : 'Load more'}
              </button>
            </div>
          )}
        </div>
      )}

      {closeTarget && (
        <Modal title={`Close chat: ${closeTarget.chatName || closeTarget.chatId}`} onClose={() => setCloseTarget(null)}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            {!isGroup(closeTarget) && (
              <label style={{ display: 'flex', alignItems: 'flex-start', gap: 8, fontSize: 14 }}>
                <input type="checkbox" checked={askRating} onChange={e => setAskRating(e.target.checked)} />
                <span>
                  Send the customer a message asking for a 1–5 rating
                  <span style={{ display: 'block', fontSize: 12, color: 'var(--color-text-secondary)' }}>
                    Sent at most once in 30 days per chat, and never to people who opted out. The chat opens again when the
                    customer writes.
                  </span>
                </span>
              </label>
            )}
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <button className="btn btn-secondary" onClick={() => setCloseTarget(null)}>
                {t('common.cancel', 'Cancel')}
              </button>
              <button className="btn btn-primary" onClick={confirmClose}>
                Close chat
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/* ASSIGN ADVISOR MODAL (Replaces window.prompt) */}
      {assignTarget && (
        <Modal
          title={`Assign Conversation: ${assignTarget.chatName || assignTarget.chatId}`}
          onClose={() => setAssignTarget(null)}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 500 }}>
              Advisor or team name
              <input
                className="input"
                placeholder="e.g. Inbound Sales Tier 1"
                list="advisor-names"
                value={selectedAgentName}
                onChange={e => setSelectedAgentName(e.target.value)}
              />
              <datalist id="advisor-names">
                {advisors.map(name => (
                  <option key={name} value={name} />
                ))}
              </datalist>
            </label>

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 8 }}>
              {selectedAgentName && (
                <button
                  type="button"
                  className="btn btn-ghost btn-xs"
                  onClick={() => setSelectedAgentName('')}
                  style={{ color: 'var(--color-danger)' }}
                >
                  Clear Assignment
                </button>
              )}
              <div style={{ display: 'flex', gap: 8, marginLeft: 'auto' }}>
                <button className="btn btn-secondary" onClick={() => setAssignTarget(null)} disabled={isAssigning}>
                  {t('common.cancel', 'Cancel')}
                </button>
                <button className="btn btn-primary" onClick={handleSaveAssignment} disabled={isAssigning}>
                  {isAssigning ? 'Saving...' : 'Confirm Assignment'}
                </button>
              </div>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
