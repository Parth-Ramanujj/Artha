import { useState, useEffect, useRef, useMemo, type ChangeEvent } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Send, CheckCircle, XCircle, Loader2, Upload, X, Plus } from 'lucide-react';
import {
  messageApi,
  contactApi,
  messageStudioApi,
  type SendMediaPayload,
  type MessageResponse,
  type BatchStatus,
  type BatchStatusResponse,
} from '../services/api';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { useRole } from '../hooks/useRole';
import { useSessionsQuery, useSessionGroupsQuery, useTemplatesQuery } from '../hooks/queries';
import { parseBulkRecipients, BULK_MAX_RECIPIENTS } from '../utils/bulkRecipients';
import { PageHeader } from '../components/PageHeader';
import { PastBulkSends } from '../components/PastBulkSends';
import { CampaignTemplatePicker, type CampaignMetaTemplate } from '../components/CampaignTemplatePicker';
import './MessageTester.css';

interface ApiResponse {
  success: boolean;
  messageId?: string;
  /** Bulk sends return 202 + a batch instead of a messageId; the panel polls its progress. */
  batchId?: string;
  timestamp: string;
  error?: string;
  // The real HTTP status, carried on the Error by `request()` in services/api.ts. Absent when no
  // request was made (the recipient pre-check below short-circuits) — the panel then shows the
  // outcome without a code rather than inventing one.
  status?: number;
  /** How the send differed from what was asked, e.g. a big video that went as a document. */
  note?: string;
}

const messageTypes = [
  'text',
  'template',
  'image',
  'video',
  'audio',
  'document',
  'location',
  'contact',
  'sticker',
  'poll',
  'forward',
  'bulk',
] as const;

// The types that share the media upload/URL block (base64 XOR url + mimetype).
const mediaMessageTypes: readonly string[] = ['image', 'video', 'audio', 'document', 'sticker'];

// Hint the native file picker at the right category (documents accept anything).
const mediaAccept: Record<(typeof messageTypes)[number], string> = {
  text: '*/*',
  template: '*/*',
  image: 'image/*',
  video: 'video/*',
  audio: 'audio/*',
  document: '*/*',
  location: '*/*',
  contact: '*/*',
  sticker: 'image/*',
  poll: '*/*',
  forward: '*/*',
  bulk: '*/*',
};

// Fallback MIME for when the browser leaves File.type empty (some extensions). The backend requires a
// mimetype on every base64 send, so default by the selected message category.
const fallbackMime: Record<(typeof messageTypes)[number], string> = {
  text: 'text/plain',
  template: 'text/plain',
  image: 'image/jpeg',
  video: 'video/mp4',
  audio: 'audio/mpeg',
  document: 'application/octet-stream',
  location: 'application/octet-stream',
  contact: 'application/octet-stream',
  sticker: 'image/webp',
  poll: 'application/octet-stream',
  forward: 'application/octet-stream',
  bulk: 'application/octet-stream',
};

// Client pre-check before base64-encoding an upload. Aligned with the default request-body limit: base64
// inflates ~1.33x, so ~18 MiB raw stays under the 25 MiB BODY_SIZE_LIMIT and lets the backend reject with a
// clear 413 instead of the tab OOMing on a multi-hundred-MB pick before the request is even sent. The
// backend's MEDIA_DOWNLOAD_MAX_BYTES (default 50 MiB) stays authoritative for URL sends (fetched server-side).
const MEDIA_UPLOAD_MAX_BYTES = 18 * 1024 * 1024;
// Bigger image/video/audio/document picks go as a multipart upload (send-file), up to WhatsApp's 100 MB.
const FILE_UPLOAD_MAX_MB = 100;
const MAX_UPLOAD_MB_KEY = 'messageTester.maxUploadMb';
// Meta's own video/audio cap on official numbers; bigger ones are sent as a document by the server.
const OFFICIAL_VIDEO_MAX_BYTES = 16 * 1024 * 1024;
const clampMb = (n: number) => (Number.isFinite(n) ? Math.min(FILE_UPLOAD_MAX_MB, Math.max(1, Math.round(n))) : FILE_UPLOAD_MAX_MB);

// Batch statuses that stop the progress polling (mirrors the backend BatchStatus enum).
const TERMINAL_BATCH_STATUSES: readonly BatchStatus[] = ['completed', 'cancelled', 'failed'];

