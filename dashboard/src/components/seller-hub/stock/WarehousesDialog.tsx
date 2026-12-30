import { useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useUnsavedWarning } from '../../../hooks/useUnsavedWarning';
import { useMt } from '../../../i18n/marketing';
import { Modal } from '../../Modal';
import { useToast } from '../texts/useToast';
import { refresh } from '../photos/api';
import { stockApi } from './api';
import type { StockList, Warehouse } from './types';

const EMPTY = { id: null as string | null, name: '', pincode: '' };

/** The places where stock is kept, besides the main one: add, rename, delete. */
export function WarehousesDialog({ stock, onClose }: { stock: StockList; onClose: () => void }) {
  const mt = useMt();
  const toast = useToast();
  const qc = useQueryClient();
  const nameField = useRef<HTMLInputElement>(null);
  const [before, setBefore] = useState(EMPTY);
  const [form, setForm] = useState(EMPTY);
  const dirty = form.name !== before.name || form.pincode !== before.pincode;
  useUnsavedWarning(dirty);
  const start = (next: typeof EMPTY) => {
    setBefore(next);
    setForm(next);
    nameField.current?.focus();
  };
  const mayLose = () => !dirty || window.confirm(mt('Close without saving? Your changes will be lost.'));

  const save = useMutation({
    mutationFn: () => stockApi.saveWarehouse(form.id, { name: form.name.trim(), pincode: form.pincode.trim() || null }),
    onSuccess: () => {
      toast.success(mt('Saved'));
      start(EMPTY);
      return refresh(qc, 'stock');
    },
    onError: e => toast.error(mt('Could not save'), e.message),
  });
  const remove = useMutation({
    mutationFn: (w: Warehouse) => stockApi.deleteWarehouse(w.id),
    onSuccess: ({ movedToMain }, w) => {
      toast.success(
        mt('{{name}} is deleted', { name: w.name }),
        mt('Pieces moved to the main warehouse: {{count}}', { count: movedToMain.toLocaleString('en-IN') }),
      );
      if (form.id === w.id) start(EMPTY);
    },
    onError: e => toast.error(mt('Could not delete'), e.message),
    onSettled: () => refresh(qc, 'stock', 'catalog', 'overview'),
  });

  const askToDelete = (w: Warehouse) => {
    if (remove.isPending) return;
    const count = stock.items.reduce((sum, item) => sum + (item.byWarehouse[w.id] ?? 0), 0);
    const question = mt('Delete {{name}}? Its stock moves to the main warehouse. Pieces: {{count}}.', {
      name: w.name,
      count: count.toLocaleString('en-IN'),
    });
    if (!window.confirm(question)) return;
    nameField.current?.focus(); // this row is about to go, and the focus with it
    remove.mutate(w);
  };

  return (
    <Modal
      title={mt('Warehouses')}
      onClose={() => mayLose() && onClose()}
      closeLabel={mt('Close')}
      className="sh-modal"
    >
      <p>{mt('The main warehouse is always there. Add the other places where you keep stock.')}</p>
      {stock.warehouses.length > 0 && (
        <ul className="sh-stock-places" aria-label={mt('Warehouses')}>
          {stock.warehouses.map(w => (
            <li key={w.id} className="sh-row">
              <span>
                {w.name} {w.pincode && <span className="sh-muted">{w.pincode}</span>}
              </span>
              <button
                type="button"
                className="btn btn-secondary sh-small"
                aria-label={`${mt('Edit')}: ${w.name}`}
                onClick={() => mayLose() && start({ id: w.id, name: w.name, pincode: w.pincode ?? '' })}
              >
                {mt('Edit')}
              </button>
              <button
                type="button"
                className="btn btn-secondary sh-small"
                aria-label={`${mt('Delete')}: ${w.name}`}
                aria-disabled={remove.isPending}
                onClick={() => askToDelete(w)}
              >
                {mt('Delete')}
              </button>
            </li>
          ))}
        </ul>
      )}
      <form
        className="sh-form"
        onSubmit={e => {
          e.preventDefault();
          if (!save.isPending) save.mutate();
        }}
      >
        <fieldset>
          <legend>{form.id ? mt('Change {{name}}', { name: before.name }) : mt('Add a warehouse')}</legend>
          <div className="sh-fields">
            <label>
              {mt('Name')}
              <input
                ref={nameField}
                className="input"
                required
                maxLength={80}
                pattern=".*\S.*"
                value={form.name}
                onChange={e => setForm(f => ({ ...f, name: e.target.value }))}
              />
            </label>
            <label>
              {mt('PIN code (optional)')}
              <input
                className="input"
                inputMode="numeric"
                maxLength={6}
                pattern="[1-9][0-9]{5}"
                title={mt('6 digits, and the first is not 0')}
                value={form.pincode}
                onChange={e => setForm(f => ({ ...f, pincode: e.target.value }))}
              />
            </label>
          </div>
          <div className="sh-row">
            <button type="submit" className="btn btn-primary sh-small" aria-disabled={save.isPending}>
              {save.isPending ? mt('Saving…') : form.id ? mt('Save') : mt('Add')}
            </button>
            {form.id && (
              <button type="button" className="btn btn-secondary sh-small" onClick={() => start(EMPTY)}>
                {mt('Cancel')}
              </button>
            )}
          </div>
        </fieldset>
      </form>
    </Modal>
  );
}
