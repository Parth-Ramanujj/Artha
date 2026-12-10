import { firstWorking, imageProviders, Provider, textProviders } from './social-ai-providers';

const ok = (name: string, value: string): Provider<string> => ({
  name,
  ready: () => true,
  run: () => Promise.resolve(value),
});
const down = (name: string): Provider<string> => ({
  name,
  ready: () => true,
  run: () => Promise.reject(new Error('HTTP 503')),
});

describe('AI provider fallback', () => {
  it('uses the next provider when one fails, and skips ones without a key', async () => {
    const log: string[] = [];
    const notSetUp: Provider<string> = {
      name: 'NoKey',
      ready: () => false,
      run: () => Promise.reject(new Error('ran')),
    };
    const res = await firstWorking('caption', [down('A'), notSetUp, ok('B', 'hello')], m => log.push(m));
    expect(res).toEqual({ value: 'hello', provider: 'B' });
    expect(log).toHaveLength(1);
    expect(log[0]).toContain('A: HTTP 503');
  });

  it('names every failure when all are down', async () => {
    await expect(firstWorking('image', [down('A'), down('B')], () => undefined)).rejects.toThrow(
      /Every image provider failed \(A: HTTP 503 \| B: HTTP 503\)/,
    );
  });

  it('keeps keyless Pollinations as the last caption fallback and gates key-only image providers', () => {
    const saved = { ...process.env };
    delete process.env.GEMINI_API_KEY;
    delete process.env.HF_TOKEN;
    delete process.env.CLOUDFLARE_ACCOUNT_ID;
    const text = textProviders([]);
    expect(text[text.length - 1].name).toBe('Pollinations');
    expect(text.filter(p => p.ready()).map(p => p.name)).toEqual(['Pollinations']);
    const images = imageProviders('x', 64, 64);
    expect(images.filter(p => p.ready()).map(p => p.name)).toEqual(['Pollinations']); // the retry waits for a rate limit
    process.env.HF_TOKEN = 'hf_test';
    expect(
      imageProviders('x', 64, 64)
        .filter(p => p.ready())
        .map(p => p.name),
    ).toEqual(['Pollinations', 'Hugging Face']);
    process.env = saved;
  });

  it('tries Cloudflare FLUX.2 klein first, with sides rounded to 16, then schnell', async () => {
    const saved = { ...process.env };
    const realFetch = global.fetch;
    process.env.CLOUDFLARE_ACCOUNT_ID = 'acc';
    process.env.CLOUDFLARE_API_TOKEN = 'tok';
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64');
    const fetchMock = jest
      .fn()
      .mockResolvedValue({ ok: true, status: 200, json: () => Promise.resolve({ result: { image: png } }) });
    global.fetch = fetchMock as never;
    try {
      const images = imageProviders('diwali offer', 1080, 1350);
      expect(
        images
          .filter(p => p.ready())
          .map(p => p.name)
          .slice(0, 3),
      ).toEqual(['Cloudflare FLUX.2 klein', 'Cloudflare FLUX.1 schnell', 'Pollinations']);
      const res = await images[0].run();
      expect(res.mimetype).toBe('image/png');
      const [url, init] = fetchMock.mock.calls[0] as [string, { body: FormData; headers: Record<string, string> }];
      expect(url).toBe(
        'https://api.cloudflare.com/client/v4/accounts/acc/ai/run/@cf/black-forest-labs/flux-2-klein-4b',
      );
      expect(init.headers.Authorization).toBe('Bearer tok');
      expect(init.headers['Content-Type']).toBeUndefined();
      expect([init.body.get('prompt'), init.body.get('width'), init.body.get('height')]).toEqual([
        'diwali offer',
        '1072',
        '1344',
      ]);
    } finally {
      global.fetch = realFetch;
      process.env = saved;
    }
  });
});
