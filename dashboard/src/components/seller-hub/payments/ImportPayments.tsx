import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useMt } from '../../../i18n/marketing';
import { Modal } from '../../Modal';
import { useToast } from '../texts/useToast';
import { ColumnPicker, FileButton, PlatformSelect } from '../kit';
import { keysOf } from '../labels';
import { SETTLEMENT_LABEL } from '../orders/labels';
import { columnsOf, fieldsOf } from '../orders/orderRules';
import { serverText } from '../texts/serverText';
import { paymentsApi } from './api';
import { FIELD_LABEL, UNPAID_LABEL } from './labels';
import type { PaymentImport } from './types';

const NEEDED = ['orderId', 'amount'];

/** Reads the payment report of a marketplace and compares it with what each order should have paid. */
export function ImportPayments({
  platformId: first,
  onShort,
  onClose,
}: {
  platformId: string;
  /** Shows the orders that were paid too little. */
  onShort: () => void;
  onClose: () => void;
}) {
  const mt = useMt();
  const toast = useToast();
  const qc = useQueryClient();
  const [platformId, setPlatformId] = useState(first);
  const [columns, setColumns] = useState<(string | null)[]>([]);
  const read = useMutation({
    mutationFn: async (file: File) => ({ file, ...(await paymentsApi.previewFile(file)) }),
    onSuccess: file => setColumns(fieldsOf(file.headings, file.columns)),
    onError: e => toast.error(mt('Could not read the file'), e.message),
  });
  const add = useMutation({
    mutationFn: (file: File) => paymentsApi.importFile(file, platformId, columnsOf(columns)),
    onSuccess: result => {
      toast.success(mt('Orders with new payments: {{count}}', { count: result.updated })); // the window can be closed by now
      for (const area of ['payments', 'orders', 'overview', 'alerts'])
        void qc.invalidateQueries({ queryKey: ['seller-hub', area] });
    },
    onError: e => toast.error(mt('Could not save'), e.message),
  });
  const file = read.isPending ? undefined : read.data;
  const ready = !!file && !!platformId && NEEDED.every(key => columns.includes(key));

  return (
    <Modal
      title={mt('Add a payment file')}
      onClose={onClose}
      closeLabel={mt('Close')}
      className="sh-modal is-wide"
      footer={
        <>
          {!add.data && (
            <button type="button" className="btn btn-secondary" onClick={onClose}>
              {mt('Cancel')}
            </button>
          )}
          {/* One button for both: the keyboard focus stays on it when the result comes. */}
          <button
            type="button"
            className="btn btn-primary"
            aria-disabled={!add.data && (!ready || add.isPending)}
            onClick={() => {
              if (add.data) onClose();
              else if (ready && !add.isPending) add.mutate(file.file);
            }}
          >
            {add.data ? mt('Done') : add.isPending ? mt('Checking the payments…') : mt('Check the payments')}
          </button>
        </>
      }
    >
      {add.data ? (
        <Report result={add.data} onShort={onShort} />
      ) : (
        <>
          <p>
            {mt(
              'Download the payment report (settlement report) from the seller panel of the marketplace, and choose it here. You can add the same file again: nothing is counted twice.',
            )}
          </p>
          <div className="sh-row">
            <span>{mt('1. The file is from')}</span>
            <PlatformSelect value={platformId} onChange={setPlatformId} all={mt('Choose…')} />
          </div>
          <div className="sh-row">
            <span>{mt('2. The file')}</span>
            <FileButton
              accept=".xlsx,.csv,.txt"
              disabled={read.isPending || add.isPending}
              onFile={chosen => read.mutate(chosen)}
            >
              {file ? mt('Choose another file') : mt('Choose the file')}
            </FileButton>
            <span role="status">
              {read.isPending
                ? mt('Reading the file…')
                : file &&
                  mt('{{name}}, {{count}} rows', {
                    name: file.file.name,
                    count: file.rowCount.toLocaleString('en-IN'),
                  })}
            </span>
          </div>
          {file && (
            <>
              <p>
                {mt(
                  '3. Check what is in each column. The amount is what came to your bank for the order, after all fees.',
                )}
              </p>
              <ColumnPicker
                headings={file.headings}
                rows={file.rows}
                fields={keysOf(FIELD_LABEL).map(key => ({
                  key,
                  label: mt(FIELD_LABEL[key]),
                  required: NEEDED.includes(key),
                }))}
                columns={columns}
                onChange={setColumns}
              />
              {!platformId && (
                <p className="sh-note is-warn" role="alert">
                  {mt('Choose the marketplace of this file.')}
                </p>
              )}
            </>
          )}
        </>
      )}
    </Modal>
  );
}

function Report({ result: r, onShort }: { result: PaymentImport; onShort: () => void }) {
  const mt = useMt();
  const number = (n: number) => n.toLocaleString('en-IN');
  const found = r.updated + r.unchanged;
  return (
    <>
      <p role="status">
        {found
          ? mt('Orders of this file found in Artha: {{found}}. New payments saved for: {{changed}}.', {
              found: number(found),
              changed: number(r.updated),
            })
          : mt('No order of this file is in Artha.')}
      </p>
      {found > 0 && (
        <dl className="sh-stats sh-payments-stats">
          {keysOf({ ...SETTLEMENT_LABEL, unchecked: UNPAID_LABEL.unchecked }).map(state => (
            <div key={state} className="sh-stat">
              <dt>{mt(state === 'unchecked' ? UNPAID_LABEL.unchecked : SETTLEMENT_LABEL[state])}</dt>
              <dd>
                <strong>{number(r.states[state])}</strong>
              </dd>
            </div>
          ))}
        </dl>
      )}
      {r.states.short > 0 && (
        <button type="button" className="btn btn-secondary sh-small" onClick={onShort}>
          {mt('Show the orders that were paid too little')}
        </button>
      )}
      {r.states.unchecked > 0 && (
        <details className="sh-payments-more">
          <summary>{mt('Why are some orders not checked?')}</summary>
          <Unchecked />
        </details>
      )}
      {r.unknownCount > 0 && (
        <details className="sh-payments-more" open={!found}>
          <summary>{mt('Orders not found in Artha: {{count}}', { count: number(r.unknownCount) })}</summary>
          <p>{mt('Is this the right marketplace? If yes, add these orders first and then this file again.')}</p>
          <p className="sh-muted">
            {r.unknownOrders.join(', ')}
            {r.unknownCount > r.unknownOrders.length && ' …'}
          </p>
        </details>
      )}
      {r.rowsWithoutOrder > 0 && (
        <p className="sh-muted">
          {mt('Rows without an order number, such as fees for the whole account: {{count}}. They are not counted.', {
            count: number(r.rowsWithoutOrder),
          })}
        </p>
      )}
      {r.errorCount > 0 && (
        <div className="sh-note is-warn">
          <p>
            {mt('Rows with a mistake: {{count}}. Their orders were left out. Correct the file and add it again.', {
              count: number(r.errorCount),
            })}
          </p>
          <ul>
            {r.errors.map(error => (
              <li key={error}>{serverText(mt, error)}</li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

/** Why some paid orders have no result. */
export function Unchecked() {
  const mt = useMt();
  return (
    <ul>
      <li>
        {mt('The order was cancelled or came back. The marketplace takes that money back, so less money is right.')}
      </li>
      <li>
        {mt(
          'The fees of the marketplace or the GST % of the product were not known when the order came, so there is no amount to compare with.',
        )}
      </li>
    </ul>
  );
}
