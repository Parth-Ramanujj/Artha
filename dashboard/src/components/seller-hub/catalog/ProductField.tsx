import { useId } from 'react';
import { useMt } from '../../../i18n/marketing';
import { valueOf } from './form/draft';
import { FIELD_HELP_LABEL } from './form/labels';
import type { CatalogField } from './form/types';

/** One field of the product, with its help, its length and what is wrong with it. */
export function ProductField({
  field,
  text,
  error,
  options,
  onWrite,
}: {
  field: CatalogField;
  text: string;
  error?: string;
  /** Values to choose from while typing. */
  options?: string[];
  onWrite: (text: string) => void;
}) {
  const mt = useMt();
  const id = useId();
  const help = FIELD_HELP_LABEL[field.key];
  const isText = field.type === 'text';
  const length = isText && field.max >= 120 ? String(valueOf(field, text) ?? '').length : null;
  const input = {
    className: 'input',
    value: text,
    required: field.required,
    'aria-invalid': !!error,
    'aria-describedby': `${id}-help ${id}-error`,
    onChange: (e: { target: { value: string } }) => onWrite(e.target.value),
  };
  return (
    <div className={`sh-form-field${isText && (field.max >= 500 || field.key === 'title') ? ' is-wide' : ''}`}>
      <label htmlFor={id}>
        {mt(field.label)}
        {field.required && ` (${mt('required')})`}
      </label>
      {field.multiline ? (
        <textarea id={id} rows={field.max > 500 ? 5 : 3} {...input} />
      ) : (
        <input id={id} inputMode={isText ? undefined : 'decimal'} list={options && `${id}-list`} {...input} />
      )}
      {options && (
        <datalist id={`${id}-list`}>
          {options.map(o => (
            <option key={o} value={o} />
          ))}
        </datalist>
      )}
      <span id={`${id}-help`} className="sh-form-help">
        {help && <span>{mt(help)}</span>}
        {length !== null && (
          <span className={length > field.max ? 'sh-form-error' : undefined}>
            {length > field.max
              ? mt('{{count}} of {{max}} characters: too long', { count: length, max: field.max })
              : mt('{{count}} of {{max}} characters', { count: length, max: field.max })}
          </span>
        )}
      </span>
      <span id={`${id}-error`} className="sh-form-error">
        {error}
      </span>
    </div>
  );
}
