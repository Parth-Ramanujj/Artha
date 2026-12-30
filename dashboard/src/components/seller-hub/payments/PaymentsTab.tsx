import { useRef, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Upload } from 'lucide-react';
import { useMt } from '../../../i18n/marketing';
import { LoadError } from '../../LoadError';
import { useFilters, useHub } from '../hub';
import { Pager, PlatformSelect, SearchBox } from '../kit';
import { dayText, indiaToday, keysOf } from '../labels';
import { SETTLEMENT_LABEL, STATUS_LABEL } from '../orders/labels';
import { isStep } from '../orders/orderRules';
import { signed } from '../pricing/prices';
import { serverText } from '../texts/serverText';
import { PAYMENTS, paymentsApi } from './api';
import { ImportPayments, Unchecked } from './ImportPayments';
import { UNPAID_LABEL } from './labels';
import type { Settlement } from './types';
import './payments.css';

const STATE_LABEL = { ...SETTLEMENT_LABEL, unpaid: UNPAID_LABEL.unpaid };
const FILTERS = ['state', 'platform', 'from', 'to', 'q'];

/** What the marketplaces should have paid for each order, and what came. */
export default function PaymentsTab() {
  const mt = useMt();
  const { can, open, platformName } = useHub();
  const filters = useFilters();
  const filterRow = useRef<HTMLDivElement>(null);
  const [importing, setImporting] = useState(false);
  const state = filters.get('state') in STATE_LABEL ? filters.get('state') : '';
  const wanted = {
    state,
    platformId: filters.get('platform'),
    from: filters.get('from'),
    to: filters.get('to'),
    search: filters.get('q').slice(0, 80), // the most the server searches for
    page: filters.page,
  };
  const list = useQuery({
    queryKey: [...PAYMENTS, wanted],
    queryFn: () => paymentsApi.list(wanted),
    placeholderData: keepPreviousData,
  });
  const data = list.data;
  const all = data && Object.values(data.counts).reduce((sum, n) => sum + n, 0);
  const filtered = FILTERS.some(key => filters.get(key)) || filters.page > 1;

  return (
    <>
      <div className="sh-bar">
        <p>{mt('See for each order what the marketplace should pay you, and what really came.')}</p>
        <button type="button" className="btn btn-primary" onClick={() => setImporting(true)}>
          <Upload size={16} aria-hidden="true" /> {mt('Add a payment file')}
        </button>
      </div>
      <div className="sh-row sh-payments-filters" ref={filterRow}>
        <SearchBox
          value={filters.get('q')}
          onSearch={q => filters.set({ q })}
          label={mt('Search by order number or SKU')}
        />
        <PlatformSelect
          value={filters.get('platform')}
          onChange={platform => filters.set({ platform })}
          all={mt('All marketplaces')}
        />
        <label>
          {mt('Ordered from')}{' '}
          <input
            type="date"
            className="input"
            max={filters.get('to') || '2099-12-31'}
            value={filters.get('from')}
            onChange={e => filters.set({ from: e.target.value })}
          />
        </label>
        <label>
          {mt('Ordered until')}{' '}
          <input
            type="date"
            className="input"
            min={filters.get('from') || '2000-01-01'}
            value={filters.get('to')}
            onChange={e => filters.set({ to: e.target.value })}
          />
        </label>
      </div>

      {list.error ? (
        <LoadError
          message={mt('Could not load the payments: {{reason}}', { reason: serverText(mt, list.error.message) })}
          onRetry={() => void list.refetch()}
        />
      ) : !data ? (
        <p role="status">{mt('Loading…')}</p>
      ) : (
        <>
          <div className="sh-row sh-payments-states" role="group" aria-label={mt('Result')}>
            <button
              type="button"
              className="btn btn-secondary sh-small"
              aria-pressed={!state}
              onClick={() => filters.set({ state: null })}
            >
              {mt('All')} ({all?.toLocaleString('en-IN')})
            </button>
            {keysOf(STATE_LABEL).map(id => (
              <button
                key={id}
                type="button"
                className="btn btn-secondary sh-small"
                aria-pressed={state === id}
                onClick={() => filters.set({ state: id })}
              >
                {mt(STATE_LABEL[id])} ({data.counts[id].toLocaleString('en-IN')})
              </button>
            ))}
          </div>
          {data.counts.unchecked > 0 && (
            <details className="sh-payments-more sh-payments-why">
              <summary>
                {mt('Not checked: {{count}} orders. Why?', { count: data.counts.unchecked.toLocaleString('en-IN') })}
              </summary>
              <Unchecked />
            </details>
          )}
          <dl className={`sh-stats sh-payments-stats${list.isPlaceholderData ? ' sh-payments-old' : ''}`}>
            <div className="sh-stat">
              <dt>{mt('Should come')}</dt>
              <dd>
                <strong>{signed(data.totals.expectedPaise)}</strong>
              </dd>
            </div>
            <div className="sh-stat">
              <dt>{mt('Came')}</dt>
              <dd>
                <strong>{signed(data.totals.paidPaise)}</strong>
              </dd>
            </div>
            <div className="sh-stat">
              <dt>{mt('Difference')}</dt>
              <dd>
                <strong>{signed(data.totals.differencePaise)}</strong>
                <span className="sh-muted">{mt('Only of orders that are paid and checked')}</span>
              </dd>
            </div>
          </dl>
          {data.items.length ? (
            <div
              className={`sh-table-wrap${list.isPlaceholderData ? ' sh-payments-old' : ''}`}
              role="region"
              aria-label={mt('Payments')}
              aria-busy={list.isPlaceholderData}
              tabIndex={0}
            >
              <table>
                <thead>
                  <tr>
                    <th scope="col">{mt('Order')}</th>
                    <th scope="col">{mt('Status')}</th>
                    <th scope="col" className="sh-num">
                      {mt('Should come')}
                    </th>
                    <th scope="col" className="sh-num">
                      {mt('Came')}
                    </th>
                    <th scope="col" className="sh-num">
                      {mt('Difference')}
                    </th>
                    <th scope="col">{mt('Result')}</th>
                    <th scope="col">{mt('Payments')}</th>
                  </tr>
                </thead>
                <tbody>
                  {data.items.map(order => (
                    <tr key={order.id}>
                      <th scope="row" className="sh-payments-order">
                        {can('orders') ? (
                          <button
                            type="button"
                            className="sh-link"
                            aria-label={mt('Open order {{order}}', { order: order.orderId })}
                            onClick={() => open(`orders?q=${encodeURIComponent(order.orderId)}`)}
                          >
                            {order.orderId}
                          </button>
                        ) : (
                          order.orderId
                        )}
                        <span className="sh-muted">
                          {platformName(order.platformId)}, {dayText(indiaToday(new Date(order.orderedAt)))}
                        </span>
                      </th>
                      <td>{mt(STATUS_LABEL[order.status])}</td>
                      <td className="sh-num">
                        {order.expectedPaise === null ? (
                          <span className="sh-muted">{mt('Not known')}</span>
                        ) : (
                          signed(order.expectedPaise)
                        )}
                      </td>
                      <td className="sh-num">{order.paidPaise === null ? '' : signed(order.paidPaise)}</td>
                      <td className="sh-num">{order.differencePaise === null ? '' : signed(order.differencePaise)}</td>
                      <td>
                        <Result order={order} />
                      </td>
                      <td>
                        {order.payments.length > 0 && (
                          <details className="sh-payments-more">
                            <summary>
                              {order.payments.length === 1
                                ? mt('1 payment')
                                : mt('{{count}} payments', { count: order.payments.length })}
                            </summary>
                            <ul className="sh-payments-list">
                              {order.payments.map(p => (
                                <li key={p.ref}>
                                  {signed(p.paise)}
                                  {p.on && `, ${dayText(p.on)}`}
                                  {/* Made by the server for a row without a payment id: it says nothing to a person. */}
                                  {!p.ref.startsWith('row-') && <span className="sh-muted">{p.ref}</span>}
                                </li>
                              ))}
                            </ul>
                          </details>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : filtered ? (
            <p className="sh-muted" role="status">
              {mt('Nothing found for these filters.')}{' '}
              <button
                type="button"
                className="sh-link"
                onClick={() => {
                  filterRow.current?.querySelector('input')?.focus(); // this button goes away, and the focus with it
                  filters.set(Object.fromEntries(FILTERS.map(key => [key, null])));
                }}
              >
                {mt('Show all orders')}
              </button>
            </p>
          ) : (
            <p className="sh-muted" role="status">
              {mt('No orders to be paid yet. An order comes here by itself when it is shipped.')}
            </p>
          )}
          <Pager page={filters.page} limit={data.limit} total={data.total} onPage={page => filters.set({ page })} />
        </>
      )}
      {importing && (
        <ImportPayments
          platformId={filters.get('platform')}
          onShort={() => {
            setImporting(false);
            filters.set({ state: 'short', platform: null, from: null, to: null, q: null });
          }}
          onClose={() => setImporting(false)}
        />
      )}
    </>
  );
}

/** Paid right, too little or too much; or why that cannot be said. */
function Result({ order }: { order: Settlement }) {
  const mt = useMt();
  if (order.state)
    return (
      <span className={`sh-chip is-${{ matched: 'ready', short: 'error', over: 'warn' }[order.state]}`}>
        {mt(SETTLEMENT_LABEL[order.state])}
      </span>
    );
  if (order.paidPaise === null) return <span className="sh-chip">{mt(UNPAID_LABEL.unpaid)}</span>;
  return (
    <>
      <span className="sh-chip">{mt(UNPAID_LABEL.unchecked)}</span>
      <span className="sh-muted sh-payments-reason">
        {isStep(order.status) ? mt('Fees not known') : mt('The order was cancelled or came back')}
      </span>
    </>
  );
}
