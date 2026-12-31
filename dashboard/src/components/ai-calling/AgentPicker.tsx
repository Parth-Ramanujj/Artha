import { useTranslation } from 'react-i18next';
import type { VoiceAgent } from '../../services/api';
import { label } from './callMeta';

/** Chooses one of the business's calling agents; nothing to choose while there is only one. */
export function AgentPicker({
  agents,
  value,
  onPick,
  disabled,
}: {
  agents: VoiceAgent[];
  value?: string;
  onPick: (id: string) => void;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  if (agents.length < 2) return null;
  return (
    <label style={{ ...label, maxWidth: 360 }}>
      {t('aiCalling.agent.choose')}
      <select
        className="input"
        style={{ width: '100%', marginTop: 6 }}
        value={value}
        disabled={disabled}
        onChange={e => onPick(e.target.value)}
      >
        {agents.map(a => (
          <option key={a.id} value={a.id}>
            {a.name}
            {a.isDefault ? ` (${t('aiCalling.agent.default')})` : ''}
          </option>
        ))}
      </select>
    </label>
  );
}
