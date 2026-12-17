import { useState } from 'react';
import { useMt } from '../../i18n/marketing';
import { socialAutomationApi } from '../../services/api';
import type { CaptionPack, ContentLanguage, ContentProductType } from '../../types/socialAutomation';
import { contentLanguages } from './contentLanguages';
import { CreativeMaker } from './CreativeMaker';
import { postOutcome } from './socialLogic';

/** Caption, CTA, hashtags, alt text and reel script; then a creative and "save as draft". */
export function CaptionTool({
  accountId,
  topic,
  onTopic,
}: {
  accountId: string;
  topic: string;
  onTopic: (t: string) => void;
}) {
  const mt = useMt();
  const [type, setType] = useState<ContentProductType>('FEED');
  const [language, setLanguage] = useState<ContentLanguage | ''>('');
  const [pack, setPack] = useState<CaptionPack | null>(null);
  const [text, setText] = useState('');
  const [mediaUrl, setMediaUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const write = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const p = await socialAutomationApi.captionPack(accountId, {
        topic,
        productType: type,
        language: language || undefined,
      });
      setPack(p);
      setText(p.full);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : mt('Could not write the caption'));
    } finally {
      setBusy(false);
    }
  };

  const saveDraft = async () => {
    setSaving(true);
    try {
      const saved = await socialAutomationApi.createPost({
        platform: 'instagram',
        accountId,
        caption: text,
        mediaUrl,
        mediaType: type === 'REELS' || /\.(mp4|mov|webm)(\?|$)/i.test(mediaUrl) ? 'VIDEO' : 'IMAGE',
        placement: type === 'STORY' ? 'story' : 'feed',
        altText: type === 'FEED' ? (pack?.altText ?? undefined) : undefined,
      });
      setMessage(
        `${postOutcome(saved, mt).text} ${mt('Nothing goes out until you publish or schedule it in Scheduled Posts.')}`,
      );
    } catch (err) {
      setMessage(err instanceof Error ? err.message : mt('Could not save the draft'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="sa-panel" style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
      <h3 style={{ margin: 0, fontSize: '1rem' }}>{mt('Caption, hashtags and reel script')}</h3>
      <textarea
        className="form-input"
        rows={2}
        aria-label={mt('What is the post about?')}
        placeholder={mt('What is the post about?')}
        value={topic}
        onChange={e => onTopic(e.target.value)}
      />
      <div className="sa-actions" style={{ alignItems: 'center' }}>
        <select value={type} onChange={e => setType(e.target.value as ContentProductType)} aria-label={mt('Post type')}>
          <option value="FEED">{mt('Image post')}</option>
          <option value="REELS">{mt('Reel')}</option>
          <option value="STORY">{mt('Story')}</option>
        </select>
        <select
          value={language}
          onChange={e => setLanguage(e.target.value as ContentLanguage | '')}
          aria-label={mt('Language')}
        >
          <option value="">{mt('Profile language')}</option>
          {contentLanguages(mt).map(l => (
            <option key={l.value} value={l.value}>
              {l.label}
            </option>
          ))}
        </select>
        <button className="btn btn-primary" onClick={() => void write()} disabled={busy || !topic.trim()}>
          {busy ? mt('Writing…') : mt('Write it')}
        </button>
      </div>
      {pack && (
        <>
          <label>
            {mt('Caption ({{n}}/2200, edit freely)', { n: text.length })}
            <textarea className="form-input" rows={8} value={text} onChange={e => setText(e.target.value)} />
          </label>
          {pack.altText && (
            <p className="sa-help">{mt('Alt text (for blind users): {{text}}', { text: pack.altText })}</p>
          )}
          {pack.notes.map(n => (
            <p key={n} className="sa-help">
              ⚠ {n}
            </p>
          ))}
          {pack.reelScript && (
            <div>
              <strong>{mt('Reel script')}</strong>{' '}
              <span className="sa-help">{mt('Hook: {{text}}', { text: pack.reelScript.hook })}</span>
              <ol>
                {pack.reelScript.scenes.map((s, i) => (
                  <li key={i}>
                    <b>{mt('{{n}}s', { n: s.seconds })}</b>{' '}
                    {mt('{{shot}}. Text: “{{text}}”. Say: “{{voice}}”', {
                      shot: s.shot,
                      text: s.onScreenText,
                      voice: s.voiceover,
                    })}
                  </li>
                ))}
              </ol>
              <span className="sa-help">{mt('End: {{text}}', { text: pack.reelScript.cta })}</span>
            </div>
          )}
          {type !== 'REELS' && (
            <CreativeMaker accountId={accountId} shape={type === 'STORY' ? 'story' : 'portrait'} onMade={setMediaUrl} />
          )}
          <label>
            {mt('Image or video link (https)')}
            <input
              className="form-input"
              value={mediaUrl}
              onChange={e => setMediaUrl(e.target.value)}
              placeholder="https://…"
            />
          </label>
          <div className="sa-actions">
            <button
              className="btn btn-secondary"
              onClick={() => void saveDraft()}
              disabled={saving || !mediaUrl || !text.trim()}
            >
              {saving ? mt('Saving…') : mt('Save as draft')}
            </button>
          </div>
        </>
      )}
      {message && <p className="sa-help">{message}</p>}
    </div>
  );
}
