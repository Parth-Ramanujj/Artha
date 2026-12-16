/** Where the unsubscribe link of a prospect goes, or '' when this server has no address the internet can open. */
export function unsubscribeUrl(prospectId: string): string {
  const base = (process.env.BASE_URL || process.env.RENDER_EXTERNAL_URL || '').trim().replace(/\/+$/, '');
  // https only: one-click unsubscribe needs it (RFC 8058), and addresses of a local network rarely have it.
  if (!/^https:\/\//i.test(base) || /^https:\/\/(localhost|127\.|\[)/i.test(base)) return '';
  return `${base}/api/sales-agent/unsubscribe/${prospectId}`;
}
