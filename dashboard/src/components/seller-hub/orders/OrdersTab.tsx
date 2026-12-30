import { useEffect, useRef, useState } from 'react';
import { keepPreviousData, useMutation, useQuery } from '@tanstack/react-query';
import { FileUp, Plus, Printer } from 'lucide-react';
import { useMt } from '../../../i18n/marketing';
import { rupees } from '../../../utils/walletFormat';
import { LoadError } from '../../LoadError';
import { useToast } from '../texts/useToast';
import { useFilters, useHub } from '../hub';
import { Pager, SearchBox } from '../kit';
import { keysOf } from '../labels';
import { serverText } from '../texts/serverText';
import { ORDERS, ordersApi, useOrdersChanged } from './api';
import { ImportDialog } from './ImportDialog';
import { MOVE_LABEL, PRINT_LABEL, SLA_LABEL, STATUS_LABEL, timeText, type Move } from './labels';
import { OrderDialog } from './OrderDialog';
import { SHOPIFY, canMove } from './orderRules';
import { PrintDialog } from './PrintDialog';
import { SaleDialog } from './SaleDialog';
import { ShipDialog } from './ShipDialog';
import { SourceSelect, TimeLeft } from './parts';
import type { DocumentKind, Moved, Order } from './types';
import './orders.css';

const PAGE = 50;

