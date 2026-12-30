import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Download } from 'lucide-react';
import { useMt } from '../../../i18n/marketing';
import type { ImageRules } from '../../../types/sellerHub';
import { LoadError } from '../../LoadError';
import { Modal } from '../../Modal';
import { useToast } from '../texts/useToast';
import { saveBlob } from '../../scraping/form';
import { useFilters, useHub } from '../hub';
import { Pager, PlatformSelect, SearchBox } from '../kit';
import { keysOf } from '../labels';
import { serverText } from '../texts/serverText';
import { photoSrc, photosApi } from './api';
import { FILTER_LABEL } from './labels';
import { ProductPhotos } from './ProductPhotos';
import type { PhotoCheck, PhotoRow } from './types';
import './photos.css';

const LIMIT = 50;
/** As many as the server puts in one zip. */
const MAX_CHOSEN = 200;

/** Every product with its photos, checked against one marketplace, and the zip of photos made ready for it. */
export default function PhotosTab() {
  const mt = useMt();
  const toast = useToast();
  const { platforms, platformName, open } = useHub();
  const { get, page, set } = useFilters();
  const platformId = (platforms.find(p => p.id === get('platform')) ?? platforms[0])?.id ?? '';
  const state = get('state') in FILTER_LABEL ? get('state') : '';
  const search = get('q').slice(0, 100);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [editing, setEditing] = useState<PhotoRow | null>(null);

  const list = useQuery({
    queryKey: ['seller-hub', 'photos', 'list', platformId, { state, search, page }],
    queryFn: () => photosApi.check({ platformId, state, search, page, limit: LIMIT }),
    enabled: !!platformId,
    // The page before stays until the next one is there; not of another marketplace, its rules are different.
    placeholderData: (before, query) => (query?.queryKey[3] === platformId ? before : undefined),
  });
  const zip = useMutation({
    mutationFn: async () => saveBlob(await photosApi.zip(platformId, [...chosen]), `${platformId}-photos.zip`),
    onSuccess: () =>
      toast.success(
        mt('The zip is downloaded'),
        mt('If a photo could not go in, the file skipped.txt in the zip says why.'),
      ),
    onError: e => toast.error(mt('Could not make the zip'), e.message),
  });

  const choose = (ids: string[], on: boolean) => {
    const next = new Set(chosen);
    for (const id of ids)
      if (on) next.add(id);
      else next.delete(id);
    if (next.size > MAX_CHOSEN) toast.error(mt('Choose at most {{max}} products for one zip.', { max: MAX_CHOSEN }));
    else setChosen(next);
  };

  if (!platformId) return <p className="sh-muted">{mt('No marketplaces yet.')}</p>;
  const { data } = list;
  const name = platformName(platformId);
  const ready = data?.items.filter(row => row.images.some(i => i.stored)).map(row => row.productId) ?? [];

  return (
    <>
      <div className="sh-bar">
        <div className="sh-row">
          <PlatformSelect value={platformId} onChange={id => set({ platform: id })} />
          <SearchBox value={get('q')} onSearch={q => set({ q })} label={mt('Search by name or SKU')} />
        </div>
        <div className="sh-row" role="group" aria-label={mt('Show')}>
          {keysOf(FILTER_LABEL).map(id => (
            <button
              key={id}
              type="button"
              className="btn btn-secondary sh-small"
              aria-pressed={state === id}
              onClick={() => set({ state: id })}
            >
              {mt(FILTER_LABEL[id])} {data && `(${data.counts[id || 'all'].toLocaleString('en-IN')})`}
            </button>
          ))}
        </div>
      </div>
      {list.error && (
        <LoadError
          message={mt('Could not load the photos: {{reason}}', { reason: serverText(mt, list.error.message) })}
          onRetry={() => void list.refetch()}
        />
      )}
      {!data && !list.error && <p role="status">{mt('Loading…')}</p>}
      {data && (
        <>
          <Rules name={name} rules={data.rules} />
          <div className="sh-photos-zip">
            <div className="sh-row">
              <span role="status">{mt('Products chosen: {{count}}', { count: chosen.size })}</span>
              <button
                type="button"
                className="btn btn-secondary sh-small"
                disabled={!ready.length}
                onClick={() => choose(ready, true)}
              >
                {mt('Choose all on this page')}
              </button>
              <button
                type="button"
                className="btn btn-secondary sh-small"
                aria-disabled={!chosen.size}
                onClick={() => setChosen(new Set())}
              >
                {mt('Choose none')}
              </button>
              <button
                type="button"
                className="btn btn-primary sh-small"
                aria-disabled={!chosen.size || zip.isPending}
                onClick={() => chosen.size > 0 && !zip.isPending && zip.mutate()}
              >
                <Download size={14} aria-hidden="true" />{' '}
                {zip.isPending ? mt('Making the zip…') : mt('Download zip for {{name}}', { name })}
              </button>
            </div>
            <p className="sh-muted">
              {mt(
                'The photos in the zip are padded with white to the right shape, never cropped. Photos that are only a link are not in it: upload the photo itself to get it there.',
              )}
            </p>
          </div>
          {data.items.length > 0 ? (
            <ul className={`sh-photos-rows${list.isPlaceholderData ? ' is-old' : ''}`} aria-label={mt('Products')}>
              {data.items.map(row => (
                <Row
                  key={row.productId}
                  row={row}
                  name={name}
                  rules={data.rules}
                  chosen={chosen.has(row.productId)}
                  onChoose={on => choose([row.productId], on)}
                  onEdit={() => setEditing(row)}
                />
              ))}
            </ul>
          ) : data.counts.all || search ? (
            <p className="sh-muted" role="status">
              {mt('Nothing found. Change the search or the filter.')}
            </p>
          ) : (
            <p className="sh-row">
              {mt('No products yet. Add them in the catalog first.')}
              <button type="button" className="btn btn-primary sh-small" onClick={() => open('catalog')}>
                {mt('Open the catalog')}
              </button>
            </p>
          )}
          <Pager page={page} limit={LIMIT} total={data.total} onPage={n => set({ page: n })} />
        </>
      )}
      {editing && (
        <Modal
          title={editing.name}
          onClose={() => setEditing(null)}
          closeLabel={mt('Close')}
          className="sh-modal is-wide"
        >
          <ProductPhotos productId={editing.productId} />
        </Modal>
      )}
    </>
  );
}

