import { useEffect, useState } from 'react';
import { useMt } from '../../i18n/marketing';
import { libraryApi } from '../../services/api';
import type { LibraryItem } from '../../types/library';
import { LoadError } from '../LoadError';

/** Authenticated preview of a post's image/video (the media route needs the API key, so no plain <img src>). */
export function MediaThumb({ item, controls = false }: { item: LibraryItem; controls?: boolean }) {
  const mt = useMt();
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (item.type === 'text') return;
    let objectUrl: string | null = null;
    let cancelled = false;
    libraryApi
      .itemMedia(item.id)
      .then(blob => {
        if (cancelled) return;
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
        setFailed(false);
      })
      .catch(() => !cancelled && setFailed(true));
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [item.id, item.type, item.updatedAt, attempt]);

  if (item.type === 'text') {
    return <div className="lib-thumb lib-thumb-text">{item.text}</div>;
  }
  if (failed) return <LoadError message={mt('The preview did not load.')} onRetry={() => setAttempt(n => n + 1)} />;
  if (!url) return <div className="lib-thumb" aria-label={mt('Loading preview')} />;
  return item.type === 'video' ? (
    <video className="lib-thumb" src={url} controls={controls} muted playsInline preload="metadata" />
  ) : (
    <img className="lib-thumb" src={url} alt={item.title} />
  );
}
