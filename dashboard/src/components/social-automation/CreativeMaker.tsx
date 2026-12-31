import { useState } from 'react';
import { useMt } from '../../i18n/marketing';
import { socialAutomationApi } from '../../services/api';

const readFile = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Could not read the file'));
    reader.readAsDataURL(file);
  });

/** Brand creative from the client's own photo: headline, logo and brand colour on top. */
export function CreativeMaker({
  accountId,
  shape,
  onMade,
}: {
  accountId: string;
  shape: 'portrait' | 'story';
  onMade: (url: string) => void;
}) {
  const mt = useMt();
  const [photo, setPhoto] = useState('');
  const [logo, setLogo] = useState('');
  const [headline, setHeadline] = useState('');
  const [subline, setSubline] = useState('');
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const pick = async (file: File | undefined, set: (dataUrl: string) => void) => {
    if (!file) return;
    try {
      set(await readFile(file));
      setMessage(null);
    } catch {
      setMessage(mt('Could not read the file'));
    }
  };

  const make = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const made = await socialAutomationApi.creative(accountId, {
        photo,
        logo: logo || undefined,
        headline,
        subline: subline || undefined,
        shape,
      });
      setUrl(made.url);
      onMade(made.url);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : mt('Could not make the image'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <details>
      <summary style={{ cursor: 'pointer' }}>{mt('Make an image from your own photo')}</summary>
      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', marginTop: '0.5rem' }}>
        <label>
          {mt("Photo (yours or the client's)")}{' '}
          <input
            type="file"
            accept="image/png,image/jpeg,image/webp"
            onChange={e => void pick(e.target.files?.[0], setPhoto)}
          />
        </label>
        <label>
          {mt('Logo (optional)')}{' '}
          <input
            type="file"
            accept="image/png,image/jpeg,image/webp"
            onChange={e => void pick(e.target.files?.[0], setLogo)}
          />
        </label>
        <input
          className="form-input"
          maxLength={80}
          aria-label={mt('Headline')}
          placeholder={mt('Headline')}
          value={headline}
          onChange={e => setHeadline(e.target.value)}
        />
        <input
          className="form-input"
          maxLength={120}
          aria-label={mt('Second line (optional)')}
          placeholder={mt('Second line (optional)')}
          value={subline}
          onChange={e => setSubline(e.target.value)}
        />
        <div className="sa-actions">
          <button
            className="btn btn-secondary"
            onClick={() => void make()}
            disabled={busy || !photo || !headline.trim()}
          >
            {busy ? mt('Making…') : mt('Make image')}
          </button>
        </div>
        {message && <p className="sa-help">{message}</p>}
        {url && <img src={url} alt={headline} style={{ maxWidth: 240, borderRadius: 8 }} />}
      </div>
    </details>
  );
}