const nf = (n: number) => n.toLocaleString('en-IN');

function Rules({ name, rules }: { name: string; rules: ImageRules }) {
  const mt = useMt();
  return (
    <p className="sh-note">
      {mt(
        '{{name}} takes {{min}} to {{max}} photos, each at least {{px}} px on the shorter side and at most {{kb}} KB.',
        { name, min: rules.minPhotos, max: rules.maxPhotos, px: nf(rules.minPx), kb: nf(rules.maxKb) },
      )}{' '}
      {rules.aspect === '1:1' && mt('Photos must be square.')}
      {rules.aspect &&
        rules.aspect !== '1:1' &&
        mt('Width to height must be {{aspect}}.', { aspect: rules.aspect })}{' '}
      {rules.whiteMain && mt('The main photo needs a white background.')}
    </p>
  );
}

function Row({
  row,
  name,
  rules,
  chosen,
  onChoose,
  onEdit,
}: {
  row: PhotoRow;
  /** Of the marketplace. */
  name: string;
  rules: ImageRules;
  chosen: boolean;
  onChoose: (on: boolean) => void;
  onEdit: () => void;
}) {
  const mt = useMt();
  /** "1, 3": the photos for which it is so. */
  const numbers = (is: (photo: PhotoRow['images'][number]) => boolean) =>
    row.images.flatMap((photo, i) => (is(photo) ? [i + 1] : [])).join(', ');
  const wrong = (check: keyof PhotoCheck) => numbers(p => p.check.sent && !p.check[check]);
  const all: [photos: string, text: string][] = [
    [
      wrong('minPx'),
      mt(
        'Too small: the shorter side needs at least {{px}} px. A bigger photo is best. The zip adds white around this one.',
        { px: nf(rules.minPx) },
      ),
    ],
    [
      wrong('aspect'),
      rules.aspect === '1:1'
        ? mt('Wrong shape: it must be square. The zip adds white at the sides so that it fits.')
        : mt('Wrong shape: width to height must be {{aspect}}. The zip adds white at the sides so that it fits.', {
            aspect: rules.aspect ?? '',
          }),
    ],
    [wrong('maxKb'), mt('Too heavy: at most {{kb}} KB. The zip has a lighter copy.', { kb: nf(rules.maxKb) })],
    [
      wrong('whiteBackground'),
      mt(
        'The background is not white. Take the photo on white paper in daylight, or remove the background in a photo app.',
      ),
    ],
    [numbers(p => !p.stored), mt('Only a link, so it is not in the zip. Upload the photo itself.')],
    [
      numbers(p => !p.check.sent),
      mt('Not sent: {{name}} takes only the first {{max}}.', { name, max: rules.maxPhotos }),
    ],
  ];
  const lines = all.filter(([photos]) => photos);
  const chip = { ok: 'is-ready', problems: 'is-warn', none: 'is-error' }[row.state];

  return (
    <li className="sh-card">
      <div className="sh-row">
        {row.images.some(i => i.stored) && (
          <input
            type="checkbox"
            aria-label={mt('Put {{name}} in the zip', { name: row.name })}
            checked={chosen}
            onChange={e => onChoose(e.target.checked)}
          />
        )}
        <strong>{row.name}</strong>
        <span className="sh-muted">{row.sku}</span>
        <span className={`sh-chip ${chip}`}>{mt(FILTER_LABEL[row.state])}</span>
        <button
          type="button"
          className="btn btn-secondary sh-small"
          aria-label={`${mt('Change photos')}: ${row.name}`}
          onClick={onEdit}
        >
          {row.images.length ? mt('Change photos') : mt('Add photos')}
        </button>
      </div>
      {row.images.length > 0 && (
        <ol className="sh-photos-thumbs">
          {row.images.map((photo, n) => (
            <li key={photo.id}>
              <img
                src={photoSrc(photo.link)}
                alt={photo.alt ?? mt('Photo {{n}} of {{name}}', { n: n + 1, name: row.name })}
                width={64}
                height={64}
                loading="lazy"
                decoding="async"
                referrerPolicy="no-referrer"
              />
              <span className="sh-muted" aria-hidden="true">
                {n + 1}
              </span>
            </li>
          ))}
        </ol>
      )}
      {(row.tooFew || lines.length > 0) && (
        <ul className="sh-photos-problems">
          {row.tooFew && (
            <li>
              {mt('Too few photos: {{count}} now, {{name}} needs at least {{min}}.', {
                name,
                min: rules.minPhotos,
                count: row.images.length,
              })}
            </li>
          )}
          {lines.map(([photos, text]) => (
            <li key={text}>
              <strong>{mt('Photo {{n}}', { n: photos })}:</strong> {text}
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}
