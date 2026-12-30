import { useEffect, useRef, type KeyboardEvent } from 'react';

interface Props<T extends string> {
  tabs: ReadonlyArray<{ id: T; label: string }>;
  value: T;
  onChange: (id: T) => void;
  label: string;
  /** Class prefix of the tab row; `sa` is styled inside .sa-page only. */
  prefix?: string;
  /** Id of the tabpanel; a dialog over a page with tabs needs its own. */
  panelId?: string;
}

/** Page tabs, also with the arrow keys. The page shows `<div role="tabpanel" id="page-panel" aria-labelledby={`tab-${value}`}>`. */
export function PageTabs<T extends string>({
  tabs,
  value,
  onChange,
  label,
  prefix = 'sa',
  panelId = 'page-panel',
}: Props<T>) {
  const row = useRef<HTMLDivElement>(null);
  const open = tabs.findIndex(t => t.id === value);
  const at = open < 0 ? 0 : open; // the open tab can be missing in this row: then the keyboard starts at the first one
  // The focus follows the open tab. That can take a while when its code still has to load, and the page may refuse it.
  useEffect(() => {
    if (row.current?.contains(document.activeElement))
      row.current.querySelector<HTMLElement>('[aria-selected="true"]')?.focus();
  }, [value]);
  const onKeyDown = (e: KeyboardEvent) => {
    const to = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: -1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    onChange(tabs[(to + tabs.length) % tabs.length].id);
  };
  return (
    <div ref={row} className={`${prefix}-tabs`} role="tablist" aria-label={label} onKeyDown={onKeyDown}>
      {tabs.map((t, n) => (
        <button
          key={t.id}
          id={`tab-${t.id}`}
          type="button"
          role="tab"
          aria-selected={value === t.id}
          aria-controls={panelId}
          tabIndex={n === at ? 0 : -1}
          className={`${prefix}-tab${value === t.id ? ' active' : ''}`}
          onClick={() => onChange(t.id)}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}
