import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Loader2 } from 'lucide-react';
import { simPhoneApi, type AiCallOutcomeName, type SimCallRow } from '../../services/api';
import { errorText, REPLY_COLOR } from '../ai-calling/callMeta';
import { Modal } from '../Modal';
import { useToast } from '../Toast';

/** What came of a call, written or corrected by a person; a positive reply becomes a lead. */
export function CallNote({ call, onClose, onSaved }: { call: SimCallRow; onClose: () => void; onSaved: () => void }) {
  const { t } = useTranslation();
  const toast = useToast();
  const [reply, setReply] = useState<AiCallOutcomeName>(call.reply ?? 'interested');
  const [note, setNote] = useState(call.summary ?? '');
  const [busy, setBusy] = useState(false);

  const save = async () => {
    setBusy(true);
    try {
      await simPhoneApi.saveReply(call.id, { reply, note });
      toast.success(t('simPhone.note.saved'));
      onSaved();
    } catch (err) {
      toast.error(errorText(err, t('simPhone.actionFailed')));
      setBusy(false);
    }
  };

  return (
    <Modal
      onClose={onClose}
      title={t('simPhone.note.title', { name: call.contactName ?? (call.number || t('simPhone.hidden')) })}
      closeLabel={t('aiCalling.drawer.close')}
      footer={
        <button type="submit" form="sim-call-note" className="btn-primary" disabled={busy}>
          {busy && <Loader2 size={15} className="animate-spin" />} {t('simPhone.note.save')}
        </button>
      }
    >
      <form
        id="sim-call-note"
        style={{ display: 'grid', gap: 14 }}
        onSubmit={e => {
          e.preventDefault();
          void save();
        }}
      >
        <label style={{ display: 'grid', gap: 6 }}>
          {t('simPhone.note.reply')}
          <select className="input" value={reply} onChange={e => setReply(e.target.value as AiCallOutcomeName)}>
            {Object.keys(REPLY_COLOR).map(o => (
              <option key={o} value={o}>
                {t(`aiCalling.outcome.${o}`)}
              </option>
            ))}
          </select>
        </label>
        <label style={{ display: 'grid', gap: 6 }}>
          {t('simPhone.columns.talk')}
          <textarea className="input" rows={4} maxLength={1000} value={note} onChange={e => setNote(e.target.value)} />
        </label>
        <p style={{ margin: 0, fontSize: 13, color: 'var(--text-secondary)' }}>{t('simPhone.note.hint')}</p>
      </form>
    </Modal>
  );
}
