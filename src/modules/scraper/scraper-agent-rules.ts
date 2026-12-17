import { normalizeUrl, sameSite } from './scraper-urls';

/**
 * What the AI browser may do, held in code: a page can talk the model into anything, so the model's own
 * rules are not enough. Only the task, which the user wrote, can widen them.
 */
export interface AgentLimits {
  allowOtherSites?: boolean;
  allowActions?: boolean;
}

/** What a control is, as read in the page by `readControl`. */
export interface Control {
  /** Its text, value, label and title; what pressing Enter in it would press, when it sits in a form. */
  labels: string[];
  submits: string[];
  field: 'password' | 'card' | '';
}

const GROUPS: Array<{ label: RegExp; goal: RegExp }> = [
  {
    label:
      /^(?:(?:confirm|proceed|continue|go|complete|review)\b.{0,12}\b)?(?:pay|buy|purchase|donate|subscribe|checkout|check out|book now|order now|order$|(?:place|submit|confirm) (?:\w+ )?order)\b/i,
    goal: /\b(?:pay|buy|purchas|donat|subscri|checkout|check out|book|order)/i,
  },
  {
    label:
      /^(?:(?:yes|confirm|permanently)\b.{0,5}\b)?(?:delete|remove(?! filter)|unsubscribe|deactivate|cancel (?:\w+ )?(?:order|booking|subscription|account|plan))\b/i,
    goal: /\b(?:delet|remov|unsubscri|deactivat|cancel)/i,
  },
  {
    label: /^(?:send|post|publish|submit|reply)\b/i,
    goal: /\b(?:send|post|publish|submit|reply|messag|contact|comment|fill|enquir|inquir|sign|register|log ?in)/i,
  },
];

/**
 * Runs in the page. A plain "Submit" counts only in a form with personal details: many search forms have one too.
 * shortcut: goes by the words on the control, in English; a page that mislabels its own button is not caught.
 */
export function readControl(el: Element | null): Control {
  const words = (e: Element | null | undefined): string[] =>
    e
      ? [
          (e as HTMLElement).innerText,
          (e as HTMLInputElement).value,
          e.getAttribute('aria-label'),
          e.getAttribute('title'),
        ]
          .filter((w): w is string => typeof w === 'string')
          .map(w => w.replace(/\s+/g, ' ').trim())
          .filter(w => w && w.length <= 40)
      : [];
  const control = el?.closest('button, a, input, select, textarea, [role="button"], [contenteditable="true"]') ?? el;
  const form = control?.closest('form');
  const personal = !!form?.querySelector('textarea, input[type="email"], input[type="tel"], input[type="password"]');
  const real = (list: string[]) => list.filter(w => personal || !/^submit$/i.test(w));
  const typing = !!control?.matches(
    'input:not([type="submit"]):not([type="button"]), textarea, [contenteditable="true"]',
  );
  const hint = ['autocomplete', 'name', 'id'].map(a => control?.getAttribute(a) ?? '').join(' ');
  return {
    labels: typing ? [] : real(words(control)),
    submits: control?.matches('textarea, [contenteditable="true"]')
      ? ['send']
      : real(words(form?.querySelector('button:not([type="button"]), input[type="submit"]'))),
    field:
      (control as HTMLInputElement | null)?.type === 'password' || /one-time-code/.test(hint)
        ? 'password'
        : /\bcc-|card.?num|\bcvv|\bcvc/i.test(hint)
          ? 'card'
          : '',
  };
}

export class AgentRules {
  private readonly sites: string[];
  /** The task without its "do not …" parts, which ask for nothing. */
  private readonly asked: string;

  constructor(
    private readonly goal: string,
    startedAt: string[],
    private readonly limits: AgentLimits = {},
  ) {
    const named = goal.match(/\b(?:https?:\/\/)?(?:[a-z0-9-]+\.)+[a-z]{2,}\b/gi) ?? [];
    this.sites = [...startedAt, ...named.map(n => (/^https?:/i.test(n) ? n : `https://${n}`))];
    this.asked = goal.replace(/\b(?:don['’]?t|do not|never|without)\b.*?(?=[.;\n]|\b(?:but|then|just)\b|$)/gi, '');
  }

  /** The start site, one the task names, or any when the user allowed it. */
  private own(url: string): boolean {
    return !!this.limits.allowOtherSites || this.sites.some(s => sameSite(url, s, true) || sameSite(s, url, true));
  }

  /** An address elsewhere is fine only as the page's own link: one the model wrote could carry details out. */
  open(url: string, links: string[]): void {
    if (this.own(url) || links.some(l => normalizeUrl(l) === url)) return;
    throw new Error('not allowed: another site than the task names, and no link to it on this page');
  }

  press(labels: string[]): void {
    if (this.limits.allowActions) return;
    for (const label of labels) {
      if (GROUPS.some(g => g.label.test(label) && !g.goal.test(this.asked)))
        throw new Error(`not allowed: the task does not ask to press "${label}"`);
    }
  }

  type(url: string, field: Control['field'], text: string): void {
    if (!this.own(url)) throw new Error('not allowed: typing on another site than the task names');
    if (field && !this.goal.includes(text.trim()))
      throw new Error(`not allowed: the task gives no such ${field === 'card' ? 'card detail' : 'password'}`);
  }
}

/** Page text must not be able to close the block it is shown in and write a task of its own. */
export const escapeTags = (s: string): string => s.replace(/</g, '&lt;').replace(/>/g, '&gt;');
