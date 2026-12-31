import { plainMt, type Mt } from '../../i18n/plainMt.ts';
import type { LibraryAutomation, LibraryRun, LibrarySchedule } from '../../types/library';

export const dayNames = (mt: Mt = plainMt) => [
  mt('Sun'),
  mt('Mon'),
  mt('Tue'),
  mt('Wed'),
  mt('Thu'),
  mt('Fri'),
  mt('Sat'),
];

export function describeSchedule(s: LibrarySchedule, mt: Mt = plainMt): string {
  if (s.kind === 'once') return mt('Once, {{when}}', { when: s.at ? new Date(s.at).toLocaleString() : '?' });
  if (s.kind === 'daily') return mt('Every day at {{time}}', { time: `${s.time}` });
  const names = dayNames(mt);
  return mt('{{days}} at {{time}}', { days: (s.days ?? []).map(d => names[d]).join(', '), time: `${s.time}` });
}

/**
 * Off because its one time has run, not because a person paused it. A pause leaves no run at or after the
 * planned time.
 */
export function isFinished(a: Pick<LibraryAutomation, 'enabled' | 'schedule' | 'lastRunAt'>): boolean {
  const { kind, at } = a.schedule;
  return !a.enabled && kind === 'once' && !!at && !!a.lastRunAt && new Date(a.lastRunAt) >= new Date(at);
}

/** "your Status and 3 chat(s)" */
export function describeTarget(postToStatus: boolean, chats: number, mt: Mt = plainMt): string {
  if (postToStatus) return chats ? mt('your Status and {{n}} chat(s)', { n: chats }) : mt('your Status');
  return chats ? mt('{{n}} chat(s)', { n: chats }) : '';
}

export function runSummary(run: LibraryRun, mt: Mt = plainMt): string {
  if (run.running) return mt('Still sending: {{n}} sent so far. Follow it in History.', { n: run.sent });
  const parts: string[] = [];
  if (run.postedToStatus) parts.push(mt('posted to Status'));
  if (run.sent) parts.push(mt('sent to {{n}} chat(s)', { n: run.sent }));
  if (run.skipped) parts.push(mt('{{n}} skipped (opted out)', { n: run.skipped }));
  if (run.failed) parts.push(mt('{{n}} failed', { n: run.failed }));
  const head = parts.length ? parts.join(', ') : mt('Nothing was delivered');
  if (run.error) return mt('{{result}}. Problems: {{reason}}', { result: head, reason: run.error });
  return mt('{{result}}.', { result: `${head[0].toUpperCase()}${head.slice(1)}` });
}

/** Splits a pasted list (lines, commas, semicolons) into numbers / chat ids. */
export function parseChats(raw: string): string[] {
  return raw
    .split(/[\n,;]+/)
    .map(s => s.trim())
    .filter(Boolean);
}
