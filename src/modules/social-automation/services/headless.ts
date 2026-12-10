import puppeteer, { type Page } from 'puppeteer';

/**
 * Opens our own HTML in headless Chrome with every network request blocked (images must be data: URLs),
 * runs `fn` on the page and closes Chrome.
 */
export async function withHtmlPage<T>(
  html: string,
  viewport: { width: number; height: number } | null,
  fn: (page: Page) => Promise<T>,
): Promise<T> {
  // shortcut: starts Chrome for each render; fine for a few renders a day, share one browser if it grows.
  const browser = await puppeteer.launch({
    headless: true,
    executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || undefined,
    args: (process.env.PUPPETEER_ARGS || '--no-sandbox,--disable-setuid-sandbox,--disable-dev-shm-usage,--disable-gpu')
      .split(/[\s,]+/)
      .filter(Boolean),
  });
  try {
    const page = await browser.newPage();
    if (viewport) await page.setViewport(viewport);
    await page.setRequestInterception(true);
    page.on('request', r => void (r.url().startsWith('data:') ? r.continue() : r.abort()));
    await page.setContent(html, { waitUntil: 'load' });
    return await fn(page);
  } finally {
    await browser.close();
  }
}
