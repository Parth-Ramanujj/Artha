import { useEffect, useRef, useState } from 'react';
import { Film, Image as ImageIcon, Loader2, Sparkles } from 'lucide-react';
import { useMt } from '../../i18n/marketing';
import { socialAutomationApi } from '../../services/api';
import type { SocialPlatform } from '../../types/socialAutomation';

interface AiPostStudioProps {
  platform: SocialPlatform;
  onCaption: (text: string) => void;
  onMedia: (url: string, type: 'IMAGE' | 'VIDEO') => void;
}

const POLL_MS = 6000;
const textOnly = (p: SocialPlatform) => p === 'x' || p === 'linkedin';

/** One idea in, caption + image or video out, filled straight into the post form. */
export function AiPostStudio({ platform, onCaption, onMedia }: AiPostStudioProps) {
  const mt = useMt();
  const [idea, setIdea] = useState('');
  const [language, setLanguage] = useState('English');
  const [busy, setBusy] = useState<'caption' | 'image' | 'video' | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [imageProvider, setImageProvider] = useState(''); // '' = Auto
  const [providers, setProviders] = useState<Array<{ name: string; ready: boolean }>>([]);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  useEffect(() => {
    socialAutomationApi
      .aiImageProviders()
      .then(setProviders)
      .catch(() => setProviders([])); // the picker then offers Auto only
  }, []);

  const run = async (kind: 'caption' | 'image' | 'video', job: () => Promise<void>) => {
    setBusy(kind);
    setError(null);
    setNote(null);
    try {
      await job();
    } catch (err) {
      setError(err instanceof Error ? err.message : mt('AI could not do this'));
      setNote(null);
      setBusy(null);
    }
  };

  const caption = () =>
    run('caption', async () => {
      const res = await socialAutomationApi.aiCaption({ platform, topic: idea, language });
      onCaption(res.text);
      setNote(mt('Written by {{name}}', { name: res.provider }));
      setBusy(null);
    });

  const image = () =>
    run('image', async () => {
      setNote(
        imageProvider
          ? mt('Drawing the image with {{name}}, about 10 to 40 seconds…', { name: imageProvider })
          : mt('Drawing the image (Auto: tries each platform in turn until one works), about 10 to 40 seconds…'),
      );
      const shape = platform === 'instagram' ? 'portrait' : 'square';
      const res = await socialAutomationApi.aiImage({ prompt: idea, shape, provider: imageProvider || undefined });
      onMedia(res.url, 'IMAGE');
      setNote(mt('✓ Image made by {{name}}', { name: res.provider }));
      setBusy(null);
    });

  const video = () =>
    run('video', async () => {
      const { requestId } = await socialAutomationApi.aiVideo({
        prompt: idea,
        aspectRatio: platform === 'youtube' ? '16:9' : '9:16',
      });
      setNote(
        mt(
          'Making the video, usually under a minute (free mode) or 1 to 5 minutes with a paid AI video key. You can keep editing the post.',
        ),
      );
      const poll = async () => {
        try {
          const st = await socialAutomationApi.aiVideoStatus(requestId);
          if (st.status === 'pending') {
            timer.current = window.setTimeout(() => void poll(), POLL_MS);
            return;
          }
          if (st.status === 'done' && st.url) onMedia(st.url, 'VIDEO');
          else setError(st.error ?? mt('The video could not be made'));
        } catch (err) {
          setError(err instanceof Error ? err.message : mt('Lost track of the video job'));
        }
        setNote(null);
        setBusy(null);
      };
      timer.current = window.setTimeout(() => void poll(), POLL_MS);
    });

  return (
    <fieldset className="social-form-group">
      <legend>
        <Sparkles size={14} /> {mt('AI studio')}
      </legend>
      <textarea
        className="input"
        rows={2}
        maxLength={1000}
        placeholder={mt('Describe the post, e.g. Diwali sale on silk sarees, warm festive lights')}
        aria-label={mt('Describe the post for AI')}
        value={idea}
        onChange={e => setIdea(e.target.value)}
      />
      <div className="sa-actions" style={{ flexWrap: 'wrap', marginTop: '0.5rem' }}>
        <select
          className="input"
          style={{ width: 'auto' }}
          aria-label={mt('Caption language')}
          value={language}
          onChange={e => setLanguage(e.target.value)}
        >
          <option value="English">{mt('English')}</option>
          <option value="Hindi">{mt('Hindi')}</option>
          <option value="Gujarati">{mt('Gujarati')}</option>
        </select>
        <button
          type="button"
          className="btn btn-secondary"
          disabled={!!busy || !idea.trim()}
          onClick={() => void caption()}
        >
          <Sparkles size={14} /> {busy === 'caption' ? mt('Writing…') : mt('Write caption')}
        </button>
        {!textOnly(platform) && platform !== 'youtube' && (
          <select
            className="input"
            style={{ width: 'auto' }}
            aria-label={mt('Image platform')}
            value={imageProvider}
            disabled={!!busy}
            onChange={e => setImageProvider(e.target.value)}
          >
            <option value="">{mt('Image: Auto')}</option>
            {providers.map(p => (
              <option key={p.name} value={p.name} disabled={!p.ready}>
                {p.ready ? p.name : mt('{{name}} (not set up)', { name: p.name })}
              </option>
            ))}
          </select>
        )}
        {!textOnly(platform) && platform !== 'youtube' && (
          <button
            type="button"
            className="btn btn-secondary"
            disabled={!!busy || !idea.trim()}
            onClick={() => void image()}
          >
            <ImageIcon size={14} /> {busy === 'image' ? mt('Drawing…') : mt('Make image')}
          </button>
        )}
        {!textOnly(platform) && (
          <button
            type="button"
            className="btn btn-secondary"
            disabled={!!busy || !idea.trim()}
            onClick={() => void video()}
          >
            <Film size={14} /> {busy === 'video' ? mt('Making video…') : mt('Make video')}
          </button>
        )}
      </div>
      {note && (
        <span className="sa-help" role="status">
          {busy && <Loader2 size={13} className="animate-spin" aria-hidden="true" />} {note}
        </span>
      )}
      {error && (
        <span className="sa-error" role="alert">
          {error}
        </span>
      )}
      <span className="sa-help">
        {mt('Check AI text and images before posting: no prices or promises you do not offer.')}
      </span>
    </fieldset>
  );
}
