import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Warehouse as WarehouseIcon } from 'lucide-react';
import { useMt } from '../../../i18n/marketing';
import { useUnsavedWarning } from '../../../hooks/useUnsavedWarning';
import { LoadError } from '../../LoadError';
import { useToast } from '../texts/useToast';
import { useFilters, useHub } from '../hub';
import { Pager, SearchBox } from '../kit';
import { keysOf } from '../labels';
import { refresh } from '../photos/api';
import { serverText } from '../texts/serverText';
import { stockApi } from './api';
import { cellOf, changesOf, countOf, isFound, issueOf, piecesIn, type CountChange, type Typed } from './counts';
import { ISSUE_LABEL } from './labels';
import type { StockItem } from './types';
import { WarehousesDialog } from './WarehousesDialog';
import './stock.css';

const LIMIT = 50;
/** As many as the server takes at once. */
const AT_ONCE = 5000;
const NONE: StockItem[] = [];
const nf = (n: number) => n.toLocaleString('en-IN');

/** Every SKU with its pieces in each warehouse. The whole list is loaded, and one page of it is shown. */
export default function StockTab() {
  const mt = useMt();
  const toast = useToast();
  const qc = useQueryClient();
  const { can, open } = useHub();
  const { get, page: wanted, set } = useFilters();
  const issue = get('issue') in ISSUE_LABEL ? get('issue') : '';
  const search = get('q');
  const [typed, setTyped] = useState<Typed>({});
  const [managing, setManaging] = useState(false);
  const stock = useQuery({ queryKey: ['seller-hub', 'stock', 'list'], queryFn: stockApi.list });

  const items = stock.data?.items ?? NONE;
  const found = useMemo(() => items.filter(i => isFound(i, search)), [items, search]);
  const counts = useMemo(() => {
    const n = { '': found.length, low: 0, out: 0 };
    for (const item of found) {
      const is = issueOf(item);
      if (is) n[is]++;
    }
    return n;
  }, [found]);
  const rows = issue ? found.filter(i => issueOf(i) === issue) : found;
  const page = Math.min(wanted, Math.max(1, Math.ceil(rows.length / LIMIT)));

  const { changes, wrong } = useMemo(
    () => (stock.data ? changesOf(typed, stock.data) : { changes: [], wrong: [] }),
    [typed, stock.data],
  );
  useUnsavedWarning(changes.length + wrong.length > 0);

  const save = useMutation({
    mutationFn: async (all: CountChange[]) => {
      const saved: CountChange[] = [];
      try {
        for (const warehouseId of new Set(all.map(c => c.warehouseId))) {
          const here = all.filter(c => c.warehouseId === warehouseId);
          for (let i = 0; i < here.length; i += AT_ONCE) {
            const part = here.slice(i, i + AT_ONCE);
            await stockApi.count(
              warehouseId || null,
              part.map(({ skuId, qty }) => ({ skuId, qty })),
            );
            saved.push(...part);
          }
        }
      } finally {
        // First the new numbers, then what was typed goes: otherwise the old numbers would show in between.
        await refresh(qc, 'stock');
        setTyped(old => {
          const next = { ...old };
          for (const { cell, text } of saved) if (next[cell] === text) delete next[cell];
          return next;
        });
        void refresh(qc, 'overview', 'alerts', 'catalog', 'listings', 'orders', 'connections', 'analytics');
      }
    },
    onSuccess: () => toast.success(mt('Saved')),
    onError: e => toast.error(mt('Could not save'), e.message),
  });

  if (!stock.data)
    return stock.error ? (
      <LoadError
        message={mt('Could not load the stock: {{reason}}', { reason: serverText(mt, stock.error.message) })}
        onRetry={() => void stock.refetch()}
      />
    ) : (
      <p role="status">{mt('Loading…')}</p>
    );

  const { warehouses } = stock.data;
  const places = [{ id: '', name: mt('Main warehouse'), pincode: null }, ...warehouses];
  const off = !changes.length || wrong.length > 0 || save.isPending;

  return (
    <>
      <div className="sh-bar">
        <div className="sh-row">
          <SearchBox value={search} onSearch={q => set({ q })} label={mt('Search by name or SKU')} />
          <div className="sh-row" role="group" aria-label={mt('Show')}>
            {keysOf(ISSUE_LABEL).map(id => (
              <button
                key={id}
                type="button"
                className="btn btn-secondary sh-small"
                aria-pressed={issue === id}
                onClick={() => set({ issue: id })}
              >
                {mt(ISSUE_LABEL[id])} ({nf(counts[id])})
              </button>
            ))}
          </div>
        </div>
        <button type="button" className="btn btn-secondary sh-small" onClick={() => setManaging(true)}>
          <WarehouseIcon size={14} aria-hidden="true" /> {mt('Warehouses')}
        </button>
      </div>
      <p className="sh-note">
        {mt('Type the pieces you counted and press Save. The new stock also goes to the marketplaces you connected.')}
      </p>
      {stock.error && (
        <LoadError
          message={mt('Could not load the stock: {{reason}}', { reason: serverText(mt, stock.error.message) })}
          onRetry={() => void stock.refetch()}
        />
      )}
      {rows.length > 0 ? (
        <>
          <div className="sh-table-wrap" role="region" aria-label={mt('Stock')} tabIndex={0}>
            <table className="sh-stock-table">
              <thead>
                <tr>
                  <th scope="col">{mt('Product')}</th>
                  {places.map(place => (
                    <th key={place.id} scope="col" className="sh-num">
                      {place.name}
                      {place.pincode && <span className="sh-muted"> {place.pincode}</span>}
                    </th>
                  ))}
                  <th scope="col" className="sh-num">
                    {mt('Total')}
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.slice((page - 1) * LIMIT, page * LIMIT).map(item => {
                  const is = issueOf(item);
                  const kind = [item.color, item.size, item.packSize].filter(Boolean).join(', ');
                  let total = 0;
                  return (
                    <tr key={item.skuId}>
                      <th scope="row">
                        {item.sku}
                        <span className="sh-muted">
                          {item.name}
                          {kind && `, ${kind}`}
                        </span>
                        {is === 'out' && <span className="sh-chip is-error">{mt('Out of stock')}</span>}
                        {is === 'low' && (
                          <span className="sh-chip is-warn">
                            {mt('Low: {{n}} or fewer', { n: nf(item.lowStockAt ?? 0) })}
                          </span>
                        )}
                      </th>
                      {places.map(place => {
                        const cell = cellOf(place.id, item.skuId);
                        const pieces = piecesIn(item, place.id);
                        const text = typed[cell] ?? String(pieces);
                        const count = countOf(text);
                        total += count ?? pieces;
                        return (
                          <td key={place.id} className="sh-num">
                            <input
                              className={`input sh-stock-count${count === pieces ? '' : ' is-changed'}`}
                              inputMode="numeric"
                              maxLength={12}
                              aria-label={`${item.sku}, ${place.name}`}
                              aria-invalid={cell in typed && count === null}
                              value={text}
                              onFocus={e => e.target.select()}
                              onChange={e => setTyped(old => ({ ...old, [cell]: e.target.value }))}
                              onBlur={() => {
                                if (text.trim()) return;
                                // Left empty: the number that was there comes back.
                                setTyped(old => {
                                  const next = { ...old };
                                  delete next[cell];
                                  return next;
                                });
                              }}
                            />
                          </td>
                        );
                      })}
                      <td className="sh-num">{nf(total)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <Pager page={page} limit={LIMIT} total={rows.length} onPage={n => set({ page: n })} />
        </>
      ) : items.length ? (
        <p className="sh-muted" role="status">
          {mt('Nothing found. Change the search or the filter.')}
        </p>
      ) : (
        <p className="sh-row">
          {mt('No products yet. Add them in the catalog first.')}
          {can('catalog') && (
            <button type="button" className="btn btn-primary sh-small" onClick={() => open('catalog')}>
              {mt('Open the catalog')}
            </button>
          )}
        </p>
      )}
      {items.length > 0 && (
        <div className="sh-stock-save">
          <span role="status">
            {wrong.length > 0
              ? mt('Write a whole number from 0 for: {{skus}}', { skus: wrong.slice(0, 5).join(', ') })
              : mt('Counts to save: {{count}}', { count: changes.length })}
          </span>
          <button
            type="button"
            className="btn btn-secondary sh-small"
            aria-disabled={(!changes.length && !wrong.length) || save.isPending} // `disabled` would take the focus away
            onClick={() => {
              if ((!changes.length && !wrong.length) || save.isPending) return;
              if (window.confirm(mt('Throw away the counts you typed?'))) setTyped({});
            }}
          >
            {mt('Undo')}
          </button>
          <button
            type="button"
            className="btn btn-primary sh-small"
            aria-disabled={off}
            onClick={() => !off && save.mutate(changes)}
          >
            {save.isPending ? mt('Saving…') : mt('Save')}
          </button>
        </div>
      )}
      {managing && <WarehousesDialog stock={stock.data} onClose={() => setManaging(false)} />}
    </>
  );
}
