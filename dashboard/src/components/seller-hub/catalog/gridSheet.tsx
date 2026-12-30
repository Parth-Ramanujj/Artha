import {
  memo,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { flushSync } from 'react-dom';
import { SquarePen } from 'lucide-react';
import { useMt } from '../../../i18n/marketing';
import { serverText } from '../texts/serverText';
import {
  FROZEN,
  cellId,
  changeOf,
  copyText,
  parseTable,
  pasteChanges,
  shownText,
  textOf,
  type Block,
} from './gridCells';
import { rowOfCell, type SheetState } from './gridEdits';
import type { CatalogRow, CellChange, Column, ProductEdits } from './types';

const ROW = 36;
const HEAD = 44;
/** Rows that are drawn above and below the ones in view. */
const SPARE = 8;
/** The part of the window that the sheet takes at most, as in catalog.css. */
const SHARE = 0.7;
/** The two frozen columns on a phone, so that a third one fits beside them. */
const NARROW = [96, 128];

/** A cell to go to; `focus`: with the keyboard too. */
export interface Target {
  productId: string;
  cell: string;
  focus?: boolean;
}

/** From the active cell to the other corner of the marked block. */
interface Selection {
  row: number;
  col: number;
  toRow: number;
  toCol: number;
}
type Move = 'down' | 'left' | 'right' | null;

const at = (row: number, col: number): Selection => ({ row, col, toRow: row, toCol: col });
const between = (n: number, last: number) => Math.min(Math.max(n, 0), last);

const windowSize = () => ({
  rows: Math.ceil((window.innerHeight * SHARE) / ROW),
  narrow: window.innerWidth <= 640,
});

/**
 * A sheet like Excel. Only the rows in view are in the page. One cell is active; the keyboard focus stays on the sheet
 * itself, because the row of the active cell can scroll away.
 */
export function Sheet({
  rows,
  columns,
  skuCount,
  state,
  startColumn,
  target,
  onArrive,
  onChange,
  onPasted,
  onTyping,
  onUndo,
  onRedo,
  onOpen,
}: {
  rows: CatalogRow[];
  columns: Column[];
  /** How many SKUs each product has. */
  skuCount: ReadonlyMap<string, number>;
  state: SheetState;
  startColumn: number;
  target: Target | null;
  onArrive: () => void;
  onChange: (changes: CellChange[]) => void;
  /** What of a paste could not be used. */
  onPasted: (readOnly: Column[], cut: boolean) => void;
  /** The SKU that is being typed in. */
  onTyping: (rowId: string | null) => void;
  onUndo: () => void;
  onRedo: () => void;
  onOpen: (productId: string) => void;
}) {
  const mt = useMt();
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState(windowSize);
  const [first, setFirst] = useState(0);
  const [sel, setSel] = useState(() => at(0, startColumn));
  const [editing, setEditing] = useState<{ rowId: string; column: Column; text: string } | null>(null);
  const dragging = useRef(false);
  /** Escape was pressed: the next Tab leaves the sheet. */
  const leaving = useRef(false);
  const tap = useRef({ touch: false, again: false });

  useEffect(() => {
    const onResize = () => setSize(windowSize());
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => onTyping(editing?.rowId ?? null), [editing, onTyping]);

  // New rows from the server: the active cell stays on its SKU.
  const [seen, setSeen] = useState(rows);
  if (rows !== seen) {
    const now = rows.findIndex(row => row.id === seen[sel.row]?.id);
    const last = rows.length - 1;
    const row = now < 0 ? between(sel.row, last) : now;
    setSeen(rows);
    if (editing && !rows.some(r => r.id === editing.rowId)) setEditing(null);
    setSel({ ...sel, row, toRow: between(row + sel.toRow - sel.row, last) });
  }
  const last = { row: rows.length - 1, col: columns.length - 1 };
  const active = { row: between(sel.row, last.row), col: between(sel.col, last.col) };
  const block: Block = {
    top: Math.min(active.row, sel.toRow),
    bottom: Math.min(Math.max(active.row, sel.toRow), last.row),
    left: Math.min(active.col, sel.toCol),
    right: Math.min(Math.max(active.col, sel.toCol), last.col),
  };

  /** `starts`: where each column begins; the last one is the width of the sheet. */
  const { styles, starts } = useMemo(() => {
    const widths = columns.map((column, c) => (size.narrow && NARROW[c]) || column.width);
    const lefts = [...widths, 0].map((_, c) => widths.slice(0, c).reduce((sum, width) => sum + width, 0));
    const css = widths.map((width, c): CSSProperties => (c < FROZEN ? { width, left: lefts[c] } : { width }));
    return { styles: css, starts: lefts };
  }, [columns, size.narrow]);

  /** Scrolls only as far as needed to show the whole cell. */
  const reveal = (row: number, col: number) => {
    const el = box.current!;
    const top = row * ROW;
    if (top < el.scrollTop) el.scrollTop = top;
    else el.scrollTop = Math.max(el.scrollTop, top + ROW + HEAD - el.clientHeight);
    if (col < FROZEN) return;
    const left = starts[col] - starts[FROZEN];
    if (left < el.scrollLeft) el.scrollLeft = left;
    else el.scrollLeft = Math.min(left, Math.max(el.scrollLeft, starts[col + 1] - el.clientWidth));
  };
  const focus = () => box.current?.focus({ preventScroll: true });
  const select = (row: number, col: number, extend: boolean) => {
    const to = { row: between(row, last.row), col: between(col, last.col) };
    setSel(extend ? { ...sel, toRow: to.row, toCol: to.col } : at(to.row, to.col));
    return to;
  };
  const go = (row: number, col: number, extend = false) => {
    const to = select(row, col, extend);
    reveal(to.row, to.col);
  };

  useLayoutEffect(() => {
    if (startColumn) reveal(0, startColumn);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once: where the filter of this sheet starts
  }, []);

  useEffect(() => {
    if (!target) return;
    const row = rowOfCell(rows, target);
    if (row < 0) return; // the filters that hid it are still being taken away
    const col = columns.findIndex(c => c.key === target.cell.split(' ')[0]);
    go(row, col < 0 ? sel.col : col);
    if (target.focus) focus();
    onArrive();
  });

  const startEdit = (text?: string) => {
    const row = rows[active.row];
    const column = columns[active.col];
    if (column.readOnly) {
      if (text === undefined) onOpen(row.productId);
      return;
    }
    reveal(active.row, active.col);
    // At once: a phone opens its keyboard only for a field that gets the focus during the tap.
    flushSync(() => {
      setSel(at(active.row, active.col));
      setEditing({ rowId: row.id, column, text: text ?? textOf(row, column, state.edits.get(row.productId)) });
    });
  };
  /** `text` null: given up. `move` null: the person clicked somewhere else. */
  const finishEdit = (text: string | null, move: Move, leave: boolean) => {
    const row = rows.find(r => r.id === editing?.rowId);
    if (row && editing && text !== null) onChange([changeOf(row, editing.column, text)]);
    setEditing(null);
    if (!leave) focus();
    if (move === 'down') go(active.row + 1, active.col);
    else if (move) step(move === 'left' ? -1 : 1);
  };
  /** To the cell before or after, row by row; false at the ends of the sheet. */
  const step = (by: number) => {
    const n = active.row * columns.length + active.col + by;
    if (n < 0 || n >= rows.length * columns.length) return false;
    go(Math.floor(n / columns.length), n % columns.length);
    return true;
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (editing || e.altKey || ['Shift', 'Control', 'Meta'].includes(e.key)) return;
    const ctrl = e.ctrlKey || e.metaKey;
    const [row, col] = e.shiftKey ? [sel.toRow, sel.toCol] : [active.row, active.col];
    const page = Math.max(1, size.rows - 2);
    const moves: Record<string, [row: number, col: number]> = {
      ArrowUp: [row - 1, col],
      ArrowDown: [row + 1, col],
      ArrowLeft: [row, col - 1],
      ArrowRight: [row, col + 1],
      PageUp: [row - page, col],
      PageDown: [row + page, col],
      Home: [ctrl ? 0 : row, 0],
      End: [ctrl ? last.row : row, last.col],
    };
    const leave = leaving.current;
    leaving.current = e.key === 'Escape';
    if (Object.hasOwn(moves, e.key)) go(...moves[e.key], e.shiftKey);
    else if (e.key === 'Tab') {
      if (leave || !step(e.shiftKey ? -1 : 1)) return;
    } else if (ctrl) {
      const key = e.key.toLowerCase();
      if (key === 'y' || (key === 'z' && e.shiftKey)) onRedo();
      else if (key === 'z') onUndo();
      else return;
    } else if (e.key === 'Enter' || e.key === 'F2') startEdit();
    else if (e.key === 'Escape') setSel(at(active.row, active.col));
    else if (e.key === 'Delete' || e.key === 'Backspace') paste([['']]);
    else if (e.key.length === 1) startEdit(e.key);
    else {
      if (e.key === 'Process') startEdit(''); // a keyboard for Gujarati or Hindi writes into the field itself
      return;
    }
    e.preventDefault();
  };

  const paste = (table: string[][]) => {
    const { changes, readOnly, cut, filled } = pasteChanges(rows, columns, block, table);
    onChange(changes);
    onPasted(readOnly, cut);
    setSel({ row: filled.top, col: filled.left, toRow: filled.bottom, toCol: filled.right });
  };
  const onPaste = (e: ClipboardEvent) => {
    const text = e.clipboardData.getData('text/plain');
    if (editing || !text) return;
    e.preventDefault();
    paste(parseTable(text));
  };
  const onCopy = (e: ClipboardEvent) => {
    if (editing) return;
    e.preventDefault();
    e.clipboardData.setData('text/plain', copyText(rows, columns, block, state.edits));
  };

  /** The cell under the mouse; null: a heading, the scroll bar, or the field that is being typed in. */
  const cellUnder = (e: MouseEvent) => {
    const el = e.target as Element;
    const cell = el.closest('textarea, input') ? null : el.closest<HTMLElement>('[data-col]');
    return cell && { row: Number(cell.parentElement!.dataset.row), col: Number(cell.dataset.col) };
  };
  const onMouseDown = (e: MouseEvent) => {
    const cell = cellUnder(e);
    if (!cell || e.button) return;
    e.preventDefault(); // the browser would mark the text of the page
    dragging.current = true;
    tap.current.again = document.activeElement === box.current && cell.row === active.row && cell.col === active.col;
    focus();
    select(cell.row, cell.col, e.shiftKey);
  };
  const onMouseOver = (e: MouseEvent) => {
    if (e.buttons !== 1) dragging.current = false;
    const cell = dragging.current ? cellUnder(e) : null;
    if (cell) select(cell.row, cell.col, true);
  };
  const onClick = (e: MouseEvent) => {
    const cell = cellUnder(e);
    if (!cell) return;
    if ((e.target as Element).closest('button')) onOpen(rows[cell.row].productId);
    else if (tap.current.touch && tap.current.again) startEdit();
  };

  const from = Math.max(0, Math.min(first, last.row) - SPARE);
  const to = Math.min(rows.length, first + size.rows + SPARE);
  const drawn = Array.from({ length: Math.max(0, to - from) }, (_, n) => from + n);
  // Also when it is out of view: a screen reader follows it, and it can hold the field that is being typed in.
  if (active.row < from || active.row >= to) drawn.push(active.row);

  const row = rows[active.row];
  const column = columns[active.col];
  const skus = skuCount.get(row.productId) ?? 1;
  const cell = cellId(row, column);
  const problem = state.edits.get(row.productId)?.[cell]?.error ?? state.refused.get(row.productId)?.[cell];
  const label = mt(column.label);

  return (
    <>
      {/* The arrows of the keyboard follow the columns, so the sheet runs from left to right in every language. */}
      <div
        ref={box}
        dir="ltr"
        role="grid"
        tabIndex={0}
        className="sh-catalog-sheet"
        aria-label={mt('Products')}
        aria-describedby={`${id}-help`}
        aria-rowcount={rows.length + 1}
        aria-colcount={columns.length}
        aria-multiselectable="true"
        aria-activedescendant={`${id}-active`}
        onScroll={e => setFirst(Math.floor(e.currentTarget.scrollTop / ROW))}
        onKeyDown={onKeyDown}
        onPaste={onPaste}
        onCopy={onCopy}
        onPointerDown={e => (tap.current.touch = e.pointerType !== 'mouse')}
        onMouseDown={onMouseDown}
        onMouseOver={onMouseOver}
        onClick={onClick}
        onDoubleClick={e => !editing && cellUnder(e) && !(e.target as Element).closest('button') && startEdit()}
      >
        <div role="presentation" style={{ width: starts[columns.length], height: HEAD + rows.length * ROW }}>
          <div role="row" aria-rowindex={1} className="sh-catalog-head" style={{ height: HEAD }}>
            {columns.map((c, n) => (
              <div
                key={c.key}
                role="columnheader"
                aria-colindex={n + 1}
                className={`sh-catalog-cell${n < FROZEN ? ' is-frozen' : ''}`}
                style={styles[n]}
                title={mt(c.label)}
              >
                {mt(c.label)}
              </div>
            ))}
          </div>
          {drawn.map(n => (
            <SheetRow
              key={rows[n].id}
              row={rows[n]}
              index={n}
              columns={columns}
              styles={styles}
              edits={state.edits.get(rows[n].productId)}
              refused={state.refused.get(rows[n].productId)}
              activeId={`${id}-active`}
              active={n === active.row ? active.col : -1}
              left={n >= block.top && n <= block.bottom ? block.left : -1}
              right={n >= block.top && n <= block.bottom ? block.right : -1}
              editor={
                editing?.rowId === rows[n].id && (
                  <CellEditor
                    column={editing.column}
                    label={`${mt(editing.column.label)}, ${rows[n].sku}`}
                    text={editing.text}
                    onFinish={finishEdit}
                  />
                )
              }
            />
          ))}
        </div>
      </div>
      <p role="status" className={`sh-catalog-about${problem ? ' is-bad' : ''}`}>
        {problem
          ? `${label}: ${serverText(mt, mt(problem))}`
          : column.readOnly
            ? mt('{{column}} cannot be changed in the sheet. Enter or a second tap opens the product.', {
                column: label,
              })
            : column.level === 'product' && skus > 1
              ? mt('{{column}} belongs to the product: a change counts for all its {{count}} SKUs.', {
                  column: label,
                  count: skus,
                })
              : ''}
      </p>
      <p id={`${id}-help`} className="sh-muted">
        {size.narrow
          ? mt('Tap a cell to choose it. Tap it again to change it.')
          : mt(
              'Choose a cell and type. Enter goes to the next row. Ctrl+C and Ctrl+V work with Excel and Google Sheets. Escape and then Tab leaves the sheet.',
            )}
      </p>
    </>
  );
}

const SheetRow = memo(function SheetRow({
  row,
  index,
  columns,
  styles,
  edits,
  refused,
  activeId,
  active,
  left,
  right,
  editor,
}: {
  row: CatalogRow;
  index: number;
  columns: Column[];
  styles: CSSProperties[];
  edits: ProductEdits | undefined;
  refused: Readonly<Record<string, string>> | undefined;
  activeId: string;
  /** The active column, or -1. */
  active: number;
  /** The marked columns, or -1. */
  left: number;
  right: number;
  editor: ReactNode;
}) {
  const mt = useMt();
  return (
    <div
      role="row"
      aria-rowindex={index + 2}
      data-row={index}
      className={`sh-catalog-row${editor ? ' is-editing' : ''}`}
      style={{ top: HEAD + index * ROW, height: ROW }}
    >
      {columns.map((column, c) => {
        const cell = cellId(row, column);
        const edit = edits?.[cell];
        const problem = edit?.error ?? refused?.[cell];
        const marked = c >= left && c <= right;
        const text = shownText(row, column, edits);
        const classes = [
          'sh-catalog-cell',
          c < FROZEN && 'is-frozen',
          column.type !== 'text' && 'is-number',
          column.readOnly && 'is-fixed',
          marked && 'is-marked',
          c === active && 'is-active',
          edit && 'is-changed',
          problem && 'is-bad',
        ];
        return (
          <div
            key={column.key}
            id={c === active ? activeId : undefined}
            role={c === 0 ? 'rowheader' : 'gridcell'}
            aria-colindex={c + 1}
            aria-selected={marked}
            aria-readonly={column.readOnly || undefined}
            aria-invalid={problem ? true : undefined}
            data-col={c}
            className={classes.filter(Boolean).join(' ')}
            style={styles[c]}
            title={problem ? serverText(mt, mt(problem)) : text}
          >
            {c === active && editor ? editor : <span className="sh-catalog-text">{text}</span>}
            {edit && <span className="sh-catalog-unseen">{mt('not saved')}</span>}
            {column.key === 'name' && !(c === active && editor) && (
              <button
                type="button"
                tabIndex={-1} // the keyboard opens it with Enter on the SKU
                className="sh-catalog-open"
                aria-label={mt('Open {{name}}', { name: row.name })}
                title={mt('Open {{name}}', { name: row.name })}
              >
                <SquarePen size={14} aria-hidden="true" />
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
});

/** The field in the active cell. It keeps what is typed to itself, so that nothing else is drawn for each letter. */
function CellEditor({
  column,
  label,
  text,
  onFinish,
}: {
  column: Column;
  label: string;
  text: string;
  onFinish: (text: string | null, move: Move, leave: boolean) => void;
}) {
  const [value, setValue] = useState(text);
  const field = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const done = useRef(false);
  useLayoutEffect(() => {
    field.current!.focus();
    field.current!.setSelectionRange(text.length, text.length);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, with the text it starts with
  }, []);
  const finish = (result: string | null, move: Move, leave = false) => {
    if (done.current) return; // the field also loses the focus when it goes away
    done.current = true;
    onFinish(result, move, leave);
  };
  const props = {
    ref: field,
    className: 'sh-catalog-editor',
    value,
    onChange: (e: { target: { value: string } }) => setValue(e.target.value),
    onBlur: () => finish(value, null, true),
    onKeyDown: (e: KeyboardEvent) => {
      if (e.nativeEvent.isComposing) return;
      if (e.key === 'Escape') finish(null, null);
      else if (e.key === 'Tab') finish(value, e.shiftKey ? 'left' : 'right');
      else if (e.key === 'Enter' && !(column.multiline && (e.shiftKey || e.altKey))) finish(value, 'down');
      else return;
      e.preventDefault();
      e.stopPropagation();
    },
  };
  return column.multiline ? (
    <textarea aria-label={label} rows={5} {...props} />
  ) : (
    <input
      aria-label={label}
      inputMode={column.type === 'text' ? undefined : 'decimal'}
      autoComplete="off"
      {...props}
    />
  );
}
