import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Upload } from 'lucide-react';
import { useSessionsQuery } from '../../../hooks/queries';
import { useMt } from '../../../i18n/marketing';
import { LoadError } from '../../LoadError';
import { Modal } from '../../Modal';
import { useToast } from '../texts/useToast';
import { serverText } from '../texts/serverText';
import { FORM, formApi } from './form/api';
import type { CopyResult } from './form/types';
import './form/form.css';

const SHOWN = 200;

/** Shown while the catalog is empty: add one, import a file, copy from Shopify or WhatsApp, or 20 examples. */
export function FirstProducts({ onAdd, onImport }: { onAdd: () => void; onImport: () => void }) {
  const mt = useMt();
  const toast = useToast();
  const qc = useQueryClient();
  const sessions = useSessionsQuery();
  const [sessionId, setSessionId] = useState('');
  const refresh = () => void qc.invalidateQueries({ queryKey: ['seller-hub'] });
  const copy = useMutation({
    mutationFn: (from: 'shopify' | 'whatsapp') => formApi.copy(from, from === 'whatsapp' ? sessionId : undefined),
    onSuccess: ({ copied, photosComing, skipped }) => {
      if (skipped.length) return; // the reasons are shown first: with products in the catalog this screen goes away
      const photos =
        photosComing > 0 &&
        mt('Photos that are still being added: {{count}}. That can take a few minutes.', { count: photosComing });
      toast.success(mt('Products copied: {{count}}', { count: copied }), photos || undefined);
      refresh();
    },
    onError: e => toast.error(mt('Could not copy the products'), e.message),
  });
  const examples = useMutation({
    mutationFn: formApi.addExamples,
    onSuccess: ({ added }) => {
      toast.success(mt('Example products added: {{count}}', { count: added }));
      refresh();
    },
    onError: e => toast.error(mt('Could not add the examples'), e.message),
  });
  const busy = copy.isPending || examples.isPending;
  const copying = (from: 'shopify' | 'whatsapp') => copy.isPending && copy.variables === from;

  const result = copy.data;
  if (result?.skipped.length)
    return (
      <>
        <div role="status">
          <p>{mt('Products copied: {{count}}', { count: result.copied })}</p>
          {result.photosComing > 0 && (
            <p>
              {mt('Photos that are still being added: {{count}}. That can take a few minutes.', {
                count: result.photosComing,
              })}
            </p>
          )}
          <p className="sh-note is-warn">{mt('Not copied: {{count}}', { count: result.skipped.length })}</p>
        </div>
        <Skipped skipped={result.skipped} />
        <button
          type="button"
          className="btn btn-primary"
          autoFocus
          onClick={() => {
            copy.reset();
            refresh();
          }}
        >
          {result.copied ? mt('Show my products') : mt('Go back')}
        </button>
      </>
    );

  return (
    <>
      <h2>{mt('Your catalog is empty. How do you want to start?')}</h2>
      <div className="sh-form-start">
        <section className="sh-card">
          <h3>{mt('Add one product')}</h3>
          <p>{mt('Type its name, price and stock. The other details can wait.')}</p>
          <button type="button" className="btn btn-primary sh-small" onClick={onAdd}>
            <Plus size={14} aria-hidden="true" /> {mt('Add product')}
          </button>
        </section>
        <section className="sh-card">
          <h3>{mt('Import a file')}</h3>
          <p>{mt('You have a list in Excel or from a marketplace? Import it as .csv or .xlsx.')}</p>
          <button type="button" className="btn btn-secondary sh-small" onClick={onImport}>
            <Upload size={14} aria-hidden="true" /> {mt('Import products')}
          </button>
        </section>
        <section className="sh-card">
          <h3>{mt('Copy from Shopify or WhatsApp')}</h3>
          <p>{mt('Name, text, price and photo are copied. Your shop there stays as it is.')}</p>
          <button
            type="button"
            className="btn btn-secondary sh-small"
            disabled={busy}
            onClick={() => copy.mutate('shopify')}
          >
            {copying('shopify') ? mt('Copying…') : mt('Copy from Shopify')}
          </button>
          {sessions.isError && !sessions.data ? (
            <LoadError message={mt('Could not load your WhatsApp numbers.')} onRetry={() => void sessions.refetch()} />
          ) : sessions.data?.length === 0 ? (
            <p className="sh-muted">{mt('To copy from WhatsApp, first connect your number in Artha.')}</p>
          ) : (
            <>
              <select
                className="sh-select"
                aria-label={mt('WhatsApp number')}
                value={sessionId}
                onChange={e => setSessionId(e.target.value)}
              >
                <option value="">{mt('Choose a WhatsApp number…')}</option>
                {sessions.data?.map(s => (
                  <option key={s.id} value={s.id}>
                    {s.name} {s.phone ? `(+${s.phone})` : ''}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="btn btn-secondary sh-small"
                disabled={busy || !sessionId}
                onClick={() => copy.mutate('whatsapp')}
              >
                {copying('whatsapp') ? mt('Copying…') : mt('Copy from WhatsApp')}
              </button>
            </>
          )}
        </section>
        <section className="sh-card">
          <h3>{mt('Try it with examples')}</h3>
          <p>
            {mt(
              '20 made-up products of the brand "Example". Their SKUs start with DEMO, and you can remove them all at once.',
            )}
          </p>
          <button
            type="button"
            className="btn btn-secondary sh-small"
            disabled={busy}
            onClick={() => examples.mutate()}
          >
            {examples.isPending ? mt('Adding…') : mt('Add 20 examples')}
          </button>
        </section>
      </div>
    </>
  );
}

function Skipped({ skipped }: { skipped: CopyResult['skipped'] }) {
  const mt = useMt();
  return (
    <div className="sh-table-wrap" role="region" aria-label={mt('Not copied')} tabIndex={0}>
      <table>
        <thead>
          <tr>
            <th scope="col">{mt('Product name')}</th>
            <th scope="col">SKU</th>
            <th scope="col">{mt('Reason')}</th>
          </tr>
        </thead>
        <tbody>
          {skipped.slice(0, SHOWN).map((s, n) => (
            <tr key={n}>
              <th scope="row">{s.name}</th>
              <td>{s.sku}</td>
              <td>{serverText(mt, s.reason)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** With products in the catalog already: brings the new ones, and changes the old ones only when that is ticked. */
export function CopyAgainDialog({ onClose }: { onClose: () => void }) {
  const mt = useMt();
  const toast = useToast();
  const qc = useQueryClient();
  const [update, setUpdate] = useState(false);
  const copy = useMutation({
    mutationFn: () => formApi.copyAgain(update),
    onError: e => toast.error(mt('Could not copy the products'), e.message),
    onSettled: () => void qc.invalidateQueries({ queryKey: ['seller-hub'] }),
  });
  const result = copy.data;
  return (
    <Modal
      title={mt('Copy from Shopify')}
      onClose={onClose}
      closeLabel={mt('Close')}
      className="sh-modal"
      footer={
        <>
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            {mt('Close')}
          </button>
          {!result && (
            <button
              type="button"
              className="btn btn-primary"
              aria-disabled={copy.isPending}
              onClick={() => !copy.isPending && copy.mutate()}
            >
              {copy.isPending ? mt('Copying…') : mt('Copy from Shopify')}
            </button>
          )}
        </>
      }
    >
      <div role="status">
        {result && (
          <>
            <p>{mt('Products copied: {{count}}', { count: result.copied })}</p>
            {update && <p>{mt('Products updated: {{count}}', { count: result.updated })}</p>}
            {result.skipped.length > 0 && <p>{mt('Not copied: {{count}}', { count: result.skipped.length })}</p>}
          </>
        )}
      </div>
      {result ? (
        result.skipped.length > 0 && <Skipped skipped={result.skipped} />
      ) : (
        <>
          <p>
            {mt(
              'Products that are not in this catalog yet are added, as they were when Artha last synced your store. Sync the store first to get its latest changes.',
            )}
          </p>
          <div className="sh-form">
            <label className="sh-check">
              <input
                type="checkbox"
                checked={update}
                disabled={copy.isPending}
                onChange={e => setUpdate(e.target.checked)}
              />
              {mt('Also update names, texts and prices of products copied before')}
            </label>
          </div>
          {update && (
            <p className="sh-note is-warn">
              {mt(
                'What you changed here in their name, text or price is replaced. The history of each product keeps the old values.',
              )}
            </p>
          )}
        </>
      )}
    </Modal>
  );
}

/** A line with a button to delete the example products. Nothing when there are none. */
export function RemoveExamples() {
  const mt = useMt();
  const toast = useToast();
  const qc = useQueryClient();
  const found = useQuery({ queryKey: [...FORM, 'examples'], queryFn: formApi.examples });
  const remove = useMutation({
    mutationFn: formApi.removeExamples,
    onSuccess: ({ removed, kept }) =>
      toast.success(
        mt('Example products removed: {{count}}', { count: removed }),
        kept ? mt('Kept, because they are in an order: {{count}}', { count: kept }) : undefined,
      ),
    onError: e => toast.error(mt('Could not remove the examples'), e.message),
    onSettled: () => void qc.invalidateQueries({ queryKey: ['seller-hub'] }),
  });
  if (!found.data?.total) return null;
  return (
    <p className="sh-note">
      {mt('The example products are still in your catalog.')}{' '}
      <button
        type="button"
        className="btn btn-secondary sh-small"
        disabled={remove.isPending}
        onClick={() => {
          if (window.confirm(mt('Remove the example products? Your own products stay.'))) remove.mutate();
        }}
      >
        {remove.isPending ? mt('Removing…') : mt('Remove the examples')}
      </button>
    </p>
  );
}
