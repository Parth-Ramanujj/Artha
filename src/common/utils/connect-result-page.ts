import type { Response } from 'express';

/**
 * `returnTo` of a sign-in started by an API key that has no Artha dashboard (an agent key or a partner's
 * managed setup): the callback then shows a plain "done" page instead of redirecting to the dashboard.
 */
export const NO_DASHBOARD = 'no-dashboard';

const escape = (s: string) =>
  s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);

/** A small page telling the person the sign-in worked (or why it failed); they just close the window. */
export function sendConnectResult(res: Response, service: string, error?: string): void {
  const title = error ? `${service} was not connected` : `${service} is connected`;
  const body = error
    ? `${escape(error)}<br>Close this window and start the connection again.`
    : 'You can close this window now.';
  res
    .status(error ? 400 : 200)
    .type('html')
    .send(
      `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
        `<title>${escape(title)}</title></head><body style="font-family:system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 1rem;text-align:center">` +
        `<h1 style="font-size:1.4rem">${error ? '⚠️' : '✅'} ${escape(title)}</h1><p>${body}</p></body></html>`,
    );
}
