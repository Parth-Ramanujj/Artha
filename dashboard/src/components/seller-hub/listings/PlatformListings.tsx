import { useRef, useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft } from 'lucide-react';
import { LoadError } from '../../LoadError';
import { Modal } from '../../Modal';
import { useToast } from '../texts/useToast';
import { useMt } from '../../../i18n/marketing';
import { rupees } from '../../../utils/walletFormat';
import { query, useFilters, useHub } from '../hub';
import { Pager, SearchBox } from '../kit';
import { dayText, indiaToday, keysOf } from '../labels';
import { LISTINGS, listingsApi } from './api';
import { CHIP, FIX_LABEL, STATE_LABEL, STATUS_LABEL } from './labels';
import { ListingModal } from './ListingModal';
import { NoProducts } from './NoProducts';
import type { ListingProblem, ListingRow, ListingState, ListingStatus } from './types';
import { UploadSteps } from './UploadSteps';
import { serverText } from '../texts/serverText';

/** One marketplace: the steps to get the products there, and each SKU with what would be refused. */
export function PlatformListings({ platformId }: { platformId: string }) {
  const mt = useMt();
  const toast = useToast();
  const qc = useQueryClient();
  const { get, page, set } = useFilters();
  const { can, open, platformName } = useHub();
  const heading = useRef<HTMLHeadingElement>(null);
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [status, setStatus] = useState<ListingStatus | ''>('');
  const [editing, setEditing] = useState<ListingRow | null>(null);
  const [opened, setOpened] = useState<ListingRow | null>(null);
  const name = platformName(platformId);
  const asked = get('state');
  const state: ListingState | '' = asked in STATE_LABEL ? (asked as ListingState) : '';
  const q = get('q').slice(0, 100); // the most the server searches for

  const values = { platformId, search: q, state, page };
  const { data, error, isFetching, refetch } = useQuery({
    queryKey: [...LISTINGS, 'preview', values],
    queryFn: () => listingsApi.preview(values),
    placeholderData: keepPreviousData,
  });

  const refresh = async () => {
    await Promise.all(
      [LISTINGS, ['seller-hub', 'overview'], ['seller-hub', 'pricing']].map(queryKey =>
        qc.invalidateQueries({ queryKey }),
      ),
    );
    // A row can have left the list, and the keyboard focus with it.
    requestAnimationFrame(() => {
      if (document.activeElement === document.body) heading.current?.focus({ preventScroll: true });
    });
  };
  /** The list is below the steps: go there. */
  const showState = (to: ListingState) => {
    set({ state: to, q: null });
    requestAnimationFrame(() => heading.current?.focus());
  };
  const change = useMutation({
    mutationFn: ({ skuIds, to }: { skuIds: string[]; to: ListingStatus }) =>
      listingsApi.saveStatus(platformId, skuIds, to),
    onSuccess: ({ changed }) => {
      if (state && changed === data?.rows.length) set({ page: null }); // this page of the state is empty now
      toast.success(mt('SKUs changed: {{n}}', { n: changed }));
      setTicked(new Set());
      setStatus('');
      void refresh();
    },
    onError: e => toast.error(mt('Could not save'), e.message),
  });

  const header = (
    <div className="sh-row">
      <button type="button" className="btn btn-secondary sh-small" onClick={() => open('listings')}>
        <ArrowLeft size={14} aria-hidden="true" /> {mt('All marketplaces')}
      </button>
      <h2>{name}</h2>
    </div>
  );
  if (!data)
    return (
      <>
        {header}
        {error ? (
          <LoadError
            message={mt('Could not load the listings: {{reason}}', { reason: serverText(mt, error.message) })}
            onRetry={() => void refetch()}
          />
        ) : (
          <p role="status">{mt('Loading…')}</p>
        )}
      </>
    );

  const { rows, counts } = data;
  const all = Object.values(counts).reduce((sum, n) => sum + n, 0);
  const chosen = rows.filter(r => ticked.has(r.skuId)).map(r => r.skuId);
  const tick = (skuIds: string[], on: boolean) => {
    const next = new Set(ticked);
    for (const id of skuIds)
      if (on) next.add(id);
      else next.delete(id);
    setTicked(next);
  };
  const FIX: Record<ListingProblem['fixIn'], (row: ListingRow) => void> = {
    listing: setEditing,
    catalog: row => open(`catalog${query({ product: row.productId })}`),
    images: row => open(`photos${query({ platform: platformId, q: row.sku })}`),
    mapping: () => open(`listings${query({ platform: platformId, view: 'mapping' })}`),
  };
  const problem = (row: ListingRow, p: ListingProblem, must: boolean) => (
    <li key={`${p.code} ${p.message}`}>
      <span className={`sh-chip ${must ? 'is-error' : 'is-warn'}`}>{must ? mt('Must fix') : mt('Please check')}</span>{' '}
      {serverText(mt, p.message)}{' '}
      {(can('catalog') || p.fixIn === 'listing' || p.fixIn === 'mapping') && (
        <button
          type="button"
          className="sh-link"
          aria-label={`${mt(FIX_LABEL[p.fixIn])}: ${row.sku}`}
          onClick={() => FIX[p.fixIn](row)}
        >
          {mt(FIX_LABEL[p.fixIn])}
        </button>
      )}
    </li>
  );

  return (
    <>
      {header}
      {!all && !q ? (
        <NoProducts />
      ) : (
        <>
          <UploadSteps
            platformId={platformId}
            byHand={data.byHand}
            inFile={data.inFile}
            onChanged={() => void refresh()}
            onShow={showState}
          />
          <h3 ref={heading} tabIndex={-1} className="sh-listings-title">
            {mt('Products on {{name}}', { name })}
          </h3>
          <div className="sh-row sh-listings-filters">
            <div className="sh-row" role="group" aria-label={mt('Show')}>
              {(['', ...keysOf(STATE_LABEL)] as const).map(s => (
                <button
                  key={s}
                  type="button"
                  className="btn btn-secondary sh-small"
                  aria-pressed={state === s}
                  onClick={() => set({ state: s })}
                >
                  {s ? mt(STATE_LABEL[s]) : mt('All')} ({(s ? counts[s] : all).toLocaleString('en-IN')})
                </button>
              ))}
            </div>
            <SearchBox value={q} onSearch={text => set({ q: text })} label={mt('Search SKU, name or brand')} />
          </div>
          <div className="sh-row sh-listings-filters">
            <span role="status">{mt('Ticked rows: {{n}}', { n: chosen.length })}</span>
            <select
              className="sh-select sh-inline"
              aria-label={mt('New status of the ticked rows')}
              value={status}
              onChange={e => setStatus(e.target.value as ListingStatus)}
            >
              <option value="" disabled>
                {mt('New status…')}
              </option>
              {keysOf(STATUS_LABEL).map(s => (
                <option key={s} value={s}>
                  {mt(STATUS_LABEL[s])}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="btn btn-secondary sh-small"
              aria-disabled={!chosen.length || !status || change.isPending} // `disabled` would take the focus away
              onClick={() => {
                if (chosen.length && status && !change.isPending) change.mutate({ skuIds: chosen, to: status });
              }}
            >
              {change.isPending ? mt('Saving…') : mt('Change the status')}
            </button>
          </div>
          {rows.length ? (
            <div
              className="sh-table-wrap"
              role="region"
              aria-label={mt('Products on {{name}}', { name })}
              aria-busy={isFetching}
              tabIndex={0}
            >
              <table className="sh-listings-table">
                <thead>
                  <tr>
                    <th scope="col">
                      <input
                        type="checkbox"
                        aria-label={mt('Tick all rows of this page')}
                        checked={chosen.length === rows.length}
                        onChange={e =>
                          tick(
                            rows.map(r => r.skuId),
                            e.target.checked,
                          )
                        }
                      />
                    </th>
                    <th scope="col">{mt('Product')}</th>
                    <th scope="col">{mt('Title that is sent')}</th>
                    <th scope="col">{mt('Price')}</th>
                    <th scope="col">{mt('Status')}</th>
                    <th scope="col">{mt('What to fix')}</th>
                    <th scope="col">{mt('Actions')}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map(row => (
                    <tr key={row.skuId}>
                      <td>
                        <input
                          type="checkbox"
                          aria-label={mt('Tick {{name}}', { name: row.sku })}
                          checked={ticked.has(row.skuId)}
                          onChange={e => tick([row.skuId], e.target.checked)}
                        />
                      </td>
                      <th scope="row">
                        <div className="sh-listings-product">
                          {row.photo ? (
                            <img src={row.photo} alt="" loading="lazy" width={48} height={48} />
                          ) : (
                            <span className="sh-listings-nophoto sh-muted">{mt('No photo')}</span>
                          )}
                          <div>
                            {row.sku}
                            <p className="sh-muted">
                              {row.name}
                              {(row.color || row.size) && ` · ${[row.color, row.size].filter(Boolean).join(', ')}`}
                            </p>
                          </div>
                        </div>
                      </th>
                      <td>
                        {row.title} {row.ownTitle && <span className="sh-chip">{mt('Own title')}</span>}
                      </td>
                      <td>
                        {row.pricePaise === null ? mt('No price') : rupees(row.pricePaise)}
                        {row.mrpPaise !== null && <p className="sh-muted">MRP {rupees(row.mrpPaise)}</p>}
                        {row.ownPricePaise !== null && <span className="sh-chip">{mt('Own price')}</span>}
                      </td>
                      <td>
                        <span className={`sh-chip ${CHIP[row.state]}`}>{mt(STATE_LABEL[row.state])}</span>{' '}
                        {row.paused && <span className="sh-chip is-warn">{mt('Out of stock there')}</span>}
                        {row.reason && <p>{row.reason}</p>}
                        {row.state === 'submitted' && row.submittedAt && (
                          <p className="sh-muted">{dayText(indiaToday(new Date(row.submittedAt)))}</p>
                        )}
                        {row.channelListingId && <p className="sh-muted">ID {row.channelListingId}</p>}
                      </td>
                      <td>
                        {row.problems.length + row.warnings.length > 0 ? (
                          <ul className="sh-listings-problems">
                            {row.problems.map(p => problem(row, p, true))}
                            {row.warnings.map(p => problem(row, p, false))}
                          </ul>
                        ) : (
                          <span className="sh-muted">
                            {row.state === 'rejected'
                              ? mt('Fix what the reason says. It goes in the next file again.')
                              : mt('Nothing')}
                          </span>
                        )}
                      </td>
                      <td>
                        <div className="sh-row">
                          <button
                            type="button"
                            className="btn btn-secondary sh-small"
                            aria-label={`${mt('Edit')}: ${row.sku}`}
                            onClick={() => setEditing(row)}
                          >
                            {mt('Edit')}
                          </button>
                          <button
                            type="button"
                            className="btn btn-secondary sh-small"
                            aria-label={`${mt('All columns')}: ${row.sku}`}
                            onClick={() => setOpened(row)}
                          >
                            {mt('All columns')}
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="sh-row">
              <p role="status">{mt('No product fits this search.')}</p>
              <button
                type="button"
                className="btn btn-secondary sh-small"
                onClick={() => {
                  heading.current?.focus(); // this button goes away, and the focus with it
                  set({ state: null, q: null });
                }}
              >
                {mt('Show all')}
              </button>
            </div>
          )}
          <Pager page={page} limit={data.pageSize} total={data.total} onPage={n => set({ page: n })} />
        </>
      )}
      {editing && (
        <ListingModal
          platformId={platformId}
          row={rows.find(r => r.skuId === editing.skuId) ?? editing}
          onClose={() => setEditing(null)}
          onChanged={() => void refresh()}
        />
      )}
      {opened && (
        <Modal
          title={`${opened.sku}: ${mt('as it goes in the file')}`}
          onClose={() => setOpened(null)}
          closeLabel={mt('Close')}
          className="sh-modal"
        >
          <dl className="sh-listings-cells">
            {data.columns.map((column, n) => (
              <div key={n}>
                <dt>{column}</dt>
                <dd>{opened.cells[n] ?? <span className="sh-muted">{mt('Empty')}</span>}</dd>
              </div>
            ))}
          </dl>
        </Modal>
      )}
    </>
  );
}
