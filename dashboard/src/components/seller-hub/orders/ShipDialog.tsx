import { useId, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { useUnsavedWarning } from '../../../hooks/useUnsavedWarning';
import { useMt } from '../../../i18n/marketing';
import { Modal } from '../../Modal';
import { useToast } from '../texts/useToast';
import { useHub } from '../hub';
import { serverText } from '../texts/serverText';
import { ordersApi, useOrdersChanged } from './api';
import { DIRECT, canMove } from './orderRules';
import type { Order } from './types';

/** The AWB and the courier of each order that leaves. One AWB is one parcel, so each order has its own line. */
export function ShipDialog({ orders, onClose }: { orders: Order[]; onClose: () => void }) {
  const mt = useMt();
  const toast = useToast();
  const { platformName } = useHub();
  const changed = useOrdersChanged();
  const formId = useId();
  const [left, setLeft] = useState(() => orders.filter(o => canMove(o.status, 'shipped')));
  const [typed, setTyped] = useState<Record<string, { awb?: string; courier?: string }>>({});
  const [problems, setProblems] = useState<Record<string, string>>({});
  const value = (o: Order, key: 'awb' | 'courier') => typed[o.id]?.[key] ?? o[key] ?? '';
  const focusAwb = (o: Order) => document.getElementById(`${formId}-${o.id}`)?.focus();
  const type = (id: string, patch: { awb?: string; courier?: string }) =>
    setTyped(old => ({ ...old, [id]: { ...old[id], ...patch } }));
  const dirty = Object.keys(typed).length > 0;
  useUnsavedWarning(dirty);
  const ship = useMutation({
    mutationFn: async () => {
      const failed: Record<string, string> = {};
      // One after the other: the API takes one AWB at a time.
      for (const o of left)
        try {
          const parcel = { awb: value(o, 'awb').trim(), courier: value(o, 'courier').trim() };
          const { results } = await ordersApi.move([o.id], 'shipped', parcel);
          if (results[0].error) failed[o.id] = results[0].error;
        } catch (e) {
          failed[o.id] = (e as Error).message;
        }
      return failed;
    },
    onSuccess: failed => {
      const bad = left.filter(o => failed[o.id]);
      if (bad.length < left.length)
        toast.success(mt('Orders changed: {{count}}', { count: left.length - bad.length }), mt('Shipped'));
      void changed();
      setProblems(failed);
      setLeft(bad);
      if (bad.length)
        focusAwb(bad[0]); // the line with the focus can be one that goes away
      else onClose();
    },
  });
  const close = () => {
    if (ship.isPending) return;
    if (!dirty || window.confirm(mt('Close without saving? Your changes will be lost.'))) onClose();
  };
  const skipped = orders.length - orders.filter(o => canMove(o.status, 'shipped')).length;
  const courier = left.length > 1 ? value(left[0], 'courier').trim() : '';

  return (
    <Modal
      title={mt('Mark shipped')}
      onClose={close}
      closeLabel={mt('Close')}
      hideCloseButton={ship.isPending}
      className="sh-modal is-wide"
      footer={
        <>
          <button type="button" className="btn btn-secondary" disabled={ship.isPending} onClick={close}>
            {mt('Cancel')}
          </button>
          <button type="submit" form={formId} className="btn btn-primary" disabled={!left.length || ship.isPending}>
            {ship.isPending ? mt('Saving…') : mt('Mark shipped')}
          </button>
        </>
      }
    >
      <p>{mt('Write the AWB (tracking number) of each parcel. It is on the label of the courier.')}</p>
      {left.some(o => o.platformId === DIRECT) && (
        <p className="sh-muted">
          {mt('Did you hand it over yourself, without a courier? Write "By hand" as the AWB.')}
        </p>
      )}
      {skipped > 0 && (
        <p className="sh-note">
          {mt('Not in this list, because they have already left or have ended: {{count}}', { count: skipped })}
        </p>
      )}
      <form
        id={formId}
        onSubmit={e => {
          e.preventDefault();
          if (!ship.isPending) ship.mutate();
        }}
      >
        <div className="sh-table-wrap">
          <table className="sh-orders-ship">
            <thead>
              <tr>
                <th scope="col">{mt('Order')}</th>
                <th scope="col">{mt('AWB')}</th>
                <th scope="col">{mt('Courier')}</th>
              </tr>
            </thead>
            <tbody>
              {left.map(o => (
                <tr key={o.id}>
                  <th scope="row">
                    {o.orderId}
                    <div className="sh-muted">{platformName(o.platformId)}</div>
                    {problems[o.id] && (
                      <p className="sh-orders-problem" role="alert">
                        {serverText(mt, problems[o.id])}
                      </p>
                    )}
                  </th>
                  <td>
                    <input
                      id={`${formId}-${o.id}`}
                      className="input"
                      required
                      pattern=".*\S.*"
                      maxLength={60}
                      aria-label={`${mt('AWB')}: ${o.orderId}`}
                      value={value(o, 'awb')}
                      onChange={e => type(o.id, { awb: e.target.value })}
                    />
                  </td>
                  <td>
                    <input
                      className="input"
                      maxLength={60}
                      aria-label={`${mt('Courier')}: ${o.orderId}`}
                      value={value(o, 'courier')}
                      onChange={e => type(o.id, { courier: e.target.value })}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </form>
      {courier && left.some(o => !value(o, 'courier')) && (
        <button
          type="button"
          className="btn btn-secondary sh-small sh-orders-start"
          onClick={() => {
            left.forEach(o => !value(o, 'courier') && type(o.id, { courier }));
            focusAwb(left[0]); // nothing is empty now, so this button goes away
          }}
        >
          {mt('Use {{courier}} for the empty ones too', { courier })}
        </button>
      )}
    </Modal>
  );
}