/** Every order of every marketplace, with what is to be done with it next. */
export default function OrdersTab() {
  const mt = useMt();
  const toast = useToast();
  const hub = useHub();
  const { get, page, set } = useFilters();
  const changed = useOrdersChanged();
  const list = useRef<HTMLDivElement>(null);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [openId, setOpenId] = useState<string | null>(null);
  const [shipping, setShipping] = useState<Order[] | null>(null);
  const [adding, setAdding] = useState<'file' | 'sale' | null>(null);
  const [refused, setRefused] = useState<Moved['results']>([]);

  const filters = {
    platformId: get('platform'),
    status: get('status'),
    sla: get('sla'),
    from: get('from'),
    to: get('to'),
    search: get('q').slice(0, 80), // the most the server searches for
  };
  const filtered = Object.values(filters).some(Boolean);
  const orders = useQuery({
    queryKey: [...ORDERS, 'list', filters, page],
    queryFn: () => ordersApi.list({ ...filters, page, limit: PAGE }),
    placeholderData: keepPreviousData,
  });
  const { data } = orders;
  const rows = data?.items ?? [];
  const own = rows.filter(o => o.platformId !== SHOPIFY); // the others are managed in Shopify
  const chosen = own.filter(o => picked.has(o.id));

  // The last page can be empty after its orders moved on to another status.
  const lastPage = Math.max(1, Math.ceil((data?.total ?? 0) / PAGE));
  const pastTheEnd = !!data && !orders.isPlaceholderData && page > lastPage;
  useEffect(() => {
    if (pastTheEnd) set({ page: lastPage });
  }, [pastTheEnd, lastPage, set]);

  const move = useMutation({
    mutationFn: ({ ids, to }: { ids: string[]; to: Move }) => ordersApi.move(ids, to),
    onSuccess: ({ changed: count, results }, { to }) => {
      if (count) toast.success(mt('Orders changed: {{count}}', { count }), mt(STATUS_LABEL[to]));
      const bad = results.filter(r => !r.ok);
      setRefused(bad);
      if (openId && bad.length) toast.error(mt('Could not save'), bad[0].error ?? ''); // the list is behind it
    },
    onError: e => toast.error(mt('Could not save'), e.message),
    onSettled: () => void changed(),
  });
  const moveTo = (which: Order[], to: Move) => {
    setRefused([]);
    if (to === 'shipped') setShipping(which);
    else move.mutate({ ids: which.map(o => o.id), to });
  };

  const print = useMutation({
    mutationFn: ({ ids, kind }: { ids: string[]; kind: DocumentKind }) => ordersApi.documents(ids, kind),
    onError: e => toast.error(mt('Could not print'), e.message),
    onSettled: (_, __, { kind }) => kind === 'invoice' && void changed(), // the orders have their numbers now
  });
  const printAll = (which: Order[], kind: DocumentKind) => {
    if (print.isPending) return;
    const question = mt(
      'Each invoice gets its number now, and it keeps it for good. After that the buyer of the order cannot be changed. Make the invoices?',
    );
    if (kind === 'invoice' && which.some(o => !o.invoiceNo) && !window.confirm(question)) return;
    print.mutate({ ids: which.map(o => o.id), kind });
  };

  const statusCounts = data?.counts.status;
  const all = statusCounts && Object.values(statusCounts).reduce((sum, n) => sum + n, 0);
  const now = new Date();
  const toggle = (id: string) =>
    setPicked(old => {
      const next = new Set(old);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  return (
    <>
      <div className="sh-bar">
        <div className="sh-row">
          <SourceSelect
            value={filters.platformId}
            onChange={platform => set({ platform })}
            empty={mt('All marketplaces')}
            withStore
          />
          <label className="sh-orders-day">
            {mt('From date')}
            <input type="date" className="input" value={filters.from} onChange={e => set({ from: e.target.value })} />
          </label>
          <label className="sh-orders-day">
            {mt('To date')}
            <input type="date" className="input" value={filters.to} onChange={e => set({ to: e.target.value })} />
          </label>
        </div>
        <div className="sh-row">
          <button type="button" className="btn btn-secondary" onClick={() => setAdding('sale')}>
            <Plus size={16} aria-hidden="true" /> {mt('Add own sale')}
          </button>
          <button type="button" className="btn btn-primary" onClick={() => setAdding('file')}>
            <FileUp size={16} aria-hidden="true" /> {mt('Import orders')}
          </button>
        </div>
      </div>
      <div className="sh-bar">
        <SearchBox
          value={get('q')} // not cut: the field would search again and again for the letters that are missing
          onSearch={q => set({ q })}
          label={mt('Search order number, AWB, invoice or SKU')}
        />
      </div>
      <div className="sh-orders-pills" role="group" aria-label={mt('Status')}>
        <button
          type="button"
          className="btn btn-secondary sh-small"
          aria-pressed={!filters.status && !filters.sla}
          onClick={() => set({ status: null, sla: null })}
        >
          {mt('All')} {all}
        </button>
        {keysOf(STATUS_LABEL).map(status => (
          <button
            key={status}
            type="button"
            className="btn btn-secondary sh-small"
            aria-pressed={filters.status === status}
            onClick={() => set({ status, sla: null })}
          >
            {mt(STATUS_LABEL[status])} {statusCounts?.[status]}
          </button>
        ))}
      </div>
      <div className="sh-orders-pills" role="group" aria-label={mt('Time left to dispatch')}>
        <span className="sh-muted">{mt('Dispatch')}:</span>
        {keysOf(SLA_LABEL).map(sla => (
          <button
            key={sla}
            type="button"
            className="btn btn-secondary sh-small"
            aria-pressed={filters.sla === sla}
            onClick={() => set({ sla: filters.sla === sla ? null : sla, status: null })}
          >
            {mt(SLA_LABEL[sla])} {data?.counts.sla[sla]}
          </button>
        ))}
      </div>

      {orders.error && (
        <LoadError
          message={mt('Could not load the orders: {{reason}}', { reason: serverText(mt, orders.error.message) })}
          onRetry={() => void orders.refetch()}
        />
      )}
      {orders.isPending && <p role="status">{mt('Loading…')}</p>}

      <div ref={list} tabIndex={-1} role="region" aria-label={mt('Orders')} aria-busy={orders.isPlaceholderData}>
        {rows.length > 0 && (
          <div className="sh-orders-actions">
            <strong role="status">
              {chosen.length
                ? mt('{{count}} selected', { count: chosen.length })
                : mt('Select orders to move them on or to print.')}
            </strong>
            {chosen.length > 0 && (
              <>
                {keysOf(MOVE_LABEL)
                  .filter(to => chosen.some(o => canMove(o.status, to)))
                  .map(to => (
                    <button
                      key={to}
                      type="button"
                      className="btn btn-secondary sh-small"
                      disabled={move.isPending}
                      onClick={() => {
                        list.current?.focus(); // this button can go away, and the focus with it
                        moveTo(chosen, to);
                      }}
                    >
                      {mt(MOVE_LABEL[to])}
                    </button>
                  ))}
                {keysOf(PRINT_LABEL).map(kind => (
                  <button
                    key={kind}
                    type="button"
                    className="btn btn-secondary sh-small"
                    aria-disabled={print.isPending} // `disabled` would take the keyboard focus away
                    onClick={() => printAll(chosen, kind)}
                  >
                    <Printer size={14} aria-hidden="true" /> {mt(PRINT_LABEL[kind])}
                  </button>
                ))}
              </>
            )}
          </div>
        )}
        {refused.length > 0 && (
          <div className="sh-note is-warn" role="alert">
            <p>{mt('These orders were not changed:')}</p>
            <ul>
              {refused.map(r => (
                <li key={r.id}>
                  {r.orderId}: {serverText(mt, r.error ?? '')}
                </li>
              ))}
            </ul>
            <button
              type="button"
              className="sh-link"
              onClick={() => {
                list.current?.focus(); // this button goes away, and the focus with it
                setRefused([]);
              }}
            >
              {mt('Close')}
            </button>
          </div>
        )}
        {rows.length > 0 && (
          <div className="sh-table-wrap">
            <table className="sh-orders-table">
              <thead>
                <tr>
                  <th scope="col">
                    <input
                      type="checkbox"
                      aria-label={mt('Select all orders on this page')}
                      checked={chosen.length > 0 && chosen.length === own.length}
                      disabled={!own.length}
                      ref={box => {
                        if (box) box.indeterminate = chosen.length > 0 && chosen.length < own.length;
                      }}
                      onChange={() => setPicked(new Set(chosen.length === own.length ? [] : own.map(o => o.id)))}
                    />
                  </th>
                  <th scope="col">{mt('Order')}</th>
                  <th scope="col">{mt('Items')}</th>
                  <th scope="col" className="sh-num">
                    {mt('Total')}
                  </th>
                  <th scope="col">{mt('Buyer')}</th>
                  <th scope="col">{mt('Dispatch by')}</th>
                  <th scope="col">{mt('Status')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(o => (
                  <tr key={o.id}>
                    <td>
                      <input
                        type="checkbox"
                        aria-label={mt('Select order {{id}}', { id: o.orderId })}
                        checked={picked.has(o.id)}
                        disabled={o.platformId === SHOPIFY}
                        onChange={() => toggle(o.id)}
                      />
                    </td>
                    <th scope="row">
                      <button type="button" className="sh-link" onClick={() => setOpenId(o.id)}>
                        {o.orderId}
                      </button>
                      <div className="sh-muted">
                        {hub.platformName(o.platformId)}
                        <br />
                        {timeText(o.orderedAt)}
                      </div>
                    </th>
                    <td>
                      {o.items.map((item, n) => (
                        <div key={n}>
                          {item.sku} × {item.qty}{' '}
                          {!item.skuId && <span className="sh-chip is-warn">{mt('Not in the catalog')}</span>}
                        </div>
                      ))}
                    </td>
                    <td className="sh-num">{rupees(o.totalPaise)}</td>
                    <td>
                      {o.buyerName}
                      <div className="sh-muted">{[o.buyerState, o.buyerPincode].filter(Boolean).join(', ')}</div>
                    </td>
                    <td>{o.sla && <TimeLeft order={o} now={now} />}</td>
                    <td>
                      <span className="sh-chip">
                        {mt(o.platformId === SHOPIFY ? 'Managed in Shopify' : STATUS_LABEL[o.status])}
                      </span>
                      {o.awb && (
                        <div className="sh-muted">
                          {mt('AWB')} {o.awb}
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {data && !rows.length && !pastTheEnd && (
          <div className="sh-note">
            {filtered ? (
              <>
                <p>{mt('No order fits these filters.')}</p>
                <button
                  type="button"
                  className="sh-link"
                  onClick={() => {
                    list.current?.focus();
                    set({ platform: null, status: null, sla: null, from: null, to: null, q: null });
                  }}
                >
                  {mt('Show all orders')}
                </button>
              </>
            ) : (
              <>
                <p>
                  {mt(
                    'No orders yet. Download the order file from the seller panel of a marketplace and import it here, or write down a sale of your own.',
                  )}
                </p>
                {hub.can('connections') && (
                  <button type="button" className="sh-link" onClick={() => hub.open('connections')}>
                    {mt('Or connect a marketplace, so that its orders come by themselves')}
                  </button>
                )}
              </>
            )}
          </div>
        )}
        {data && <Pager page={page} limit={data.limit} total={data.total} onPage={n => set({ page: n })} />}
      </div>

      {adding === 'file' && (
        <ImportDialog
          platformId={filters.platformId === SHOPIFY ? '' : filters.platformId}
          onClose={() => setAdding(null)}
        />
      )}
      {adding === 'sale' && <SaleDialog onClose={() => setAdding(null)} />}
      {openId && (
        <OrderDialog
          key={openId}
          id={openId}
          busy={move.isPending || print.isPending}
          onMove={(order, to) => moveTo([order], to)}
          onPrint={(order, kind) => printAll([order], kind)}
          onClose={() => {
            setOpenId(null);
            // The order can have left the list, and with it the button that gets the focus back.
            requestAnimationFrame(() => {
              if (document.activeElement === document.body) list.current?.focus({ preventScroll: true });
            });
          }}
        />
      )}
      {shipping && <ShipDialog orders={shipping} onClose={() => setShipping(null)} />}
      {print.data && (
        <PrintDialog
          documents={print.data}
          onClose={print.reset}
          onOpenOrder={id => {
            print.reset();
            setOpenId(id);
          }}
        />
      )}
    </>
  );
}
