import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Mic, MicOff, Pause, Phone, PhoneIncoming, PhoneOff, PhoneOutgoing, Play } from 'lucide-react';
import { simPhoneApi, type SimAudioRoute, type SimLiveCall, type SimPhoneDevice } from '../../services/api';
import { errorText, formatDuration, panel } from '../ai-calling/callMeta';
import { Pill } from '../ai-calling/shared';
import { useToast } from '../Toast';
import { Keypad } from './Keypad';

const ROUTES: SimAudioRoute[] = ['earpiece', 'speaker', 'bluetooth', 'wired'];

interface LiveCallProps {
  call: SimLiveCall;
  phone?: SimPhoneDevice;
  /** When the server gave us this call, on this PC's clock. */
  asOf: number;
  onChanged: () => void;
}

function LiveCall({ call, phone, asOf, onChanged }: LiveCallProps) {
  const { t } = useTranslation();
  const toast = useToast();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const act = async (action: string, value?: string) => {
    try {
      await simPhoneApi.callAction(call.id, action, value);
      onChanged();
    } catch (err) {
      toast.error(errorText(err, t('simPhone.actionFailed')));
    }
  };

  const talking = call.status === 'active' || call.status === 'holding';
  const waiting = call.direction === 'in' && call.status === 'ringing';
  const held = call.status === 'holding';
  const Direction = call.direction === 'in' ? PhoneIncoming : PhoneOutgoing;
  const seconds = call.talkedSeconds + Math.max(0, Math.round((now - asOf) / 1000));

  return (
    <div style={{ ...panel, borderColor: waiting ? '#22c55e' : 'var(--border)', display: 'grid', gap: 12 }}>
      <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
        <Direction size={20} aria-label={t(`simPhone.direction.${call.direction}`)} />
        <div style={{ flex: '1 1 160px' }}>
          <div style={{ fontWeight: 700 }}>{call.contactName ?? (call.number || t('simPhone.hidden'))}</div>
          <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
            {[call.contactName && call.number, phone?.name, call.automatic && t('simPhone.automatic')]
              .filter(Boolean)
              .join(' · ')}
          </div>
        </div>
        <Pill color={talking ? '#22c55e' : '#3b82f6'}>
          {t(`simPhone.status.${call.status}`)}
          {talking && ` ${formatDuration(seconds)}`}
        </Pill>
      </div>
      {(call.error || (phone && !phone.online)) && (
        <div role="alert" style={{ fontSize: 13, color: '#ef4444' }}>
          {call.error ?? t('simPhone.lostPhone')}
        </div>
      )}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        {waiting ? (
          <>
            <button className="btn-primary" onClick={() => void act('answer')}>
              <Phone size={15} /> {t('simPhone.actions.answer')}
            </button>
            <button className="btn-danger" onClick={() => void act('reject')}>
              <PhoneOff size={15} /> {t('simPhone.actions.reject')}
            </button>
          </>
        ) : (
          <button className="btn-danger" onClick={() => void act('end')} disabled={call.status === 'requested'}>
            <PhoneOff size={15} /> {t('simPhone.actions.end')}
          </button>
        )}
        {talking && (
          <>
            <button
              className="btn-secondary"
              aria-pressed={call.muted}
              onClick={() => void act(call.muted ? 'unmute' : 'mute')}
            >
              {call.muted ? <Mic size={15} /> : <MicOff size={15} />}{' '}
              {t(call.muted ? 'simPhone.actions.unmute' : 'simPhone.actions.mute')}
            </button>
            <button className="btn-secondary" aria-pressed={held} onClick={() => void act(held ? 'unhold' : 'hold')}>
              {held ? <Play size={15} /> : <Pause size={15} />}{' '}
              {t(held ? 'simPhone.actions.unhold' : 'simPhone.actions.hold')}
            </button>
            <select
              className="input"
              style={{ width: 'auto' }}
              aria-label={t('simPhone.actions.route')}
              value={call.route ?? ''}
              onChange={e => void act('route', e.target.value)}
            >
              {!call.route && <option value="">{t('simPhone.actions.route')}</option>}
              {ROUTES.map(route => (
                <option key={route} value={route}>
                  {t(`simPhone.routes.${route}`)}
                </option>
              ))}
            </select>
          </>
        )}
      </div>
      {talking && (
        <details>
          <summary style={{ cursor: 'pointer', fontSize: 13 }}>{t('simPhone.keypad')}</summary>
          <Keypad onKey={key => void act('dtmf', key)} />
        </details>
      )}
    </div>
  );
}

/** The calls going on right now, with their buttons. */
export function LiveCalls(props: {
  calls: SimLiveCall[];
  phones: SimPhoneDevice[];
  asOf: number;
  onChanged: () => void;
}) {
  return props.calls.map(call => (
    <LiveCall
      key={call.id}
      call={call}
      phone={props.phones.find(p => p.id === call.phoneId)}
      asOf={props.asOf}
      onChanged={props.onChanged}
    />
  ));
}
