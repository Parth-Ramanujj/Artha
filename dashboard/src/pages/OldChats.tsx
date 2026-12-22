import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, History, Loader2, Paperclip, Search, Trash2, Upload } from 'lucide-react';
import { PageHeader } from '../components/PageHeader';
import { useToast } from '../components/Toast';
import { chatArchiveApi, type ChatArchive, type ChatArchiveMessage } from '../services/api';
import './OldChats.css';

const DATE_FMT = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const TIME_FMT = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false });

function formatDay(iso: string | null): string {
  if (!iso) return 'Unknown date';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? 'Unknown date' : DATE_FMT.format(d);
}

function dayKey(iso: string | null): string {
  if (!iso) return 'unknown';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'unknown';
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

function formatTime(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : TIME_FMT.format(d);
}

function cleanPhoneInput(raw: string): string | null {
  const digits = raw.replace(/\D/g, '');
  return digits.length > 0 ? digits : null;
}

export function OldChats() {
  const qc = useQueryClient();
  const toast = useToast();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const messagesPaneRef = useRef<HTMLDivElement | null>(null);
  const pendingScrollAdjustRef = useRef<{ prevHeight: number; prevTop: number } | null>(null);
  const lastScrolledIdRef = useRef<string | null>(null);

  const [search, setSearch] = useState('');
  const [extraItems, setExtraItems] = useState<ChatArchive[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [uploadPct, setUploadPct] = useState(0);
  const [editingPhone, setEditingPhone] = useState(false);
  const [phoneDraft, setPhoneDraft] = useState('');
  const [olderMessages, setOlderMessages] = useState<ChatArchiveMessage[]>([]);
  const [olderFromOverride, setOlderFromOverride] = useState<number | null | undefined>(undefined);
  const [loadingOlder, setLoadingOlder] = useState(false);

  const listQuery = useQuery({
    queryKey: ['chat-archives', 'list', search],
    queryFn: () => chatArchiveApi.list(search, 0),
  });

  const items = useMemo(() => {
    const firstPage = listQuery.data?.items ?? [];
    if (extraItems.length === 0) return firstPage;
    const seen = new Set(firstPage.map(i => i.id));
    return [...firstPage, ...extraItems.filter(i => !seen.has(i.id))];
  }, [listQuery.data, extraItems]);

  const total = listQuery.data?.total ?? 0;
  const selected = useMemo(() => items.find(i => i.id === selectedId) ?? null, [items, selectedId]);

  const messagesQuery = useQuery({
    queryKey: ['chat-archives', 'messages', selectedId],
    queryFn: () => chatArchiveApi.messages(selectedId!),
    enabled: !!selectedId,
  });

  const allMessages = useMemo(() => {
    const latest = messagesQuery.data?.messages ?? [];
    if (olderMessages.length === 0) return latest;
    const seen = new Set(latest.map(m => m.seq));
    return [...olderMessages.filter(m => !seen.has(m.seq)), ...latest];
  }, [olderMessages, messagesQuery.data]);

  const olderFrom = olderFromOverride !== undefined ? olderFromOverride : (messagesQuery.data?.olderFrom ?? null);

  useEffect(() => {
    setOlderMessages([]);
    setOlderFromOverride(undefined);
    setEditingPhone(false);
    lastScrolledIdRef.current = null;
  }, [selectedId]);

  useLayoutEffect(() => {
    const pane = messagesPaneRef.current;
    if (!pane || !selectedId) return;

    if (pendingScrollAdjustRef.current) {
      const { prevHeight, prevTop } = pendingScrollAdjustRef.current;
      pendingScrollAdjustRef.current = null;
      pane.scrollTop = pane.scrollHeight - prevHeight + prevTop;
      return;
    }

    if (messagesQuery.isSuccess && lastScrolledIdRef.current !== selectedId) {
      pane.scrollTop = pane.scrollHeight;
      lastScrolledIdRef.current = selectedId;
    }
  }, [selectedId, messagesQuery.isSuccess, allMessages.length]);

  const uploadMutation = useMutation({
    mutationFn: (file: File) => {
      setUploadPct(0);
      return chatArchiveApi.upload(file, setUploadPct);
    },
    onSuccess: created => {
      setExtraItems([]);
      void qc.invalidateQueries({ queryKey: ['chat-archives', 'list'] });
      setSelectedId(created.id);
      toast.success(
        'Chat imported',
        created.importedChats && created.importedChats > 1
          ? `${created.importedChats} chats from the Excel file`
          : `${created.chatName} (${created.messageCount} messages)`,
      );
    },
    onError: err => {
      toast.error('Import failed', err instanceof Error ? err.message : 'Could not import chat');
    },
  });

  const updateMutation = useMutation({
    mutationFn: (args: { id: string; body: { myName?: string | null; phone?: string | null } }) =>
      chatArchiveApi.update(args.id, args.body),
    onSuccess: updated => {
      setExtraItems(prev => prev.map(i => (i.id === updated.id ? updated : i)));
      void qc.invalidateQueries({ queryKey: ['chat-archives', 'list'] });
      setEditingPhone(false);
    },
    onError: err => {
      toast.error('Update failed', err instanceof Error ? err.message : 'Could not update chat');
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => chatArchiveApi.remove(id),
    onSuccess: (_, id) => {
      setExtraItems(prev => prev.filter(i => i.id !== id));
      if (selectedId === id) setSelectedId(null);
      void qc.invalidateQueries({ queryKey: ['chat-archives', 'list'] });
      toast.success('Old chat deleted');
    },
    onError: err => {
      toast.error('Delete failed', err instanceof Error ? err.message : 'Could not delete chat');
    },
  });

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) uploadMutation.mutate(file);
  };

  const handleLoadMoreChats = async () => {
    try {
      const next = await chatArchiveApi.list(search, items.length);
      setExtraItems(prev => [...prev, ...next.items]);
    } catch (err) {
      toast.error('Could not load more chats', err instanceof Error ? err.message : 'Request failed');
    }
  };

  const handleLoadOlder = async () => {
    if (!selectedId || olderFrom === null || loadingOlder) return;
    setLoadingOlder(true);
    try {
      const pane = messagesPaneRef.current;
      if (pane) {
        pendingScrollAdjustRef.current = { prevHeight: pane.scrollHeight, prevTop: pane.scrollTop };
      }
      const res = await chatArchiveApi.messages(selectedId, olderFrom);
      setOlderMessages(prev => [...res.messages, ...prev]);
      setOlderFromOverride(res.olderFrom);
    } catch (err) {
      pendingScrollAdjustRef.current = null;
      toast.error('Could not load older messages', err instanceof Error ? err.message : 'Request failed');
    } finally {
      setLoadingOlder(false);
    }
  };

  const handleSavePhone = () => {
    if (!selected) return;
    updateMutation.mutate({ id: selected.id, body: { phone: cleanPhoneInput(phoneDraft) } });
  };

  const handleDelete = () => {
    if (!selected) return;
    if (!window.confirm('Delete this old chat? This cannot be undone.')) return;
    deleteMutation.mutate(selected.id);
  };

  const showAuthorAboveLeft = (selected?.authors.length ?? 0) > 2;

  return (
    <div className="old-chats-page">
      <PageHeader
        title="Old chats"
        subtitle="Chats exported from the WhatsApp phone app, or Artha's Excel export"
        icon={<History size={24} />}
        actions={
          <>
            <input
              ref={fileInputRef}
              type="file"
              accept=".txt,.zip,.xlsx,text/plain,application/zip,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              className="oc-file-input"
              aria-label="Import WhatsApp chat file"
              onChange={handleFileChange}
            />
            <button
              type="button"
              className="btn btn-primary"
              disabled={uploadMutation.isPending}
              onClick={() => fileInputRef.current?.click()}
            >
              {uploadMutation.isPending ? <Loader2 size={16} className="animate-spin" /> : <Upload size={16} />}
              {uploadMutation.isPending ? 'Importing...' : 'Import chat'}
            </button>
          </>
        }
      />

      {uploadMutation.isPending && (
        <div className="oc-progress" role="status" aria-live="polite">
          <div className="oc-progress-label">
            {uploadPct < 100 ? `Uploading… ${uploadPct}%` : 'Reading and saving chats… large files can take a minute'}
          </div>
          <div
            className={`oc-progress-track${uploadPct >= 100 ? ' is-working' : ''}`}
            role="progressbar"
            aria-label="Import progress"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={uploadPct < 100 ? uploadPct : undefined}
          >
            <div className="oc-progress-fill" style={uploadPct < 100 ? { width: `${uploadPct}%` } : undefined} />
          </div>
        </div>
      )}

      <p className="oc-help">
        On the phone: open a chat → ⋮ → More → Export chat → Without media. Then import the file here. One chat per
        file. You can also import the Excel file from Sessions → "Export chats (Excel)": each number becomes its own
        chat.
      </p>

      <div className={`oc-layout${selected ? ' has-selection' : ''}`}>
        <aside className="oc-sidebar" aria-label="Imported chats">
          <div className="oc-search-wrap">
            <div className="oc-search-box">
              <Search size={16} />
              <input
                type="search"
                value={search}
                onChange={e => {
                  setSearch(e.target.value);
                  setExtraItems([]);
                }}
                placeholder="Search by name or number..."
                aria-label="Search old chats"
              />
            </div>
          </div>

          <div className="oc-list">
            {listQuery.isLoading ? (
              <div className="oc-empty">
                <Loader2 size={20} className="animate-spin" />
                <span>Loading old chats...</span>
              </div>
            ) : listQuery.isError ? (
              <div className="oc-empty" role="alert">
                <span>Could not load old chats.</span>
              </div>
            ) : items.length === 0 ? (
              <div className="oc-empty">
                <span>
                  {search.trim() ? 'No matching old chats.' : 'No old chats yet. Import a chat exported from WhatsApp.'}
                </span>
              </div>
            ) : (
              <>
                {items.map(chat => (
                  <button
                    key={chat.id}
                    type="button"
                    className={`oc-chat-item${chat.id === selectedId ? ' active' : ''}`}
                    onClick={() => setSelectedId(chat.id)}
                  >
                    <div className="oc-chat-top">
                      <span className="oc-chat-name">{chat.chatName}</span>
                      <span className="oc-chat-date">{chat.lastAt ? formatDay(chat.lastAt) : ''}</span>
                    </div>
                    <div className="oc-chat-bottom">
                      <span className="oc-chat-phone">{chat.phone ? `+${chat.phone}` : 'No number'}</span>
                      <span className="oc-chat-count">{chat.messageCount} msgs</span>
                    </div>
                  </button>
                ))}
                {items.length < total && (
                  <button type="button" className="oc-load-more-chats" onClick={() => void handleLoadMoreChats()}>
                    Load more ({total - items.length} left)
                  </button>
                )}
              </>
            )}
          </div>
        </aside>

        <section className="oc-room" aria-label="Chat messages">
          {!selected ? (
            <div className="oc-placeholder">
              <History size={48} className="oc-placeholder-icon" />
              <h2>Select an old chat</h2>
              <p>Pick an imported chat on the left to read its messages, or import a new export above.</p>
            </div>
          ) : (
            <div className="oc-room-inner">
              <div className="oc-room-header">
                <button
                  type="button"
                  className="oc-back-btn"
                  aria-label="Back to chat list"
                  onClick={() => setSelectedId(null)}
                >
                  <ArrowLeft size={18} />
                </button>

                <div className="oc-room-title">
                  <h3>{selected.chatName}</h3>
                  {editingPhone ? (
                    <div className="oc-phone-edit">
                      <input
                        type="text"
                        value={phoneDraft}
                        onChange={e => setPhoneDraft(e.target.value)}
                        placeholder="e.g. 919876543210"
                        aria-label="Contact phone number"
                        onKeyDown={e => {
                          if (e.key === 'Enter') handleSavePhone();
                          if (e.key === 'Escape') setEditingPhone(false);
                        }}
                      />
                      <button
                        type="button"
                        className="btn btn-primary oc-btn-sm"
                        disabled={updateMutation.isPending}
                        onClick={handleSavePhone}
                      >
                        Save
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary oc-btn-sm"
                        onClick={() => setEditingPhone(false)}
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      className="oc-phone-btn"
                      onClick={() => {
                        setPhoneDraft(selected.phone ?? '');
                        setEditingPhone(true);
                      }}
                    >
                      {selected.phone ? `+${selected.phone}` : 'Add number'}
                    </button>
                  )}
                </div>

                <div className="oc-room-actions">
                  <label className="oc-iam-label">
                    <span>I am:</span>
                    <select
                      className="oc-iam-select"
                      value={selected.myName ?? ''}
                      aria-label="I am"
                      disabled={updateMutation.isPending}
                      onChange={e =>
                        updateMutation.mutate({
                          id: selected.id,
                          body: { myName: e.target.value || null },
                        })
                      }
                    >
                      <option value="">-- Choose --</option>
                      {selected.authors.map(author => (
                        <option key={author} value={author}>
                          {author}
                        </option>
                      ))}
                    </select>
                  </label>

                  <button
                    type="button"
                    className="oc-delete-btn"
                    disabled={deleteMutation.isPending}
                    onClick={handleDelete}
                    title="Delete old chat"
                  >
                    <Trash2 size={16} />
                    <span>Delete</span>
                  </button>
                </div>
              </div>

              {selected.myName === null && selected.authors.length > 0 && (
                <div className="oc-hint">Choose who you are in &apos;I am&apos; to put your messages on the right.</div>
              )}

              <div className="oc-messages" ref={messagesPaneRef}>
                {olderFrom !== null && (
                  <div className="oc-older-wrap">
                    <button
                      type="button"
                      className="btn btn-secondary oc-older-btn"
                      disabled={loadingOlder}
                      onClick={() => void handleLoadOlder()}
                    >
                      {loadingOlder ? 'Loading...' : 'Load older messages'}
                    </button>
                  </div>
                )}

                {messagesQuery.isLoading ? (
                  <div className="oc-empty">
                    <Loader2 size={20} className="animate-spin" />
                    <span>Loading messages...</span>
                  </div>
                ) : messagesQuery.isError ? (
                  <div className="oc-empty" role="alert">
                    <span>Could not load messages.</span>
                  </div>
                ) : (
                  allMessages.map((msg, idx) => {
                    const prev = idx > 0 ? allMessages[idx - 1] : null;
                    const showDay = !prev || dayKey(prev.sentAt) !== dayKey(msg.sentAt);
                    const isMine = !msg.isSystem && !!selected.myName && msg.author === selected.myName;

                    return (
                      <div key={msg.seq} className="oc-msg-group">
                        {showDay && (
                          <div className="oc-day-divider">
                            <span>{formatDay(msg.sentAt)}</span>
                          </div>
                        )}
                        {msg.isSystem ? (
                          <div className="oc-system-row">
                            <span className="oc-system-pill">{msg.body}</span>
                          </div>
                        ) : (
                          <div className={`oc-bubble-row ${isMine ? 'outgoing' : 'incoming'}`}>
                            <div className={`oc-bubble ${isMine ? 'outgoing' : 'incoming'}`}>
                              {!isMine && showAuthorAboveLeft && msg.author && (
                                <div className="oc-bubble-author">{msg.author}</div>
                              )}
                              {msg.mediaName && (
                                <div className="oc-media-tag">
                                  <Paperclip size={13} />
                                  <span>{msg.mediaName} (file not imported)</span>
                                </div>
                              )}
                              <div className="oc-bubble-body">{msg.body}</div>
                              {msg.sentAt && <div className="oc-bubble-time">{formatTime(msg.sentAt)}</div>}
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