export function MessageTester() {
  const { t } = useTranslation();
  useDocumentTitle(t('messageTester.title'));
  const { canWrite } = useRole();
  const { data: allSessions = [], isLoading: loadingSessions } = useSessionsQuery();
  const sessions = allSessions.filter(s => s.status === 'ready');
  const [session, setSession] = useState('');
  const [recipient, setRecipient] = useState('');
  const [recipientType, setRecipientType] = useState<'personal' | 'group'>('personal');
  const [selectedGroup, setSelectedGroup] = useState('');
  const [messageType, setMessageType] = useState<(typeof messageTypes)[number]>('text');
  const [content, setContent] = useState('');
  const [mediaUrl, setMediaUrl] = useState('');
  // A locally-picked media file, read as raw base64 (the engine contract — NOT a data: URI). Mutually
  // exclusive with mediaUrl: picking a file clears the URL field; typing a URL drops the file.
  // `file` is set instead of `base64` for a pick too big for the JSON body; it is uploaded as multipart.
  const [mediaFile, setMediaFile] = useState<{ base64: string; mimetype: string; filename: string; file?: File } | null>(
    null,
  );
  // The largest file this person lets themselves pick (MB), kept in this browser.
  const [maxUploadMb, setMaxUploadMb] = useState(() => clampMb(Number(localStorage.getItem(MAX_UPLOAD_MB_KEY) ?? FILE_UPLOAD_MAX_MB)));
  const fileInputRef = useRef<HTMLInputElement>(null);
  // Monotonic token invalidating an in-flight FileReader: a second pick, a URL edit, a removal,
  // or an unmount before `onload` fires must win over the late-arriving bytes — otherwise the
  // slower read overwrites the newer state (and re-clears a URL the user just typed).
  const mediaReadSeq = useRef(0);
  const clearMediaFile = () => {
    mediaReadSeq.current += 1;
    setMediaFile(null);
  };
  useEffect(() => {
    return () => {
      mediaReadSeq.current += 1;
    };
  }, []);
  // Per-type fields for the non-media types; text/media keep using `content`/`mediaUrl` above.
  const [latitude, setLatitude] = useState('');
  const [longitude, setLongitude] = useState('');
  const [locationDescription, setLocationDescription] = useState('');
  const [locationAddress, setLocationAddress] = useState('');
  const [contactName, setContactName] = useState('');
  const [contactNumber, setContactNumber] = useState('');
  const [pollQuestion, setPollQuestion] = useState('');
  // WhatsApp caps polls at 2..12 options; rows are trimmed and empty ones dropped at send time.
  const [pollOptions, setPollOptions] = useState<string[]>(['', '']);
  const [allowMultipleAnswers, setAllowMultipleAnswers] = useState(false);
  const [forwardFrom, setForwardFrom] = useState('');
  const [forwardTo, setForwardTo] = useState('');
  const [forwardMessageId, setForwardMessageId] = useState('');
  const [bulkRecipients, setBulkRecipients] = useState('');
  const [bulkDelay, setBulkDelay] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [response, setResponse] = useState<ApiResponse | null>(null);
  // Live bulk-batch progress, polled every ~2s while the batch runs (see startBatchPolling).
  const [batchStatus, setBatchStatus] = useState<BatchStatusResponse | null>(null);
  const [batchCancelling, setBatchCancelling] = useState(false);
  const [batchError, setBatchError] = useState<string | null>(null);
  const batchPollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  // The session a running batch belongs to: the user may switch the selector mid-batch, and
  // poll/cancel must keep addressing the session the batch was created on.
  const batchSessionRef = useRef('');

  const [selectedTemplateId, setSelectedTemplateId] = useState('');
  const [templateVars, setTemplateVars] = useState<Record<string, string>>({});
  const { data: templates = [], isLoading: loadingTemplates } = useTemplatesQuery(session, messageType === 'template' && !!session);

  // Official numbers can also send a template Meta approved, which is the only way to reach someone who has
  // not written in the last 24 hours.
  const officialNumber = sessions.find(s => s.id === session)?.engineType === 'cloud-api';
  const [metaTemplate, setMetaTemplate] = useState<CampaignMetaTemplate | null>(null);
  const [metaTemplateChosen, setMetaTemplateChosen] = useState(false);
  const [templateName, setTemplateName] = useState('');
  const usesMetaTemplate = officialNumber && metaTemplateChosen;

  const activeTemplate = templates.find(t => t.id === selectedTemplateId) || templates[0];
  const templatePlaceholders = useMemo(() => {
    if (!activeTemplate) return [];
    const source = [activeTemplate.header, activeTemplate.body, activeTemplate.footer].filter(Boolean).join('\n');
    return Array.from(new Set(Array.from(source.matchAll(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g), m => m[1]))).sort();
  }, [activeTemplate]);

  const renderedTemplatePreview = useMemo(() => {
    if (!activeTemplate) return '';
    return [activeTemplate.header, activeTemplate.body, activeTemplate.footer]
      .filter(Boolean)
      .join('\n\n')
      .replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (_m, key: string) => templateVars[key] || `{{${key}}}`);
  }, [activeTemplate, templateVars]);

  const { data: groups = [], isLoading: loadingGroups } = useSessionGroupsQuery(session, recipientType === 'group');

  useEffect(() => {
    if (sessions.length > 0 && !session) {
      setSession(sessions[0].id);
    }
  }, [sessions, session]);

  // Clear the group selection when the session changes so a stale group id from the previous session
  // can't be sent to; the effect below then re-seeds groups[0].id once the new session's groups load.
  useEffect(() => {
    setSelectedGroup('');
  }, [session]);

  useEffect(() => {
    if (groups.length > 0 && !selectedGroup) {
      setSelectedGroup(groups[0].id);
    }
    if (recipientType !== 'group') {
      setSelectedGroup('');
    }
  }, [groups, selectedGroup, recipientType]);

  const stopBatchPolling = () => {
    if (batchPollRef.current) {
      clearInterval(batchPollRef.current);
      batchPollRef.current = null;
    }
  };

  // Stop polling on unmount; the batch itself keeps running server-side regardless.
  useEffect(() => stopBatchPolling, []);

  const startBatchPolling = (batchSessionId: string, batchId: string) => {
    stopBatchPolling();
    batchPollRef.current = setInterval(async () => {
      try {
        const status = await messageApi.getBatchStatus(batchSessionId, batchId);
        setBatchStatus(status);
        if (TERMINAL_BATCH_STATUSES.includes(status.status)) stopBatchPolling();
      } catch {
        // A transient poll failure (network blip, backend restart) must not kill progress tracking.
      }
    }, 2000);
  };

  const watchBatch = (batchSessionId: string, batch: BatchStatusResponse) => {
    batchSessionRef.current = batchSessionId;
    setBatchError(null);
    setResponse({ success: true, timestamp: new Date().toISOString(), batchId: batch.batchId });
    setBatchStatus(batch);
    startBatchPolling(batchSessionId, batch.batchId);
  };

  const handleCancelBatch = async () => {
    if (!batchStatus || !batchSessionRef.current) return;
    setBatchCancelling(true);
    setBatchError(null);
    try {
      const status = await messageApi.cancelBatch(batchSessionRef.current, batchStatus.batchId);
      setBatchStatus(prev => (prev ? { ...prev, ...status } : prev));
      stopBatchPolling();
    } catch (err) {
      setBatchError(err instanceof Error ? err.message : t('messageTester.sendFailed'));
    } finally {
      setBatchCancelling(false);
    }
  };

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = ''; // allow re-picking the same file after it's removed
    if (!file) return;
    // Reject before base64-encoding so an oversized pick surfaces a clear error instead of OOMing the tab
    // (the backend 413 cap only applies after the whole body is uploaded).
    const asUpload = messageType !== 'sticker' && file.size > MEDIA_UPLOAD_MAX_BYTES;
    const maxMb = messageType === 'sticker' ? MEDIA_UPLOAD_MAX_BYTES / 1024 / 1024 : maxUploadMb;
    if (file.size > maxMb * 1024 * 1024) {
      setResponse({
        success: false,
        timestamp: new Date().toISOString(),
        error: t('messageTester.fileTooLarge', { max: maxMb }),
      });
      return;
    }
    const myRead = ++mediaReadSeq.current;
    if (asUpload) {
      // Not read into memory as base64: the browser streams it when it is sent.
      setMediaFile({ base64: '', mimetype: file.type || fallbackMime[messageType], filename: file.name, file });
      setMediaUrl('');
      if (messageType === 'document') setContent(file.name);
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      // A newer pick, a URL edit, a removal, or an unmount since the read started supersedes
      // these bytes — drop them.
      if (mediaReadSeq.current !== myRead) return;
      const dataUrl = reader.result;
      if (typeof dataUrl !== 'string') return;
      // readAsDataURL yields "data:<mime>;base64,<payload>"; the engine expects raw base64, so strip the prefix.
      const base64 = dataUrl.split(',')[1] ?? '';
      if (!base64) return;
      setMediaFile({ base64, mimetype: file.type || fallbackMime[messageType], filename: file.name });
      setMediaUrl('');
      if (messageType === 'document') setContent(file.name);
    };
    reader.onerror = () => {
      if (mediaReadSeq.current !== myRead) return;
      setResponse({ success: false, timestamp: new Date().toISOString(), error: t('messageTester.fileReadError') });
    };
    reader.readAsDataURL(file);
  };

  const isMediaMessageType = mediaMessageTypes.includes(messageType);
  const bulkRecipientList = parseBulkRecipients(bulkRecipients);
  const pollOptionsFilled = pollOptions.map(o => o.trim()).filter(o => o.length > 0);
  const lat = parseFloat(latitude);
  const lng = parseFloat(longitude);
  const delayMs = bulkDelay.trim() === '' ? undefined : parseInt(bulkDelay, 10);

  // Per-type required-field validation for the newer types; text/media keep their original behavior
  // (the backend stays the authoritative validator either way).
  let formValid = true;
  if (messageType === 'location') {
    formValid = !Number.isNaN(lat) && !Number.isNaN(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180;
  } else if (messageType === 'contact') {
    formValid = contactName.trim().length > 0 && contactNumber.trim().length > 0;
  } else if (messageType === 'sticker') {
    formValid = !!mediaFile || mediaUrl.trim().length > 0;
  } else if (messageType === 'poll') {
    formValid = pollQuestion.trim().length > 0 && pollOptionsFilled.length >= 2;
  } else if (messageType === 'forward') {
    formValid = forwardTo.trim().length > 0 && forwardMessageId.trim().length > 0;
  } else if (messageType === 'bulk') {
    formValid =
      content.trim().length > 0 &&
      bulkRecipientList.length > 0 &&
      bulkRecipientList.length <= BULK_MAX_RECIPIENTS &&
      (delayMs === undefined || (!Number.isNaN(delayMs) && delayMs >= 1000 && delayMs <= 60000));
  } else if (messageType === 'template') {
    formValid = usesMetaTemplate ? !!metaTemplate && recipientType === 'personal' : !!activeTemplate;
  }

  const isSendDisabled =
    !canWrite ||
    isLoading ||
    !session ||
    !formValid ||
    (messageType !== 'bulk' && (recipientType === 'group' ? !selectedGroup : !recipient));

  const handleSend = async () => {
    const targetId = recipientType === 'group' ? selectedGroup : recipient;
    if (!session || (messageType !== 'bulk' && !targetId)) return;
    setIsLoading(true);
    setResponse(null);
    // An earlier batch keeps running server-side, but its polling must not overwrite this response.
    stopBatchPolling();
    setBatchStatus(null);
    setBatchError(null);

    try {
      // For a personal recipient, let the engine resolve the number to its canonical chat id rather
      // than hand-building an engine-specific JID here (#265) — also surfaces unregistered numbers.
      // Bulk carries its own recipient list, so the shared selector's target is not resolved there.
      let chatId = targetId;
      if (messageType !== 'bulk' && recipientType !== 'group') {
        const resolved = await contactApi.checkNumber(session, targetId.replace(/[^0-9]/g, ''));
        if (!resolved.exists || !resolved.whatsappId) {
          setResponse({
            success: false,
            timestamp: new Date().toISOString(),
            error: t('messageTester.notOnWhatsApp'),
          });
          return;
        }
        chatId = resolved.whatsappId;
      }

      // Bulk is a batch, not a single send: 202 + batchId, then poll progress until terminal.
      if (messageType === 'bulk') {
        const batch = await messageApi.sendBulk(session, {
          messages: bulkRecipientList.map(recipientChatId => ({
            chatId: recipientChatId,
            type: 'text' as const,
            content: { text: content },
          })),
          ...(delayMs !== undefined ? { options: { delayBetweenMessages: delayMs } } : {}),
        });
        watchBatch(session, {
          batchId: batch.batchId,
          status: 'pending',
          progress: { total: batch.totalMessages, sent: 0, failed: 0, pending: batch.totalMessages, cancelled: 0 },
        });
        return;
      }

      let result: MessageResponse;
      switch (messageType) {
        case 'text':
          result = await messageApi.sendText(session, chatId, content);
          break;
        case 'template': {
          if (usesMetaTemplate) {
            const sent = await messageStudioApi.sendTemplate({
              sessionId: session,
              phone: chatId.split('@')[0],
              ...(templateName.trim() ? { contactName: templateName.trim() } : {}),
              metaTemplate: metaTemplate!,
            });
            result = { messageId: sent.messageId, timestamp: Math.floor(Date.now() / 1000) };
            break;
          }
          if (!activeTemplate) throw new Error('No template selected');
          result = await messageApi.sendTemplate(session, {
            chatId,
            templateId: activeTemplate.id,
            templateName: activeTemplate.name,
            vars: templateVars,
          });
          break;
        }
        case 'image':
        case 'video':
        case 'audio':
        case 'document': {
          if (mediaFile?.file) {
            const named = messageType === 'document' && content ? new File([mediaFile.file], content, { type: mediaFile.mimetype }) : mediaFile.file;
            result = await messageApi.sendFile(session, chatId, named, messageType === 'document' ? undefined : content || undefined);
            break;
          }
          // sendMedia unifies URL and base64 (local file) sends; base64 wins when a file is picked. The
          // backend accepts url XOR base64 and requires a mimetype for base64 (always provided here).
          const payload: SendMediaPayload = mediaFile
            ? { base64: mediaFile.base64, mimetype: mediaFile.mimetype }
            : { url: mediaUrl };
          if ((messageType === 'image' || messageType === 'video') && content) payload.caption = content;
          if (messageType === 'document' && content) payload.filename = content;
          result = await messageApi.sendMedia(session, chatId, messageType, payload);
          break;
        }
        case 'sticker': {
          const payload: SendMediaPayload = mediaFile
            ? { base64: mediaFile.base64, mimetype: mediaFile.mimetype }
            : { url: mediaUrl };
          result = await messageApi.sendSticker(session, chatId, payload);
          break;
        }
        case 'location':
          result = await messageApi.sendLocation(session, {
            chatId,
            latitude: lat,
            longitude: lng,
            ...(locationDescription.trim() ? { description: locationDescription.trim() } : {}),
            ...(locationAddress.trim() ? { address: locationAddress.trim() } : {}),
          });
          break;
        case 'contact':
          result = await messageApi.sendContact(session, {
            chatId,
            contactName: contactName.trim(),
            contactNumber: contactNumber.trim(),
          });
          break;
        case 'poll':
          result = await messageApi.sendPoll(session, {
            chatId,
            name: pollQuestion.trim(),
            options: pollOptionsFilled,
            ...(allowMultipleAnswers ? { allowMultipleAnswers: true } : {}),
          });
          break;
        case 'forward': {
          // toChatId passes through as-is when it is a full chat ID; a bare number is resolved
          // through the same check-number flow as the main recipient.
          let toChatId = forwardTo.trim();
          if (!toChatId.includes('@')) {
            const resolvedTo = await contactApi.checkNumber(session, toChatId.replace(/[^0-9]/g, ''));
            if (!resolvedTo.exists || !resolvedTo.whatsappId) {
              setResponse({
                success: false,
                timestamp: new Date().toISOString(),
                error: t('messageTester.notOnWhatsApp'),
              });
              return;
            }
            toChatId = resolvedTo.whatsappId;
          }
          result = await messageApi.forward(session, {
            // An empty fromChatId defaults to the current (already resolved) recipient.
            fromChatId: forwardFrom.trim() || chatId,
            toChatId,
            messageId: forwardMessageId.trim(),
          });
          break;
        }
        default:
          throw new Error(`Unsupported message type: ${messageType}`);
      }

      setResponse({
        success: !!result.messageId,
        messageId: result.messageId,
        note: result.sentAs && result.sentAs !== messageType ? t('messageTester.sentAsDocument') : undefined,
        timestamp: result.timestamp ? new Date(result.timestamp * 1000).toISOString() : new Date().toISOString(),
      });
    } catch (err) {
      setResponse({
        success: false,
        timestamp: new Date().toISOString(),
        error: err instanceof Error ? err.message : t('messageTester.sendFailed'),
        status: err instanceof Error ? (err as Error & { status?: number }).status : undefined,
      });
    } finally {
      setIsLoading(false);
    }
  };

  const batchPercent =
    batchStatus && batchStatus.progress.total > 0
      ? Math.round(
          ((batchStatus.progress.sent + batchStatus.progress.failed + batchStatus.progress.cancelled) /
            batchStatus.progress.total) *
            100,
        )
      : 0;

  const batchOptedOut = batchStatus?.results?.filter(r => r.error?.code === 'OPTED_OUT').length ?? 0;

  if (loadingSessions) {
    return (
      <div
        className="message-tester"
        style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '400px' }}
      >
        <Loader2 className="animate-spin" size={32} />
      </div>
    );
  }

  return (
    <div className="message-tester">
      <PageHeader title={t('messageTester.title')} subtitle={t('messageTester.subtitle')} />

      <div className="tester-panels">
        <div className="compose-panel">
          <h2 className="eyebrow">{t('messageTester.compose')}</h2>

          <div className="form-group">
            <label htmlFor="mt-session">{t('messageTester.session')}</label>
            <select id="mt-session" value={session} onChange={e => setSession(e.target.value)}>
              {sessions.length === 0 && <option value="">{t('messageTester.noReadySessions')}</option>}
              {sessions.map(s => (
                <option key={s.id} value={s.id}>
                  {s.name} ({s.phone || t('messageTester.sessionOptionPhoneNone')})
                </option>
              ))}
            </select>
          </div>

          {/* Bulk carries its own recipient list, so the single-recipient selector is hidden there. */}
          {messageType !== 'bulk' && (
            <>
              <div className="form-group">
                <label>{t('messageTester.recipientType')}</label>
                <div className="toggle-group" role="group" aria-label={t('messageTester.recipientType')}>
                  <button
                    aria-pressed={recipientType === 'personal'}
                    className={recipientType === 'personal' ? 'active' : ''}
                    onClick={() => setRecipientType('personal')}
                  >
                    {t('messageTester.personal')}
                  </button>
                  <button
                    aria-pressed={recipientType === 'group'}
                    className={recipientType === 'group' ? 'active' : ''}
                    onClick={() => setRecipientType('group')}
                  >
                    {t('messageTester.group')}
                  </button>
                </div>
              </div>

              <div className="form-group">
                <label htmlFor="mt-recipient">
                  {recipientType === 'group' ? t('messageTester.selectGroup') : t('messageTester.recipientPhone')}
                </label>
                {recipientType === 'group' ? (
                  <>
                    <select id="mt-recipient"
                      value={selectedGroup}
                      onChange={e => setSelectedGroup(e.target.value)}
                      disabled={loadingGroups || groups.length === 0}
                    >
                      {loadingGroups && <option value="">{t('messageTester.loadingGroups')}</option>}
                      {!loadingGroups && groups.length === 0 && (
                        <option value="">{t('messageTester.noGroupsFound')}</option>
                      )}
                      {groups.map(g => (
                        <option key={g.id} value={g.id}>
                          {g.name}
                        </option>
                      ))}
                    </select>
                    <span className="hint">{t('messageTester.selectGroupHint')}</span>
                  </>
                ) : (
                  <>
                    <input
                      id="mt-recipient"
                      type="text"
                      value={recipient}
                      onChange={e => setRecipient(e.target.value)}
                      placeholder="+62812345678"
                    />
                    <span className="hint">{t('messageTester.phoneHint')}</span>
                  </>
                )}
              </div>
            </>
          )}

          <div className="form-group">
            <label>{t('messageTester.messageType')}</label>
            <div className="toggle-group toggle-group-wrap" role="group" aria-label={t('messageTester.messageType')}>
              {messageTypes.map(type => (
                <button
                  key={type}
                  aria-pressed={messageType === type}
                  className={messageType === type ? 'active' : ''}
                  onClick={() => {
                    // A picked file's mimetype is bound to the category active at pick time, so dropping the
                    // category would route stale bytes to the wrong send-${type} endpoint — clear it.
                    if (type !== messageType) clearMediaFile();
                    setMessageType(type);
                  }}
                >
                  {t(`messageTester.types.${type}`)}
                </button>
              ))}
            </div>
          </div>

          {messageType === 'text' && (
            <div className="form-group">
              <label htmlFor="mt-content">{t('messageTester.messageContent')}</label>
              <textarea id="mt-content"
                value={content}
                onChange={e => setContent(e.target.value)}
                placeholder={t('messageTester.messagePlaceholder')}
                rows={5}
              />
            </div>
          )}

          {messageType === 'template' && officialNumber && (
            <>
              <CampaignTemplatePicker
                sessionId={session}
                recipientsCount={1}
                onChange={(template, chosen) => {
                  setMetaTemplate(template);
                  setMetaTemplateChosen(chosen);
                }}
              />
              {usesMetaTemplate && (
                <div className="form-group">
                  <label htmlFor="meta-template-name">Their name (fills {'{{name}}'})</label>
                  <input
                    id="meta-template-name"
                    type="text"
                    value={templateName}
                    onChange={e => setTemplateName(e.target.value)}
                    placeholder="Ravi"
                  />
                </div>
              )}
            </>
          )}

          {messageType === 'template' && !usesMetaTemplate && (
            <>
              <div className="form-group">
                <label htmlFor="mt-selectedTemplateId">{t('messageTester.types.template') || 'Template'}</label>
                {loadingTemplates ? (
                  <div className="hint" style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginTop: '0.25rem' }}>
                    <Loader2 className="animate-spin" size={16} /> Loading templates...
                  </div>
                ) : templates.length === 0 ? (
                  <div className="hint" style={{ color: 'var(--text-secondary)', marginTop: '0.25rem' }}>
                    No templates saved for this session. Please create one on the <Link to="/templates" style={{ color: 'var(--primary)' }}>Saved Messages</Link> page first.
                  </div>
                ) : (
                  <select id="mt-selectedTemplateId"
                    value={selectedTemplateId || (activeTemplate?.id ?? '')}
                    onChange={e => {
                      setSelectedTemplateId(e.target.value);
                      setTemplateVars({});
                    }}
                  >
                    {templates.map(tpl => (
                      <option key={tpl.id} value={tpl.id}>
                        {tpl.name}
                      </option>
                    ))}
                  </select>
                )}
              </div>

              {activeTemplate && templatePlaceholders.length > 0 && (
                <div className="form-group">
                  <label>Template Variables ({templatePlaceholders.length})</label>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))', gap: '0.75rem', marginTop: '0.5rem' }}>
                    {templatePlaceholders.map(placeholder => (
                      <div key={placeholder} style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
                        <span style={{ fontSize: '0.75rem', fontWeight: 600, color: 'var(--text-secondary)' }}>
                          {`{{${placeholder}}}`}
                        </span>
                        <input
                          aria-label={`Value for ${placeholder}`}
                          type="text"
                          value={templateVars[placeholder] || ''}
                          onChange={e =>
                            setTemplateVars(prev => ({
                              ...prev,
                              [placeholder]: e.target.value,
                            }))
                          }
                          placeholder={`Value for ${placeholder}`}
                        />
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {activeTemplate && (
                <div className="form-group">
                  <label>Rendered Message Preview</label>
                  <div
                    style={{
                      background: 'var(--bg-secondary, #f8f9fa)',
                      padding: '1rem',
                      borderRadius: '8px',
                      border: '1px solid var(--border)',
                      whiteSpace: 'pre-wrap',
                      fontSize: '0.9rem',
                      color: 'var(--text-primary)',
                      lineHeight: '1.5',
                    }}
                  >
                    {renderedTemplatePreview}
                  </div>
                </div>
              )}
            </>
          )}

          {isMediaMessageType && (
            <>
              <div className="form-group">
                <label htmlFor="mt-mediaUrl">{t('messageTester.mediaUrl')}</label>
                <input id="mt-mediaUrl"
                  type="text"
                  value={mediaUrl}
                  onChange={e => {
                    setMediaUrl(e.target.value);
                    // Typing a URL supersedes the file: drop the picked file AND any read still
                    // in flight (its late onload would otherwise re-clear this URL).
                    mediaReadSeq.current += 1;
                    if (mediaFile) setMediaFile(null);
                  }}
                  placeholder="https://example.com/file.jpg"
                  disabled={!!mediaFile}
                />
              </div>
              <div className="form-group">
                <label>{t('messageTester.uploadFile')}</label>
                {mediaFile ? (
                  <div className="file-selected">
                    <span className="file-name" title={mediaFile.filename}>
                      {mediaFile.filename}
                    </span>
                    <button type="button" className="remove-file-btn" onClick={clearMediaFile}>
                      <X size={14} /> {t('messageTester.removeFile')}
                    </button>
                  </div>
                ) : (
                  <button type="button" className="browse-btn" onClick={() => fileInputRef.current?.click()}>
                    <Upload size={14} /> {t('messageTester.browse')}
                  </button>
                )}
                <input
                  aria-label={t('messageTester.uploadFile')}
                  ref={fileInputRef}
                  type="file"
                  style={{ display: 'none' }}
                  accept={mediaAccept[messageType]}
                  onChange={handleFileChange}
                />
                {messageType !== 'sticker' && (
                  <span className="hint">
                    {officialNumber && (messageType === 'video' || messageType === 'audio')
                      ? t('messageTester.officialVideoHint')
                      : t('messageTester.uploadHint', { max: maxUploadMb })}
                  </span>
                )}
                {mediaFile?.file && officialNumber && (mediaFile.file.size > OFFICIAL_VIDEO_MAX_BYTES || /^image\//.test(mediaFile.mimetype)) && (
                  <span className="hint">{t('messageTester.willSendAsDocument')}</span>
                )}
              </div>
              {messageType !== 'sticker' && (
                <div className="form-group">
                  <label htmlFor="mt-maxUploadMb">{t('messageTester.maxUploadMb')}</label>
                  <input
                    id="mt-maxUploadMb"
                    type="number"
                    min={1}
                    max={FILE_UPLOAD_MAX_MB}
                    value={maxUploadMb}
                    onChange={e => {
                      const mb = clampMb(Number(e.target.value));
                      setMaxUploadMb(mb);
                      localStorage.setItem(MAX_UPLOAD_MB_KEY, String(mb));
                    }}
                  />
                </div>
              )}
              {messageType !== 'audio' && messageType !== 'sticker' && (
                <div className="form-group">
                  <label htmlFor="mt-content-caption">
                    {messageType === 'document' ? t('messageTester.filename') : t('messageTester.caption')} (
                    {t('common.optional')})
                  </label>
                  <input id="mt-content-caption"
                    type="text"
                    value={content}
                    onChange={e => setContent(e.target.value)}
                    placeholder={
                      messageType === 'document'
                        ? t('messageTester.filenamePlaceholder')
                        : t('messageTester.captionPlaceholder')
                    }
                  />
                </div>
              )}
            </>
          )}

          {messageType === 'location' && (
            <>
              <div className="form-row">
                <div className="form-group">
                  <label htmlFor="mt-latitude">{t('messageTester.locationLatitude')}</label>
                  <input id="mt-latitude"
                    type="number"
                    step="any"
                    min={-90}
                    max={90}
                    value={latitude}
                    onChange={e => setLatitude(e.target.value)}
                    placeholder="-6.2088"
                  />
                </div>
                <div className="form-group">
                  <label htmlFor="mt-longitude">{t('messageTester.locationLongitude')}</label>
                  <input id="mt-longitude"
                    type="number"
                    step="any"
                    min={-180}
                    max={180}
                    value={longitude}
                    onChange={e => setLongitude(e.target.value)}
                    placeholder="106.8456"
                  />
                </div>
              </div>
              <div className="form-group">
                <label htmlFor="mt-locationDescription">
                  {t('messageTester.locationDescription')} ({t('common.optional')})
                </label>
                <input id="mt-locationDescription" type="text" value={locationDescription} onChange={e => setLocationDescription(e.target.value)} />
              </div>
              <div className="form-group">
                <label htmlFor="mt-locationAddress">
                  {t('messageTester.locationAddress')} ({t('common.optional')})
                </label>
                <input id="mt-locationAddress" type="text" value={locationAddress} onChange={e => setLocationAddress(e.target.value)} />
              </div>
            </>
          )}

          {messageType === 'contact' && (
            <>
              <div className="form-group">
                <label htmlFor="mt-contactName">{t('messageTester.contactName')}</label>
                <input id="mt-contactName"
                  type="text"
                  value={contactName}
                  onChange={e => setContactName(e.target.value)}
                  placeholder={t('messageTester.contactNamePlaceholder')}
                />
              </div>
              <div className="form-group">
                <label htmlFor="mt-contactNumber">{t('messageTester.contactNumber')}</label>
                <input id="mt-contactNumber"
                  type="text"
                  value={contactNumber}
                  onChange={e => setContactNumber(e.target.value)}
                  placeholder="+62812345678"
                />
              </div>
            </>
          )}

          {messageType === 'poll' && (
            <>
              <div className="form-group">
                <label htmlFor="mt-pollQuestion">{t('messageTester.pollQuestion')}</label>
                <input id="mt-pollQuestion"
                  type="text"
                  value={pollQuestion}
                  onChange={e => setPollQuestion(e.target.value)}
                  placeholder={t('messageTester.pollQuestionPlaceholder')}
                />
              </div>
              <div className="form-group">
                <label>{t('messageTester.pollOptions')}</label>
                {pollOptions.map((option, index) => (
                  <div className="poll-option-row" key={index}>
                    <input
                      aria-label={t('messageTester.pollOptionPlaceholder', { index: index + 1 })}
                      type="text"
                      value={option}
                      onChange={e => setPollOptions(prev => prev.map((o, i) => (i === index ? e.target.value : o)))}
                      placeholder={t('messageTester.pollOptionPlaceholder', { index: index + 1 })}
                    />
                    <button
                      type="button"
                      className="remove-option-btn"
                      onClick={() => setPollOptions(prev => prev.filter((_, i) => i !== index))}
                      disabled={pollOptions.length <= 2}
                      aria-label={t('messageTester.removeOption')}
                    >
                      <X size={14} />
                    </button>
                  </div>
                ))}
                <button
                  type="button"
                  className="add-option-btn"
                  onClick={() => setPollOptions(prev => [...prev, ''])}
                  disabled={pollOptions.length >= 12}
                >
                  <Plus size={14} /> {t('messageTester.addOption')}
                </button>
                <span className="hint">{t('messageTester.pollOptionsHint')}</span>
              </div>
              <div className="form-group">
                <label className="checkbox-label">
                  <input
                    type="checkbox"
                    checked={allowMultipleAnswers}
                    onChange={e => setAllowMultipleAnswers(e.target.checked)}
                  />
                  {t('messageTester.allowMultipleAnswers')}
                </label>
              </div>
            </>
          )}

          {messageType === 'forward' && (
            <>
              <div className="form-group">
                <label htmlFor="mt-forwardFrom">
                  {t('messageTester.forwardFromChatId')} ({t('common.optional')})
                </label>
                <input id="mt-forwardFrom"
                  type="text"
                  value={forwardFrom}
                  onChange={e => setForwardFrom(e.target.value)}
                  placeholder={
                    (recipientType === 'group' ? selectedGroup : recipient) || t('messageTester.forwardFromPlaceholder')
                  }
                />
                <span className="hint">{t('messageTester.forwardFromHint')}</span>
              </div>
              <div className="form-group">
                <label htmlFor="mt-forwardTo">{t('messageTester.forwardToChatId')}</label>
                <input id="mt-forwardTo"
                  type="text"
                  value={forwardTo}
                  onChange={e => setForwardTo(e.target.value)}
                  placeholder={t('messageTester.forwardToPlaceholder')}
                />
              </div>
              <div className="form-group">
                <label htmlFor="mt-forwardMessageId">{t('messageTester.forwardMessageId')}</label>
                <input id="mt-forwardMessageId" type="text" value={forwardMessageId} onChange={e => setForwardMessageId(e.target.value)} />
                <span className="hint">{t('messageTester.forwardMessageIdHint')}</span>
              </div>
            </>
          )}

          {messageType === 'bulk' && (
            <>
              <div className="form-group">
                <label htmlFor="mt-bulkRecipients">{t('messageTester.bulkRecipients')}</label>
                <textarea id="mt-bulkRecipients"
                  value={bulkRecipients}
                  onChange={e => setBulkRecipients(e.target.value)}
                  placeholder={t('messageTester.bulkRecipientsPlaceholder')}
                  rows={4}
                />
                <span className="hint">
                  {t('messageTester.bulkRecipientsHint')} ·{' '}
                  {t('messageTester.bulkRecipientsCount', { count: bulkRecipientList.length })}
                </span>
              </div>
              <div className="form-group">
                <label htmlFor="mt-content-bulk">{t('messageTester.messageContent')}</label>
                <textarea id="mt-content-bulk"
                  value={content}
                  onChange={e => setContent(e.target.value)}
                  placeholder={t('messageTester.messagePlaceholder')}
                  rows={4}
                />
              </div>
              <div className="form-group">
                <label htmlFor="mt-bulkDelay">
                  {t('messageTester.bulkDelay')} ({t('common.optional')})
                </label>
                <input id="mt-bulkDelay"
                  type="number"
                  min={1000}
                  max={60000}
                  step={500}
                  value={bulkDelay}
                  onChange={e => setBulkDelay(e.target.value)}
                  placeholder="3000"
                />
                <span className="hint">{t('messageTester.bulkDelayHint')}</span>
              </div>
              {session && <PastBulkSends sessionId={session} canWrite={canWrite} onStarted={watchBatch} />}
            </>
          )}

          <button className="send-btn" onClick={handleSend} disabled={isSendDisabled}>
            {isLoading ? <Loader2 className="animate-spin" size={18} /> : <Send size={18} />}
            {isLoading ? t('messageTester.sending') : canWrite ? t('messageTester.send') : t('messageTester.viewOnly')}
          </button>
        </div>

        <div className="response-panel">
          <h2 className="eyebrow">{t('messageTester.responseTitle')}</h2>

          {response ? (
            <>
              <div className={`response-status ${response.success ? 'success' : 'error'}`}>
                {response.success ? (
                  <>
                    <CheckCircle size={20} />
                    <span>{t('messageTester.successLabel')}</span>
                  </>
                ) : (
                  <>
                    <XCircle size={20} />
                    <span>{t('messageTester.failedLabel')}</span>
                  </>
                )}
                {/* `<code>` earns both halves from index.css with no new rule: a monospace face, and the
                    LTR isolation that stops the bidi algorithm reordering the number against an RTL label
                    (ar/he). The `.mono` class only carries the second — its monospacing lives on compound
                    selectors like `.detail-value.mono`, which a bare span never matches. */}
                {response.status !== undefined && <code>HTTP {response.status}</code>}
              </div>

              <div className="response-details">
                <div className="detail-row">
                  <span className="detail-label">{t('messageTester.response.timestamp')}</span>
                  <span className="detail-value">{response.timestamp}</span>
                </div>
                {response.messageId && (
                  <div className="detail-row">
                    <span className="detail-label">{t('messageTester.response.messageId')}</span>
                    <span className="detail-value mono">{response.messageId}</span>
                  </div>
                )}
                {response.batchId && (
                  <div className="detail-row">
                    <span className="detail-label">{t('messageTester.response.batchId')}</span>
                    <span className="detail-value mono">{response.batchId}</span>
                  </div>
                )}
                {response.note && (
                  <div className="detail-row">
                    <span className="detail-value">{response.note}</span>
                  </div>
                )}
                {response.error && (
                  <div className="detail-row">
                    <span className="detail-label">{t('messageTester.response.error')}</span>
                    <span className="detail-value" style={{ color: 'var(--error)' }}>
                      {response.error}
                    </span>
                  </div>
                )}
              </div>

              {response.batchId && batchStatus && response.batchId === batchStatus.batchId && (
                <div className="batch-status">
                  <div className="batch-status-row">
                    <span className={`batch-badge ${batchStatus.status}`}>
                      {t(`messageTester.batch.status.${batchStatus.status}`)}
                    </span>
                    {(batchStatus.status === 'pending' || batchStatus.status === 'processing') && (
                      <button
                        type="button"
                        className="batch-cancel-btn"
                        onClick={handleCancelBatch}
                        disabled={batchCancelling}
                      >
                        {batchCancelling ? t('messageTester.batch.cancelling') : t('messageTester.batch.cancel')}
                      </button>
                    )}
                  </div>
                  <div className="batch-progress-bar">
                    <div className="batch-progress-fill" style={{ width: `${batchPercent}%` }} />
                  </div>
                  <div className="batch-progress-line">
                    {t('messageTester.batch.progress', {
                      sent: batchStatus.progress.sent,
                      failed: batchStatus.progress.failed,
                      pending: batchStatus.progress.pending,
                      total: batchStatus.progress.total,
                    })}
                  </div>
                  {batchOptedOut > 0 && (
                    <div className="batch-progress-line">
                      {t('messageTester.batch.optedOut', { skipped: batchOptedOut })}
                    </div>
                  )}
                  {batchError && <div className="batch-error">{batchError}</div>}
                </div>
              )}

              <div className="response-json">
                <pre>{JSON.stringify(response, null, 2)}</pre>
              </div>
            </>
          ) : (
            <div className="response-empty">
              <p>{t('messageTester.responseEmpty')}</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
