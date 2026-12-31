import puppeteer, { type Page } from 'puppeteer';
import { limiter } from '../../../common/utils/limiter';

// Each Chrome takes a few hundred MB.
const chrome = limiter(2, 20);

/**
 * Opens our own HTML in headless Chrome with every network request blocked (images must be data: URLs),
 * runs `fn` on the page and closes Chrome.
 */
export function withHtmlPage<T>(
  html: string,
  viewport: { width: number; height: number } | null,
  fn: (page: Page) => Promise<T>,
): Promise<T> {
  return chrome(() => render(html, viewport, fn));
}

async function render<T>(
  html: string,
  viewport: { width: number; height: number } | null,
  fn: (page: Page) => Promise<T>,
): Promise<T> {
  // shortcut: starts Chrome for each render, two at a time; share one browser if people have to wait.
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
