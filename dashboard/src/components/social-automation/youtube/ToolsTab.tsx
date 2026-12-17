import { useState } from 'react';
import { Replace, Sparkles } from 'lucide-react';
import { youtubeStudioApi } from '../../../services/api';
import type { BulkReplaceResult } from '../../../types/youtubeStudio';

export function ToolsTab({ accountId }: { accountId: string }) {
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
        `Replace "${find}" with "${replace}" in the descriptions of ${result?.matches?.length ?? 0} videos on YouTube?`,
      )
    )
      return;
    setBusy(dryRun ? 'preview' : 'apply');
    setError(null);
    try {
      setResult(await youtubeStudioApi.bulkReplace(accountId, { find, replace, dryRun }));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed');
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
      setError(e instanceof Error ? e.message : 'AI failed');
    } finally {
      setBusy(null);
    }
  };

  return (
    <div>
      <h4>Update old video descriptions</h4>
      <p className="sa-help">
        Changed your number, link or offer? Replace it in the descriptions of your latest 200 videos. Preview first;
        each changed video costs 50 quota units.
      </p>
      <div className="social-form-row">
        <div className="social-form-group">
          <label htmlFor="yt-find">Find</label>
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
          <label htmlFor="yt-replace">Replace with</label>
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
          {busy === 'preview' ? 'Checking…' : 'Preview'}
        </button>
        {result?.matches && result.matches.length > 0 && (
          <button className="btn btn-primary" disabled={!!busy} onClick={() => run(false)}>
            <Replace size={14} /> {busy === 'apply' ? 'Updating…' : `Update ${result.matches.length} videos`}
          </button>
        )}
      </div>
      {result && (
        <div className="sa-help">
          Checked {result.scanned} videos.{' '}
          {result.matches && `${result.matches.length} contain the text (needs ${result.quotaNeeded} units).`}
          {result.updated !== undefined && `${result.updated} updated.`}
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

      <h4 style={{ marginTop: '1.5rem' }}>AI title, description & tags</h4>
      <div className="social-form-group">
        <label htmlFor="yt-notes">What is the video about? (key points, offer, timestamps for chapters)</label>
        <textarea id="yt-notes" className="input" rows={4} value={notes} onChange={e => setNotes(e.target.value)} />
      </div>
      <div className="sa-actions">
        <select
          className="input"
          style={{ maxWidth: 180 }}
          aria-label="Language"
          value={language}
          onChange={e => setLanguage(e.target.value)}
        >
          {['English', 'Hindi', 'Gujarati', 'Hinglish', 'Marathi', 'Tamil', 'Telugu'].map(l => (
            <option key={l}>{l}</option>
          ))}
        </select>
        <button className="btn btn-primary" disabled={!notes.trim() || !!busy} onClick={writeAi}>
          <Sparkles size={14} /> {busy === 'ai' ? 'Writing…' : 'Write it'}
        </button>
      </div>
      {ai && (
        <div className="social-form-group">
          <label htmlFor="yt-ai-title">Title</label>
          <input id="yt-ai-title" className="input" readOnly value={ai.title} />
          <label htmlFor="yt-ai-description">Description</label>
          <textarea id="yt-ai-description" className="input" rows={8} readOnly value={ai.description} />
          <label htmlFor="yt-ai-tags">Tags</label>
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
