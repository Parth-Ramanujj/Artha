export interface QuickReplyContact {
  name?: string | null;
  phone?: string | null;
}

/** "/welcome" for a shortcut saved with or without its slash. */
export const shortcutLabel = (shortcut: string): string => `/${shortcut.replace(/^\/+/, '')}`;

/**
 * Fills {{name}}, {{phone}} and {{date}} for the open chat. A contact without a real name becomes
 * "there", the same word campaigns use, so a customer never sees the placeholder.
 */
export function fillQuickReply(content: string, contact: QuickReplyContact = {}, today = new Date()): string {
  const name = contact.name?.trim() ?? '';
  const values: Record<string, string> = {
    name: /\p{L}/u.test(name) ? name : 'there',
    phone: contact.phone?.trim() ?? '',
    date: today.toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' }),
  };
  return content.replace(/\{\{\s*(name|phone|date)\s*\}\}/gi, (_, key: string) => values[key.toLowerCase()]);
}
