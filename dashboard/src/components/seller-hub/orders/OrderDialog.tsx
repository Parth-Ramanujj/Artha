import { useId, useRef, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useUnsavedWarning } from '../../../hooks/useUnsavedWarning';
import { useMt } from '../../../i18n/marketing';
import { changedFields } from '../../../utils/changedFields';
import { rupees } from '../../../utils/walletFormat';
import { LoadError } from '../../LoadError';
import { Modal } from '../../Modal';
import { useToast } from '../texts/useToast';
import { useHub } from '../hub';
import { dayText, keysOf } from '../labels';
import { serverText } from '../texts/serverText';
import { ORDERS, ordersApi, useOrdersChanged } from './api';
import {
  CONDITION_LABEL,
  KIND_LABEL,
  MOVE_LABEL,
  PRINT_LABEL,
  REASON_LABEL,
  SETTLEMENT_LABEL,
  STATES,
  STATUS_LABEL,
  timeText,
  type Move,
} from './labels';
import { DIRECT, SHOPIFY, canMove, canReturn, fitsKind, isOpen, isStep, piecesTaken } from './orderRules';
import { TimeLeft } from './parts';
import type { DocumentKind, NewReturn, Order, ReturnReason } from './types';

const formOf = (o: Order) => ({
  buyerName: o.buyerName ?? '',
  buyerState: o.buyerState ?? '',
  buyerPincode: o.buyerPincode ?? '',
  awb: o.awb ?? '',
  courier: o.courier ?? '',
});
type Form = ReturnType<typeof formOf>;
type Back = Omit<NewReturn, 'reason' | 'condition'> & {
  reason: ReturnReason | '';
  condition: NewReturn['condition'] | '';
};

