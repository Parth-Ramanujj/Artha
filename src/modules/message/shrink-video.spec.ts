import { execFileSync } from 'child_process';
import { mkdtempSync, readFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import * as path from 'path';
import { fittingKbps, shrinkArgs, shrinkVideo } from './shrink-video';

const MB = 1024 * 1024;
const hasFfmpeg = (() => {
  try {
    execFileSync(process.env.FFMPEG_PATH || 'ffmpeg', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

describe('shrink-video', () => {
  it('fits the bitrate to the length and gives up on a video too long to fit', () => {
    expect(fittingKbps(60)).toBeGreaterThan(1500);
    expect(fittingKbps(600)).toBeGreaterThan(100);
    expect(fittingKbps(15 * 60)).toBeNull();
  });

  it('asks for H.264 Main and AAC, smaller pictures at low bitrates', () => {
    expect(shrinkArgs('in', 'out.mp4', 1000).join(' ')).toContain('libx264 -profile:v main');
    expect(shrinkArgs('in', 'out.mp4', 1000).join(' ')).toContain('min(720,ih)');
    expect(shrinkArgs('in', 'out.mp4', 200).join(' ')).toContain('min(360,ih)');
  });

  (hasFfmpeg ? it : it.skip)(
    'makes a real 1080p video over 16 MB fit, as a playable MP4',
    async () => {
      const dir = mkdtempSync(path.join(tmpdir(), 'shrink-spec-'));
      try {
        const big = path.join(dir, 'big.mp4');
        execFileSync(
          process.env.FFMPEG_PATH || 'ffmpeg',
          [
            ...[
              '-y',
              '-f',
              'lavfi',
              '-i',
              'testsrc2=size=1920x1080:rate=30',
              '-f',
              'lavfi',
              '-i',
              'sine=frequency=440',
            ],
            ...['-t', '25', '-c:v', 'libx264', '-b:v', '8M', '-c:a', 'aac', '-shortest', big],
          ],
          { stdio: 'ignore' },
        );
        const input = readFileSync(big);
        expect(input.length).toBeGreaterThan(16 * MB);
        const out = await shrinkVideo(input);
        expect(out.length).toBeLessThanOrEqual(16 * MB);
        expect(out.subarray(4, 8).toString()).toBe('ftyp'); // an MP4
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    300_000,
  );
});
