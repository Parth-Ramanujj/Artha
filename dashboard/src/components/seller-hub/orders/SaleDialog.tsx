import { useId, useRef, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Plus, Trash2 } from 'lucide-react';
import { useUnsavedWarning } from '../../../hooks/useUnsavedWarning';
import { useMt } from '../../../i18n/marketing';
import { rupees } from '../../../utils/walletFormat';
import { Modal } from '../../Modal';
import { useToast } from '../texts/useToast';
import { useHub } from '../hub';
import { indiaToday } from '../labels';
import { paiseOf, rupeesText } from '../money';
import { serverText } from '../texts/serverText';
import { ORDERS, ordersApi, useOrdersChanged } from './api';
import { STATES } from './labels';
import type { Sellable } from './types';

interface Line {
  sku: string;
  name: string;
  /** null: not known to this role. */
  pieces: number | null;
  qty: string;
  price: string;
}

const nameOf = (s: Sellable) => [s.name, s.color, s.size].filter(Boolean).join(', ');

/** Not crypto.randomUUID, which is missing on an address without https. */
const newRequestId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');

/** A sale outside the marketplaces: the own shop, a phone call, WhatsApp. */
export function SaleDialog({ onClose }: { onClose: () => void }) {
  const mt = useMt();
  const toast = useToast();
  const { can } = useHub();
  const changed = useOrdersChanged();
  const formId = useId();
  const search = useRef<HTMLInputElement>(null);
  const today = indiaToday();
  /** Stays the same until the sale is saved: when only the answer was lost, Save again makes no second sale. */
  const [requestId] = useState(newRequestId);
  const [lines, setLines] = useState<Line[]>([]);
  const [text, setText] = useState('');
  const [day, setDay] = useState(today);
  const [form, setForm] = useState({
    orderId: '',
    buyerName: '',
    buyerState: '',
    buyerPincode: '',
    awb: '',
    courier: '',
  });
  const dirty = lines.length > 0 || day !== today || Object.values(form).some(Boolean);
  useUnsavedWarning(dirty);
  const close = () => {
    if (!dirty || window.confirm(mt('Close without saving? Your changes will be lost.'))) onClose();
  };

  const knowsPrices = can('catalog');
  const knowsSkus = knowsPrices || can('stock');
  const sellable = useQuery({
    queryKey: [...ORDERS, 'sellable', knowsPrices],
    queryFn: () => ordersApi.sellable(knowsPrices),
    enabled: knowsSkus,
  });
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  const found = words.length
    ? (sellable.data ?? [])
        .filter(s => {
          const all = `${s.sku} ${nameOf(s)}`.toLowerCase();
          return words.every(word => all.includes(word));
        })
        .slice(0, 8)
    : [];

  const add = (line: Pick<Line, 'sku' | 'name' | 'pieces' | 'price'>) => {
    setLines(old =>
      old.some(l => l.sku === line.sku)
        ? old.map(l => (l.sku === line.sku ? { ...l, qty: String(Number(l.qty) + 1) } : l))
        : [...old, { ...line, qty: '1' }],
    );
    setText('');
    search.current?.focus();
  };
  const addKnown = (s: Sellable) =>
    add({ sku: s.sku, name: nameOf(s), pieces: s.pieces, price: rupeesText(s.pricePaise) });
  /** Enter, also from a barcode scanner: the exact SKU, or the only one that fits. */
  const addTyped = () => {
    const typed = text.trim();
    if (!typed) return;
    if (!knowsSkus) return add({ sku: typed, name: '', pieces: null, price: '' }); // the API checks it
    const one = sellable.data?.find(s => s.sku.toLowerCase() === typed.toLowerCase());
    if (one ?? found.length === 1) addKnown(one ?? found[0]);
  };
  const change = (at: number, patch: Partial<Line>) =>
    setLines(old => old.map((l, n) => (n === at ? { ...l, ...patch } : l)));

  const totals = lines.map(l => (paiseOf(l.price) ?? NaN) * Number(l.qty));
  const total = totals.reduce((sum, n) => sum + n, 0);
  const save = useMutation({
    mutationFn: () =>
      ordersApi.sell({
        requestId,
        ...Object.fromEntries(Object.entries(form).filter(([, value]) => value.trim())),
        ...(day !== today && { orderedAt: `${day}T12:00:00+05:30` }),
        items: lines.map(l => ({ sku: l.sku, qty: Number(l.qty), pricePaise: paiseOf(l.price) })),
      }),
    onSuccess: order => {
      toast.success(mt('Sale saved'), order.orderId);
      onClose();
    },
    onError: e => toast.error(mt('Could not save'), e.message),
    onSettled: () => void changed(true), // also after an error: it can be saved all the same
  });
  const field = (
    key: keyof typeof form,
    label: string,
    input: { maxLength: number; pattern?: string; title?: string },
  ) => (
    <label>
      {label}
      <input
        className="input"
        {...input}
        value={form[key]}
        onChange={e => setForm(f => ({ ...f, [key]: e.target.value }))}
      />
    </label>
  );

  return (
    <Modal
      title={mt('Add own sale')}
      onClose={close}
      closeLabel={mt('Close')}
      className="sh-modal is-wide"
      footer={
        <>
          <button type="button" className="btn btn-secondary" onClick={close}>
            {mt('Cancel')}
          </button>
          {/* Not `disabled`: after an error the keyboard would have lost its place. */}
          <button
            type="submit"
            form={formId}
            className="btn btn-primary"
            aria-disabled={!lines.length || save.isPending}
          >
            {save.isPending ? mt('Saving…') : mt('Save sale')}
          </button>
        </>
      }
    >
      <p>{mt('For a sale in your shop, by phone or on WhatsApp. The pieces are taken out of your stock.')}</p>
      <div>
        <div className="sh-row">
          <input
            ref={search}
            type="search"
            className="input sh-search"
            aria-label={knowsSkus ? mt('Search product name or SKU') : mt('SKU')}
            placeholder={knowsSkus ? mt('Search product name or SKU') : mt('SKU')}
            maxLength={80}
            value={text}
            onChange={e => setText(e.target.value)}
            onKeyDown={e => {
              if (e.key !== 'Enter') return;
              e.preventDefault();
              addTyped();
            }}
          />
          {!knowsSkus && (
            <button type="button" className="btn btn-secondary sh-small" disabled={!text.trim()} onClick={addTyped}>
              <Plus size={14} aria-hidden="true" /> {mt('Add')}
            </button>
          )}
        </div>
        <div role="status">
          {sellable.isLoading && <p className="sh-muted">{mt('Loading…')}</p>}
          {sellable.error && (
            <p className="sh-orders-problem">
              {mt('Could not load the products: {{reason}}', { reason: serverText(mt, sellable.error.message) })}{' '}
              <button type="button" className="sh-link" onClick={() => void sellable.refetch()}>
                {mt('Try again')}
              </button>
            </p>
          )}
          {sellable.data && words.length > 0 && !found.length && (
            <p className="sh-muted">{mt('No product fits. Add it to the catalog first.')}</p>
          )}
        </div>
        {found.length > 0 && (
          <ul className="sh-orders-found" aria-label={mt('Products')}>
            {found.map(s => (
              <li key={s.sku}>
                <button type="button" className="btn btn-secondary sh-small" onClick={() => addKnown(s)}>
                  <Plus size={14} aria-hidden="true" />
                  <span>
                    <strong>{s.sku}</strong> {nameOf(s)}
                    {s.pricePaise !== null && ` · ${rupees(s.pricePaise)}`} ·{' '}
                    {mt('{{count}} in stock', { count: s.pieces })}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <form
        id={formId}
        className="sh-form"
        onSubmit={e => {
          e.preventDefault();
          if (!lines.length || save.isPending) return;
          const wrong = lines.find(l => Number.isNaN(paiseOf(l.price)));
          if (wrong) toast.error(mt('Could not save'), mt('Check the price of {{sku}}.', { sku: wrong.sku }));
          else save.mutate();
        }}
      >
        {lines.length > 0 && (
          <div className="sh-table-wrap">
            <table className="sh-orders-sale">
              <thead>
                <tr>
                  <th scope="col">{mt('Item')}</th>
                  <th scope="col">{mt('Pieces')}</th>
                  <th scope="col">{mt('Price of one piece (₹, with GST)')}</th>
                  <th scope="col" className="sh-num">
                    {mt('Total')}
                  </th>
                  <th scope="col">{mt('Actions')}</th>
                </tr>
              </thead>
              <tbody>
                {lines.map((l, n) => (
                  <tr key={l.sku}>
                    <th scope="row">
                      {l.sku}
                      <div className="sh-muted">
                        {l.name} {l.pieces !== null && `· ${mt('{{count}} in stock', { count: l.pieces })}`}
                      </div>
                    </th>
                    <td>
                      <input
                        type="number"
                        className="input"
                        required
                        min={1}
                        max={100_000}
                        aria-label={`${mt('Pieces')}: ${l.sku}`}
                        value={l.qty}
                        onChange={e => change(n, { qty: e.target.value })}
                      />
                    </td>
                    <td>
                      <input
                        className="input"
                        inputMode="decimal"
                        // Without the catalog the price is not known here, and the API takes the one of the catalog.
                        required={knowsPrices}
                        placeholder={knowsPrices ? undefined : mt('As in the catalog')}
                        aria-label={`${mt('Price of one piece')}: ${l.sku}`}
                        value={l.price}
                        onChange={e => change(n, { price: e.target.value })}
                      />
                    </td>
                    <td className="sh-num">{Number.isFinite(totals[n]) && rupees(totals[n])}</td>
                    <td>
                      <button
                        type="button"
                        className="btn btn-secondary sh-small"
                        aria-label={`${mt('Remove')}: ${l.sku}`}
                        onClick={() => {
                          setLines(old => old.filter((_, i) => i !== n));
                          search.current?.focus();
                        }}
                      >
                        <Trash2 size={14} aria-hidden="true" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
              {Number.isFinite(total) && (
                <tfoot>
                  <tr>
                    <th scope="row" colSpan={3}>
                      {mt('Total')}
                    </th>
                    <td className="sh-num">
                      <strong>{rupees(total)}</strong>
                    </td>
                    <td />
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        )}
        <fieldset>
          <legend>{mt('Buyer')}</legend>
          <div className="sh-fields">
            {field('buyerName', mt('Name'), { maxLength: 100 })}
            <label>
              {mt('State')}
              <select value={form.buyerState} onChange={e => setForm(f => ({ ...f, buyerState: e.target.value }))}>
                <option value="">{mt('Not known')}</option>
                {STATES.map(name => (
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
          <p className="sh-muted">{mt('An invoice needs the state of the buyer.')}</p>
        </fieldset>
        <div className="sh-fields">
          <label>
            {mt('Day of the sale')}
            <input
              type="date"
              className="input"
              required
              min="2000-01-01"
              max={today}
              value={day}
              onChange={e => setDay(e.target.value)}
            />
          </label>
          {field('orderId', mt('Your order number (empty: the next one, such as D-000001)'), { maxLength: 80 })}
          {field('awb', mt('AWB (tracking number)'), { maxLength: 60 })}
          {field('courier', mt('Courier'), { maxLength: 60 })}
        </div>
      </form>
    </Modal>
  );
}
