import { useId, useRef, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Modal } from '../../Modal';
import { useToast } from '../texts/useToast';
import { useUnsavedWarning } from '../../../hooks/useUnsavedWarning';
import { useMt } from '../../../i18n/marketing';
import { DEFAULT_LISTING_RULES } from '../../../types/sellerHub';
import { rupees } from '../../../utils/walletFormat';
import { AiDraft } from '../assist/AiDraft';
import { useHub } from '../hub';
import { keysOf } from '../labels';
import { LISTINGS, listingsApi } from './api';
import { STATUS_LABEL } from './labels';
import { listingChanges, listingForm, priceError, type ListingForm } from './logic';
import type { ListingRow, ListingStatus } from './types';
import { serverText } from '../texts/serverText';

interface Props {
  platformId: string;
  row: ListingRow;
  onClose: () => void;
  /** After a save, here or on the product. */
  onChanged: () => void;
}

/** What is different for one SKU on this marketplace only: its title, price, id there and status. */
export function ListingModal({ platformId, row, onClose, onChanged }: Props) {
  const mt = useMt();
  const toast = useToast();
  const id = useId();
  const { can, platforms, platformName } = useHub();
  const name = platformName(platformId);
  const formRef = useRef<HTMLFormElement>(null);
  const [before, setBefore] = useState(() => listingForm(row));
  const [form, setForm] = useState(before);
  const set = (patch: Partial<ListingForm>) => setForm(f => ({ ...f, ...patch }));
  const changes = listingChanges(before, form);
  const dirty = Object.keys(changes).length > 0;
  const [draftEdited, setDraftEdited] = useState(false); // the AI draft further down has its own save buttons
  useUnsavedWarning(dirty || draftEdited);

  // With an own title or price the row no longer says what the catalog has.
  const product = useQuery({
    queryKey: [...LISTINGS, 'product', row.productId],
    queryFn: () => listingsApi.product(row.productId),
    enabled: can('catalog') && (row.ownTitle !== null || row.ownPricePaise !== null),
  }).data;
  const catalogTitle = row.ownTitle === null ? row.title : product && (product.title?.trim() || product.name);
  const catalogPrice = row.ownPricePaise === null ? null : product?.skus.find(s => s.id === row.skuId)?.pricePaise;

  const titleMax = platforms.find(p => p.id === platformId)?.listingRules.titleMax ?? DEFAULT_LISTING_RULES.titleMax;
  const titleLength = (form.title.trim() || catalogTitle || '').length;
  const badPrice = priceError(form.price, row.mrpPaise);

  const close = () => {
    if ((!dirty && !draftEdited) || window.confirm(mt('Close without saving? Your changes will be lost.'))) onClose();
  };
  const save = useMutation({
    mutationFn: (sent: ListingForm) => listingsApi.save(platformId, row.skuId, listingChanges(before, sent)),
    onSuccess: (_, sent) => {
      toast.success(mt('Saved'));
      onChanged();
      setBefore(sent);
      if (!draftEdited && formRef.current) onClose(); // without the form: closed meanwhile, another window can be open
    },
    onError: e => toast.error(mt('Could not save'), e.message),
  });

  return (
    <Modal
      title={mt('{{sku}} on {{name}}', { sku: row.sku, name })}
      onClose={close}
      closeLabel={mt('Close')}
      className="sh-modal"
      footer={
        <>
          <button type="button" className="btn btn-secondary" onClick={close}>
            {mt('Cancel')}
          </button>
          {/* Not `disabled`: after an error the keyboard would have lost its place. */}
          <button
            type="submit"
            form={id}
            className="btn btn-primary"
            aria-disabled={!dirty || !!badPrice || save.isPending}
          >
            {save.isPending ? mt('Saving…') : mt('Save')}
          </button>
        </>
      }
    >
      <p>{mt('This changes only what {{name}} gets. The catalog stays as it is.', { name })}</p>
      {row.problems.some(p => p.fixIn === 'listing') && (
        <ul className="sh-note is-warn sh-listings-problems">
          {row.problems
            .filter(p => p.fixIn === 'listing')
            .map(p => (
              <li key={p.code}>{serverText(mt, p.message)}</li>
            ))}
        </ul>
      )}
      <form
        id={id}
        ref={formRef}
        className="sh-form"
        onSubmit={e => {
          e.preventDefault();
          if (dirty && !badPrice && !save.isPending) save.mutate(form);
        }}
      >
        <div>
          <label>
            {mt('Own title')}
            <input
              className="input"
              maxLength={250}
              aria-describedby={`${id}-title`}
              value={form.title}
              onChange={e => set({ title: e.target.value })}
            />
          </label>
          <p id={`${id}-title`} className="sh-muted">
            {mt('{{n}} of {{max}} characters', { n: titleLength, max: titleMax })}
            {titleLength > titleMax && <strong> · {mt('Too long')}</strong>}
            {' · '}
            {mt('Leave it empty to send the title of the catalog.')}
            {catalogTitle && ` ${mt('In the catalog: {{text}}', { text: catalogTitle })}`}
          </p>
        </div>
        <div>
          <label>
            {mt('Own price (₹)')}
            <input
              className="input"
              inputMode="decimal"
              aria-describedby={`${id}-price`}
              aria-invalid={!!badPrice}
              value={form.price}
              onChange={e => set({ price: e.target.value })}
            />
          </label>
          <p id={`${id}-price`} className="sh-muted">
            {badPrice === 'amount' && <strong role="alert">{mt('Write an amount, such as 499 or 499.50.')} </strong>}
            {badPrice === 'mrp' && (
              <strong role="alert">
                {mt('It cannot be more than the MRP, {{mrp}}.', { mrp: rupees(row.mrpPaise!) })}{' '}
              </strong>
            )}
            {mt('Leave it empty to send the catalog price with your price rules.')}
            {row.ownPricePaise === null && row.pricePaise !== null && (
              <> {mt('Now it is {{price}}.', { price: rupees(row.pricePaise) })}</>
            )}
            {catalogPrice != null && ` ${mt('In the catalog: {{text}}', { text: rupees(catalogPrice) })}`}
          </p>
        </div>
        <div>
          <label>
            {mt('Id of the listing there')}
            <input
              className="input"
              maxLength={80}
              aria-describedby={`${id}-id`}
              value={form.channelListingId}
              onChange={e => set({ channelListingId: e.target.value })}
            />
          </label>
          <p id={`${id}-id`} className="sh-muted">
            {mt('The number the marketplace gives it: ASIN on Amazon, FSN on Flipkart, listing number on Etsy.')}
          </p>
        </div>
        <label>
          {mt('Status')}
          <select value={form.status} onChange={e => set({ status: e.target.value as ListingStatus })}>
            {keysOf(STATUS_LABEL).map(s => (
              <option key={s} value={s}>
                {mt(STATUS_LABEL[s])}
              </option>
            ))}
          </select>
        </label>
        {form.status === 'rejected' && (
          <label>
            {mt('Why it was refused')}
            <textarea
              className="input"
              rows={2}
              maxLength={500}
              value={form.reason}
              onChange={e => set({ reason: e.target.value })}
            />
          </label>
        )}
      </form>
      {can('catalog') && (
        <AiDraft productId={row.productId} platformId={platformId} onApplied={onChanged} onEdited={setDraftEdited} />
      )}
    </Modal>
  );
}
