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
});
