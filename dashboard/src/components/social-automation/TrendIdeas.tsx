import { useState } from 'react';
import { useMt } from '../../i18n/marketing';
import { socialAutomationApi } from '../../services/api';
import type { TrendIdea } from '../../types/socialAutomation';

/** Post ideas from the account's own best posts and the agency's trend notes. Nothing is scraped. */
export function TrendIdeas({ accountId, onPick }: { accountId: string; onPick: (topic: string) => void }) {
  const mt = useMt();
  const [notes, setNotes] = useState('');
  const [ideas, setIdeas] = useState<TrendIdea[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const make = async () => {
    setBusy(true);
    setMessage(null);
    try {
      setIdeas((await socialAutomationApi.trendIdeas(accountId, notes)).ideas);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : mt('Could not get ideas'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="sa-panel" style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
      <h3 style={{ margin: 0, fontSize: '1rem' }}>{mt('Trend ideas')}</h3>
      <label>
        {mt('Trends or news you noticed (optional): a song, a festival, a hashtag search finding…')}
        <textarea rows={3} value={notes} onChange={e => setNotes(e.target.value)} />
      </label>
      <div className="sa-actions">
        <button className="btn btn-primary" onClick={() => void make()} disabled={busy}>
          {busy ? mt('Thinking…') : mt('Suggest ideas')}
        </button>
      </div>
      {message && <p className="sa-help">{message}</p>}
      {ideas.map((idea, i) => (
        <div key={i} className="sa-panel" style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem' }}>
          <div>
            <strong>{idea.topic}</strong> · {idea.format}
          </div>
          <div className="sa-help">{idea.idea}</div>
          <div className="sa-help">{mt('Why: {{reason}}', { reason: idea.why })}</div>
          <div className="sa-actions">
            <button className="btn btn-secondary btn-sm" onClick={() => onPick(`${idea.topic}. ${idea.idea}`)}>
              {mt('Write caption')}
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}
