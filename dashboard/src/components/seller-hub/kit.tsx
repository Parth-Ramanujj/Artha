import { useEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight, Upload } from 'lucide-react';
import { useMt } from '../../i18n/marketing';
import { useHub } from './hub';
import { paiseOf, rupeesText } from './money';

// Small parts that several tabs of the Seller Hub share.

/** "51–100 of 1,234" with the buttons for the pages before and after. */
export function Pager({
  page,
  limit,
  total,
  onPage,
}: {
  page: number;
  limit: number;
  total: number;
  onPage: (page: number) => void;
}) {
  const mt = useMt();
  if (total <= limit && page === 1) return null;
  const from = (page - 1) * limit + 1;
  return (
    <div className="sh-row sh-pager">
      <button
        type="button"
        className="btn btn-secondary sh-small"
        aria-label={mt('Previous page')}
        disabled={page <= 1}
        onClick={() => onPage(page - 1)}
      >
        <ChevronLeft size={14} aria-hidden="true" />
      </button>
      <span role="status">
        {mt('{{from}} to {{to}} of {{total}}', {
          from: Math.min(from, total).toLocaleString('en-IN'),
          to: Math.min(page * limit, total).toLocaleString('en-IN'),
          total: total.toLocaleString('en-IN'),
        })}
      </span>
      <button
        type="button"
        className="btn btn-secondary sh-small"
        aria-label={mt('Next page')}
        disabled={page * limit >= total}
        onClick={() => onPage(page + 1)}
      >
        <ChevronRight size={14} aria-hidden="true" />
      </button>
    </div>
  );
}

/** A search field that searches when the person stops typing. */
export function SearchBox({
  value,
  onSearch,
  label,
}: {
  value: string;
  onSearch: (text: string) => void;
  label: string;
}) {
  const [text, setText] = useState(value);
  const [seen, setSeen] = useState(value);
  const [sent, setSent] = useState(value);
  if (value !== seen) {
    setSeen(value);
    // A link or the back button changed it. The search of this field can come back late: more is typed by then.
    if (value !== sent) {
      setText(value);
      setSent(value);
    }
  }
  useEffect(() => {
    if (text.trim() === value) return undefined;
    const timer = setTimeout(() => {
      setSent(text.trim());
      onSearch(text.trim());
    }, 300);
    return () => clearTimeout(timer);
  });
  return (
    <input
      type="search"
      className="input sh-search"
      aria-label={label}
      placeholder={label}
      maxLength={100} // as much as the API takes
      value={text}
      onChange={e => setText(e.target.value)}
    />
  );
}

/** One marketplace, or with `all` also none of them. */
export function PlatformSelect({
  value,
  onChange,
  all,
}: {
  value: string;
  onChange: (id: string) => void;
  /** The text of the empty choice, such as "All marketplaces". */
  all?: string;
}) {
  const mt = useMt();
  const { platforms } = useHub();
  return (
    <select
      className="sh-select sh-inline"
      aria-label={mt('Marketplace')}
      value={value}
      onChange={e => onChange(e.target.value)}
    >
      {all && <option value="">{all}</option>}
      {platforms.map(p => (
        <option key={p.id} value={p.id}>
          {p.name}
        </option>
      ))}
    </select>
  );
}

/** Rupees for a person, paise for the code. What cannot be read as an amount is NaN, and the form does not submit it. */
export function RupeeInput({
  value,
  onChange,
  'aria-label': name, // or an `id` with its label
  ...input
}: Omit<ComponentProps<'input'>, 'value' | 'onChange'> & {
  value: number | null;
  onChange: (paise: number | null) => void;
}) {
  const mt = useMt();
  const [text, setText] = useState(() => rupeesText(value));
  // Changed from outside: "1180.5" and "1180.50" are the same amount, so the text of the person stays.
  const shown = Object.is(paiseOf(text), value) ? text : rupeesText(value);
  return (
    <input
      className="input"
      aria-label={name}
      inputMode="decimal"
      pattern="[₹,\s]*((\d,*){1,9}(\.\d{1,2})?)?\s*" // what paiseOf can read
      title={mt('An amount in rupees, such as 499 or 1180.50')}
      {...input}
      value={shown}
      onChange={e => {
        setText(e.target.value);
        onChange(paiseOf(e.target.value));
      }}
    />
  );
}

/** A button that opens the file window. The same file can be chosen again. */
export function FileButton({
  accept,
  onFile,
  disabled,
  children,
  primary,
}: {
  accept: string;
  onFile: (file: File) => void;
  disabled?: boolean;
  children: ReactNode;
  primary?: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <button
        type="button"
        className={`btn ${primary ? 'btn-primary' : 'btn-secondary'} sh-small`}
        aria-disabled={disabled} // not `disabled`: the keyboard would lose its place while a file is read
        onClick={() => !disabled && input.current?.click()}
      >
        <Upload size={14} aria-hidden="true" /> {children}
      </button>
      <input
        ref={input}
        type="file"
        hidden
        accept={accept}
        onChange={e => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) onFile(file);
        }}
      />
    </>
  );
}

export interface ColumnField {
  key: string;
  label: string;
  required?: boolean;
}

/** The first rows of a file, with a choice above each column of what it holds. A field is chosen once at most. */
export function ColumnPicker({
  headings,
  rows,
  fields,
  columns,
  onChange,
}: {
  headings: string[];
  rows: string[][];
  fields: ColumnField[];
  /** For each heading the key of its field, or null: not read. */
  columns: (string | null)[];
  onChange: (columns: (string | null)[]) => void;
}) {
  const mt = useMt();
  const missing = fields.filter(f => f.required && !columns.includes(f.key));
  return (
    <>
      {missing.length > 0 && (
        <p className="sh-note is-warn" role="alert">
          {mt('Choose the column of: {{fields}}', { fields: missing.map(f => f.label).join(', ') })}
        </p>
      )}
      <div className="sh-table-wrap">
        <table className="sh-columns">
          <thead>
            <tr>
              {headings.map((heading, n) => (
                <th key={n} scope="col">
                  <span>{heading || mt('Column {{n}}', { n: n + 1 })}</span>
                  <select
                    className="sh-select"
                    aria-label={mt('What is in the column {{name}}', { name: heading || String(n + 1) })}
                    value={columns[n] ?? ''}
                    onChange={e => {
                      const key = e.target.value || null;
                      onChange(
                        headings.map((_, i) => (i === n ? key : columns[i] === key ? null : (columns[i] ?? null))),
                      );
                    }}
                  >
                    <option value="">{mt('Do not read')}</option>
                    {fields.map(f => (
                      <option key={f.key} value={f.key}>
                        {f.label}
                      </option>
                    ))}
                  </select>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, n) => (
              <tr key={n}>
                {headings.map((_, i) => (
                  <td key={i}>{row[i]}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
