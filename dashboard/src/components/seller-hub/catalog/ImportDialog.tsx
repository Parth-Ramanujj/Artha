import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download } from 'lucide-react';
import { useMt } from '../../../i18n/marketing';
import { saveBlob } from '../../scraping/form';
import { LoadError } from '../../LoadError';
import { Modal } from '../../Modal';
import { useToast } from '../texts/useToast';
import { ColumnPicker, FileButton } from '../kit';
import { serverText } from '../texts/serverText';
import { RemoveExamples } from './FirstProducts';
import { FORM, formApi } from './form/api';
import { problemsCsv, problemsOf } from './form/report';
import './form/form.css';

const MAX_MB = 10;
const SHOWN = 200;

/** Changes many products from a spreadsheet, in three steps: the file, its columns, the result. */
export function ImportDialog({ onClose }: { onClose: () => void }) {
  const mt = useMt();
  const toast = useToast();
  const qc = useQueryClient();
  const heading = useRef<HTMLHeadingElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [columns, setColumns] = useState<(string | null)[]>([]);
  const [create, setCreate] = useState(false);
  const fields = useQuery({ queryKey: [...FORM, 'fields'], queryFn: formApi.fields, staleTime: Infinity });

  const template = useMutation({
    mutationFn: formApi.export,
    onSuccess: blob => saveBlob(blob, 'products.csv'),
    onError: e => toast.error(mt('Could not download the file'), e.message),
  });
  const preview = useMutation({
    mutationFn: formApi.preview,
    onSuccess: found => setColumns(found.columns),
    onError: e => toast.error(mt('Could not read the file'), e.message),
  });
  const run = useMutation({
    mutationFn: () => formApi.import(file!, columns, create),
    onError: (e: Error & { status?: number }) =>
      toast.error(
        mt('Could not import the file'),
        // Without a status the browser could not send it, as when the file was saved again after it was chosen.
        e.status
          ? e.message
          : mt('The connection failed, or the file was changed after you chose it. Choose the file again.'),
      ),
    // Also after an error: the answer may have been lost on the way, after the rows were saved.
    onSettled: () => void qc.invalidateQueries({ queryKey: ['seller-hub'] }),
  });
  const result = run.data;
  const step = result ? 3 : preview.data ? 2 : 1;
  useEffect(() => heading.current?.focus(), [step]);

  const choose = (next: File) => {
    if (next.size > MAX_MB * 1024 * 1024) {
      toast.error(mt('Could not read the file'), mt('The file is over {{mb}} MB. Split it.', { mb: MAX_MB }));
      return;
    }
    run.reset();
    setFile(next);
    preview.mutate(next);
  };
  const close = () => {
    const question = mt('The import goes on, but you will not see its result. Close this window?');
    if (!run.isPending || window.confirm(question)) onClose();
  };
  const picker = (text: string, primary?: boolean) => (
    <FileButton accept=".csv,.xlsx" onFile={choose} disabled={preview.isPending || run.isPending} primary={primary}>
      {text}
    </FileButton>
  );

  const needed = create ? ['sku', 'name'] : ['sku'];
  const problems = useMemo(
    () =>
      result
        ? problemsOf(result, sku => mt('{{sku}} is not in the catalog', { sku })).map(p => ({
            ...p,
            reason: serverText(mt, p.reason),
          }))
        : [],
    [result, mt],
  );
  const headings = [mt('Row'), mt('Column'), mt('Reason')];
  const count = (n: number) => n.toLocaleString('en-IN');

  return (
    <Modal
      title={mt('Import products')}
      onClose={close}
      closeLabel={mt('Close')}
      className="sh-modal is-wide sh-form-window"
      footer={
        <>
          <button type="button" className="btn btn-secondary" onClick={close}>
            {mt('Close')}
          </button>
          {step > 1 && picker(mt('Choose another file'))}
          {step === 2 && (
            <button
              type="button"
              className="btn btn-primary"
              disabled={run.isPending || !fields.data || needed.some(key => !columns.includes(key))}
              onClick={() => run.mutate()}
            >
              {run.isPending ? mt('Importing…') : mt('Import now')}
            </button>
          )}
        </>
      }
    >
      <h3 ref={heading} tabIndex={-1}>
        {step === 1
          ? mt('Step 1 of 3: choose the file')
          : step === 2
            ? mt('Step 2 of 3: check the columns')
            : mt('Step 3 of 3: the result')}
      </h3>
      {step === 1 && (
        <>
          <ul>
            <li>{mt('Each row is one SKU. The SKU says which product is changed.')}</li>
            <li>{mt('An empty cell changes nothing.')}</li>
            <li>{mt('A .csv or .xlsx file, up to 10 MB and 20,000 rows. Of a workbook, the first sheet is read.')}</li>
          </ul>
          <div className="sh-row">
            {picker(preview.isPending ? mt('Reading the file…') : mt('Choose a file'), true)}
            <button
              type="button"
              className="btn btn-secondary sh-small"
              disabled={template.isPending}
              onClick={() => template.mutate()}
            >
              <Download size={14} aria-hidden="true" />{' '}
              {template.isPending ? mt('Downloading…') : mt('Download your catalog to fill in')}
            </button>
          </div>
          <RemoveExamples />
        </>
      )}
      {step === 2 && (
        <>
          <p>
            {mt('Above each column, choose what it holds. The first rows of {{file}}:', { file: file!.name })}{' '}
            <span className="sh-muted">{mt('Rows in the file: {{total}}', { total: count(preview.data!.total) })}</span>
          </p>
          {fields.data ? (
            <ColumnPicker
              headings={preview.data!.headings}
              rows={preview.data!.rows}
              fields={fields.data.items.map(f => ({
                key: f.key,
                label: mt(f.label),
                required: needed.includes(f.key),
              }))}
              columns={columns}
              onChange={setColumns}
            />
          ) : fields.error ? (
            <LoadError
              message={mt('Could not load the fields: {{reason}}', { reason: serverText(mt, fields.error.message) })}
              onRetry={() => void fields.refetch()}
            />
          ) : (
            <p role="status">{mt('Loading…')}</p>
          )}
          <div className="sh-form">
            <label className="sh-check">
              <input type="checkbox" checked={create} onChange={e => setCreate(e.target.checked)} />
              {mt('Also add products whose SKU is not in the catalog yet')}
            </label>
          </div>
          {create && (
            <p className="sh-muted">
              {mt('Rows with the same product name become one product with several sizes or colours.')}
            </p>
          )}
          <p role="status">{run.isPending && mt('Importing. A big file takes a minute or two.')}</p>
        </>
      )}
      {result && (
        <>
          <div className="sh-stats">
            {[
              [mt('Products changed'), result.updated],
              [mt('Products added'), result.created],
              [mt('Unchanged products'), result.unchanged],
              [mt('SKUs not in the catalog'), result.unknown.length],
              [mt('Errors'), result.errors.length],
            ].map(([label, n]) => (
              <div key={label} className="sh-stat">
                <strong>{count(Number(n))}</strong> {label}
              </div>
            ))}
          </div>
          {problems.length > 0 && (
            <>
              <p>
                {mt('These rows were not saved. When one row of a product has an error, none of its rows are saved.')}{' '}
                {result.unknown.length > 0 && mt('To add the new SKUs, go back and tick the box for it.')}
              </p>
              <div className="sh-row">
                <button
                  type="button"
                  className="btn btn-secondary sh-small"
                  onClick={() =>
                    saveBlob(new Blob([problemsCsv(headings, problems)], { type: 'text/csv' }), 'import-errors.csv')
                  }
                >
                  <Download size={14} aria-hidden="true" /> {mt('Download this list')}
                </button>
                <button type="button" className="btn btn-secondary sh-small" onClick={() => run.reset()}>
                  {mt('Back to the columns')}
                </button>
              </div>
              <div className="sh-table-wrap" role="region" aria-label={mt('Errors')} tabIndex={0}>
                <table>
                  <thead>
                    <tr>
                      {headings.map(h => (
                        <th key={h} scope="col">
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {problems.slice(0, SHOWN).map((p, n) => (
                      <tr key={n}>
                        <th scope="row">{p.row}</th>
                        <td>{p.column}</td>
                        <td>{p.reason}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {problems.length > SHOWN && (
                <p className="sh-muted">
                  {mt('The first {{shown}} of {{total}} are shown. The download has all.', {
                    shown: SHOWN,
                    total: count(problems.length),
                  })}
                </p>
              )}
            </>
          )}
        </>
      )}
    </Modal>
  );
}
