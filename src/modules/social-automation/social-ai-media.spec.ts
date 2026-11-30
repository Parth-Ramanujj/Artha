import { AI_MEDIA_FILE, freeVideoArgs } from './social-ai-media.service';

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