/** Everything about one order, and what can still be done with it. */
export function OrderDialog({
  id,
  busy,
  onMove,
  onPrint,
  onClose,
}: {
  id: string;
  /** An order is being moved or printed. */
  busy: boolean;
  onMove: (order: Order, to: Move) => void;
  onPrint: (order: Order, kind: DocumentKind) => void;
  onClose: () => void;
}) {
  const mt = useMt();
  const toast = useToast();
  const { platformName } = useHub();
  const changed = useOrdersChanged();
  const formId = useId();
  /** Gets the focus when the button that was pressed goes away. */
  const facts = useRef<HTMLDListElement>(null);
  const loaded = useQuery({ queryKey: [...ORDERS, 'one', id], queryFn: () => ordersApi.one(id) });
  const order = loaded.data;
  /** Only what was typed, so that a new answer of the server shows in the other fields. */
  const [typed, setTyped] = useState<Partial<Form>>({});
  const [back, setBack] = useState<Back | null>(null);
  const saved = order && formOf(order);
  const changes = saved ? changedFields(saved, { ...saved, ...typed }) : {};
  const dirty = Object.keys(changes).length > 0;
  useUnsavedWarning(dirty || !!back);
  const close = () => {
    if ((!dirty && !back) || window.confirm(mt('Close without saving? Your changes will be lost.'))) onClose();
  };
  const refused = (e: Error) => toast.error(mt('Could not save'), e.message);

  const save = useMutation({
    mutationFn: async ({ order: o, sent }: { order: Order; sent: Partial<Form> }) => {
      const { awb, courier, ...buyer } = sent;
      if (Object.keys(buyer).length) await ordersApi.saveBuyer(id, buyer);
      if ((awb || courier) && isStep(o.status)) {
        // The status it has already: the API then only corrects the parcel.
        const { results } = await ordersApi.move([id], o.status, { awb, courier });
        if (results[0].error) throw new Error(results[0].error);
      }
    },
    onSuccess: () => toast.success(mt('Saved')),
    onError: refused,
    onSettled: async (_, error, { order: o, sent }) => {
      await changed();
      // What was typed meanwhile stays.
      if (!error) setTyped(now => changedFields<Partial<Form>>({ ...formOf(o), ...sent }, now));
    },
  });
  const cancel = useMutation({
    mutationFn: () => ordersApi.cancel(id),
    onSuccess: () => {
      facts.current?.focus();
      toast.success(mt('Order cancelled'));
    },
    onError: refused,
    onSettled: () => changed(true),
  });
  const giveBack = useMutation({
    mutationFn: (record: NewReturn) => ordersApi.recordReturn(id, record),
    onSuccess: () => {
      setBack(null);
      facts.current?.focus();
      toast.success(mt('Saved'));
    },
    onError: refused,
    onSettled: () => changed(true),
  });

  const field = (key: keyof Form, label: string, input: { maxLength: number; pattern?: string; title?: string }) => (
    <label>
      {label}
      <input
        className="input"
        {...input}
        // The API fills these in or corrects them, but does not empty them.
        required={(key === 'awb' || key === 'courier') && !!saved?.[key]}
        value={typed[key] ?? saved?.[key] ?? ''}
        onChange={e => setTyped(t => ({ ...t, [key]: e.target.value }))}
      />
    </label>
  );
  const taken = order ? piecesTaken(order) : 0;
  const next = order && keysOf(MOVE_LABEL).find(to => canMove(order.status, to));
  const running = busy || save.isPending || cancel.isPending || giveBack.isPending;
  const off = running || dirty;
  const inShopify = order?.platformId === SHOPIFY;
  const state = typed.buyerState ?? saved?.buyerState ?? '';

  return (
    <Modal
      title={order ? mt('Order {{id}}', { id: order.orderId }) : mt('Order')}
      onClose={close}
      closeLabel={mt('Close')}
      className="sh-modal is-wide"
      footer={
        <>
          <button type="button" className="btn btn-secondary" onClick={close}>
            {mt('Close')}
          </button>
          <button type="submit" form={formId} className="btn btn-primary" aria-disabled={!dirty || running}>
            {save.isPending ? mt('Saving…') : mt('Save')}
          </button>
        </>
      }
    >
      {loaded.error && (
        <LoadError
          message={mt('Could not load the orders: {{reason}}', { reason: serverText(mt, loaded.error.message) })}
          onRetry={() => void loaded.refetch()}
        />
      )}
      {loaded.isPending && <p role="status">{mt('Loading…')}</p>}
      {order && (
        <>
          <dl className="sh-orders-facts" ref={facts} tabIndex={-1}>
            <div>
              <dt>{mt('Status')}</dt>
              <dd>
                <span className="sh-chip" role="status">
                  {mt(inShopify ? 'Managed in Shopify' : STATUS_LABEL[order.status])}
                </span>
                {order.rawStatus && (
                  <div className="sh-muted">{mt('The marketplace says: {{status}}', { status: order.rawStatus })}</div>
                )}
              </dd>
            </div>
            {order.sla && (
              <div>
                <dt>{mt('Dispatch by')}</dt>
                <dd>
                  <TimeLeft order={order} now={new Date()} />
                </dd>
              </div>
            )}
            <div>
              <dt>{mt('Marketplace')}</dt>
              <dd>{platformName(order.platformId)}</dd>
            </div>
            <div>
              <dt>{mt('Order date')}</dt>
              <dd>{timeText(order.orderedAt)}</dd>
            </div>
            {order.invoiceNo && (
              <div>
                <dt>{mt('Invoice')}</dt>
                <dd>
                  {order.invoiceNo}
                  {order.invoicedAt && <div className="sh-muted">{timeText(order.invoicedAt)}</div>}
                </dd>
              </div>
            )}
          </dl>
          {inShopify ? (
            <p className="sh-note">
              {mt(
                'This order is from your own Shopify store, so it is only shown here. Pack, change, cancel or return it in Shopify. Artha does not hear of that: if pieces come back, add them in Stock.',
              )}
            </p>
          ) : (
            <div className="sh-row">
              {next && (
                <button
                  type="button"
                  className="btn btn-primary sh-small"
                  disabled={off}
                  onClick={() => {
                    facts.current?.focus();
                    onMove(order, next);
                  }}
                >
                  {mt(MOVE_LABEL[next])}
                </button>
              )}
              {order.status !== 'cancelled' &&
                (['invoice', 'label'] as const).map(kind => (
                  <button
                    key={kind}
                    type="button"
                    className="btn btn-secondary sh-small"
                    aria-disabled={off} // `disabled` would take the keyboard focus away
                    onClick={() => !off && onPrint(order, kind)}
                  >
                    {mt(PRINT_LABEL[kind])}
                  </button>
                ))}
              {isOpen(order.status) && (
                <button
                  type="button"
                  className="btn btn-secondary sh-small"
                  aria-disabled={off}
                  onClick={() => {
                    if (off) return;
                    const question = taken
                      ? mt('Cancel this order? Its pieces go back to the stock: {{count}}.', { count: taken })
                      : mt('Cancel this order? It took no pieces from the stock, so the stock stays as it is.');
                    if (window.confirm(question)) cancel.mutate();
                  }}
                >
                  {mt('Cancel order')}
                </button>
              )}
              {canReturn(order) && !back && (
                <button
                  type="button"
                  className="btn btn-secondary sh-small"
                  disabled={off}
                  onClick={() =>
                    setBack({
                      kind: order.status === 'delivered' || order.status === 'returned' ? 'return' : 'rto',
                      reason: '',
                      condition: '',
                      note: null,
                    })
                  }
                >
                  {mt('Record a return or RTO')}
                </button>
              )}
              <span className="sh-muted" role="status">
                {dirty && mt('Save your changes first.')}
              </span>
            </div>
          )}
          {back && (
            <ReturnForm
              back={back}
              taken={taken}
              saving={giveBack.isPending}
              onChange={patch => setBack({ ...back, ...patch })}
              onSave={record => giveBack.mutate(record)}
              onCancel={() => {
                setBack(null);
                facts.current?.focus();
              }}
            />
          )}
          {order.returnRecord && (
            <div className="sh-note">
              <p>
                <strong>{mt(KIND_LABEL[order.returnRecord.kind])}</strong> · {timeText(order.returnRecord.at)}
              </p>
              <p>
                {mt(REASON_LABEL[order.returnRecord.reason])}. {mt(CONDITION_LABEL[order.returnRecord.condition])}.
              </p>
              {order.returnRecord.note && <p className="sh-text">{order.returnRecord.note}</p>}
            </div>
          )}
          <Items order={order} />
          {order.platformId !== DIRECT && !inShopify && order.settlements && <Payout order={order} />}
          <form
            id={formId}
            className="sh-form"
            onSubmit={e => {
              e.preventDefault();
              if (dirty && !running) save.mutate({ order, sent: changes });
            }}
          >
            <fieldset disabled={inShopify || !!order.invoiceNo || order.status === 'cancelled'}>
              <legend>{mt('Buyer')}</legend>
              {order.invoiceNo && (
                <p className="sh-muted">{mt('This order has an invoice, so its buyer cannot be changed.')}</p>
              )}
              <div className="sh-fields">
                {field('buyerName', mt('Name'), { maxLength: 100 })}
                <label>
                  {mt('State')}
                  <select value={state} onChange={e => setTyped(t => ({ ...t, buyerState: e.target.value }))}>
                    <option value="">{mt('Not known')}</option>
                    {/* A file can hold a state in other words. */}
                    {[...new Set([...(saved?.buyerState ? [saved.buyerState] : []), ...STATES])].map(name => (
                      <option key={name}>{name}</option>
                    ))}
                  </select>
                </label>
                {field('buyerPincode', mt('Pincode'), {
                  maxLength: 6,
                  pattern: '[1-9][0-9]{5}',
                  title: mt('6 digits, and the first is not 0'),
                })}
              </div>
            </fieldset>
            <fieldset disabled={inShopify || !isStep(order.status)}>
              <legend>{mt('Parcel')}</legend>
              <div className="sh-fields">
                {field('awb', mt('AWB (tracking number)'), { maxLength: 60 })}
                {field('courier', mt('Courier'), { maxLength: 60 })}
              </div>
            </fieldset>
          </form>
        </>
      )}
    </Modal>
  );
}

