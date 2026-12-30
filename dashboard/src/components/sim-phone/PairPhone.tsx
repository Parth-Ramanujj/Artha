import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Download, Loader2 } from 'lucide-react';
import { API_BASE_URL, simPhoneApi } from '../../services/api';
import { errorText } from '../ai-calling/callMeta';
import { Modal } from '../Modal';

/** The address the phone uses for this server: where the API is, seen from outside. */
const SERVER = new URL(API_BASE_URL, window.location.href).origin;

const heading: React.CSSProperties = { margin: 0, alignSelf: 'start', fontSize: 15 };
const centre: React.CSSProperties = { display: 'grid', gap: 10, justifyItems: 'center', textAlign: 'center' };
const hint: React.CSSProperties = { fontSize: 13, color: 'var(--text-secondary)' };
const stepTitle: React.CSSProperties = { margin: '0 0 4px', fontSize: 15 };

/** A left-aligned numbered step: a heading and a short explanation. */
function Step({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section>
      <h4 style={stepTitle}>{title}</h4>
      <div style={hint}>{children}</div>
    </section>
  );
}

/** A guided walkthrough to set up a calling phone: get the app, pair it, allow calls, turn on AI call
 *  sound, keep it running, and fix Offline. Closes once the phone appears. */
export function PairPhone({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const [pair, setPair] = useState<{ code: string; qr: string; appUrl?: string; appQr?: string } | null>(null);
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
      {error ? (
        <p role="alert" style={{ color: '#ef4444' }}>
          {error}
        </p>
      ) : pair ? (
        <div style={{ display: 'grid', gap: 22 }}>
          {pair.appUrl && (
            <section style={centre}>
              <h4 style={heading}>{t('simPhone.pair.getApp')}</h4>
              <a
                className="btn-primary"
                href={pair.appUrl}
                target="_blank"
                rel="noreferrer"
                download
                style={{ display: 'inline-flex', alignItems: 'center', gap: 8, textDecoration: 'none' }}
              >
                <Download size={16} /> {t('simPhone.pair.download')}
              </a>
              {pair.appQr && (
                <>
                  <div style={hint}>{t('simPhone.pair.scanToInstall')}</div>
                  <img
                    src={pair.appQr}
                    alt={t('simPhone.pair.scanToInstall')}
                    width={160}
                    height={160}
                    style={{ borderRadius: 8 }}
                  />
                </>
              )}
            </section>
          )}

          <section style={centre}>
            <h4 style={heading}>{t('simPhone.pair.openAndPair')}</h4>
            <img src={pair.qr} alt={t('simPhone.pair.qr')} width={240} height={240} style={{ borderRadius: 8 }} />
            <div style={hint}>{t('simPhone.pair.orType')}</div>
            <code style={{ fontSize: 22, letterSpacing: 2 }}>
              {pair.code.slice(0, 5)}-{pair.code.slice(5)}
            </code>
            <code style={{ fontSize: 13 }}>{SERVER}</code>
            <div style={hint}>{t('simPhone.pair.once')}</div>
          </section>

          <Step title={t('simPhone.pair.allow')}>
            <ul style={{ margin: 0, paddingInlineStart: 18 }}>
              <li>{t('simPhone.callsOff')}</li>
              <li>{t('simPhone.smsOff')}</li>
            </ul>
          </Step>

          <Step title={t('simPhone.pair.sound')}>{t('simPhone.pair.soundBody')}</Step>
          <Step title={t('simPhone.pair.running')}>{t('simPhone.pair.runningBody')}</Step>
          <Step title={t('simPhone.pair.offline')}>{t('simPhone.pair.offlineBody')}</Step>

          <div style={{ textAlign: 'center' }}>
            <button className="btn-secondary" onClick={load}>
              {t('simPhone.pair.newCode')}
            </button>
          </div>
        </div>
      ) : (
        <div style={{ textAlign: 'center', padding: 40 }}>
          <Loader2 size={24} className="animate-spin" />
        </div>
      )}
    </Modal>
  );
}
