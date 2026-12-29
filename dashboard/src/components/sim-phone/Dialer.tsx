import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Loader2, MessageSquare, Phone } from 'lucide-react';
import { simPhoneApi, type SimPhoneDevice } from '../../services/api';
import { errorText, label, panel } from '../ai-calling/callMeta';
import { useToast } from '../Toast';
import { Keypad } from './Keypad';

const MAX_SMS = 500;

/** Call a number, or send it an SMS, with a paired phone's SIM. */
export function Dialer(props: {
  phones: SimPhoneDevice[];
  number: string;
  onNumber: (number: string) => void;
  onChanged: () => void;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const { phones, number, onNumber, onChanged } = props;
  const [picked, setPicked] = useState('');
  const [sim, setSim] = useState('');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState<'call' | 'sms' | null>(null);
  const phone = phones.find(p => p.id === picked) ?? phones.find(p => p.online) ?? phones[0];
  const simSlot = phone.sims.some(s => String(s.slot) === sim) ? Number(sim) : undefined;

  const run = async (what: 'call' | 'sms', work: () => Promise<unknown>) => {
    setBusy(what);
    try {
      await work();
      onChanged();
    } catch (err) {
      toast.error(errorText(err, t('simPhone.actionFailed')));
    } finally {
      setBusy(null);
    }
  };
  const call = () => run('call', () => simPhoneApi.dial({ phoneId: phone.id, number, simSlot }));
  const send = () =>
    run('sms', async () => {
      await simPhoneApi.sendSms({ phoneId: phone.id, number, body: text, simSlot });
      setText('');
      toast.success(t('simPhone.sms.handedOver'));
    });

  const problem = !phone.online
    ? t('simPhone.phoneOffline')
    : !phone.canControlCalls
      ? t('simPhone.callsOff')
      : !phone.canSendSms
        ? t('simPhone.smsOff')
        : null;

  return (
    <div style={{ ...panel, display: 'grid', gap: 14, alignContent: 'start' }}>
      {phones.length > 1 && (
        <label>
          <span style={label}>{t('simPhone.phone')}</span>
          <select className="input" value={phone.id} onChange={e => setPicked(e.target.value)}>
            {phones.map(p => (
              <option key={p.id} value={p.id}>
                {p.name} ({t(p.online ? 'common.connected' : 'common.disconnected')})
              </option>
            ))}
          </select>
        </label>
      )}
      {phone.sims.length > 1 && (
        <label>
          <span style={label}>{t('simPhone.sim')}</span>
          <select className="input" value={simSlot ?? ''} onChange={e => setSim(e.target.value)}>
            <option value="">{t('simPhone.simAuto')}</option>
            {phone.sims.map(s => (
              <option key={s.slot} value={s.slot}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
      )}
      {problem && (
        <div role="alert" style={{ fontSize: 13, color: '#b45309' }}>
          {problem}
        </div>
      )}
      <form
        onSubmit={e => {
          e.preventDefault();
          void call();
        }}
      >
        <label>
          <span style={label}>{t('simPhone.number')}</span>
          <input
            className="input"
            type="tel"
            maxLength={30}
            placeholder="98765 43210"
            value={number}
            onChange={e => onNumber(e.target.value)}
            style={{ fontSize: 18 }}
          />
        </label>
        <Keypad onKey={key => onNumber(number + key)} />
        <button
          className="btn-primary"
          style={{ width: '100%', justifyContent: 'center', marginTop: 12 }}
          disabled={!!busy || !number.trim() || !phone.online || !phone.canControlCalls}
        >
          {busy === 'call' ? <Loader2 size={16} className="animate-spin" /> : <Phone size={16} />} {t('simPhone.call')}
        </button>
      </form>
      <label>
        <span style={label}>{t('simPhone.sms.text')}</span>
        <textarea className="input" rows={3} maxLength={MAX_SMS} value={text} onChange={e => setText(e.target.value)} />
        <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
          {text.length}/{MAX_SMS}
        </span>
      </label>
      <button
        className="btn-secondary"
        style={{ justifyContent: 'center' }}
        onClick={() => void send()}
        disabled={!!busy || !number.trim() || !text.trim() || !phone.online || !phone.canSendSms}
      >
        {busy === 'sms' ? <Loader2 size={16} className="animate-spin" /> : <MessageSquare size={16} />}{' '}
        {t('simPhone.sms.send')}
      </button>
      <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>{t('simPhone.consent')}</div>
    </div>
  );
}