function Items({ order }: { order: Order }) {
  const mt = useMt();
  const costs = order.items.some(i => i.costPaise !== null);
  return (
    <div className="sh-table-wrap" role="region" aria-label={mt('Items')} tabIndex={0}>
      <table>
        <thead>
          <tr>
            <th scope="col">{mt('Item')}</th>
            <th scope="col">HSN</th>
            <th scope="col" className="sh-num">
              GST %
            </th>
            <th scope="col" className="sh-num">
              {mt('Pieces')}
            </th>
            <th scope="col" className="sh-num">
              {mt('Price of one piece')}
            </th>
            {costs && (
              <th scope="col" className="sh-num">
                {mt('Cost of one piece')}
              </th>
            )}
            <th scope="col" className="sh-num">
              {mt('Total')}
            </th>
          </tr>
        </thead>
        <tbody>
          {order.items.map((item, n) => (
            <tr key={n}>
              <th scope="row">
                {item.name}
                <div className="sh-muted">
                  {item.sku} {!item.skuId && <span className="sh-chip is-warn">{mt('Not in the catalog')}</span>}
                </div>
              </th>
              <td>{item.hsn}</td>
              <td className="sh-num">{item.gstRate}</td>
              <td className="sh-num">{item.qty}</td>
              <td className="sh-num">{rupees(item.pricePaise)}</td>
              {costs && <td className="sh-num">{item.costPaise !== null && rupees(item.costPaise)}</td>}
              <td className="sh-num">{rupees(item.pricePaise * item.qty)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <th scope="row" colSpan={costs ? 6 : 5}>
              {mt('Total')}
            </th>
            <td className="sh-num">
              <strong>{rupees(order.totalPaise)}</strong>
            </td>
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

/** What the marketplace should pay for the order and what it did pay. Only for roles that get these numbers. */
function Payout({ order }: { order: Order }) {
  const mt = useMt();
  const { expectedPayoutPaise: expected, settledPaise: paid, settlementState: state, settlements = [] } = order;
  return (
    <dl className="sh-orders-facts">
      <div>
        <dt>{mt('Expected payout')}</dt>
        <dd>
          {typeof expected === 'number' ? (
            rupees(expected)
          ) : (
            <span className="sh-muted">
              {mt('Not known: a price, the GST % or a fee of the marketplace was missing when the order came in.')}
            </span>
          )}
        </dd>
      </div>
      <div>
        <dt>{mt('Paid by the marketplace')}</dt>
        <dd>
          {typeof paid === 'number' ? rupees(paid) : <span className="sh-muted">{mt('Nothing yet')}</span>}{' '}
          {state && (
            <span className={`sh-chip is-${{ matched: 'ready', short: 'error', over: 'warn' }[state]}`}>
              {mt(SETTLEMENT_LABEL[state])}
            </span>
          )}
          {settlements.length > 1 &&
            settlements.map(s => (
              <div key={s.ref} className="sh-muted">
                {rupees(s.paise)} {s.on && `· ${dayText(s.on)}`}
              </div>
            ))}
        </dd>
      </div>
    </dl>
  );
}

function ReturnForm({
  back,
  taken,
  saving,
  onChange,
  onSave,
  onCancel,
}: {
  back: Back;
  /** Pieces the order took from the stock. */
  taken: number;
  saving: boolean;
  onChange: (patch: Partial<Back>) => void;
  onSave: (record: NewReturn) => void;
  onCancel: () => void;
}) {
  const mt = useMt();
  const name = useId();
  return (
    <form
      className="sh-form"
      onSubmit={e => {
        e.preventDefault();
        const { kind, reason, condition, note } = back;
        if (reason && condition && !saving) onSave({ kind, reason, condition, note });
      }}
    >
      <fieldset>
        <legend>{mt('Record a return or RTO')}</legend>
        {keysOf(KIND_LABEL).map(kind => (
          <label key={kind} className="sh-check">
            <input
              type="radio"
              name={`${name}-kind`}
              checked={back.kind === kind}
              autoFocus={back.kind === kind}
              onChange={() => onChange({ kind, reason: back.reason && fitsKind(back.reason, kind) ? back.reason : '' })}
            />
            {mt(KIND_LABEL[kind])}
          </label>
        ))}
        <label className="sh-orders-wide">
          {mt('Reason')}
          <select required value={back.reason} onChange={e => onChange({ reason: e.target.value as ReturnReason })}>
            <option value="" disabled>
              {mt('Choose…')}
            </option>
            {keysOf(REASON_LABEL)
              .filter(reason => fitsKind(reason, back.kind))
              .map(reason => (
                <option key={reason} value={reason}>
                  {mt(REASON_LABEL[reason])}
                </option>
              ))}
          </select>
        </label>
        <p className="sh-sub">{mt('How are the pieces?')}</p>
        {keysOf(CONDITION_LABEL).map(condition => (
          <label key={condition} className="sh-check">
            <input
              type="radio"
              required
              name={`${name}-condition`}
              checked={back.condition === condition}
              onChange={() => onChange({ condition })}
            />
            {mt(CONDITION_LABEL[condition])}
          </label>
        ))}
        {!taken && (
          <p className="sh-muted">
            {mt('This order took no pieces from the stock, so the stock stays as it is in both cases.')}
          </p>
        )}
        <label className="sh-orders-wide">
          {mt('Note')}
          <textarea
            className="input"
            rows={2}
            maxLength={300}
            value={back.note ?? ''}
            onChange={e => onChange({ note: e.target.value || null })}
          />
        </label>
        <div className="sh-row">
          <button type="submit" className="btn btn-primary sh-small" aria-disabled={saving}>
            {saving ? mt('Saving…') : mt('Save the return')}
          </button>
          <button type="button" className="btn btn-secondary sh-small" onClick={onCancel}>
            {mt('Cancel')}
          </button>
        </div>
      </fieldset>
    </form>
  );
}
