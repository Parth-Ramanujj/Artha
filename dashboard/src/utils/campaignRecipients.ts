/**
 * Parses the campaign recipients box. Accepts plain numbers separated by commas, spaces, semicolons or new
 * lines ("9198…, 9197…") and also one "number, name" pair per line (e.g. pasted from a CSV), where a
 * non-numeric part right after a number becomes that number's name for {{name}}. A number pasted twice counts
 * once, as on the server.
 */
export function parseCampaignRecipients(text: string): { chatIds: string[]; names: string[] } {
  const chatIds: string[] = [];
  const names: string[] = [];
  for (const line of text.split(/[\n;]+/)) {
    for (const raw of line.split(',')) {
      const part = raw.trim();
      if (!part) continue;
      // "919…1 919…2" is two full numbers; "98765 43210" is one number written in groups.
      const words = part.split(/\s+/);
      if (words.length > 1 && words.every(w => /^\+?\d{10,15}$/.test(w) || w.includes('@'))) {
        for (const w of words) {
          chatIds.push(w);
          names.push('');
        }
        continue;
      }
      const isNumber = part.includes('@') || /^\+?[\d\s()-]{7,}$/.test(part);
      if (isNumber) {
        chatIds.push(part);
        names.push('');
      } else if (chatIds.length && !names[names.length - 1]) {
        names[names.length - 1] = part;
      }
    }
  }
  const keys = chatIds.map(id => (/@(?!c\.us$)/.test(id) ? id : id.replace(/\D/g, '')));
  const first = (_: string, i: number) => keys.indexOf(keys[i]) === i;
  return { chatIds: chatIds.filter(first), names: names.filter(first) };
}
