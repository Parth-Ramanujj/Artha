import { useTranslation } from 'react-i18next';
import { Pencil, Smartphone, Trash2 } from 'lucide-react';
import { simPhoneApi, type SimPhoneDevice } from '../../services/api';
import { errorText, formatWhen, panel } from '../ai-calling/callMeta';
import { Pill } from '../ai-calling/shared';
import { useToast } from '../Toast';

/** The paired phones: rename or remove. */
export function Phones({ phones, onChanged }: { phones: SimPhoneDevice[]; onChanged: () => void }) {
  const { t } = useTranslation();
  const toast = useToast();

  const run = async (work: () => Promise<unknown>) => {
    try {
      await work();
      onChanged();
    } catch (err) {
      toast.error(errorText(err, t('simPhone.actionFailed')));
    }
  };
  const rename = (phone: SimPhoneDevice) => {
    const name = window.prompt(t('simPhone.renamePrompt'), phone.name)?.trim();
    if (name && name !== phone.name) void run(() => simPhoneApi.renamePhone(phone.id, name.slice(0, 60)));
  };
  const remove = (phone: SimPhoneDevice) => {
    if (window.confirm(t('simPhone.confirmRemove', { name: phone.name }))) {
      void run(() => simPhoneApi.removePhone(phone.id));
    }
  };

  return (
    <div style={{ display: 'grid', gap: 10 }}>
      {phones.map(phone => (
        <div key={phone.id} style={{ ...panel, display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
          <Smartphone size={20} />
          <div style={{ flex: '1 1 180px' }}>
            <div style={{ fontWeight: 600 }}>{phone.name}</div>
            <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
              {[phone.model, ...phone.sims.map(s => s.label)].filter(Boolean).join(' · ')}
            </div>
            {!phone.online && phone.lastSeenAt && (
              <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                {t('simPhone.lastSeen', { when: formatWhen(phone.lastSeenAt) })}
              </div>
            )}
            {phone.online && (
              <div style={{ fontSize: 12.5, color: phone.canCarrySound ? '#22c55e' : 'var(--text-secondary)' }}>
                {t(phone.canCarrySound ? 'simPhone.soundOn' : 'simPhone.soundOff')}
              </div>
            )}
          </div>
          {phone.paidUntil && new Date(phone.paidUntil).getTime() < Date.now() && (
            <Pill color="#ef4444">{t('simPhone.feeDue')}</Pill>
          )}
          <Pill color={phone.online ? '#22c55e' : '#94a3b8'}>
            {t(phone.online ? 'common.connected' : 'common.disconnected')}
          </Pill>
          <button className="btn-secondary" onClick={() => rename(phone)}>
            <Pencil size={14} /> {t('simPhone.rename')}
          </button>
          <button className="btn-danger" onClick={() => remove(phone)}>
            <Trash2 size={14} /> {t('common.delete')}
          </button>
        </div>
      ))}
    </div>
  );
}
