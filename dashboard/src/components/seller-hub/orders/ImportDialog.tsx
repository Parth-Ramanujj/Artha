import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { useMt } from '../../../i18n/marketing';
import { escapeCsvCell } from '../../../utils/csv';
import { Modal } from '../../Modal';
import { saveBlob } from '../../scraping/form';
import { ColumnPicker, FileButton } from '../kit';
import { indiaToday, keysOf } from '../labels';
import { serverText } from '../texts/serverText';
import { ordersApi, useOrdersChanged } from './api';
import { FIELD_LABEL } from './labels';
import { columnsOf, fieldsOf } from './orderRules';
import { SourceSelect } from './parts';
import type { OrderImport } from './types';

const MB = 1024 * 1024;

/** The order file of a marketplace: which one, the file, its columns, and then what came of it. */
export function ImportDialog({ platformId, onClose }: { platformId: string; onClose: () => void }) {
  const mt = useMt();
  const changed = useOrdersChanged();
  const [source, setSource] = useState(platformId);
  const [columns, setColumns] = useState<(string | null)[]>([]);
  const [takeStock, setTakeStock] = useState(true);

  const preview = useMutation({
    mutationFn: async (file: File) => {
      if (file.size > 15 * MB) throw new Error(mt('The file is over {{n}} MB. Split it into parts.', { n: 15 }));
      return ordersApi.previewFile(file);
    },
    onSuccess: ({ headings, columns: guessed }) => setColumns(fieldsOf(headings, guessed)),
  });
  const file = preview.variables;
  const save = useMutation({
    mutationFn: (chosen: File) => ordersApi.importFile(chosen, source, columnsOf(columns), takeStock),
    onSettled: () => void changed(true), // also after an error: the answer can get lost on the way
  });
  const close = () => {
    if (!save.isPending) onClose();
  };
  const ready = !!preview.data && !!source && columns.includes('orderId') && columns.includes('sku');

  return (
    <Modal
      title={mt('Import orders')}
      onClose={close}
      closeLabel={mt('Close')}
      hideCloseButton={save.isPending}
      className="sh-modal is-wide"
      footer={
        <>
          {!save.data && (
            <button type="button" className="btn btn-secondary" disabled={save.isPending} onClick={close}>
              {mt('Cancel')}
            </button>
          )}
          {/* One button for both: the keyboard focus stays on it when the result comes. */}
          <button
            type="button"
            className="btn btn-primary"
            aria-disabled={!save.data && (!ready || save.isPending)}
            onClick={() => {
              if (save.data) onClose();
              else if (ready && !save.isPending) save.mutate(file!);
            }}
          >
            {save.data ? mt('Done') : save.isPending ? mt('Importing…') : mt('Import')}
          </button>
        </>
      }
    >
      {save.data ? (
        <Result result={save.data} />
      ) : (
        <>
          <div>
            <p className="sh-sub">{mt('1. Where is the file from?')}</p>
            <SourceSelect value={source} onChange={setSource} empty={mt('Choose…')} disabled={save.isPending} />
          </div>
          <div>
            <p className="sh-sub">{mt('2. The order file')}</p>
            <div className="sh-row">
              <FileButton
                accept=".csv,.txt,.tsv,.xlsx"
                disabled={preview.isPending || save.isPending}
                onFile={chosen => {
                  save.reset();
                  preview.mutate(chosen);
                }}
              >
                {preview.data ? mt('Choose another file') : mt('Choose file')}
              </FileButton>
              <span role="status">
                {preview.isPending
                  ? mt('Reading the file…')
                  : preview.data && mt('{{name}}: {{count}} rows', { name: file!.name, count: preview.data.rowCount })}
              </span>
            </div>
            <p className="sh-muted">
              {mt(
                'Download the order report from the seller panel. CSV, TXT or XLSX, at most 20,000 rows. An order you already have is not added twice: it only moves forward.',
              )}
            </p>
            {preview.error && (
              <p className="sh-orders-problem" role="alert">
                {serverText(mt, preview.error.message)}
              </p>
            )}
          </div>
          {preview.data && (
            <>
              <div>
                <p className="sh-sub">{mt('3. Check what is in each column')}</p>
                <ColumnPicker
                  headings={preview.data.headings}
                  rows={preview.data.rows}
                  fields={keysOf(FIELD_LABEL).map(key => ({
                    key,
                    label: mt(FIELD_LABEL[key]),
                    required: key === 'orderId' || key === 'sku',
                  }))}
                  columns={columns}
                  onChange={setColumns}
                />
              </div>
              <div className="sh-form">
                <label className="sh-check">
                  <input
                    type="checkbox"
                    checked={takeStock}
                    aria-describedby="sh-orders-take"
                    onChange={e => setTakeStock(e.target.checked)}
                  />
                  {mt('Take the pieces out of stock')}
                </label>
                <p id="sh-orders-take" className="sh-muted">
                  {mt(
                    'Leave this on for new orders. Switch it off only for old orders, from before you counted your stock here: those pieces are already gone, and your stock would become too low.',
                  )}
                </p>
              </div>
              {!source && (
                <p className="sh-note is-warn">{mt('Choose at the top which marketplace the file is from.')}</p>
              )}
            </>
          )}
          {save.error && (
            <p className="sh-orders-problem" role="alert">
              {serverText(mt, save.error.message)}
            </p>
          )}
        </>
      )}
    </Modal>
  );
}

function Result({ result }: { result: OrderImport }) {
  const mt = useMt();
  const { created, updated, unknownSkus, linesWithCatalogPrice, errorCount } = result;
  const errors = result.errors.map(error => serverText(mt, error));
  const saveErrors = () => {
    const lines = [mt('Problem'), ...errors].map(escapeCsvCell).join('\r\n');
    // With the mark at the start Excel reads the letters of every language.
    saveBlob(new Blob([`\ufeff${lines}\r\n`], { type: 'text/csv' }), `order-problems-${indiaToday()}.csv`);
  };
  return (
    <>
      <div className="sh-stats" role="status">
        <div className="sh-stat">
          <strong>{created}</strong> {mt('New orders')}
        </div>
        <div className="sh-stat">
          <strong>{updated}</strong> {mt('Orders brought up to date')}
        </div>
        <div className="sh-stat">
          <strong>{errorCount}</strong> {mt('Problems')}
        </div>
      </div>
      {!created && !updated && !errorCount && <p>{mt('Nothing is new: you already had all orders of this file.')}</p>}
      {unknownSkus.length > 0 && (
        <div className="sh-note is-warn">
          <p>
            {mt('These SKUs are not in the catalog, so their stock was not changed: {{count}}', {
              count: unknownSkus.length,
            })}
          </p>
          <p className="sh-orders-long">{unknownSkus.join(', ')}</p>
        </div>
      )}
      {linesWithCatalogPrice > 0 && (
        <p className="sh-note">
          {mt('Items without a price in the file: {{count}}. They got the price that is in your catalog today.', {
            count: linesWithCatalogPrice,
          })}
        </p>
      )}
      {errorCount > 0 && (
        <div className="sh-note is-warn">
          <p>{mt('Orders with a problem were left out. Correct the file and import it again.')}</p>
          <ul className="sh-orders-long">
            {errors.map(error => (
              <li key={error}>{error}</li>
            ))}
          </ul>
          {errorCount > errors.length && (
            <p>{mt('Only the first {{count}} problems are shown.', { count: errors.length })}</p>
          )}
          <button type="button" className="btn btn-secondary sh-small" onClick={saveErrors}>
            {mt('Download the problems as CSV')}
          </button>
        </div>
      )}
    </>
  );
}
