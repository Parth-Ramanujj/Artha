import { Plus, Trash2 } from 'lucide-react';
import type { EngineChoice, ProxyChoice, ScrapeField } from '../../types/scraping';
import { parseActions, type OptionsForm } from './form';
import { useHasProxy } from './useHasProxy';

const ENGINES: Array<{ value: EngineChoice; label: string }> = [
  { value: 'auto', label: 'Automatic (recommended)' },
  { value: 'http', label: 'Fast: no browser' },
  { value: 'browser', label: 'Browser: for JavaScript sites' },
  { value: 'reader', label: 'Reader service: for hard sites and PDFs' },
];
type FieldMode = 'first' | 'all' | 'similar';
const modeOf = (f: ScrapeField): FieldMode => (f.similar ? 'similar' : f.all ? 'all' : 'first');

/** How pages are fetched and what is read from them; shared by every tab that reads pages. */
export function OptionsFields({ value, onChange }: { value: OptionsForm; onChange: (next: OptionsForm) => void }) {
  const set = (patch: Partial<OptionsForm>) => onChange({ ...value, ...patch });
  const setField = (i: number, patch: Partial<ScrapeField>) =>
    set({ fields: value.fields.map((f, n) => (n === i ? { ...f, ...patch } : f)) });
  const badActions = parseActions(value.actionsText).bad;
  const hasProxy = useHasProxy();

  return (
    <>
      <label className="sa-check">
        <input
          type="checkbox"
          checked={value.onlyMainContent}
          onChange={e => set({ onlyMainContent: e.target.checked })}
        />
        Only the main content (skip menus, footers, pop-ups and ads)
      </label>
      <label>
        Ask AI to pull out specific data (optional)
        <textarea
          className="input"
          rows={2}
          maxLength={2000}
          placeholder="e.g. The product name, price, and whether it is in stock"
          value={value.extractPrompt}
          onChange={e => set({ extractPrompt: e.target.value })}
        />
      </label>

      <details className="sa-more">
        <summary>More options</summary>
        <div className="sa-form">
          <div className="sa-form sa-inline">
            <label>
              How to open pages
              <select
                className="input"
                value={value.engine}
                onChange={e => set({ engine: e.target.value as EngineChoice })}
              >
                {ENGINES.map(e => (
                  <option key={e.value} value={e.value}>
                    {e.label}
                  </option>
                ))}
              </select>
            </label>
            {hasProxy && (
              <label>
                Proxy
                <select
                  className="input"
                  value={value.proxy}
                  onChange={e => set({ proxy: e.target.value as ProxyChoice })}
                >
                  <option value="auto">Only when the site blocks us (recommended)</option>
                  <option value="always">Always</option>
                  <option value="never">Never</option>
                </select>
              </label>
            )}
            <label className="sa-narrow">
              Extra wait (seconds)
              <input
                className="input"
                type="number"
                min={0}
                max={15}
                placeholder="0"
                value={value.waitSeconds}
                onChange={e => set({ waitSeconds: e.target.value })}
              />
            </label>
          </div>
          <label className="sa-check">
            <input type="checkbox" checked={value.scroll} onChange={e => set({ scroll: e.target.checked })} />
            Scroll to the bottom first (long lists that load as you scroll)
          </label>
          <label className="sa-check">
            <input type="checkbox" checked={value.screenshot} onChange={e => set({ screenshot: e.target.checked })} />
            Take a picture of the page (uses the browser, slower)
          </label>
          <label className="sa-check">
            <input
              type="checkbox"
              checked={value.trackChanges}
              onChange={e => set({ trackChanges: e.target.checked })}
            />
            Show what changed since the last time this page was read
          </label>
          <label>
            Reuse a copy read recently instead of visiting again
            <select className="input" value={value.maxAge} onChange={e => set({ maxAge: e.target.value })}>
              <option value="">Never: always read the page again</option>
              <option value="60">If read in the last hour</option>
              <option value="1440">If read in the last day</option>
              <option value="10080">If read in the last week</option>
            </select>
          </label>

          <fieldset>
            <legend>Pick exact values with CSS selectors</legend>
            <p className="sa-help">
              Selectors are remembered per site: if the site is redesigned and a selector stops matching, the element
              that looks most like the old one is used.
            </p>
            {value.fields.map((f, i) => (
              <div key={i} className="sa-form sa-inline sc-field-row">
                <label className="sa-narrow">
                  Name
                  <input
                    className="input"
                    maxLength={60}
                    placeholder="price"
                    value={f.name}
                    onChange={e => setField(i, { name: e.target.value })}
                  />
                </label>
                <label className="sa-grow">
                  CSS selector
                  <input
                    className="input"
                    maxLength={300}
                    placeholder=".product .price"
                    value={f.selector}
                    onChange={e => setField(i, { selector: e.target.value })}
                  />
                </label>
                <label className="sa-narrow">
                  Read
                  <input
                    className="input"
                    maxLength={60}
                    placeholder="text"
                    title="Leave empty for the text, or an attribute such as href or src"
                    value={f.attr ?? ''}
                    onChange={e => setField(i, { attr: e.target.value || undefined })}
                  />
                </label>
                <label className="sa-narrow">
                  Take
                  <select
                    className="input"
                    value={modeOf(f)}
                    onChange={e =>
                      setField(i, {
                        all: e.target.value === 'all' || undefined,
                        similar: e.target.value === 'similar' || undefined,
                      })
                    }
                  >
                    <option value="first">First match</option>
                    <option value="all">Every match</option>
                    <option value="similar">All similar items</option>
                  </select>
                </label>
                <button
                  type="button"
                  className="btn btn-secondary"
                  aria-label={`Remove field ${f.name || i + 1}`}
                  onClick={() => set({ fields: value.fields.filter((_, n) => n !== i) })}
                >
                  <Trash2 size={14} />
                </button>
              </div>
            ))}
            <div>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={value.fields.length >= 30}
                onClick={() => set({ fields: [...value.fields, { name: '', selector: '' }] })}
              >
                <Plus size={14} /> Add a value
              </button>
            </div>
          </fieldset>

          <label>
            Steps in the browser before reading (one per line)
            <textarea
              className="input"
              rows={3}
              placeholder={'click .load-more\ntype #search red shoes\npress Enter\nwait 2\nscroll'}
              value={value.actionsText}
              onChange={e => set({ actionsText: e.target.value })}
            />
          </label>
          {badActions.length > 0 && (
            <p className="sa-error" role="alert">
              Not understood: “{badActions[0]}”. Use click, type, press, wait or scroll.
            </p>
          )}
          <div className="sa-form sa-inline">
            <label className="sa-grow">
              Keep only these parts (CSS selectors, comma separated)
              <input
                className="input"
                placeholder="article, .product-details"
                value={value.includeText}
                onChange={e => set({ includeText: e.target.value })}
              />
            </label>
            <label className="sa-grow">
              Also remove these parts
              <input
                className="input"
                placeholder=".comments, .related"
                value={value.excludeText}
                onChange={e => set({ excludeText: e.target.value })}
              />
            </label>
          </div>
        </div>
      </details>
    </>
  );
}
