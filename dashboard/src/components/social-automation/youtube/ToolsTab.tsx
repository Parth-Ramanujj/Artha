import { useState } from 'react';
import { Replace, Sparkles } from 'lucide-react';
import { useRole } from '../../../hooks/useRole';
import { useMt } from '../../../i18n/marketing';
import type { Mt } from '../../../i18n/plainMt';
import { youtubeStudioApi } from '../../../services/api';
import type { BulkReplaceResult } from '../../../types/youtubeStudio';
import { canManageOwnBusiness } from '../../../utils/features';

/** The value goes to the server; the label is what the person reads. */
const languages = (mt: Mt) => [
  { value: 'English', label: mt('English') },
  { value: 'Hindi', label: mt('Hindi') },
  { value: 'Gujarati', label: mt('Gujarati') },
  { value: 'Hinglish', label: mt('Hinglish') },
  { value: 'Marathi', label: mt('Marathi') },
  { value: 'Tamil', label: mt('Tamil') },
  { value: 'Telugu', label: mt('Telugu') },
];

export function ToolsTab({ accountId }: { accountId: string }) {
  const mt = useMt();
  const { role, allowedFeatures } = useRole();
  // Both the preview and the update are refused for other keys.
  const canUpdateVideos = canManageOwnBusiness(role, allowedFeatures);
  const [find, setFind] = useState('');
  const [replace, setReplace] = useState('');
  const [result, setResult] = useState<BulkReplaceResult | null>(null);
  const [notes, setNotes] = useState('');
  const [language, setLanguage] = useState('English');
  const [ai, setAi] = useState<{ title: string; description: string; tags: string[] } | null>(null);
  const [busy, setBusy] = useState<'preview' | 'apply' | 'ai' | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Locked while checking or updating, so the preview on screen is always for the text in the boxes.
  const locked = busy === 'preview' || busy === 'apply';

  const run = async (dryRun: boolean) => {
    if (
      !dryRun &&
      !window.confirm(
        mt('Replace "{{from}}" with "{{to}}" in the descriptions of {{n}} videos on YouTube?', {
          from: find,
          to: replace,
          n: result?.matches?.length ?? 0,
        }),
      )
    )
      return;
    setBusy(dryRun ? 'preview' : 'apply');
    setError(null);
    try {
      setResult(await youtubeStudioApi.bulkReplace(accountId, { find, replace, dryRun }));
    } catch (e) {
      setError(e instanceof Error ? e.message : mt('Failed'));
    } finally {
      setBusy(null);
    }
  };

  const writeAi = async () => {
    setBusy('ai');
    setError(null);
    try {
      setAi(await youtubeStudioApi.aiMetadata(notes, language));
    } catch (e) {
      setError(e instanceof Error ? e.message : mt('AI failed'));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div>
      {canUpdateVideos && (
        <>
          <h4>{mt('Update old video descriptions')}</h4>
          <p className="sa-help">
            {mt(
              'Changed your number, link or offer? Replace it in the descriptions of your latest 200 videos. Preview first; each changed video costs 50 quota units.',
            )}
          </p>
          <div className="social-form-row">
            <div className="social-form-group">
              <label htmlFor="yt-find">{mt('Find')}</label>
              <input
                id="yt-find"
                disabled={locked}
                className="input"
                value={find}
                onChange={e => {
                  setFind(e.target.value);
                  setResult(null);
                }}
              />
            </div>
            <div className="social-form-group">
              <label htmlFor="yt-replace">{mt('Replace with')}</label>
              <input
                id="yt-replace"
                disabled={locked}
                className="input"
                value={replace}
                onChange={e => {
                  setReplace(e.target.value);
                  setResult(null);
                }}
              />
            </div>
          </div>
          <div className="sa-actions">
            <button className="btn btn-secondary" disabled={!find.trim() || !!busy} onClick={() => run(true)}>
              {busy === 'preview' ? mt('Checking…') : mt('Preview')}
            </button>
            {result?.matches && result.matches.length > 0 && (
              <button className="btn btn-primary" disabled={!!busy} onClick={() => run(false)}>
                <Replace size={14} />{' '}
                {busy === 'apply' ? mt('Updating…') : mt('Update {{n}} videos', { n: result.matches.length })}
              </button>
            )}
          </div>
          {result && (
            <div className="sa-help">
              {mt('Checked {{n}} videos.', { n: result.scanned })}{' '}
              {result.matches &&
                mt('{{n}} contain the text (needs {{units}} units).', {
                  n: result.matches.length,
                  units: result.quotaNeeded ?? 0,
                })}
              {result.updated !== undefined && mt('{{n}} updated.', { n: result.updated })}
              {result.matches?.slice(0, 20).map(m => (
                <div key={m.id}>• {m.title}</div>
              ))}
              {result.failed?.map(f => (
                <div key={f.id} className="sa-error">
                  {f.title}: {f.error}
                </div>
              ))}
            </div>
          )}
        </>
      )}

      <h4 style={{ marginTop: canUpdateVideos ? '1.5rem' : undefined }}>{mt('AI title, description & tags')}</h4>
      <div className="social-form-group">
        <label htmlFor="yt-notes">{mt('What is the video about? (key points, offer, timestamps for chapters)')}</label>
        <textarea id="yt-notes" className="input" rows={4} value={notes} onChange={e => setNotes(e.target.value)} />
      </div>
      <div className="sa-actions">
        <select
          className="input"
          style={{ maxWidth: 180 }}
          aria-label={mt('Language')}
          value={language}
          onChange={e => setLanguage(e.target.value)}
        >
          {languages(mt).map(l => (
            <option key={l.value} value={l.value}>
              {l.label}
            </option>
          ))}
        </select>
        <button className="btn btn-primary" disabled={!notes.trim() || !!busy} onClick={writeAi}>
          <Sparkles size={14} /> {busy === 'ai' ? mt('Writing…') : mt('Write it')}
        </button>
      </div>
      {ai && (
        <div className="social-form-group">
          <label htmlFor="yt-ai-title">{mt('Title')}</label>
          <input id="yt-ai-title" className="input" readOnly value={ai.title} />
          <label htmlFor="yt-ai-description">{mt('Description')}</label>
          <textarea id="yt-ai-description" className="input" rows={8} readOnly value={ai.description} />
          <label htmlFor="yt-ai-tags">{mt('Tags')}</label>
          <input id="yt-ai-tags" className="input" readOnly value={ai.tags.join(', ')} />
        </div>
      )}
      {error && (
        <div className="sa-error" role="alert">
          {error}
        </div>
      )}
    </div>
  );
}
