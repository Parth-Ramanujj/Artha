import { randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import * as path from 'path';
import { probeDuration, run } from '../social-automation/services/video-splitter';

/** Meta's cap for a video on an official number is 16 MB; aim a little under it. */
const TARGET_BYTES = 15 * 1024 * 1024;
const AUDIO_KBPS = 64;
/** Below this the picture is too poor to send; the video is then too long to fit. */
const MIN_VIDEO_KBPS = 100;

/** ffmpeg arguments for a WhatsApp-safe MP4 (H.264 Main + AAC, which Android plays) at about `videoKbps`. */
export function shrinkArgs(input: string, output: string, videoKbps: number): string[] {
  const height = videoKbps >= 900 ? 720 : videoKbps >= 400 ? 480 : 360;
  return [
    '-y',
    '-i',
    input,
    '-vf',
    `scale=-2:'min(${height},ih)'`,
    '-c:v',
    'libx264',
    '-profile:v',
    'main',
    '-preset',
    'veryfast',
    '-pix_fmt',
    'yuv420p',
    '-b:v',
    `${videoKbps}k`,
    '-maxrate',
    `${Math.round(videoKbps * 1.2)}k`,
    '-bufsize',
    `${videoKbps * 2}k`,
    '-c:a',
    'aac',
    '-b:a',
    `${AUDIO_KBPS}k`,
    '-ac',
    '2',
    '-movflags',
    '+faststart',
    output,
  ];
}

/** The video bitrate (kbps) that fits `seconds` of video in the target size, or null when it cannot fit. */
export function fittingKbps(seconds: number): number | null {
  const kbps = Math.floor(((TARGET_BYTES * 8) / seconds / 1000) * 0.95) - AUDIO_KBPS;
  return kbps >= MIN_VIDEO_KBPS ? kbps : null;
}

/**
 * Re-encodes a video so Meta takes it as a video (16 MB). Smaller size means lower quality, more for
 * longer videos; one about 12 minutes long is the most that fits.
 */
export async function shrinkVideo(data: Buffer): Promise<Buffer> {
  const dir = await fs.mkdtemp(path.join(tmpdir(), 'artha-shrink-'));
  const input = path.join(dir, `in-${randomUUID()}`);
  const output = path.join(dir, 'out.mp4');
  try {
    await fs.writeFile(input, data);
    const seconds = await probeDuration(input);
    let kbps = fittingKbps(seconds);
    if (!kbps) {
      throw new Error(
        `This video is ${Math.round(seconds / 60)} minutes long; WhatsApp takes at most 16 MB, which fits about 12 minutes. Cut it shorter.`,
      );
    }
    // Encoding runs at roughly real time on a small server.
    for (let attempt = 0; attempt < 2; attempt++) {
      await run(process.env.FFMPEG_PATH || 'ffmpeg', shrinkArgs(input, output, kbps), seconds * 3_000 + 300_000);
      const out = await fs.readFile(output);
      if (out.length <= 16 * 1024 * 1024) return out;
      kbps = Math.max(MIN_VIDEO_KBPS, Math.floor(kbps * 0.75));
    }
    throw new Error('Could not make this video small enough for WhatsApp (16 MB).');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}
