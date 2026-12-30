import { SERVER_LABEL } from './labels.ts';

const patterns = SERVER_LABEL.map(text => {
  const plain = text.replace(/[.*+?^$()|[\]\\]/g, '\\$&');
  return { text, pattern: new RegExp(`^${plain.replace(/\{\{(\w+)\}\}/g, '(?<$1>.+?)')}$`, 's') };
});

/** A sentence of the API in the language of the screen. */
export function serverText(mt: (text: string, vars?: Record<string, string>) => string, sentence: string): string {
  for (const { text, pattern } of patterns) {
    const found = pattern.exec(sentence);
    if (!found) continue;
    const { reason, ...gaps } = found.groups ?? {};
    return mt(text, reason ? { ...gaps, reason: serverText(mt, reason) } : gaps); // a reason is a sentence of its own
  }
  return sentence;
}
