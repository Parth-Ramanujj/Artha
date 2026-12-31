import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Loader2, Sparkles } from 'lucide-react';
import { aiCallingApi, type ScriptDraft, type VoiceAgent } from '../../services/api';
import { useToast } from '../Toast';
import { errorText } from './callMeta';

/** "Write with AI" (plan 031): a few words from the owner become the agent's script; the form is not saved. */
export function ScriptWriter({ agent, onDraft }: { agent: VoiceAgent; onDraft: (draft: ScriptDraft) => void }) {
  const { t } = useTranslation();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [sells, setSells] = useState('');
  const [audience, setAudience] = useState('');
  const [goal, setGoal] = useState('');
  const [busy, setBusy] = useState(false);

  const write = async () => {
    setBusy(true);
    try {
      const draft = await aiCallingApi.draftScript({
        companyName: (agent.companyName || agent.name || 'Business').slice(0, 120),
        sells: sells.trim(),
        audience: audience.trim() || undefined,
        goal: goal.trim() || undefined,
        language: agent.defaultLanguage === 'hi-IN' ? 'hi-IN' : 'gu-IN',
        agentId: agent.id || undefined,
      });
      onDraft(draft);
      toast.success(t('aiCalling.agent.draft.done'));
      setOpen(false);
    } catch (err) {
      toast.error(errorText(err, t('aiCalling.agent.draft.failed')));
    } finally {
      setBusy(false);
    }
  };

  if (!open) {
    return (
      <button type="button" className="btn-secondary" style={{ marginBottom: 10 }} onClick={() => setOpen(true)}>
        <Sparkles size={15} /> {t('aiCalling.agent.draft.button')}
      </button>
    );
  }
  const box = { width: '100%', marginBottom: 8 } as const;
  return (
    <div
      style={{
        border: '1px solid var(--border)',
        borderRadius: 10,
        padding: 12,
        marginBottom: 12,
        background: 'var(--bg-primary)',
      }}
    >
      <label style={{ fontSize: 13, fontWeight: 600 }}>
        {t('aiCalling.agent.draft.sells')}
        <textarea
          className="input"
          rows={3}
          style={box}
          value={sells}
          maxLength={1000}
          onChange={e => setSells(e.target.value)}
        />
      </label>
      <label style={{ fontSize: 13, fontWeight: 600 }}>
        {t('aiCalling.agent.draft.audience')}
        <input
          className="input"
          style={box}
          value={audience}
          maxLength={300}
          onChange={e => setAudience(e.target.value)}
        />
      </label>
      <label style={{ fontSize: 13, fontWeight: 600 }}>
        {t('aiCalling.agent.draft.goal')}
        <input className="input" style={box} value={goal} maxLength={300} onChange={e => setGoal(e.target.value)} />
      </label>
      <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginBottom: 8 }}>
        {t('aiCalling.agent.draft.note')}
      </div>
      <div style={{ display: 'flex', gap: 8 }}>
        <button
          type="button"
          className="btn-primary"
          disabled={busy || sells.trim().length < 10}
          onClick={() => void write()}
        >
          {busy ? <Loader2 size={15} className="spin" /> : <Sparkles size={15} />}{' '}
          {t(busy ? 'aiCalling.agent.draft.writing' : 'aiCalling.agent.draft.write')}
        </button>
        <button type="button" className="btn-secondary" onClick={() => setOpen(false)}>
          {t('common.cancel')}
        </button>
      </div>
    </div>
  );
}
