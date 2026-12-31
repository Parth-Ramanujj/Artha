import { EventEmitter } from 'events';
import * as childProcess from 'child_process';
import { ScraperInstagramService } from './scraper-instagram.service';

jest.mock('child_process', () => ({
  ...jest.requireActual<typeof childProcess>('child_process'),
  spawn: jest.fn(),
}));
const spawn = childProcess.spawn as unknown as jest.Mock;

describe('ScraperInstagramService', () => {
  const service = new ScraperInstagramService();
  const answer = (status: number, body: unknown) =>
    jest.spyOn(global, 'fetch').mockResolvedValue(new Response(JSON.stringify(body), { status }));
  const asked = (spy: jest.SpyInstance) => String((spy.mock.calls[0] as unknown[])[0]);

  afterEach(() => {
    jest.restoreAllMocks();
    spawn.mockReset();
    delete process.env.INSTAGRAM_SCRAPER_URL;
  });

  it('asks the local service, with the text and the cursor escaped', async () => {
    const spy = answer(200, { reels: [], next_cursor: null });
    await expect(service.get('reels', ' nike&x=1 ', 'grid:1:A+/=')).resolves.toEqual({ reels: [], next_cursor: null });
    const url = new URL(asked(spy));
    expect(url.origin + url.pathname).toBe('http://127.0.0.1:8790/users/reels');
    expect([...url.searchParams]).toEqual([
      ['user', 'nike&x=1'],
      ['cursor', 'grid:1:A+/='],
    ]);
  });

  it('uses INSTAGRAM_SCRAPER_URL, and needs no text for trending', async () => {
    process.env.INSTAGRAM_SCRAPER_URL = 'http://instagram:8000';
    const spy = answer(200, { sections: [] });
    await service.get('trending');
    expect(asked(spy)).toBe('http://instagram:8000/explore/trending');
  });

  it('refuses an unknown kind and an empty text without asking', async () => {
    const spy = answer(200, {});
    for (const kind of ['../health', 'constructor', 'toString'])
      await expect(service.get(kind, 'x')).rejects.toMatchObject({ status: 400 });
    await expect(service.get('profile', '  ')).rejects.toMatchObject({ status: 400 });
    expect(spy).not.toHaveBeenCalled();
  });

  it.each([
    [404, { error: '@x not found on Instagram' }, 404, '@x not found on Instagram'],
    [400, { error: 'user: not a username' }, 400, 'not an Instagram username'],
    [500, { error: 'only to logged-in users' }, 502, 'logged-in users'],
    [500, { error: 'HTTP 429 on /x' }, 502, 'Wait 10 minutes'],
  ])('turns %i %j into %i', async (status, body, expected, message) => {
    answer(status, body);
    await expect(service.get('profile', 'x')).rejects.toMatchObject({
      status: expected,
      message: expect.stringContaining(message) as string,
    });
  });

  it('says a list has expired when Instagram no longer takes its cursor', async () => {
    answer(400, { error: 'invalid cursor' });
    await expect(service.get('reels', 'x', 'old')).rejects.toMatchObject({
      status: 400,
      message: expect.stringContaining('expired') as string,
    });
  });

  it('says so when Instagram is slow, or the service set in INSTAGRAM_SCRAPER_URL is off', async () => {
    const spy = jest.spyOn(global, 'fetch').mockRejectedValue(new DOMException('slow', 'TimeoutError'));
    await expect(service.get('profile', 'x')).rejects.toMatchObject({
      status: 503,
      message: expect.stringContaining('too long') as string,
    });
    process.env.INSTAGRAM_SCRAPER_URL = 'http://instagram:8000';
    spy.mockRejectedValue(new TypeError('fetch failed'));
    await expect(service.get('profile', 'x')).rejects.toMatchObject({
      status: 503,
      message: expect.stringContaining('INSTAGRAM_SCRAPER_URL') as string,
    });
    expect(spawn).not.toHaveBeenCalled();
  });

  it('starts the local service once for questions that arrive together, then asks again', async () => {
    let up = false;
    jest
      .spyOn(global, 'fetch')
      .mockImplementation(() =>
        up ? Promise.resolve(new Response('{"username":"x"}')) : Promise.reject(new TypeError('fetch failed')),
      );
    spawn.mockImplementation(() => {
      setTimeout(() => (up = true), 100);
      return new EventEmitter();
    });
    const both = await Promise.all([service.get('profile', 'x'), service.get('profile', 'x')]);
    expect(both).toEqual([{ username: 'x' }, { username: 'x' }]);
    expect(spawn).toHaveBeenCalledTimes(1);
  });

  it('says what is missing when the service cannot start, and tries again the next time', async () => {
    jest.spyOn(global, 'fetch').mockRejectedValue(new TypeError('fetch failed'));
    spawn.mockImplementation(() => {
      const child = new EventEmitter();
      setTimeout(() => child.emit('exit', 1), 50);
      return child;
    });
    const fresh = new ScraperInstagramService();
    for (let i = 0; i < 2; i++)
      await expect(fresh.get('profile', 'x')).rejects.toMatchObject({
        status: 503,
        message: expect.stringContaining('Python 3.10') as string,
      });
    expect(spawn).toHaveBeenCalledTimes(2);
  });
});
