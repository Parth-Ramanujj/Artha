import { useEffect, useMemo, useReducer, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bookmark, Columns3, Copy, Download, Plus, Redo2, Save, Undo2, Upload } from 'lucide-react';
import { useUnsavedWarning } from '../../../hooks/useUnsavedWarning';
import { useMt } from '../../../i18n/marketing';
import { LoadError } from '../../LoadError';
import { saveBlob } from '../../scraping/form';
import { useToast } from '../texts/useToast';
import { useFilters } from '../hub';
import { SearchBox } from '../kit';
import { serverText } from '../texts/serverText';
import { sheetApi } from './api';
import { CopyAgainDialog, FirstProducts, RemoveExamples } from './FirstProducts';
import { FORM, formApi } from './form/api';
import { FROZEN, ISSUE, columnsOf, filterRows, isIssue } from './gridCells';
import {
  NO_EDITS,
  lostCells,
  problemsOf,
  rowOfCell,
  savable,
  saveParts,
  sheetReducer,
  withSaved,
  type SheetState,
} from './gridEdits';
import { Sheet, type Target } from './gridSheet';
import { useHiddenColumns } from './gridStorage';
import { ColumnsModal, ViewsModal } from './gridViews';
import { ImportDialog } from './ImportDialog';
import { ISSUE_LABEL, type Issue } from './labels';
import { ProductForm } from './ProductForm';
import type { CatalogRow, CellChange, Column, Edits, Filters } from './types';
import './catalog.css';

/** What shows the texts, prices or stock of the catalog, or the jobs that send them. */
const TOUCHED = [
  'catalog',
  'photos',
  'stock',
  'listings',
  'orders',
  'pricing',
  'analytics',
  'connections',
  'overview',
  'alerts',
];
/** The products that were not saved are listed up to here; the sheet marks all of them. */
const LISTED = 20;
const NO_ROWS: CatalogRow[] = [];
const NEW = 'new';

