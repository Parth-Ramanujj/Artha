import type {
  EngineChoice,
  PageAction,
  PageContacts,
  PageOptions,
  PageRow,
  ProxyChoice,
  ScrapeField,
} from '../../types/scraping';

/** The options form as typed; `toPageOptions` turns it into what the API takes. */
export interface OptionsForm {
  onlyMainContent: boolean;
  engine: EngineChoice;
  proxy: ProxyChoice;
  screenshot: boolean;
  trackChanges: boolean;
  /** Minutes a saved copy may be reused for; '' = always read again. */
  maxAge: string;
  scroll: boolean;
  waitSeconds: string;
  extractPrompt: string;
  fields: ScrapeField[];
  /** One step per line: "click .more", "type #q shoes", "press Enter", "wait 2", "scroll". */
  actionsText: string;
  includeText: string;
  excludeText: string;
}

export const EMPTY_OPTIONS: OptionsForm = {
  onlyMainContent: true,
  engine: 'auto',
  proxy: 'auto',
  screenshot: false,
  trackChanges: false,
  maxAge: '',
  scroll: false,
  waitSeconds: '',
  extractPrompt: '',
  fields: [],
  actionsText: '',
  includeText: '',
  excludeText: '',
};

/** Lines or commas → trimmed, non-empty items. */
export function splitList(text: string): string[] {
  return text
    .split(/[\n,]/)
    .map(s => s.trim())
    .filter(Boolean);
}

/** Browser steps from plain lines; a line that is not understood is returned in `bad`. */
export function parseActions(text: string): { actions: PageAction[]; bad: string[] } {
  const actions: PageAction[] = [];
  const bad: string[] = [];
  for (const line of text.split('\n').map(l => l.trim())) {
    if (!line) continue;
    const [verb, ...rest] = line.split(/\s+/);
    const arg = rest.join(' ');
    const v = verb.toLowerCase();
    if (v === 'click' && arg) actions.push({ type: 'click', selector: arg });
    else if (v === 'type' && rest.length >= 2) {
      actions.push({ type: 'type', selector: rest[0], text: rest.slice(1).join(' ') });
    } else if (v === 'press' && arg) actions.push({ type: 'press', key: arg });
    else if (v === 'wait' && Number(arg) > 0) actions.push({ type: 'wait', ms: Math.min(Number(arg), 15) * 1000 });
    else if (v === 'scroll') actions.push({ type: 'scroll' });
    else bad.push(line);
  }
  return { actions, bad };
}

/** Only what was actually set, so the API's own defaults apply to the rest. */
export function toPageOptions(form: OptionsForm): PageOptions {
  const fields = form.fields.filter(f => f.name.trim() && f.selector.trim());
  const { actions } = parseActions(form.actionsText);
  const wait = Math.round(Number(form.waitSeconds) * 1000);
  return {
    ...(form.onlyMainContent ? {} : { onlyMainContent: false }),
    ...(form.engine !== 'auto' ? { engine: form.engine } : {}),
    ...(form.proxy !== 'auto' ? { proxy: form.proxy } : {}),
    ...(form.scroll ? { scroll: true } : {}),
    ...(form.screenshot ? { screenshot: true } : {}),
    ...(form.trackChanges ? { trackChanges: true } : {}),
    ...(Number(form.maxAge) > 0 ? { maxAgeMinutes: Number(form.maxAge) } : {}),
    ...(wait > 0 ? { waitMs: Math.min(wait, 15_000) } : {}),
    ...(form.extractPrompt.trim() ? { extractPrompt: form.extractPrompt.trim() } : {}),
    ...(fields.length ? { fields } : {}),
    ...(actions.length ? { actions } : {}),
    ...(splitList(form.includeText).length ? { includeTags: splitList(form.includeText) } : {}),
    ...(splitList(form.excludeText).length ? { excludeTags: splitList(form.excludeText) } : {}),
  };
}

/** Every different email, phone and social profile across pages, each with the first page it was seen on. */
export function collectContacts(
  rows: Pick<PageRow, 'url' | 'contacts'>[],
): Array<{ kind: keyof PageContacts; value: string; url: string }> {
  const seen = new Set<string>();
  const out: Array<{ kind: keyof PageContacts; value: string; url: string }> = [];
  for (const row of rows) {
    for (const kind of ['emails', 'phones', 'socials'] as const) {
      for (const value of row.contacts?.[kind] ?? []) {
        if (seen.has(value)) continue;
        seen.add(value);
        out.push({ kind, value, url: row.url });
      }
    }
  }
  return out;
}

export function saveBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}
