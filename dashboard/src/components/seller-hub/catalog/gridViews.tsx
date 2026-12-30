import { useId, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { LoadError } from '../../LoadError';
import { Modal } from '../../Modal';
import { useToast } from '../texts/useToast';
import { useMt } from '../../../i18n/marketing';
import { serverText } from '../texts/serverText';
import { sheetApi } from './api';
import { FROZEN } from './gridCells';
import { keepList, readList, viewsKey } from './gridStorage';
import type { Column, Filters, SavedView } from './types';

export function ColumnsModal({
  columns,
  hidden,
  onHide,
  onClose,
}: {
  columns: Column[];
  hidden: string[];
  onHide: (keys: string[]) => void;
  onClose: () => void;
}) {
  const mt = useMt();
  return (
    <Modal
      title={mt('Columns')}
      onClose={onClose}
      closeLabel={mt('Close')}
      className="sh-modal"
      footer={
        <>
          <button type="button" className="btn btn-secondary" disabled={!hidden.length} onClick={() => onHide([])}>
            {mt('Show all')}
          </button>
          <button type="button" className="btn btn-primary" onClick={onClose}>
            {mt('Close')}
          </button>
        </>
      }
    >
      <p className="sh-muted">{mt('Tick the columns you want to see. SKU and product name are always there.')}</p>
      <div className="sh-catalog-ticks">
        {columns.slice(FROZEN).map(({ key, label }) => (
          <label key={key}>
            <input
              type="checkbox"
              checked={!hidden.includes(key)}
              onChange={e => onHide(e.target.checked ? hidden.filter(k => k !== key) : [...hidden, key])}
            />
            {mt(label)}
          </label>
        ))}
      </div>
    </Modal>
  );
}

/** Filters and columns under a name, for this business on this computer. */
export function ViewsModal({
  filters,
  hidden,
  onOpen,
  onClose,
}: {
  filters: Filters;
  hidden: string[];
  onOpen: (view: SavedView) => void;
  onClose: () => void;
}) {
  const mt = useMt();
  const business = useQuery({
    queryKey: ['seller-hub', 'catalog', 'business'],
    queryFn: sheetApi.business,
    staleTime: Infinity,
  });
  return (
    <Modal title={mt('Saved views')} onClose={onClose} closeLabel={mt('Close')} className="sh-modal">
      <p className="sh-muted">
        {mt('A view keeps your filters and columns under a name. It is kept on this computer only.')}
      </p>
      {business.data ? (
        <ViewList storageKey={viewsKey(business.data)} filters={filters} hidden={hidden} onOpen={onOpen} />
      ) : business.error ? (
        <LoadError message={serverText(mt, business.error.message)} onRetry={() => void business.refetch()} />
      ) : (
        <p role="status">{mt('Loading…')}</p>
      )}
    </Modal>
  );
}

function ViewList({
  storageKey,
  filters,
  hidden,
  onOpen,
}: {
  storageKey: string;
  filters: Filters;
  hidden: string[];
  onOpen: (view: SavedView) => void;
}) {
  const mt = useMt();
  const toast = useToast();
  const nameId = useId();
  const [views, setViews] = useState(() => readList<SavedView>(storageKey));
  const [name, setName] = useState('');
  const keep = (next: SavedView[]) => {
    setViews(next);
    if (!keepList(storageKey, next)) toast.error(mt('Could not save'), mt('This browser does not keep data.'));
  };
  return (
    <>
      {views.length ? (
        <ul className="sh-catalog-views">
          {views.map(view => (
            <li key={view.name}>
              <button type="button" className="sh-link" onClick={() => onOpen(view)}>
                {view.name}
              </button>
              <button
                type="button"
                className="btn btn-secondary sh-small"
                aria-label={`${mt('Delete')}: ${view.name}`}
                onClick={() => {
                  if (!window.confirm(mt('Delete the view {{name}}?', { name: view.name }))) return;
                  keep(views.filter(v => v !== view));
                  document.getElementById(nameId)?.focus(); // this row goes, and the focus with it
                }}
              >
                {mt('Delete')}
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p>{mt('No saved views yet.')}</p>
      )}
      <form
        className="sh-form"
        onSubmit={e => {
          e.preventDefault();
          const view = { name: name.trim(), filters, hidden };
          if (!view.name) return;
          keep([...views.filter(v => v.name !== view.name), view]);
          setName('');
        }}
      >
        <label htmlFor={nameId}>{mt('Name for what you see now')}</label>
        <div className="sh-row">
          <input
            id={nameId}
            className="input sh-catalog-view-name"
            required
            maxLength={60}
            value={name}
            onChange={e => setName(e.target.value)}
          />
          <button type="submit" className="btn btn-primary">
            {views.some(v => v.name === name.trim()) ? mt('Replace') : mt('Save')}
          </button>
        </div>
      </form>
    </>
  );
}