/** Every SKU of the business in one sheet. */
export default function CatalogTab() {
  const mt = useMt();
  const toast = useToast();
  const qc = useQueryClient();
  const { get, set } = useFilters();
  const filters: Filters = { q: get('q'), category: get('category'), status: get('status'), issue: get('issue') };
  const { q, category, issue } = filters;
  const archived = filters.status === 'archived';
  const product = get('product');

  const rowsKey = ['seller-hub', 'catalog', 'rows', archived];
  const fields = useQuery({ queryKey: [...FORM, 'fields'], queryFn: formApi.fields, staleTime: Infinity });
  const list = useQuery({
    queryKey: rowsKey,
    queryFn: () => sheetApi.rows(archived),
    refetchOnWindowFocus: false, // people go to Excel and back all the time, and this can be 20,000 rows
  });
  const rows = list.data ?? NO_ROWS;
  const [state, dispatch] = useReducer(sheetReducer, NO_EDITS);
  const [hidden, setHidden] = useHiddenColumns();
  const [target, setTarget] = useState<Target | null>(null);
  const [typing, setTyping] = useState<string | null>(null);
  const [open, setOpen] = useState<'import' | 'copy' | 'columns' | 'views' | null>(null);
  /** Save was pressed with products that could not be saved. */
  const [refused, setRefused] = useState(false);
  const problems = refused ? problemsOf(state) : [];
  if (refused && !problems.length) setRefused(false); // the next mistake is told in the sheet, not as a failed save
  const dirty = state.edits.size > 0;
  useUnsavedWarning(dirty);

  const allColumns = useMemo(() => columnsOf(fields.data?.items ?? []), [fields.data]);
  const wanted = isIssue(issue) ? ISSUE[issue].column : null;
  const columns = useMemo(
    () => allColumns.filter((c, n) => n < FROZEN || c.key === wanted || !hidden.includes(c.key)),
    [allColumns, hidden, wanted],
  );
  const shown = useMemo(() => filterRows(rows, { q, category, issue }, typing), [rows, q, category, issue, typing]);
  const categories = useMemo(
    () => [...new Set(rows.flatMap(r => (r.category === null ? [] : [String(r.category)])))].sort(),
    [rows],
  );
  const skuCount = useMemo(() => {
    const count = new Map<string, number>();
    for (const row of rows) count.set(row.productId, (count.get(row.productId) ?? 0) + 1);
    return count;
  }, [rows]);
  const known = useMemo(() => new Set(rows.flatMap(row => [row.productId, row.id])), [rows]);

  useEffect(() => {
    if (!list.data) return;
    const lost = lostCells(state.edits, known);
    if (!lost.length) return;
    dispatch({ type: 'forget', lost });
    toast.warning(
      mt('Some of your changes are gone'),
      mt('Their products are no longer in this list. Somebody deleted, archived or brought them back.'),
    );
  }, [list.data, state.edits, known, toast, mt]);

  const save = useMutation({
    mutationFn: async (edits: Edits) => {
      const ready = savable(edits);
      let saved = 0;
      for (const part of saveParts(ready)) {
        const { errors } = await sheetApi.save(part);
        const failed = new Set(errors.map(e => e.productId));
        const done: Edits = new Map(
          part.filter(p => !failed.has(p.productId)).map(p => [p.productId, ready.get(p.productId)!]),
        );
        qc.setQueryData<CatalogRow[]>(rowsKey, old => old && withSaved(old, done));
        dispatch({ type: 'saved', saved: done, errors, rows });
        saved += done.size;
      }
      return { saved, all: saved === edits.size };
    },
    onSuccess: ({ saved, all }) => {
      setRefused(!all);
      if (saved)
        toast.success(
          saved === 1 ? mt('1 product saved') : mt('{{count}} products saved', { count: saved }),
          mt('You can undo each change in the history of the product. Stock counts are not kept there.'),
        );
    },
    onError: e => toast.error(mt('Could not save'), e.message),
    onSettled: () => TOUCHED.forEach(part => void qc.invalidateQueries({ queryKey: ['seller-hub', part] })),
  });
  const exportCsv = useMutation({
    mutationFn: formApi.export,
    onSuccess: blob => saveBlob(blob, 'products.csv'),
    onError: e => toast.error(mt('Could not download the file'), e.message),
  });

  /** For what reads or changes the saved products: with unsaved changes in the sheet, one would hide the other. */
  const ifSaved = (action: () => void) => () => {
    if (dirty) toast.warning(mt('Save or undo your changes first'));
    else action();
  };
  const openProduct = (id: string) => ifSaved(() => set({ product: id }))();
  const travel = (from: 'undo' | 'redo') => {
    const step = state[from].at(-1);
    if (!step) return;
    dispatch({ type: from });
    if (rowOfCell(shown, step[0]) >= 0) setTarget(step[0]);
  };
  const showCell = (at: Pick<CellChange, 'productId' | 'cell'>) => {
    const key = at.cell.split(' ')[0];
    if (rowOfCell(shown, at) < 0) set({ q: null, category: null, issue: null });
    if (hidden.includes(key)) setHidden(hidden.filter(k => k !== key));
    setTarget({ ...at, focus: true });
  };
  const onPasted = (readOnly: Column[], cut: boolean) => {
    const names = readOnly.map(c => mt(c.label)).join(', ');
    if (names) toast.warning(mt('Left out, because the sheet cannot change it: {{columns}}', { columns: names }));
    if (cut) toast.warning(mt('Not everything fitted'), mt('What lies past the last row or column was left out.'));
  };

  const windows = (
    <>
      {product && (
        <ProductForm
          key={product}
          productId={product === NEW ? null : product}
          onClose={() => set({ product: null })}
        />
      )}
      {open === 'import' && <ImportDialog onClose={() => setOpen(null)} />}
      {open === 'copy' && <CopyAgainDialog onClose={() => setOpen(null)} />}
      {open === 'columns' && (
        <ColumnsModal columns={allColumns} hidden={hidden} onHide={setHidden} onClose={() => setOpen(null)} />
      )}
      {open === 'views' && (
        <ViewsModal
          filters={filters}
          hidden={hidden}
          onClose={() => setOpen(null)}
          onOpen={view => {
            const show = () => {
              set({ ...view.filters });
              setHidden(view.hidden);
              setOpen(null);
            };
            if (view.filters.status === filters.status) show();
            else ifSaved(show)();
          }}
        />
      )}
    </>
  );
  const error = (fields.data ? null : fields.error) ?? (list.data ? null : list.error);
  const reloadError = list.data ? list.error : null;
  const loading = !fields.data || !list.data;
  const sheet = () => (
    <>
      <div className="sh-bar">
        <div className="sh-row">
          <button type="button" className="btn btn-secondary sh-small" onClick={ifSaved(() => set({ product: NEW }))}>
            <Plus size={14} aria-hidden="true" /> {mt('Add product')}
          </button>
          <button type="button" className="btn btn-secondary sh-small" onClick={ifSaved(() => setOpen('import'))}>
            <Upload size={14} aria-hidden="true" /> {mt('Import')}
          </button>
          <button type="button" className="btn btn-secondary sh-small" onClick={ifSaved(() => setOpen('copy'))}>
            <Copy size={14} aria-hidden="true" /> {mt('Copy from Shopify')}
          </button>
          <button
            type="button"
            className="btn btn-secondary sh-small"
            title={mt('All products that are not archived, as they are saved')}
            disabled={exportCsv.isPending}
            onClick={ifSaved(() => exportCsv.mutate())}
          >
            <Download size={14} aria-hidden="true" /> {mt('Export CSV')}
          </button>
        </div>
        <SaveButtons
          state={state}
          saving={save.isPending}
          onUndo={() => travel('undo')}
          onRedo={() => travel('redo')}
          onSave={() => save.mutate(state.edits)}
        />
      </div>
      <div className="sh-row sh-catalog-filters">
        <SearchBox value={q} onSearch={text => set({ q: text })} label={mt('Search SKU, name or brand')} />
        <select
          className="sh-select sh-inline"
          aria-label={mt('Category')}
          value={category}
          onChange={e => set({ category: e.target.value })}
        >
          <option value="">{mt('All categories')}</option>
          {[...new Set([...categories, ...(category ? [category] : [])])].map(c => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
        <select
          className="sh-select sh-inline"
          aria-label={mt('What is missing')}
          value={isIssue(issue) ? issue : ''}
          onChange={e => set({ issue: e.target.value })}
        >
          <option value="">{mt('What is missing')}</option>
          {(Object.keys(ISSUE_LABEL) as Issue[]).map(key => (
            <option key={key} value={key}>
              {mt(ISSUE_LABEL[key])}
            </option>
          ))}
        </select>
        <select
          className="sh-select sh-inline"
          aria-label={mt('Status')}
          value={archived ? 'archived' : ''}
          onChange={e => {
            const status = e.target.value;
            ifSaved(() => set({ status, category: null }))();
          }}
        >
          <option value="">{mt('Active')}</option>
          <option value="archived">{mt('Archived')}</option>
        </select>
        <button type="button" className="btn btn-secondary sh-small" onClick={() => setOpen('columns')}>
          <Columns3 size={14} aria-hidden="true" /> {mt('Columns')}
          {hidden.length > 0 && ` (${columns.length}/${allColumns.length})`}
        </button>
        <button type="button" className="btn btn-secondary sh-small" onClick={() => setOpen('views')}>
          <Bookmark size={14} aria-hidden="true" /> {mt('Saved views')}
        </button>
        <span role="status" className="sh-muted">
          {mt('{{shown}} of {{total}} SKUs', {
            shown: shown.length.toLocaleString('en-IN'),
            total: rows.length.toLocaleString('en-IN'),
          })}
        </span>
      </div>
      <RemoveExamples />
      {problems.length > 0 && <NotSaved problems={problems} rows={rows} onShow={showCell} />}
      {shown.length ? (
        <Sheet
          key={`${q}|${category}|${archived}|${issue}`}
          rows={shown}
          columns={columns}
          skuCount={skuCount}
          state={state}
          startColumn={Math.max(
            0,
            columns.findIndex(c => c.key === wanted),
          )}
          target={target}
          onArrive={() => setTarget(null)}
          onChange={changes => dispatch({ type: 'change', changes })}
          onPasted={onPasted}
          onTyping={setTyping}
          onUndo={() => travel('undo')}
          onRedo={() => travel('redo')}
          onOpen={openProduct}
        />
      ) : rows.length ? (
        <div className="sh-note sh-row">
          <p>{mt('No product fits these filters.')}</p>
          <button
            type="button"
            className="btn btn-secondary sh-small"
            onClick={() => set({ q: null, category: null, issue: null })}
          >
            {mt('Clear filters')}
          </button>
        </div>
      ) : (
        <p className="sh-note">{mt('No archived products.')}</p>
      )}
    </>
  );

  // The windows keep their place while the rest changes, or an import would lose its result with the first product.
  return (
    <>
      <div>
        {error ? (
          <LoadError
            message={mt('Could not load your products: {{reason}}', { reason: serverText(mt, error.message) })}
            onRetry={() => [fields, list].filter(query => query.error).forEach(query => void query.refetch())}
          />
        ) : loading ? (
          <p role="status">{mt('Loading your products…')}</p>
        ) : rows.length || archived ? (
          <>
            {reloadError && (
              <LoadError
                message={mt('Could not load your products: {{reason}}', {
                  reason: serverText(mt, reloadError.message),
                })}
                onRetry={() => void list.refetch()}
              />
            )}
            {sheet()}
          </>
        ) : (
          <>
            <FirstProducts onAdd={() => set({ product: NEW })} onImport={() => setOpen('import')} />
            <button type="button" className="sh-link sh-catalog-archived" onClick={() => set({ status: 'archived' })}>
              {mt('Show archived products')}
            </button>
          </>
        )}
      </div>
      {windows}
    </>
  );
}

function SaveButtons({
  state,
  saving,
  onUndo,
  onRedo,
  onSave,
}: {
  state: SheetState;
  saving: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onSave: () => void;
}) {
  const mt = useMt();
  const changed = state.edits.size;
  // aria-disabled: `disabled` would take the keyboard focus away after the last step
  return (
    <div className="sh-row">
      <button
        type="button"
        className="btn btn-secondary sh-small"
        aria-keyshortcuts="Control+Z"
        aria-disabled={!state.undo.length}
        onClick={onUndo}
      >
        <Undo2 size={14} aria-hidden="true" /> {mt('Undo')}
      </button>
      <button
        type="button"
        className="btn btn-secondary sh-small"
        aria-keyshortcuts="Control+Y"
        aria-disabled={!state.redo.length}
        onClick={onRedo}
      >
        <Redo2 size={14} aria-hidden="true" /> {mt('Redo')}
      </button>
      <button
        type="button"
        className="btn btn-primary sh-small"
        aria-disabled={!changed || saving}
        onClick={() => changed > 0 && !saving && onSave()}
      >
        <Save size={14} aria-hidden="true" />{' '}
        {saving
          ? mt('Saving…')
          : changed === 1
            ? mt('Save 1 product')
            : changed
              ? mt('Save {{count}} products', { count: changed })
              : mt('Save')}
      </button>
    </div>
  );
}

/** The products that stayed as they were, with the way to each of them. */
function NotSaved({
  problems,
  rows,
  onShow,
}: {
  problems: ReturnType<typeof problemsOf>;
  rows: CatalogRow[];
  onShow: (at: Pick<CellChange, 'productId' | 'cell'>) => void;
}) {
  const mt = useMt();
  return (
    <div role="alert" className="sh-note is-warn">
      <p>
        <strong>
          {problems.length === 1
            ? mt('1 product was not saved')
            : mt('{{count}} products were not saved', { count: problems.length })}
        </strong>{' '}
        {mt('Correct them and save again. The others are saved.')}
      </p>
      <ul>
        {problems.slice(0, LISTED).map(p => {
          const row = rows[rowOfCell(rows, p)];
          return (
            <li key={p.productId}>
              <button type="button" className="sh-link" onClick={() => onShow(p)}>
                {row ? (p.cell.includes(' ') ? `${row.name} (${row.sku})` : row.name) : mt('Product')}
              </button>
              {': '}
              {serverText(mt, mt(p.message))}
            </li>
          );
        })}
      </ul>
      {problems.length > LISTED && <p>{mt('and {{count}} more', { count: problems.length - LISTED })}</p>}
    </div>
  );
}
