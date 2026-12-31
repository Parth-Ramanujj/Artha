import { AI_MEDIA_FILE, freeVideoArgs, SocialAiMediaService } from './social-ai-media.service';

describe('free AI video', () => {
  it('builds a 6 s H.264 + silent AAC clip at the asked size', () => {
    const args = freeVideoArgs('in.jpg', 'out.mp4', 720, 1280).join(' ');
    expect(args).toContain('anullsrc'); // Instagram rejects Reels without an audio stream
    expect(args).toContain('s=720x1280');
    expect(args).toContain('-t 6');
    expect(args).toMatch(/libx264.*aac.*\+faststart out\.mp4$/);
  });

  it('serves only the random .mp4 names it wrote', () => {
    expect(AI_MEDIA_FILE.test('4e4414b2-8819-4e5a-b259-a6f71fbde075.mp4')).toBe(true);
    expect(AI_MEDIA_FILE.test('../main.sqlite')).toBe(false);
    expect(AI_MEDIA_FILE.test('4e4414b2-8819-4e5a-b259-a6f71fbde075.src')).toBe(false);
  });
});

describe('AI image provider choice', () => {
  const svc = new SocialAiMediaService({} as never);
  const saved = { ...process.env };
  afterEach(() => (process.env = { ...saved }));

  it('lists each provider with whether its key is on the server', () => {
    delete process.env.CLOUDFLARE_ACCOUNT_ID;
    delete process.env.CLOUDFLARE_API_TOKEN;
    delete process.env.HF_TOKEN;
    expect(svc.imageProviderStatus()).toEqual([
      { name: 'Cloudflare FLUX.2 klein', ready: false },
      { name: 'Cloudflare FLUX.1 schnell', ready: false },
      { name: 'Pollinations', ready: true },
      { name: 'Hugging Face', ready: false },
    ]);
  });

  it('refuses a chosen provider that is not set up instead of silently using another', async () => {
    delete process.env.HF_TOKEN;
    await expect(svc.image('x', 'square', 'https://a.test', 'Hugging Face')).rejects.toThrow(
      /Hugging Face is not set up on this server/,
    );
  });
});

describe('paid AI video', () => {
  const saved = { ...process.env };
  const realFetch = global.fetch;
  afterEach(() => {
    process.env = { ...saved };
    global.fetch = realFetch;
  });

  it('a failed status check is not a failed video (REL-12)', async () => {
    process.env.FAL_KEY = 'test';
    const answers: Array<() => Promise<Response>> = [
      () => Promise.reject(new TypeError('fetch failed')),
      () => Promise.resolve(new Response('bad gateway', { status: 502 })),
      () => Promise.resolve(new Response(JSON.stringify({ status: 'COMPLETED' }))),
      () => Promise.resolve(new Response(JSON.stringify({ video: { url: 'https://fal.test/v.mp4' } }))),
    ];
    global.fetch = jest.fn(() => answers.shift()!()) as typeof fetch;
    const svc = new SocialAiMediaService({} as never);
    expect(await svc.videoStatus('job-12345')).toEqual({ status: 'pending' });
    expect(await svc.videoStatus('job-12345')).toEqual({ status: 'pending' });
    expect(await svc.videoStatus('job-12345')).toEqual({ status: 'done', url: 'https://fal.test/v.mp4' });
  });
});
