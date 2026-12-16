/** Where the unsubscribe link of a prospect goes, or '' when this server has no address the internet can open. */
export function unsubscribeUrl(prospectId: string): string {
  const base = (process.env.BASE_URL || process.env.RENDER_EXTERNAL_URL || '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(base) || /^https?:\/\/(localhost|127\.|\[::1\])/i.test(base)) return '';
  return `${base}/api/sales-agent/unsubscribe/${prospectId}`;
}
