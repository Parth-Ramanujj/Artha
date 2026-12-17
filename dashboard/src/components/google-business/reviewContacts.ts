export interface ReviewContact {
  name: string;
  phone: string;
  /** The line it came from. */
  line: string;
}

const digits = (s: string) => s.replace(/\D/g, '');

/**
 * "Name, phone" or just "phone" per line. A number listed twice is asked once. Lines without a usable phone
 * number (8 to 15 digits, as the API wants) come back in `unread`, so they can be corrected.
 */
export function parseContacts(raw: string): { contacts: ReviewContact[]; unread: string[] } {
  const contacts = new Map<string, ReviewContact>();
  const unread: string[] = [];
  for (const line of raw.split('\n').map(l => l.trim())) {
    if (!line) continue;
    const parts = line.split(/[,\t;]/).map(p => p.trim());
    const phone = parts.find(p => /^\d{8,15}$/.test(digits(p)));
    if (!phone) unread.push(line);
    else if (!contacts.has(digits(phone)))
      contacts.set(digits(phone), { name: parts.filter(p => p !== phone).join(' '), phone, line });
  }
  return { contacts: [...contacts.values()], unread };
}
