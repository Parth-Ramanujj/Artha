import { decryptSecret, encryptSecret } from '../integrations/google/google-token-crypto';
import type { ScrapeJob } from './entities/scraper.entity';

/** Stands for text a person typed or had typed: it may be a password, so it is never stored or shown as it is. */
export const MASK = '•••';
const SEALED = 'enc:';

type Actions = { actions?: Array<{ text?: string }> };
export type JobInput = Actions & { options?: Actions; webhookUrl?: string; goal?: string };

/** A copy of a request with every typed text and the webhook address passed through a function. */
function mapSecrets<T extends object>(input: T, text: (s: string) => string, hook = text): T {
  const typed = <A extends Actions>(o: A): A =>
    o.actions ? { ...o, actions: o.actions.map(a => (a.text ? { ...a, text: text(a.text) } : a)) } : o;
  const copy: JobInput = typed({ ...(input as JobInput) });
  if (copy.options) copy.options = typed(copy.options);
  if (copy.webhookUrl) copy.webhookUrl = hook(copy.webhookUrl);
  return copy as T;
}

const open = (s: string): string => (s.startsWith(SEALED) ? decryptSecret(s.slice(SEALED.length)) : s);

/** A webhook address often holds its key in the path or the query: only the site is shown. */
function maskHook(stored: string): string {
  try {
    return `${new URL(open(stored)).origin}/${MASK}`;
  } catch {
    return MASK;
  }
}

/**
 * A task without its login: people write one in too many ways to find its end, so everything from the word that
 * announces it to the end of the line is masked, or the next line when that word ends its own.
 * shortcut: goes by English words; a password written before such a word ("x is my password") stays.
 */
export function maskGoal(goal: string): string {
  return goal.replace(
    /(?<![a-z])(pass(?:word|code|phrase|wd)?s?|pwd|pin(?![ -]?code)|otp|tokens?|secret|credentials?|api[ _-]?key|(?:log|sign)[ -]?in(?: (?:with|as|using)|:))(?![a-z])[^\w•]*(?:is[^\w•]+)?.*/gi,
    `$1 ${MASK}`,
  );
}

/**
 * A request as it is stored. A crawl or list can be continued, so its secrets are kept encrypted (with
 * GOOGLE_TOKEN_ENCRYPTION_KEY); without that key, and for every other kind, they are not kept at all.
 */
export function sealInput<T extends object>(kind: ScrapeJob['kind'], input: T): T {
  const keep = (kind === 'crawl' || kind === 'batch') && !!process.env.GOOGLE_TOKEN_ENCRYPTION_KEY?.trim();
  if (keep) return mapSecrets(input, s => SEALED + encryptSecret(s));
  const masked = mapSecrets(input, () => MASK, maskHook) as T & JobInput;
  if (kind === 'agent' && masked.goal) masked.goal = maskGoal(masked.goal);
  return masked;
}

/** The request of a stored job with its real values, to continue it. Rows from before the encryption are read as they are. */
export function openInput<T extends object>(input: T): T {
  const real = (s: string) => {
    const value = open(s);
    if (value.endsWith(MASK)) throw new Error('not kept');
    return value;
  };
  return mapSecrets(input, real);
}

/** A job as the API returns it, also for rows saved before secrets were masked. */
export function jobView<T extends Pick<ScrapeJob, 'kind' | 'input' | 'target'> & { result?: ScrapeJob['result'] }>(
  job: T,
): T {
  const view = { ...job, input: mapSecrets(job.input, () => MASK, maskHook) };
  if (job.kind !== 'agent') return view;
  if (typeof view.input.goal === 'string') view.input.goal = maskGoal(view.input.goal);
  view.target = maskGoal(job.target);
  const steps = job.result?.steps as Array<{ action: string }> | undefined;
  if (steps) {
    view.result = {
      ...job.result,
      steps: steps.map(s => ({ ...s, action: s.action.replace(/^type "[\s\S]*" into/, `type "${MASK}" into`) })),
    };
  }
  return view;
}
