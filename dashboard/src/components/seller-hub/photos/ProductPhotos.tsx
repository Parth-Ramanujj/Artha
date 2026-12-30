import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, Link2, Trash2, Upload } from 'lucide-react';
import { useMt } from '../../../i18n/marketing';
import { LoadError } from '../../LoadError';
import { useToast } from '../texts/useToast';
import { serverText } from '../texts/serverText';
import { photoSrc, photosApi, refresh } from './api';
import type { Photo, ProductTexts } from './types';
import './photos.css';

export interface ProductPhotosProps {
  productId: string;
}

const MAX_PHOTOS = 20;
const MAX_BYTES = 8 * 1024 * 1024;

/**
 * The photos of one product: upload, add by link, order, description, delete. Loads and saves by itself.
 * Without a <form>: it can be shown inside the form of a product.
 */
export function ProductPhotos({ productId }: ProductPhotosProps) {
  const mt = useMt();
  const toast = useToast();
  const qc = useQueryClient();
  const key = ['seller-hub', 'photos', 'product', productId];
  const product = useQuery({ queryKey: key, queryFn: () => photosApi.product(productId) });
  const blocked = useQuery({
    queryKey: ['seller-hub', 'photos', 'upload-blocked'],
    queryFn: photosApi.uploadBlockedReason,
    staleTime: 5 * 60_000,
  }).data;
  const heading = useRef<HTMLParagraphElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [link, setLink] = useState('');
  const [note, setNote] = useState('');
  const [percent, setPercent] = useState<number | null>(null);
  const [failed, setFailed] = useState<string[]>([]);
  /** Uploading, opening a link or deleting. Not a description: leaving its field must not block the next button. */
  const [busy, setBusy] = useState(false);

  const current = () => qc.getQueryData<ProductTexts>(key)?.images ?? [];
  const show = (images: Photo[]) => {
    if (!qc.getQueryData(key)) return;
    void qc.cancelQueries({ queryKey: key }); // an answer from before this change would bring the old photos back
    qc.setQueryData<ProductTexts>(key, old => old && { ...old, images });
  };
  const save = useMutation({
    // One after another: every save names all photos, so it must start from what the one before left.
    scope: { id: `seller-photos-${productId}` },
    mutationFn: (change: () => Promise<Photo[]>) => change(),
    onSuccess: show,
    onError: e => {
      setNote('');
      toast.error(mt('Could not save'), e.message);
      void qc.invalidateQueries({ queryKey: key });
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ['seller-hub', 'photos', 'list'] });
      void refresh(qc, 'catalog', 'listings', 'overview');
    },
  });

  const start = (change: () => Promise<Photo[]>) => {
    setBusy(true);
    save.mutate(() => change().finally(() => setBusy(false)));
  };

  const upload = (files: File[]) => {
    setFailed([]);
    start(async () => {
      const errors: string[] = [];
      for (const [n, file] of files.entries())
        try {
          if (current().length >= MAX_PHOTOS)
            throw new Error(mt('A product can have {{max}} photos. Delete one first.', { max: MAX_PHOTOS }));
          if (file.size > MAX_BYTES) throw new Error(mt('This photo is over 8 MB. Make it smaller first.'));
          setNote(mt('Uploading photo {{n}} of {{count}}…', { n: n + 1, count: files.length }));
          setPercent(0);
          show(await photosApi.upload(productId, file, setPercent));
        } catch (e) {
          errors.push(`${file.name}: ${serverText(mt, (e as Error).message)}`);
        }
      setPercent(null);
      setFailed(errors);
      if (errors.length) toast.error(mt('Upload failed'), errors[0]); // also seen when this window was closed meanwhile
      setNote(errors.length < files.length ? mt('Saved') : '');
      return current();
    });
  };
  const addLink = () => {
    const url = link.trim();
    if (!url || busy) return;
    setNote(mt('Opening the photo at this link…'));
    start(async () => {
      const images = await photosApi.addLink(productId, url);
      setLink('');
      setNote(mt('Saved'));
      return images;
    });
  };
  const move = (id: string, by: 1 | -1) =>
    save.mutate(async () => {
      const images = [...current()];
      const from = images.findIndex(p => p.id === id);
      const to = from + by;
      if (from < 0 || to < 0 || to >= images.length) return images;
      [images[from], images[to]] = [images[to], images[from]];
      const saved = await photosApi.arrange(
        productId,
        images.map(p => ({ id: p.id })),
      );
      setNote(mt('This is photo {{n}} now', { n: to + 1 }));
      return saved;
    });
  const describe = (photo: Photo, text: string) => {
    const alt = text.trim() || null;
    if (alt === photo.alt) return;
    save.mutate(async () => {
      const saved = await photosApi.arrange(
        productId,
        current().map(p => (p.id === photo.id ? { id: p.id, alt } : { id: p.id })),
      );
      setNote(mt('Saved'));
      return saved;
    });
  };
  const remove = (photo: Photo) => {
    if (busy || !window.confirm(mt('Delete this photo? You cannot get it back.'))) return;
    heading.current?.focus(); // the photo is about to go, and the focus with it
    start(async () => {
      const images = await photosApi.remove(productId, photo.id);
      setNote(mt('Photo deleted'));
      return images;
    });
  };

  if (!product.data)
    return product.error ? (
      <LoadError
        message={mt('Could not load the photos: {{reason}}', { reason: serverText(mt, product.error.message) })}
        onRetry={() => void product.refetch()}
      />
    ) : (
      <p role="status">{mt('Loading…')}</p>
    );
  const { images } = product.data;
  const full = images.length >= MAX_PHOTOS;

  return (
    <div className="sh-photos-product">
      <p className="sh-sub" tabIndex={-1} ref={heading}>
        {mt('{{count}} of {{max}} photos', { count: images.length, max: MAX_PHOTOS })}
      </p>
      {images.length > 0 ? (
        <ol className="sh-photos-list" aria-label={mt('Photos')}>
          {images.map((photo, n) => (
            <li key={photo.id} className="sh-card">
              <img
                src={photoSrc(photo.src)}
                alt={photo.alt ?? mt('Photo {{n}} of {{name}}', { n: n + 1, name: product.data.name })}
                loading="lazy"
                decoding="async"
                referrerPolicy="no-referrer"
              />
              <div className="sh-row">
                <span className={`sh-chip${n ? '' : ' is-ready'}`}>
                  {n ? mt('Photo {{n}}', { n: n + 1 }) : mt('Main photo')}
                </span>
                {photo.url && <span className="sh-chip">{mt('Only a link')}</span>}
              </div>
              <span className="sh-muted">
                {photo.width} × {photo.height} px, {Math.ceil(photo.bytes / 1024).toLocaleString('en-IN')} KB
              </span>
              <Description photo={photo} onLeave={describe} />
              <div className="sh-row">
                <button
                  type="button"
                  className="btn btn-secondary sh-small"
                  aria-label={mt('Move photo {{n}} to the left', { n: n + 1 })}
                  aria-disabled={n === 0} // `disabled` would take the keyboard focus away
                  onClick={() => n > 0 && move(photo.id, -1)}
                >
                  <ChevronLeft size={14} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="btn btn-secondary sh-small"
                  aria-label={mt('Move photo {{n}} to the right', { n: n + 1 })}
                  aria-disabled={n === images.length - 1}
                  onClick={() => n < images.length - 1 && move(photo.id, 1)}
                >
                  <ChevronRight size={14} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="btn btn-secondary sh-small"
                  aria-label={mt('Delete photo {{n}}', { n: n + 1 })}
                  aria-disabled={busy}
                  onClick={() => remove(photo)}
                >
                  <Trash2 size={14} aria-hidden="true" />
                </button>
              </div>
            </li>
          ))}
        </ol>
      ) : (
        <p className="sh-muted">{mt('No photos yet. The first one becomes the main photo.')}</p>
      )}
      {images.length > 0 && (
        <p className="sh-muted">
          {mt(
            'Describe each photo in a few words. It helps people who cannot see it, and marketplaces that ask for it.',
          )}
        </p>
      )}
      <p role="status" className="sh-muted">
        {note} {percent !== null && <span aria-hidden="true">{percent}%</span>}
      </p>
      {failed.length > 0 && (
        <div className="sh-note is-warn">
          <p>{mt('These photos were not added:')}</p>
          <ul>
            {failed.map((text, n) => (
              <li key={n}>{text}</li>
            ))}
          </ul>
        </div>
      )}
      {blocked && <p className="sh-note is-warn">{mt(blocked) /* the server's reason is in seller-photos.json */}</p>}
      {full ? (
        <p className="sh-muted">{mt('A product can have {{max}} photos. Delete one first.', { max: MAX_PHOTOS })}</p>
      ) : (
        <>
          {!blocked && (
            <div className="sh-row">
              <button
                type="button"
                className="btn btn-primary sh-small"
                aria-disabled={busy}
                onClick={() => !busy && picker.current?.click()}
              >
                <Upload size={14} aria-hidden="true" /> {mt('Upload photos')}
              </button>
              <span className="sh-muted">{mt('JPG, PNG or WebP, up to 8 MB each. You can choose several.')}</span>
              <input
                ref={picker}
                type="file"
                hidden
                multiple
                accept="image/jpeg,image/png,image/webp"
                aria-label={mt('Upload photos')}
                onChange={e => {
                  const files = [...(e.target.files ?? [])];
                  e.target.value = ''; // so that the same photo can be chosen again
                  if (files.length) upload(files);
                }}
              />
            </div>
          )}
          <div className="sh-row">
            <input
              type="url"
              className="input sh-search"
              aria-label={mt('Link to a photo, starting with https://')}
              placeholder={mt('Link to a photo, starting with https://')}
              maxLength={1000}
              value={link}
              onChange={e => setLink(e.target.value)}
              onKeyDown={e => {
                if (e.key !== 'Enter') return;
                e.preventDefault(); // not the form around it
                addLink();
              }}
            />
            <button
              type="button"
              className="btn btn-secondary sh-small"
              aria-disabled={!link.trim() || busy}
              onClick={addLink}
            >
              <Link2 size={14} aria-hidden="true" /> {mt('Add by link')}
            </button>
          </div>
        </>
      )}
    </div>
  );
}

/** Saved when the field is left, and also when the window around it closes while it is being typed in. */
function Description({ photo, onLeave }: { photo: Photo; onLeave: (photo: Photo, text: string) => void }) {
  const mt = useMt();
  const [text, setText] = useState(photo.alt ?? '');
  const [seen, setSeen] = useState(photo.alt);
  if (photo.alt !== seen) {
    setSeen(photo.alt);
    if (text.trim() === (seen ?? '')) setText(photo.alt ?? ''); // written elsewhere: nothing was typed here
  }
  const leave = useRef(() => {});
  useEffect(() => {
    leave.current = () => onLeave(photo, text);
  });
  useEffect(() => () => leave.current(), []);
  return (
    <label className="sh-muted">
      {mt('What the photo shows')}
      <input
        className="input input-sm"
        maxLength={200}
        value={text}
        onChange={e => setText(e.target.value)}
        onBlur={() => leave.current()}
        onKeyDown={e => {
          if (e.key !== 'Enter') return;
          e.preventDefault(); // not the form around it
          leave.current();
        }}
      />
    </label>
  );
}
