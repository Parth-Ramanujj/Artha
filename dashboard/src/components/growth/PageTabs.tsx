import type { KeyboardEvent } from 'react';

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
export function PageTabs<T extends string>({ tabs, value, onChange, label, prefix = 'sa', panelId = 'page-panel' }: Props<T>) {
  const onKeyDown = (e: KeyboardEvent) => {
    const at = tabs.findIndex(t => t.id === value);
    const to = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: -1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    const next = tabs[(to + tabs.length) % tabs.length].id;
    onChange(next);
    document.getElementById(`tab-${next}`)?.focus();
  };
  return (
    <div className={`${prefix}-tabs`} role="tablist" aria-label={label} onKeyDown={onKeyDown}>
      {tabs.map(t => (
        <button
          key={t.id}
          id={`tab-${t.id}`}
          type="button"
          role="tab"
          aria-selected={value === t.id}
          aria-controls={panelId}
          tabIndex={value === t.id ? 0 : -1}
          className={`${prefix}-tab${value === t.id ? ' active' : ''}`}
          onClick={() => onChange(t.id)}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}
