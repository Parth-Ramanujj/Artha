import { useCallback, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { useToast } from '../texts/useToast';
import { useUnsavedWarning } from '../../../hooks/useUnsavedWarning';
import { useMt } from '../../../i18n/marketing';
import { useHub } from '../hub';
import { FileButton } from '../kit';
import { LISTINGS, listingsApi } from './api';
import { ColumnRow } from './ColumnRow';
import {
  columnForm,
  columnProblem,
  emptyRequired,
  headingId,
  mappingBody,
  mappingForm,
  newColumn,
  type ColumnForm,
  type MappingForm,
} from './logic';
import type { Mapping, SaveMapping } from './types';

const MAX_COLUMNS = 300;

export function MappingEditor({ platformId, mapping }: { platformId: string; mapping: Mapping }) {
  const mt = useMt();
  const toast = useToast();
  const qc = useQueryClient();
  const { can, open, platformName } = useHub();
  const name = platformName(platformId);
  const [form, setForm] = useState<MappingForm>(() => mappingForm(mapping));
  const [saved, setSaved] = useState(() => JSON.stringify(mappingBody(form)));
  const [leftOut, setLeftOut] = useState(0);
  const body = mappingBody(form);
  const dirty = JSON.stringify(body) !== saved;
  useUnsavedWarning(dirty);

  const change = useCallback(
    (id: number, patch: Partial<ColumnForm>) =>
      setForm(f => ({ ...f, columns: f.columns.map(c => (c.id === id ? { ...c, ...patch } : c)) })),
    [],
  );
  const remove = useCallback((id: number) => {
    const row = document.getElementById(headingId(id))?.closest('li');
    const next = (row?.nextElementSibling ?? row?.previousElementSibling)?.querySelector('input');
    (next ?? document.getElementById('sh-listings-columns'))?.focus(); // the pressed button is about to go
    setForm(f => ({ ...f, columns: f.columns.filter(c => c.id !== id) }));
  }, []);
  const add = () => {
    const column = newColumn();
    setForm(f => ({ ...f, columns: [...f.columns, column] }));
    requestAnimationFrame(() => document.getElementById(headingId(column.id))?.focus());
  };
  const mayReplace = () =>
    !form.columns.length || window.confirm(mt('Replace the columns below? Nothing is saved until you press Save.'));

  const read = useMutation({
    mutationFn: (file: File) => listingsApi.readTemplate(platformId, file, mt),
    onSuccess: answer => {
      setForm(f => ({
        ...f,
        columns: answer.columns.map(columnForm),
        sheetName: answer.sheetName,
        headerRow: answer.headerRow,
      }));
      setLeftOut(answer.leftOut);
      toast.success(
        mt('Columns read: {{n}}', { n: answer.columns.length }),
        mt('Check what goes in each one, then press Save.'),
      );
    },
    onError: e => toast.error(mt('Could not read the file'), e.message),
  });
  const save = useMutation({
    mutationFn: (sent: SaveMapping) => listingsApi.saveMapping(platformId, sent),
    onSuccess: (_, sent) => {
      setSaved(JSON.stringify(sent)); // the form stays: something can have been typed meanwhile
      setLeftOut(0);
      toast.success(mt('Saved'));
      void qc.invalidateQueries({ queryKey: LISTINGS });
    },
    onError: e => toast.error(mt('Could not save'), e.message),
  });
  const onSave = () => {
    if (!dirty || save.isPending || read.isPending) return;
    const problem = columnProblem(form.columns);
    if (!problem) return save.mutate(body);
    toast.error(
      mt('Could not save'),
      problem.word
        ? mt('In the column "{{column}}" the word "{{word}}" is there twice.', {
            column: problem.column.name,
            word: problem.word,
          })
        : mt('A column has no heading.'),
    );
    document.getElementById(headingId(problem.column.id))?.focus();
  };

  const missing = form.categories.filter(c => !c.theirs.trim()).length;
  const empty = emptyRequired(form.columns);
  return (
    <>
      <section className="sh-group">
        <h3 className="sh-listings-title">{mt('Categories')}</h3>
        {form.categories.length ? (
          <>
            <p className="sh-muted">
              {mt('Write what {{name}} calls each of your categories, exactly as in its own file or seller panel.', {
                name,
              })}
            </p>
            <p role="status">
              {missing
                ? mt('Categories still to fill in: {{n}}', { n: missing })
                : mt('All your categories are filled in')}
            </p>
            <ul className="sh-listings-rows">
              {form.categories.map((category, at) => (
                <li key={category.own}>
                  <label className="sh-listings-category">
                    <span>{category.own}</span>
                    <input
                      className="input"
                      maxLength={300}
                      placeholder={mt('Category at {{name}}', { name })}
                      value={category.theirs}
                      onChange={e =>
                        setForm(f => ({
                          ...f,
                          categories: f.categories.map((c, n) => (n === at ? { ...c, theirs: e.target.value } : c)),
                        }))
                      }
                    />
                  </label>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <div className="sh-row">
            <p>{mt('No product in your catalog has a category yet.')}</p>
            {can('catalog') && (
              <button type="button" className="btn btn-secondary sh-small" onClick={() => open('catalog')}>
                {mt('Open the catalog')}
              </button>
            )}
          </div>
        )}
      </section>

      <section className="sh-group">
        <h3 id="sh-listings-columns" tabIndex={-1} className="sh-listings-title">
          {mt('Columns of the file')} ({form.columns.length || mapping.standardColumns.length})
        </h3>
        <p className="sh-muted">
          {mt(
            'Best: download the empty template in the seller panel of {{name}} and choose it here. Artha reads its headings and guesses what goes in each column. Nothing is saved until you press Save.',
            { name },
          )}
        </p>
        <div className="sh-row">
          <FileButton
            accept=".xlsx,.xlsm,.csv"
            primary={!form.columns.length}
            disabled={read.isPending || save.isPending}
            onFile={file => mayReplace() && read.mutate(file)}
          >
            {read.isPending ? mt('Reading the file…') : mt("Read the marketplace's own template")}
          </FileButton>
          {form.columns.length ? (
            <button
              type="button"
              className="btn btn-secondary sh-small"
              onClick={() => {
                if (!mayReplace()) return;
                setForm(f => ({ ...f, columns: [], sheetName: null, headerRow: null }));
                setLeftOut(0);
              }}
            >
              {mt('Back to the standard columns')}
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-secondary sh-small"
              onClick={() =>
                setForm(f => ({ ...f, columns: mapping.standardColumns.map(c => newColumn(c.label, c.key)) }))
              }
            >
              {mt('Change the standard columns')}
            </button>
          )}
        </div>
        {leftOut > 0 && (
          <p className="sh-note is-warn" role="status">
            {mt('The template has more than {{max}} headings: {{n}} that Artha does not know were left out.', {
              max: MAX_COLUMNS,
              n: leftOut,
            })}
          </p>
        )}
        {form.columns.length ? (
          <>
            {empty.length > 0 && (
              <div className="sh-note is-warn">
                <p>
                  {mt(
                    'These columns must be filled in, but nothing goes in them yet. No SKU is ready until they have something:',
                  )}
                </p>
                <div className="sh-row">
                  {empty.map(c => (
                    <button
                      key={c.id}
                      type="button"
                      className="sh-link"
                      onClick={() => document.getElementById(headingId(c.id))?.focus()}
                    >
                      {c.name || mt('A column without a heading')}
                    </button>
                  ))}
                </div>
              </div>
            )}
            <p className="sh-muted">
              {mt(
                'A fixed text is written for every product. If you also choose something from the catalog, it is written only where the catalog has nothing.',
              )}
            </p>
            <ul className="sh-listings-rows">
              {form.columns.map(column => (
                <ColumnRow
                  key={column.id}
                  column={column}
                  fields={mapping.fields}
                  onChange={change}
                  onRemove={remove}
                />
              ))}
            </ul>
            {form.columns.length < MAX_COLUMNS && (
              <button type="button" className="btn btn-secondary sh-small" onClick={add}>
                <Plus size={14} aria-hidden="true" /> {mt('Add a column')}
              </button>
            )}
          </>
        ) : (
          <p>
            {mt('The file has the standard columns of Artha:')} {mapping.standardColumns.map(c => c.label).join(', ')}
          </p>
        )}
      </section>

      <div className="sh-row sh-listings-save">
        <button
          type="button"
          className="btn btn-primary"
          aria-disabled={!dirty || save.isPending || read.isPending} // `disabled` would take the focus away
          onClick={onSave}
        >
          {save.isPending ? mt('Saving…') : mt('Save')}
        </button>
        <span role="status">{dirty && mt('Not saved yet')}</span>
      </div>
    </>
  );
}
