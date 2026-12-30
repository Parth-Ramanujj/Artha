import { useId, useRef } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { useMt } from '../../../i18n/marketing';
import { FIRST_ROW, keyOf, type Draft } from './form/draft';
import type { CatalogField, FormSku } from './form/types';

const MAX_SKUS = 100; // of one product, as the API allows

/** The sizes and colours of a product: one row for each SKU. */
export function ProductVariants({
  fields,
  skus,
  draft,
  textOf,
  marks,
  onWrite,
  onRows,
}: {
  fields: CatalogField[];
  skus: FormSku[];
  draft: Draft;
  textOf: (key: string) => string;
  /** What is wrong, by keyOf(). */
  marks: Record<string, string>;
  onWrite: (key: string, text: string) => void;
  /** The rows that were added and taken away. */
  onRows: (rows: Pick<Draft, 'added' | 'removed'>) => void;
}) {
  const mt = useMt();
  const id = useId();
  const add = useRef<HTMLButtonElement>(null);
  const { added, removed } = draft;
  const rows = [
    ...skus.filter(s => !removed.includes(s.id)).map(s => ({ id: s.id, saved: s })),
    ...added.map(row => ({ id: row, saved: null })),
  ];
  const labelOf = (f: CatalogField) => (f.type === 'money' ? `${mt(f.label)} (₹)` : mt(f.label));
  const gone = skus.filter(s => removed.includes(s.id)).map(s => s.sku);

  return (
    <section>
      <h3>{mt('Sizes, colours and prices')}</h3>
      <p className="sh-muted">
        {mt('One row for each size or colour. Prices include GST. A SKU cannot be changed after it is saved.')}{' '}
        {mt('You get a warning when the stock falls to the number in "Low stock at".')}
      </p>
      <div
        className="sh-table-wrap"
        role="region"
        aria-label={mt('Sizes, colours and prices')}
        tabIndex={0}
        onKeyDown={e => {
          // A barcode scanner ends with Enter, which would save the half-filled form.
          if (e.key === 'Enter' && e.target instanceof HTMLInputElement) e.preventDefault();
        }}
      >
        <table className="sh-form-variants">
          <thead>
            <tr>
              {fields.map(f => (
                <th key={f.key} scope="col">
                  {labelOf(f)}
                </th>
              ))}
              <th scope="col">{mt('Actions')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row, n) => {
              const name = row.saved?.sku || textOf(keyOf(row.id, 'sku')) || mt('Row {{n}}', { n: n + 1 });
              return (
                <tr key={row.id}>
                  {fields.map(f => {
                    const key = keyOf(row.id, f.key);
                    if (row.saved && f.key === 'sku')
                      return (
                        <th key={f.key} scope="row">
                          {row.saved.sku}
                        </th>
                      );
                    return (
                      <td key={f.key}>
                        <input
                          className="input"
                          aria-label={`${labelOf(f)}: ${name}`}
                          aria-invalid={!!marks[key]}
                          aria-describedby={`${id}-${key}`}
                          inputMode={f.type === 'text' ? undefined : 'decimal'}
                          maxLength={f.key === 'sku' ? f.max : undefined}
                          autoFocus={f.key === 'sku' && row.id !== FIRST_ROW}
                          value={textOf(key)}
                          onChange={e => onWrite(key, e.target.value)}
                        />
                        <span id={`${id}-${key}`} className="sh-form-error">
                          {marks[key]}
                        </span>
                        {f.key === 'stock' && row.saved && row.saved.stockTotal !== row.saved.stock && (
                          <span className="sh-muted">
                            {mt('{{count}} in all warehouses', { count: row.saved.stockTotal })}
                          </span>
                        )}
                      </td>
                    );
                  })}
                  <td>
                    <button
                      type="button"
                      className="btn btn-secondary sh-small"
                      aria-label={`${mt('Remove')}: ${name}`}
                      disabled={rows.length === 1}
                      onClick={() => {
                        onRows(
                          row.saved
                            ? { added, removed: [...removed, row.id] }
                            : { added: added.filter(a => a !== row.id), removed },
                        );
                        add.current?.focus(); // this row is about to go, and the focus with it
                      }}
                    >
                      <Trash2 size={14} aria-hidden="true" />
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="sh-row">
        <button
          type="button"
          ref={add}
          className="btn btn-secondary sh-small"
          disabled={rows.length >= MAX_SKUS}
          onClick={() => onRows({ added: [...added, `new-${1 + Number(added.at(-1)?.slice(4) ?? 0)}`], removed })}
        >
          <Plus size={14} aria-hidden="true" /> {mt('Add a size or colour')}
        </button>
      </div>
      <div role="status">
        {gone.length > 0 && (
          <p className="sh-note is-warn">
            {mt('Deleted when you save: {{skus}}', { skus: gone.join(', ') })}{' '}
            <button
              type="button"
              className="sh-link"
              onClick={() => {
                onRows({ added, removed: [] });
                add.current?.focus();
              }}
            >
              {mt('Keep them')}
            </button>
          </p>
        )}
      </div>
    </section>
  );
}
