import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Loader2 } from 'lucide-react';
import { API_BASE_URL, simPhoneApi } from '../../services/api';
import { errorText } from '../ai-calling/callMeta';
import { Modal } from '../Modal';

/** The address the phone uses for this server: where the API is, seen from outside. */
const SERVER = new URL(API_BASE_URL, window.location.href).origin;

/** Shows a one-time code; the page closes this as soon as a new phone appears. */
export function PairPhone({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const [pair, setPair] = useState<{ code: string; qr: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = () => {
    setPair(null);
    setError(null);
    simPhoneApi
      .createPairCode(SERVER)
      .then(setPair)
      .catch(err => setError(errorText(err, t('simPhone.actionFailed'))));
  };
  // Once, also when React mounts twice in development: every new code cancels the one before.
  const asked = useRef(false);
  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <Modal onClose={onClose} title={t('simPhone.pair.title')} closeLabel={t('common.close')}>
      <ol style={{ margin: '0 0 16px', paddingInlineStart: 20, lineHeight: 1.7 }}>
        <li>{t('simPhone.pair.step1')}</li>
        <li>{t('simPhone.pair.step2')}</li>
        <li>{t('simPhone.pair.step3')}</li>
      </ol>
      {error ? (
        <p role="alert" style={{ color: '#ef4444' }}>
          {error}
        </p>
      ) : pair ? (
        <div style={{ textAlign: 'center', display: 'grid', gap: 10, justifyItems: 'center' }}>
          <img src={pair.qr} alt={t('simPhone.pair.qr')} width={240} height={240} style={{ borderRadius: 8 }} />
          <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>{t('simPhone.pair.orType')}</div>
          <code style={{ fontSize: 22, letterSpacing: 2 }}>
            {pair.code.slice(0, 5)}-{pair.code.slice(5)}
          </code>
          <code style={{ fontSize: 13 }}>{SERVER}</code>
          <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>{t('simPhone.pair.once')}</div>
        </div>
      ) : (
        <div style={{ textAlign: 'center', padding: 40 }}>
          <Loader2 size={24} className="animate-spin" />
        </div>
      )}
      <div style={{ textAlign: 'center', marginTop: 14 }}>
        <button className="btn-secondary" onClick={load}>
          {t('simPhone.pair.newCode')}
        </button>
      </div>
    </Modal>
  );
}
