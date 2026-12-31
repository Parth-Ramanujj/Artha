import puppeteer, { type LaunchOptions } from 'puppeteer';
import { ScraperFetchService } from './scraper-fetch.service';

describe('the scraper Chrome and its sandbox', () => {
  const env = process.env.PUPPETEER_ARGS;
  const browser = (newPage: () => Promise<unknown>) => ({ newPage, close: jest.fn(() => Promise.resolve()) });
  const good = () => browser(() => Promise.resolve({ close: () => Promise.resolve() }));
  const setup = (launch: (o: LaunchOptions) => Promise<unknown>) => {
    const spy = jest.spyOn(puppeteer, 'launch').mockImplementation(launch as never);
    const service = new ScraperFetchService();
    const open = () => (service as unknown as { launchHere(): Promise<unknown> }).launchHere();
    return { open, sandboxed: () => spy.mock.calls.map(([o]) => !o!.args!.includes('--no-sandbox')) };
  };
  afterEach(() => {
    jest.restoreAllMocks();
    if (env === undefined) delete process.env.PUPPETEER_ARGS;
    else process.env.PUPPETEER_ARGS = env;
  });

  it('is used even when the WhatsApp engine flags switch it off', async () => {
    process.env.PUPPETEER_ARGS = '--no-sandbox,--disable-setuid-sandbox,--disable-gpu';
    const t = setup(() => Promise.resolve(good()));
    await t.open();
    expect(t.sandboxed()).toEqual([true]);
  });

  it('is left out for good on a host that refuses it', async () => {
    const t = setup(o =>
      o.args!.includes('--no-sandbox') ? Promise.resolve(good()) : Promise.reject(new Error('No usable sandbox!')),
    );
    await t.open();
    await t.open();
    expect(t.sandboxed()).toEqual([true, false, false]);
  });

  it('is left out only this once when a tab would not open for another reason', async () => {
    const lost = () => Promise.resolve(browser(() => Promise.reject(new Error('Target closed'))));
    const t = setup(o => (o.args!.includes('--no-sandbox') ? Promise.resolve(good()) : lost()));
    await t.open();
    await t.open();
    expect(t.sandboxed()).toEqual([true, false, true, false]);
  });

  it('is tried again when Chrome did not start for another reason', async () => {
    const t = setup(() => Promise.reject(new Error('Could not find Chrome')));
    await expect(t.open()).rejects.toThrow('Could not find Chrome');
    await expect(t.open()).rejects.toThrow();
    expect(t.sandboxed()).toEqual([true, false, true, false]);
  });
});
