import type { DraftPart } from './types';

/** What a person sees and edits, as the catalog keeps it: bullets between "|", keywords between commas. */
export function savedForm(part: DraftPart, text: string): string {
  if (part === 'description') return text.trim();
  if (part === 'bullets') return list(text.replace(/\s*\|\s*/g, ', '), '\n').join('|');
  if (part === 'keywords') return list(text, /[,\n]/).join(', ');
  return text.trim().replace(/\s+/g, ' ');
}

/** The other way: one bullet on each line. */
export const shownForm = (part: DraftPart, saved: string | null) =>
  part === 'bullets' ? list(saved ?? '', '|').join('\n') : (saved ?? '');

const list = (text: string, between: string | RegExp) =>
  text
    .split(between)
    .map(item => item.trim().replace(/\s+/g, ' '))
    .filter(Boolean);

/** How much of the limit is used: bullets and keywords are counted, the others are measured. */
export const sizeOf = (part: DraftPart, text: string) =>
  part === 'bullets' || part === 'keywords'
    ? list(text, part === 'bullets' ? '\n' : /[,\n]/).length
    : savedForm(part, text).length;

/** The words a marketplace does not allow that are in the text: whole words, in any case, as the server checks them. */
export const bannedIn = (text: string, words: string[]) =>
  words.filter(word => {
    const plain = word
      .trim()
      .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      .replace(/\s+/g, '\\s+');
    // \b does not know Hindi and Gujarati letters. No lookbehind: older iPhones do not have it.
    return !!plain && new RegExp(`(?:^|[^\\p{L}\\p{M}\\p{N}])${plain}(?![\\p{L}\\p{M}\\p{N}])`, 'iu').test(text);
  });
